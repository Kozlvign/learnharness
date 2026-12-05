/**
 * PDF / document upload, preflight and chunked question extraction pipeline
 * (fork feature, docs/questions-and-mastery.md — M3).
 *
 * Also owns the live AbortController registry for both extraction and
 * generation jobs so cancel / retry / navigation-survival share one contract.
 */

import crypto from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { FormBodyLimitError, readBoundedFormData } from "../../../lib/bounded-form-data.ts";
import { guardSourcePath } from "../../agent/tools/file-access.ts";
import { convertPdf } from "../../agent/subagents/pdf-ops.ts";
import { joinPages } from "../../agent/subagents/pdf-markdown.ts";
import { extractQuestionsFromChunk } from "../../agent/subagents/question-worker.ts";
import type { PiEngine } from "../../agent/models.ts";
import { parseEntityKey } from "../../core/mastery/contract.ts";
import { isQuestionId, newQuestionBankId, QUESTION_LINKS_MAX, type BankQuestionDraft } from "../../core/questions/contract.ts";
import {
	chunkSourceMarkdown,
	estimateFullRequestTokens,
	estimateSourceTokens,
	QUESTION_CHUNK_BUDGET_DEFAULT,
	QUESTION_CHUNK_BUDGET_MAX,
	QUESTION_CHUNK_BUDGET_MIN,
	sliceMarkdownPages,
	toQuestionJobView,
	type QuestionExtractParams,
	type QuestionJob,
	type QuestionJobChunk,
	type QuestionJobView,
	type QuestionPreflightExtract,
	type QuestionSourceSummary,
} from "../../core/questions/jobs.ts";
import { createQuestionsBatch, DEFAULT_QUESTION_BANK_DEPS, QuestionBankError, type QuestionBankDeps } from "./bank.ts";
import { questionBankRefusalMessage, resolveQuestionBankEngine } from "./engine.ts";
import {
	mutateQuestionJobs,
	readBank,
	readQuestionJobs,
	readQuestionSource,
	saveQuestionSource,
	type StoredQuestionSource,
} from "./store.ts";

export const MAX_QUESTION_BODY_BYTES = 26 * 1024 * 1024;
export const MAX_QUESTION_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_QUESTION_MARKDOWN_BYTES = 2 * 1024 * 1024;
export const MAX_QUESTION_PDF_PAGES = 1000;
const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d];
const CONTROL = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/;
const CHUNK_CONCURRENCY = 2;

const CONTROLLERS_KEY = Symbol.for("lh.questions.jobControllers");
const CONVERT_BUSY_KEY = Symbol.for("lh.questions.convertBusy");
const globalState = globalThis as typeof globalThis & {
	[CONTROLLERS_KEY]?: Map<string, AbortController>;
	[CONVERT_BUSY_KEY]?: boolean;
};

export function jobControllers(): Map<string, AbortController> {
	return (globalState[CONTROLLERS_KEY] ??= new Map());
}

/** Reconcile any jobs left in "running" state across a server restart. */
export function reconcileStaleJobs(): void {
	const active = jobControllers();
	const jobs = readQuestionJobs();
	if (!jobs.some((j) => j.status === "running" && !active.has(j.id))) return;
	const now = new Date().toISOString();
	mutateQuestionJobs((list) => {
		for (const job of list) {
			if (job.status !== "running" || active.has(job.id)) continue;
			for (const chunk of job.chunks) {
				if (chunk.status === "running" || chunk.status === "pending") {
					chunk.status = "failed";
					chunk.error = "Interrupted when the server restarted. Retry to continue.";
				}
			}
			job.status = job.totalCreated > 0 ? "partial" : "failed";
			job.error = "Interrupted when the server restarted.";
			job.updatedAt = now;
			job.finishedAt = now;
		}
	}, { announce: false });
}

export function listQuestionJobs(): QuestionJobView[] {
	reconcileStaleJobs();
	return readQuestionJobs()
		.slice()
		.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
		.map(toQuestionJobView);
}

export function cancelQuestionJob(jobId: string): QuestionJobView {
	const controller = jobControllers().get(jobId);
	if (controller) controller.abort();
	const now = new Date().toISOString();
	const updated = mutateQuestionJobs((jobs) => {
		const job = jobs.find((j) => j.id === jobId);
		if (!job) throw new QuestionBankError("No such job.", 404);
		if (job.status === "running") {
			for (const chunk of job.chunks) {
				if (chunk.status === "pending" || chunk.status === "running") chunk.status = "cancelled";
			}
			job.status = "cancelled";
			job.updatedAt = now;
			job.finishedAt = now;
		}
		return job;
	});
	return toQuestionJobView(updated);
}

export function dismissQuestionJob(jobId: string): void {
	const controller = jobControllers().get(jobId);
	if (controller) throw new QuestionBankError("Cancel the running job before dismissing it.", 409);
	mutateQuestionJobs((jobs) => {
		const idx = jobs.findIndex((j) => j.id === jobId);
		if (idx < 0) throw new QuestionBankError("No such job.", 404);
		jobs.splice(idx, 1);
	});
}

// ─── 1. Upload & convert PDF / text file ────────────────────────────────────

export async function prepareSourceUpload(
	request: Request,
	signal: AbortSignal,
	deps: { convertPdf?: typeof convertPdf } = {},
): Promise<QuestionSourceSummary> {
	if (globalState[CONVERT_BUSY_KEY]) throw new QuestionBankError("Another file conversion is already running. Please retry.", 409);
	globalState[CONVERT_BUSY_KEY] = true;
	const pdfConverter = deps.convertPdf ?? convertPdf;
	try {
		signal.throwIfAborted();
		let form: FormData;
		try {
			form = await readBoundedFormData(request, MAX_QUESTION_BODY_BYTES, signal);
		} catch (error) {
			signal.throwIfAborted();
			if (error instanceof FormBodyLimitError) throw new QuestionBankError("Upload is too large. Max 26 MiB.", 413);
			throw new QuestionBankError("Could not read the upload. Please select the file again.", 400);
		}
		signal.throwIfAborted();
		const entries = [...form.entries()];
		const entry = entries.find(([key, val]) => key === "file" && val instanceof File);
		if (!entry || !(entry[1] instanceof File)) throw new QuestionBankError("Upload one file in the 'file' field.", 400);
		const file = entry[1];
		if (file.size > MAX_QUESTION_FILE_BYTES) throw new QuestionBankError("File is too large. Max 25 MiB.", 413);

		const bytes = new Uint8Array(await file.arrayBuffer());
		signal.throwIfAborted();
		const isPdf = PDF_MAGIC.every((byte, i) => bytes[i] === byte) || /\.pdf$/i.test(file.name);
		let markdown = "";
		let totalPages = 0;
		let textPages = 0;
		let imageOnlyPages = 0;
		const notices: string[] = [];

		if (isPdf) {
			let pdf;
			try {
				pdf = await pdfConverter(bytes, MAX_QUESTION_PDF_PAGES, { signal });
			} catch {
				signal.throwIfAborted();
				throw new QuestionBankError("Could not open this PDF.", 400);
			}
			signal.throwIfAborted();
			if (pdf.kind === "unreadable") throw new QuestionBankError("Could not open this PDF.", 400);
			if (pdf.kind === "too-long") throw new QuestionBankError(`PDF is too long. Max ${MAX_QUESTION_PDF_PAGES} pages.`, 400);
			totalPages = pdf.pages.length;
			textPages = pdf.pages.filter((p) => p.kind === "text" && p.markdown.trim()).length;
			imageOnlyPages = pdf.pages.filter((p) => p.kind === "image-only").length;
			if (textPages === 0) {
				throw new QuestionBankError(
					imageOnlyPages > 0 ? "OCR is not supported. This PDF has no extractable text." : "This PDF is blank or has no extractable text.",
					400,
				);
			}
			markdown = joinPages(pdf.pages);
			notices.push("PDF text extraction may contain minor errors; check formulas against the original.");
			if (imageOnlyPages > 0) {
				notices.push(`Skipped ${imageOnlyPages} image-only ${imageOnlyPages === 1 ? "page" : "pages"}; OCR is not supported.`);
			}
		} else {
			try {
				markdown = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
			} catch {
				throw new QuestionBankError("This document is not valid UTF-8 text.", 400);
			}
			if (CONTROL.test(markdown)) throw new QuestionBankError("This document contains binary or control characters.", 400);
			if (!markdown.trim()) throw new QuestionBankError("This document contains no text.", 400);
		}

		signal.throwIfAborted();
		if (new TextEncoder().encode(markdown).byteLength > MAX_QUESTION_MARKDOWN_BYTES) {
			throw new QuestionBankError("Converted Markdown exceeds 2 MiB. Split the PDF or import a smaller section.", 413);
		}

		const stored: StoredQuestionSource = {
			id: newQuestionBankId("src"),
			name: file.name || "document.txt",
			isPdf,
			totalPages,
			textPages,
			imageOnlyPages,
			notices,
			markdownChars: markdown.length,
			estimatedSourceTokens: estimateSourceTokens(markdown),
			createdAt: new Date().toISOString(),
			markdown,
		};
		saveQuestionSource(stored);
		const { markdown: _omit, ...summary } = stored;
		return summary;
	} finally {
		globalState[CONVERT_BUSY_KEY] = false;
	}
}

/**
 * Load and convert a local PDF or text file referenced by a chat/Atlas into a
 * cached `StoredQuestionSource` (reusing the cache when path + mtime + size match).
 * Enforces the user's `FileAccessPolicy` via `guardSourcePath`.
 */
export async function prepareLocalSource(
	rawFilePath: string,
	signal: AbortSignal,
	deps: { convertPdf?: typeof convertPdf } = {},
): Promise<QuestionSourceSummary> {
	const trimmed = typeof rawFilePath === "string" ? rawFilePath.trim() : "";
	if (!trimmed) throw new QuestionBankError("A local file path is required.", 400);
	const expanded = trimmed === "~" || trimmed.startsWith("~/") ? path.join(os.homedir(), trimmed.slice(2)) : trimmed;
	if (!path.isAbsolute(expanded)) throw new QuestionBankError("File path must be absolute.", 400);

	let realPath: string;
	try {
		realPath = guardSourcePath(expanded);
	} catch (err) {
		throw new QuestionBankError(err instanceof Error ? err.message : "File access denied.", 403);
	}

	let info;
	try {
		info = await stat(realPath);
	} catch {
		throw new QuestionBankError("Referenced local file was not found on disk.", 404);
	}
	if (!info.isFile()) throw new QuestionBankError("Path is not a file.", 400);
	if (info.size > MAX_QUESTION_FILE_BYTES) throw new QuestionBankError("File is too large. Max 25 MiB.", 413);

	const cacheHash = crypto
		.createHash("sha256")
		.update(`${realPath}|${Math.floor(info.mtimeMs)}|${info.size}`)
		.digest("hex")
		.slice(0, 16);
	const cacheId = `src_loc_${cacheHash}`;
	const cached = readQuestionSource(cacheId);
	if (cached) {
		const { markdown: _omit, ...summary } = cached;
		return summary;
	}

	if (globalState[CONVERT_BUSY_KEY]) throw new QuestionBankError("Another file conversion is already running. Please retry.", 409);
	globalState[CONVERT_BUSY_KEY] = true;
	const pdfConverter = deps.convertPdf ?? convertPdf;
	try {
		signal.throwIfAborted();
		const bytes = new Uint8Array(await readFile(realPath));
		signal.throwIfAborted();
		const fileName = path.basename(realPath) || "document.pdf";
		const isPdf = PDF_MAGIC.every((byte, i) => bytes[i] === byte) || /\.pdf$/i.test(fileName);
		let markdown = "";
		let totalPages = 0;
		let textPages = 0;
		let imageOnlyPages = 0;
		const notices: string[] = [];

		if (isPdf) {
			let pdf;
			try {
				pdf = await pdfConverter(bytes, MAX_QUESTION_PDF_PAGES, { signal });
			} catch {
				signal.throwIfAborted();
				throw new QuestionBankError("Could not open this PDF.", 400);
			}
			signal.throwIfAborted();
			if (pdf.kind === "unreadable") throw new QuestionBankError("Could not open this PDF.", 400);
			if (pdf.kind === "too-long") throw new QuestionBankError(`PDF is too long. Max ${MAX_QUESTION_PDF_PAGES} pages.`, 400);
			totalPages = pdf.pages.length;
			textPages = pdf.pages.filter((p) => p.kind === "text" && p.markdown.trim()).length;
			imageOnlyPages = pdf.pages.filter((p) => p.kind === "image-only").length;
			if (textPages === 0) {
				throw new QuestionBankError(
					imageOnlyPages > 0 ? "OCR is not supported. This PDF has no extractable text." : "This PDF is blank or has no extractable text.",
					400,
				);
			}
			markdown = joinPages(pdf.pages);
			notices.push("PDF text extraction may contain minor errors; check formulas against the original.");
			if (imageOnlyPages > 0) {
				notices.push(`Skipped ${imageOnlyPages} image-only ${imageOnlyPages === 1 ? "page" : "pages"}; OCR is not supported.`);
			}
		} else {
			try {
				markdown = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
			} catch {
				throw new QuestionBankError("This document is not valid UTF-8 text.", 400);
			}
			if (CONTROL.test(markdown)) throw new QuestionBankError("This document contains binary or control characters.", 400);
			if (!markdown.trim()) throw new QuestionBankError("This document contains no text.", 400);
		}

		signal.throwIfAborted();
		if (new TextEncoder().encode(markdown).byteLength > MAX_QUESTION_MARKDOWN_BYTES) {
			throw new QuestionBankError("Converted Markdown exceeds 2 MiB. Split the PDF or import a smaller section.", 413);
		}

		const stored: StoredQuestionSource = {
			id: cacheId,
			name: fileName,
			isPdf,
			totalPages,
			textPages,
			imageOnlyPages,
			notices,
			markdownChars: markdown.length,
			estimatedSourceTokens: estimateSourceTokens(markdown),
			createdAt: new Date().toISOString(),
			markdown,
		};
		saveQuestionSource(stored);
		const { markdown: _omit, ...summary } = stored;
		return summary;
	} finally {
		globalState[CONVERT_BUSY_KEY] = false;
	}
}

// ─── 2. Preflight extraction ────────────────────────────────────────────────

function parseExtractInput(raw: unknown): QuestionExtractParams {
	const r = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
	const sourceId = typeof r.sourceId === "string" ? r.sourceId.trim() : "";
	if (!isQuestionId(sourceId)) throw new QuestionBankError("Select an uploaded file first.", 400);
	const source = readQuestionSource(sourceId);
	if (!source) throw new QuestionBankError("Uploaded file not found. Upload it again.", 404);

	const pageFrom = typeof r.pageFrom === "number" && Number.isInteger(r.pageFrom) && r.pageFrom >= 1 ? r.pageFrom : undefined;
	const pageTo = typeof r.pageTo === "number" && Number.isInteger(r.pageTo) && r.pageTo >= 1 ? r.pageTo : undefined;
	const rawBudget = typeof r.chunkBudgetTokens === "number" && Number.isFinite(r.chunkBudgetTokens) ? Math.floor(r.chunkBudgetTokens) : QUESTION_CHUNK_BUDGET_DEFAULT;
	const chunkBudgetTokens = Math.max(QUESTION_CHUNK_BUDGET_MIN, Math.min(QUESTION_CHUNK_BUDGET_MAX, rawBudget));
	const generateCommentary = r.generateCommentary !== false;
	const sourceLabel = typeof r.sourceLabel === "string" && r.sourceLabel.trim() ? r.sourceLabel.trim().slice(0, 180) : undefined;
	const board = typeof r.board === "string" && r.board.trim() ? r.board.trim().slice(0, 80) : undefined;
	const year = typeof r.year === "number" && Number.isInteger(r.year) && r.year >= 1900 && r.year <= 2200 ? r.year : undefined;
	const topicId = typeof r.topicId === "string" && r.topicId.trim() ? r.topicId.trim() : undefined;
	const notebookId = typeof r.notebookId === "string" && r.notebookId.trim() ? r.notebookId.trim() : undefined;
	const links = Array.isArray(r.links)
		? [...new Set(r.links.filter((l): l is string => typeof l === "string" && parseEntityKey(l) !== null))].slice(0, QUESTION_LINKS_MAX)
		: [];

	if (topicId && !readBank().topics.some((t) => t.id === topicId)) throw new QuestionBankError("Selected topic does not exist.", 400);
	if (notebookId && !readBank().notebooks.some((n) => n.id === notebookId)) throw new QuestionBankError("Selected notebook does not exist.", 400);

	return {
		sourceId,
		sourceName: source.name,
		...(pageFrom ? { pageFrom } : {}),
		...(pageTo ? { pageTo } : {}),
		chunkBudgetTokens,
		generateCommentary,
		...(sourceLabel ? { sourceLabel } : {}),
		...(board ? { board } : {}),
		...(year ? { year } : {}),
		...(topicId ? { topicId } : {}),
		links,
		...(notebookId ? { notebookId } : {}),
	};
}

export function preflightExtract(raw: unknown): QuestionPreflightExtract {
	const params = parseExtractInput(raw);
	const source = readQuestionSource(params.sourceId)!;
	const sliced = sliceMarkdownPages(source.markdown, params.pageFrom, params.pageTo);
	if (!sliced.text) throw new QuestionBankError("No extractable text in the chosen page range.", 400);
	const chunks = chunkSourceMarkdown(sliced.text, params.chunkBudgetTokens);
	const sourceTokensEst = chunks.reduce((sum, c) => sum + c.sourceTokensEst, 0);
	const fullInputTokensEst = chunks.reduce((sum, c) => sum + estimateFullRequestTokens(c.text, 900), 0);
	return {
		sourceId: source.id,
		sourceName: source.name,
		...(sliced.pageFrom ? { pageFrom: sliced.pageFrom } : {}),
		...(sliced.pageTo ? { pageTo: sliced.pageTo } : {}),
		chunkCount: chunks.length,
		sourceTokensEst,
		fullInputTokensEst,
		notices: source.notices,
	};
}

// ─── 3. Run / Retry extraction job ──────────────────────────────────────────

export interface ExtractRunnerDeps {
	resolveEngine?: () => Promise<{ engine: PiEngine } | { error: string }>;
	extractChunk?: typeof extractQuestionsFromChunk;
	bankDeps?: QuestionBankDeps;
	/** Await job completion synchronously (tests); default false runs in background. */
	wait?: boolean;
}

async function defaultResolveEngine(): Promise<{ engine: PiEngine } | { error: string }> {
	const choice = await resolveQuestionBankEngine();
	if ("refusal" in choice) return { error: questionBankRefusalMessage(choice.refusal) };
	return { engine: choice.engine };
}

async function executeExtractChunks(jobId: string, engine: PiEngine, deps: ExtractRunnerDeps): Promise<void> {
	const controller = new AbortController();
	jobControllers().set(jobId, controller);
	const extractor = deps.extractChunk ?? extractQuestionsFromChunk;
	const bankDeps = deps.bankDeps ?? DEFAULT_QUESTION_BANK_DEPS;

	try {
		const initial = readQuestionJobs().find((j) => j.id === jobId);
		if (!initial || !initial.extract) return;
		const params = initial.extract;

		const queue = initial.chunks
			.filter((c) => c.status === "pending" || c.status === "failed" || c.status === "cancelled")
			.map((c) => c.index);

		let cursor = 0;
		const worker = async () => {
			while (cursor < queue.length) {
				if (controller.signal.aborted) return;
				const chunkIdx = queue[cursor++]!;
				const snap = readQuestionJobs().find((j) => j.id === jobId);
				const chunk = snap?.chunks.find((c) => c.index === chunkIdx);
				if (!chunk || !chunk.sourceText) continue;

				mutateQuestionJobs((jobs) => {
					const j = jobs.find((item) => item.id === jobId);
					const c = j?.chunks.find((item) => item.index === chunkIdx);
					if (j && c) {
						c.status = "running";
						delete c.error;
						j.updatedAt = new Date().toISOString();
					}
				});

				try {
					const existingStems = readBank().questions.map((q) => q.stem);
					const drafts: BankQuestionDraft[] = await extractor({
						input: {
							chunkText: chunk.sourceText,
							fileName: params.sourceName,
							sourceLabel: params.sourceLabel,
							board: params.board,
							year: params.year,
							generateCommentary: params.generateCommentary,
							topicId: params.topicId,
							links: params.links,
							existingStems,
						},
						engine,
						signal: controller.signal,
					});

					if (controller.signal.aborted) {
						mutateQuestionJobs((jobs) => {
							const j = jobs.find((item) => item.id === jobId);
							const c = j?.chunks.find((item) => item.index === chunkIdx);
							if (j && c) { c.status = "cancelled"; j.updatedAt = new Date().toISOString(); }
						});
						return;
					}

					const created = createQuestionsBatch(drafts, bankDeps, { notebookId: params.notebookId });
					mutateQuestionJobs((jobs) => {
						const j = jobs.find((item) => item.id === jobId);
						const c = j?.chunks.find((item) => item.index === chunkIdx);
						if (j && c) {
							c.status = "done";
							c.questionIds = created.map((q) => q.id);
							j.totalCreated = j.chunks.reduce((sum, item) => sum + item.questionIds.length, 0);
							j.updatedAt = new Date().toISOString();
						}
					});
				} catch (err) {
					const aborted = controller.signal.aborted || (err instanceof Error && err.name === "AbortError");
					const message = err instanceof Error ? err.message : "Extraction chunk failed.";
					mutateQuestionJobs((jobs) => {
						const j = jobs.find((item) => item.id === jobId);
						const c = j?.chunks.find((item) => item.index === chunkIdx);
						if (j && c) {
							c.status = aborted ? "cancelled" : "failed";
							if (!aborted) c.error = message;
							j.updatedAt = new Date().toISOString();
						}
					});
				}
			}
		};

		await Promise.all(Array.from({ length: Math.min(CHUNK_CONCURRENCY, Math.max(1, queue.length)) }, () => worker()));

		// Finalize job status cleanly
		const now = new Date().toISOString();
		mutateQuestionJobs((jobs) => {
			const j = jobs.find((item) => item.id === jobId);
			if (!j) return;
			const hasFailed = j.chunks.some((c) => c.status === "failed");
			const hasCancelled = j.chunks.some((c) => c.status === "cancelled");
			const hasDone = j.chunks.some((c) => c.status === "done");
			j.totalCreated = j.chunks.reduce((sum, item) => sum + item.questionIds.length, 0);
			if (controller.signal.aborted || (hasCancelled && !hasFailed)) {
				j.status = "cancelled";
			} else if (hasFailed && hasDone) {
				j.status = "partial";
				j.error = "Some chunks failed. You can retry only the failed chunks.";
			} else if (hasFailed) {
				j.status = "failed";
				j.error = j.chunks.find((c) => c.error)?.error ?? "Extraction failed.";
			} else {
				j.status = "done";
				delete j.error;
			}
			j.updatedAt = now;
			j.finishedAt = now;
		});
	} finally {
		jobControllers().delete(jobId);
	}
}

export async function startExtractJob(raw: unknown, deps: ExtractRunnerDeps = {}): Promise<QuestionJobView> {
	const params = parseExtractInput(raw);
	const source = readQuestionSource(params.sourceId)!;
	const sliced = sliceMarkdownPages(source.markdown, params.pageFrom, params.pageTo);
	if (!sliced.text) throw new QuestionBankError("No extractable text in the chosen page range.", 400);

	const resolved = await (deps.resolveEngine ?? defaultResolveEngine)();
	if ("error" in resolved) throw new QuestionBankError(resolved.error, 409);

	const textChunks = chunkSourceMarkdown(sliced.text, params.chunkBudgetTokens);
	const now = new Date().toISOString();
	const chunks: QuestionJobChunk[] = textChunks.map((c) => ({
		index: c.index,
		label: c.label,
		status: "pending",
		questionIds: [],
		...(c.pageFrom ? { pageFrom: c.pageFrom } : {}),
		...(c.pageTo ? { pageTo: c.pageTo } : {}),
		inputTokensEst: estimateFullRequestTokens(c.text, 900),
		sourceText: c.text,
	}));

	const job: QuestionJob = {
		id: newQuestionBankId("job"),
		kind: "extract",
		title: params.sourceLabel ? `Extract: ${params.sourceLabel}` : `Extract: ${params.sourceName}`,
		status: "running",
		...(params.topicId ? { topicId: params.topicId } : {}),
		links: params.links,
		...(params.notebookId ? { notebookId: params.notebookId } : {}),
		extract: {
			...params,
			...(sliced.pageFrom ? { pageFrom: sliced.pageFrom } : {}),
			...(sliced.pageTo ? { pageTo: sliced.pageTo } : {}),
		},
		chunks,
		totalCreated: 0,
		createdAt: now,
		updatedAt: now,
	};

	mutateQuestionJobs((jobs) => {
		jobs.push(job);
	});

	const runPromise = executeExtractChunks(job.id, resolved.engine, deps);
	if (deps.wait) {
		await runPromise;
		const finished = readQuestionJobs().find((j) => j.id === job.id) ?? job;
		return toQuestionJobView(finished);
	}
	void runPromise.catch((err) => console.error(`[questions/extract ${job.id}] unexpected failure:`, err));
	return toQuestionJobView(job);
}

export async function retryExtractJob(jobId: string, deps: ExtractRunnerDeps = {}): Promise<QuestionJobView> {
	if (jobControllers().has(jobId)) throw new QuestionBankError("This job is already running.", 409);
	const existing = readQuestionJobs().find((j) => j.id === jobId);
	if (!existing || existing.kind !== "extract") throw new QuestionBankError("Extraction job not found.", 404);
	if (!existing.chunks.some((c) => c.status === "failed" || c.status === "cancelled" || c.status === "pending")) {
		throw new QuestionBankError("No failed or cancelled chunks to retry.", 400);
	}
	const resolved = await (deps.resolveEngine ?? defaultResolveEngine)();
	if ("error" in resolved) throw new QuestionBankError(resolved.error, 409);

	const now = new Date().toISOString();
	const updated = mutateQuestionJobs((jobs) => {
		const j = jobs.find((item) => item.id === jobId)!;
		j.status = "running";
		delete j.error;
		delete j.finishedAt;
		j.updatedAt = now;
		for (const c of j.chunks) {
			if (c.status === "failed" || c.status === "cancelled") {
				c.status = "pending";
				delete c.error;
			}
		}
		return j;
	});

	const runPromise = executeExtractChunks(jobId, resolved.engine, deps);
	if (deps.wait) {
		await runPromise;
		return toQuestionJobView(readQuestionJobs().find((j) => j.id === jobId) ?? updated);
	}
	void runPromise.catch((err) => console.error(`[questions/extract ${jobId}] retry failure:`, err));
	return toQuestionJobView(updated);
}
