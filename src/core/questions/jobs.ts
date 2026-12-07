/**
 * Question bank jobs, document slicing/chunking and side-chat contracts
 * (fork feature, docs/questions-and-mastery.md — M3). Pure and browser-safe.
 */

import type { BankQuestionKind, QuestionDifficulty, QuestionWildKind } from "./contract.ts";

export const QUESTION_CHUNK_BUDGET_DEFAULT = 4_000;
export const QUESTION_CHUNK_BUDGET_MIN = 1_000;
export const QUESTION_CHUNK_BUDGET_MAX = 16_000;
/** Max questions requested in one Commit & Check model call. */
export const QUESTION_GENERATE_BATCH_MAX = 6;
/** Max questions in a single generation job. */
export const QUESTION_GENERATE_COUNT_MAX = 30;
/** Max side-chat messages retained per question. */
export const QUESTION_SIDE_MESSAGES_MAX = 100;
/** Max characters in one side-chat prompt. */
export const QUESTION_SIDE_TEXT_MAX = 8_000;

export type QuestionJobKind = "extract" | "generate";
export type QuestionJobStatus = "running" | "done" | "partial" | "failed" | "cancelled";
export type QuestionJobChunkStatus = "pending" | "running" | "done" | "failed" | "cancelled";

export interface QuestionSourceSummary {
	id: string;
	name: string;
	isPdf: boolean;
	totalPages: number;
	textPages: number;
	imageOnlyPages: number;
	notices: string[];
	markdownChars: number;
	estimatedSourceTokens: number;
	createdAt: string;
}

export interface QuestionExtractParams {
	sourceId: string;
	sourceName: string;
	pageFrom?: number;
	pageTo?: number;
	chunkBudgetTokens: number;
	generateCommentary: boolean;
	sourceLabel?: string;
	board?: string;
	year?: number;
	topicId?: string;
	links: string[];
	notebookId?: string;
}

export type QuestionGenerateSource =
	| { mode: "prompt"; prompt: string; style?: string }
	| { mode: "atlas"; chatId: string; planId?: string; nodeIds: string[]; focus?: string }
	| { mode: "graph"; propositionIds: string[]; focus?: string };

export interface QuestionGenerateParams {
	source: QuestionGenerateSource;
	count: number;
	kinds: BankQuestionKind[];
	rungMin: number;
	rungMax: number;
	difficulty?: QuestionDifficulty;
	topicId?: string;
	links: string[];
	notebookId?: string;
	tags: string[];
	/** Compact 1–2 step mechanical-precision micro-drill preset (anti-executive-overload). */
	executionDrill?: boolean;
	/** Rapid rung 1–2 automaticity micro-drill preset (labored fundamentals). */
	fluencyDrill?: boolean;
	/** Structural triage items (questions/triage.ts): multiple choice with
	 *  `triage` metadata, decided in 10–15 s without solving. */
	triageSprint?: boolean;
	/** Structural twins of a question missed with confidence (mastery/bugs.ts):
	 *  same deep structure and rule, a new surface. */
	reconsolidationTwin?: boolean;
	/** Contrastive items for a confusable pair (mastery/bugs.ts). */
	discriminationVaccine?: boolean;
	/** Fork, Wave 3 (Pillar 3.4a): messy real-world framing for proficient+ concepts. */
	wildMode?: { enabled: true; subtype?: QuestionWildKind };
}

export interface QuestionJobChunk {
	index: number;
	label: string;
	status: QuestionJobChunkStatus;
	questionIds: string[];
	error?: string;
	pageFrom?: number;
	pageTo?: number;
	inputTokensEst: number;
	/** Extraction: exact slice of source markdown; Generation: target batch count. */
	sourceText?: string;
	batchCount?: number;
}

export interface QuestionJob {
	id: string;
	kind: QuestionJobKind;
	title: string;
	status: QuestionJobStatus;
	topicId?: string;
	links: string[];
	notebookId?: string;
	extract?: QuestionExtractParams;
	generate?: QuestionGenerateParams;
	chunks: QuestionJobChunk[];
	totalCreated: number;
	error?: string;
	createdAt: string;
	updatedAt: string;
	finishedAt?: string;
}

/** Lightweight job summary sent to the browser (omits raw chunk sourceText). */
export interface QuestionJobView {
	id: string;
	kind: QuestionJobKind;
	title: string;
	status: QuestionJobStatus;
	topicId?: string;
	links: string[];
	notebookId?: string;
	chunks: Array<Omit<QuestionJobChunk, "sourceText">>;
	totalCreated: number;
	error?: string;
	createdAt: string;
	updatedAt: string;
	finishedAt?: string;
}

export function toQuestionJobView(job: QuestionJob): QuestionJobView {
	return {
		id: job.id,
		kind: job.kind,
		title: job.title,
		status: job.status,
		...(job.topicId ? { topicId: job.topicId } : {}),
		links: job.links,
		...(job.notebookId ? { notebookId: job.notebookId } : {}),
		chunks: job.chunks.map(({ sourceText: _omit, ...rest }) => rest),
		totalCreated: job.totalCreated,
		...(job.error ? { error: job.error } : {}),
		createdAt: job.createdAt,
		updatedAt: job.updatedAt,
		...(job.finishedAt ? { finishedAt: job.finishedAt } : {}),
	};
}

export interface QuestionPreflightExtract {
	sourceId: string;
	sourceName: string;
	pageFrom?: number;
	pageTo?: number;
	chunkCount: number;
	sourceTokensEst: number;
	fullInputTokensEst: number;
	notices: string[];
}

export interface QuestionPreflightGenerate {
	title: string;
	batchCount: number;
	questionCount: number;
	contextItems: number;
	fullInputTokensEst: number;
}

export interface QuestionSideMessage {
	id: string;
	role: "user" | "assistant";
	text: string;
	attachments?: string[];
	at: string;
	model?: string;
}

export interface QuestionSideThread {
	questionId: string;
	messages: QuestionSideMessage[];
	updatedAt: string;
}

// ─── token estimation & chunking ────────────────────────────────────────────

/** Source-budget estimate (characters / 4, matching Flashcards and core extraction). */
export function estimateSourceTokens(text: string): number {
	return Math.ceil(text.length / 4);
}

/** Full-request input token estimate (UTF-8 bytes / 3 + fixed framing overhead). */
export function estimateFullRequestTokens(text: string, overhead = 600): number {
	const bytes = new TextEncoder().encode(text).byteLength;
	return Math.ceil(bytes / 3) + overhead;
}

const PAGE_MARKER_RE = /^--- Page (\d+) ---$/gm;

export interface ParsedMarkdownPage {
	number: number;
	markdown: string;
}

/** Split `joinPages` output into numbered pages; returns empty array when no markers exist. */
export function parseMarkdownPages(markdown: string): ParsedMarkdownPage[] {
	const matches = [...markdown.matchAll(PAGE_MARKER_RE)];
	if (matches.length === 0) return [];
	const pages: ParsedMarkdownPage[] = [];
	for (let i = 0; i < matches.length; i++) {
		const match = matches[i]!;
		const num = Number(match[1]);
		const start = (match.index ?? 0) + match[0].length;
		const end = i + 1 < matches.length ? (matches[i + 1]!.index ?? markdown.length) : markdown.length;
		const body = markdown.slice(start, end).trim();
		pages.push({ number: num, markdown: body });
	}
	return pages;
}

/** Keep only pages within [pageFrom, pageTo] (inclusive); falls back to full text if unpaged. */
export function sliceMarkdownPages(markdown: string, pageFrom?: number, pageTo?: number): {
	text: string;
	pageFrom?: number;
	pageTo?: number;
	pageCount: number;
} {
	const pages = parseMarkdownPages(markdown);
	if (pages.length === 0) {
		return { text: markdown.trim(), pageCount: 0 };
	}
	const from = pageFrom ?? pages[0]!.number;
	const to = pageTo ?? pages[pages.length - 1]!.number;
	const lo = Math.min(from, to);
	const hi = Math.max(from, to);
	const kept = pages.filter((page) => page.number >= lo && page.number <= hi);
	if (kept.length === 0) {
		return { text: "", pageFrom: lo, pageTo: hi, pageCount: 0 };
	}
	return {
		text: kept.map((page) => `--- Page ${page.number} ---\n\n${page.markdown}`).join("\n\n"),
		pageFrom: kept[0]!.number,
		pageTo: kept[kept.length - 1]!.number,
		pageCount: kept.length,
	};
}

export interface TextChunk {
	index: number;
	label: string;
	text: string;
	pageFrom?: number;
	pageTo?: number;
	sourceTokensEst: number;
}

/** Split an oversized piece cleanly at paragraph, line, space or Unicode code-point boundaries. */
function splitOversized(text: string, maxChars: number): string[] {
	const out: string[] = [];
	let rest = text.trim();
	while (rest.length > maxChars) {
		let cut = rest.lastIndexOf("\n\n", maxChars);
		if (cut < maxChars * 0.4) cut = rest.lastIndexOf("\n", maxChars);
		if (cut < maxChars * 0.4) cut = rest.lastIndexOf(" ", maxChars);
		if (cut < maxChars * 0.2) {
			// Avoid cutting inside a UTF-16 surrogate pair.
			cut = maxChars;
			const code = rest.charCodeAt(cut - 1);
			if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
		}
		const head = rest.slice(0, cut).trim();
		if (head) out.push(head);
		rest = rest.slice(cut).trim();
	}
	if (rest) out.push(rest);
	return out;
}

/**
 * Lossless chunking of extracted Markdown to the configured source-token budget.
 * Prefers page boundaries for paged PDFs, then paragraph/line boundaries.
 */
export function chunkSourceMarkdown(markdown: string, budgetTokens = QUESTION_CHUNK_BUDGET_DEFAULT): TextChunk[] {
	const budget = Math.max(QUESTION_CHUNK_BUDGET_MIN, Math.min(QUESTION_CHUNK_BUDGET_MAX, Math.floor(budgetTokens)));
	const maxChars = budget * 4;
	const trimmed = markdown.trim();
	if (!trimmed) return [];

	const pages = parseMarkdownPages(trimmed);
	if (pages.length > 0) {
		const chunks: TextChunk[] = [];
		let buf: ParsedMarkdownPage[] = [];
		let bufLen = 0;

		const flush = () => {
			if (buf.length === 0) return;
			const first = buf[0]!.number;
			const last = buf[buf.length - 1]!.number;
			const joined = buf.map((p) => `--- Page ${p.number} ---\n\n${p.markdown}`).join("\n\n");
			chunks.push({
				index: chunks.length,
				label: first === last ? `Page ${first}` : `Pages ${first}–${last}`,
				text: joined,
				pageFrom: first,
				pageTo: last,
				sourceTokensEst: estimateSourceTokens(joined),
			});
			buf = [];
			bufLen = 0;
		};

		for (const page of pages) {
			const formatted = `--- Page ${page.number} ---\n\n${page.markdown}`;
			if (formatted.length > maxChars) {
				flush();
				const pieces = splitOversized(page.markdown, Math.max(400, maxChars - 32));
				pieces.forEach((piece, partIdx) => {
					const text = `--- Page ${page.number} ---\n\n${piece}`;
					chunks.push({
						index: chunks.length,
						label: pieces.length > 1 ? `Page ${page.number} (${partIdx + 1}/${pieces.length})` : `Page ${page.number}`,
						text,
						pageFrom: page.number,
						pageTo: page.number,
						sourceTokensEst: estimateSourceTokens(text),
					});
				});
				continue;
			}
			if (buf.length > 0 && bufLen + formatted.length + 2 > maxChars) flush();
			buf.push(page);
			bufLen += formatted.length + (buf.length > 1 ? 2 : 0);
		}
		flush();
		return chunks;
	}

	const paragraphs = trimmed.split(/\n{2,}/);
	const rawChunks: string[] = [];
	let current = "";
	for (const para of paragraphs) {
		if (para.length > maxChars) {
			if (current) { rawChunks.push(current); current = ""; }
			rawChunks.push(...splitOversized(para, maxChars));
			continue;
		}
		if (current && current.length + para.length + 2 > maxChars) {
			rawChunks.push(current);
			current = para;
		} else {
			current = current ? `${current}\n\n${para}` : para;
		}
	}
	if (current) rawChunks.push(current);

	return rawChunks.map((text, index) => ({
		index,
		label: `Part ${index + 1}/${rawChunks.length}`,
		text,
		sourceTokensEst: estimateSourceTokens(text),
	}));
}
