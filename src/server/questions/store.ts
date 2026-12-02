/**
 * The question bank, server storage (fork feature,
 * docs/questions-and-mastery.md):
 *
 *   <data>/questions/store.json     questions, topics, notebooks, runs
 *   <data>/questions/attempts.jsonl append-only answers, one per line (a
 *                                   later line with the same id is a regrade)
 *   <data>/questions/settings.json  the bank's settings
 *
 * Reads are cached by file signature; every write is synchronous and
 * atomic (no interleaving in the process) and announced as
 * `questions-changed`.
 */

import { appendFileSync, closeSync, mkdirSync, openSync, readFileSync, readSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { PATHS } from "../../../config.ts";
import { emit } from "../../core/events.ts";
import {
	parseQuestionAttempt,
	parseQuestionBankSettings,
	parseQuestionRecord,
	QUESTIONS_STORE_VERSION,
	type QuestionAttempt,
	type QuestionBankSettings,
	type QuestionNotebook,
	type QuestionRecord,
	type QuestionRun,
	type QuestionTopic,
} from "../../core/questions/contract.ts";
import {
	QUESTION_SIDE_MESSAGES_MAX,
	type QuestionJob,
	type QuestionSideThread,
	type QuestionSourceSummary,
} from "../../core/questions/jobs.ts";
import { writeFileAtomicSync } from "../../store/atomic-write.ts";

export interface QuestionBankFile {
	version: number;
	questions: QuestionRecord[];
	topics: QuestionTopic[];
	notebooks: QuestionNotebook[];
	runs: QuestionRun[];
}

/** Finished runs kept (unfinished ones are always kept). */
export const QUESTION_RUNS_KEPT = 200;

export function questionsDir(): string {
	return path.join(PATHS.data, "questions");
}

const file = {
	store: () => path.join(questionsDir(), "store.json"),
	attempts: () => path.join(questionsDir(), "attempts.jsonl"),
	settings: () => path.join(questionsDir(), "settings.json"),
	jobs: () => path.join(questionsDir(), "jobs.json"),
	source: (id: string) => path.join(questionsDir(), "sources", `${id}.json`),
	sideChat: (questionId: string) => path.join(questionsDir(), "side-chats", `${questionId}.json`),
};

export interface StoredQuestionSource extends QuestionSourceSummary {
	markdown: string;
}

const QUESTION_JOBS_KEPT = 40;

/** Tell open views to re-read. */
export function announceQuestions(): void {
	emit("questions-changed", {});
}

function signatureOf(target: string): string {
	try {
		const stat = statSync(target);
		return `${stat.mtimeMs}:${stat.size}`;
	} catch {
		return "absent";
	}
}

function isObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function writeJson(target: string, value: unknown): void {
	mkdirSync(path.dirname(target), { recursive: true });
	writeFileAtomicSync(target, `${JSON.stringify(value, null, "\t")}\n`, { allowInPlaceFallback: true });
}

const BANK_CACHE = Symbol.for("lh.questions.bank");
const ATTEMPTS_CACHE = Symbol.for("lh.questions.attempts");
const globalState = globalThis as typeof globalThis & {
	[BANK_CACHE]?: { file: string; signature: string; bank: QuestionBankFile };
	[ATTEMPTS_CACHE]?: { file: string; signature: string; byId: Map<string, QuestionAttempt> };
};

// ─── the store file ─────────────────────────────────────────────────────────

function parseTopic(raw: unknown): QuestionTopic | null {
	if (!isObject(raw) || typeof raw.id !== "string" || typeof raw.name !== "string" || !raw.name.trim()) return null;
	return {
		id: raw.id,
		name: raw.name,
		parentId: typeof raw.parentId === "string" && raw.parentId ? raw.parentId : null,
		createdAt: typeof raw.createdAt === "string" ? raw.createdAt : new Date(0).toISOString(),
		updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date(0).toISOString(),
	};
}

function parseNotebook(raw: unknown): QuestionNotebook | null {
	if (!isObject(raw) || typeof raw.id !== "string" || typeof raw.name !== "string" || !raw.name.trim()) return null;
	return {
		id: raw.id,
		name: raw.name,
		questionIds: Array.isArray(raw.questionIds) ? [...new Set(raw.questionIds.filter((id): id is string => typeof id === "string"))] : [],
		createdAt: typeof raw.createdAt === "string" ? raw.createdAt : new Date(0).toISOString(),
		updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date(0).toISOString(),
	};
}

function parseRun(raw: unknown): QuestionRun | null {
	if (!isObject(raw) || typeof raw.id !== "string" || !Array.isArray(raw.questionIds) || typeof raw.createdAt !== "string") return null;
	// The run's fields are all written by this module; trust the rest.
	return raw as unknown as QuestionRun;
}

function emptyBank(): QuestionBankFile {
	return { version: QUESTIONS_STORE_VERSION, questions: [], topics: [], notebooks: [], runs: [] };
}

/** The bank as stored (a cached copy: never mutate it, use `mutateBank`). */
export function readBank(): QuestionBankFile {
	const target = file.store();
	const signature = signatureOf(target);
	const cached = globalState[BANK_CACHE];
	if (cached && cached.file === target && cached.signature === signature) return cached.bank;
	const bank = emptyBank();
	if (signature !== "absent") {
		let raw: unknown;
		try {
			raw = JSON.parse(readFileSync(target, "utf8"));
		} catch (err) {
			console.error("[questions] could not read the bank:", err);
			raw = undefined;
		}
		if (isObject(raw)) {
			if (Array.isArray(raw.questions)) for (const item of raw.questions) {
				const question = parseQuestionRecord(item);
				if (question) bank.questions.push(question);
				else console.error("[questions] skipped an unreadable question:", isObject(item) ? item.id : item);
			}
			if (Array.isArray(raw.topics)) for (const item of raw.topics) {
				const topic = parseTopic(item);
				if (topic) bank.topics.push(topic);
			}
			if (Array.isArray(raw.notebooks)) for (const item of raw.notebooks) {
				const notebook = parseNotebook(item);
				if (notebook) bank.notebooks.push(notebook);
			}
			if (Array.isArray(raw.runs)) for (const item of raw.runs) {
				const run = parseRun(item);
				if (run) bank.runs.push(run);
			}
		}
	}
	globalState[BANK_CACHE] = { file: target, signature, bank };
	return bank;
}

function pruneRuns(runs: QuestionRun[]): QuestionRun[] {
	const finished = runs.filter((run) => run.finishedAt).sort((a, b) => (b.finishedAt ?? "").localeCompare(a.finishedAt ?? ""));
	const keep = new Set(finished.slice(0, QUESTION_RUNS_KEPT).map((run) => run.id));
	return runs.filter((run) => !run.finishedAt || keep.has(run.id));
}

/**
 * Read, change and write the bank in one synchronous step. `change` gets a
 * deep copy; returning normally saves it and announces the change.
 */
export function mutateBank<T>(change: (bank: QuestionBankFile) => T, options: { announce?: boolean } = {}): T {
	const bank = structuredClone(readBank());
	const result = change(bank);
	bank.runs = pruneRuns(bank.runs);
	const target = file.store();
	writeJson(target, bank);
	globalState[BANK_CACHE] = { file: target, signature: signatureOf(target), bank };
	if (options.announce !== false) announceQuestions();
	return result;
}

// ─── attempts ───────────────────────────────────────────────────────────────

function attemptsCache(): { byId: Map<string, QuestionAttempt>; signature: string } {
	const target = file.attempts();
	const signature = signatureOf(target);
	const cached = globalState[ATTEMPTS_CACHE];
	if (cached && cached.file === target && cached.signature === signature) return cached;
	const byId = new Map<string, QuestionAttempt>();
	if (signature !== "absent") {
		let text = "";
		try {
			text = readFileSync(target, "utf8");
		} catch {
			text = "";
		}
		for (const line of text.split("\n")) {
			if (!line.trim()) continue;
			let raw: unknown;
			try {
				raw = JSON.parse(line);
			} catch {
				continue; // a torn line: skipped
			}
			const attempt = parseQuestionAttempt(raw);
			if (attempt) byId.set(attempt.id, attempt);
		}
	}
	const fresh = { file: target, signature, byId };
	globalState[ATTEMPTS_CACHE] = fresh;
	return fresh;
}

/** Every attempt (a regrade replaces the original), in file order. */
export function readAttempts(): QuestionAttempt[] {
	return [...attemptsCache().byId.values()];
}

function endsMidLine(target: string): boolean {
	let fd: number | null = null;
	try {
		const size = statSync(target).size;
		if (size === 0) return false;
		fd = openSync(target, "r");
		const last = Buffer.alloc(1);
		readSync(fd, last, 0, 1, size - 1);
		return last[0] !== 0x0a;
	} catch {
		return false;
	} finally {
		if (fd !== null) closeSync(fd);
	}
}

/** Append attempts (a known id is a regrade). */
export function appendAttempts(attempts: readonly QuestionAttempt[]): void {
	if (attempts.length === 0) return;
	const target = file.attempts();
	const cache = attemptsCache();
	mkdirSync(path.dirname(target), { recursive: true });
	const lead = endsMidLine(target) ? "\n" : "";
	appendFileSync(target, lead + attempts.map((attempt) => `${JSON.stringify(attempt)}\n`).join(""), "utf8");
	for (const attempt of attempts) cache.byId.set(attempt.id, attempt);
	const signature = signatureOf(target);
	globalState[ATTEMPTS_CACHE] = { file: target, signature, byId: cache.byId };
}

// ─── settings ───────────────────────────────────────────────────────────────

export function readQuestionBankSettings(): QuestionBankSettings {
	try {
		return parseQuestionBankSettings(JSON.parse(readFileSync(file.settings(), "utf8")));
	} catch {
		return parseQuestionBankSettings(undefined);
	}
}

export function saveQuestionBankSettings(next: unknown): QuestionBankSettings {
	const settings = parseQuestionBankSettings(next);
	writeJson(file.settings(), settings);
	announceQuestions();
	return settings;
}

// ─── uploaded sources (converted markdown kept out of store.json) ───────────

export function saveQuestionSource(source: StoredQuestionSource): void {
	writeJson(file.source(source.id), source);
}

export function readQuestionSource(id: string): StoredQuestionSource | null {
	if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return null;
	try {
		const raw = JSON.parse(readFileSync(file.source(id), "utf8")) as StoredQuestionSource;
		if (!raw || typeof raw.id !== "string" || typeof raw.markdown !== "string") return null;
		return raw;
	} catch {
		return null;
	}
}

export function deleteQuestionSource(id: string): void {
	if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return;
	rmSync(file.source(id), { force: true });
}

// ─── jobs (extraction & generation batches) ─────────────────────────────────

export function readQuestionJobs(): QuestionJob[] {
	try {
		const raw = JSON.parse(readFileSync(file.jobs(), "utf8")) as unknown;
		return Array.isArray(raw) ? (raw as QuestionJob[]) : [];
	} catch {
		return [];
	}
}

function pruneJobs(jobs: QuestionJob[]): QuestionJob[] {
	const finished = jobs
		.filter((job) => job.status !== "running")
		.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
	const keep = new Set(finished.slice(0, QUESTION_JOBS_KEPT).map((job) => job.id));
	return jobs.filter((job) => job.status === "running" || keep.has(job.id));
}

export function mutateQuestionJobs<T>(change: (jobs: QuestionJob[]) => T, options: { announce?: boolean } = {}): T {
	const jobs = structuredClone(readQuestionJobs());
	const result = change(jobs);
	writeJson(file.jobs(), pruneJobs(jobs));
	if (options.announce !== false) announceQuestions();
	return result;
}

// ─── question side-chat threads ─────────────────────────────────────────────

export function readQuestionSideThread(questionId: string): QuestionSideThread {
	if (!/^[A-Za-z0-9_-]{1,64}$/.test(questionId)) {
		return { questionId, messages: [], updatedAt: new Date(0).toISOString() };
	}
	try {
		const raw = JSON.parse(readFileSync(file.sideChat(questionId), "utf8")) as QuestionSideThread;
		if (raw && Array.isArray(raw.messages)) return raw;
	} catch {
		// no thread yet
	}
	return { questionId, messages: [], updatedAt: new Date(0).toISOString() };
}

export function writeQuestionSideThread(thread: QuestionSideThread): void {
	if (!/^[A-Za-z0-9_-]{1,64}$/.test(thread.questionId)) return;
	const trimmed: QuestionSideThread = {
		...thread,
		messages: thread.messages.slice(-QUESTION_SIDE_MESSAGES_MAX),
	};
	writeJson(file.sideChat(thread.questionId), trimmed);
	announceQuestions();
}

export function clearQuestionSideThread(questionId: string): void {
	if (!/^[A-Za-z0-9_-]{1,64}$/.test(questionId)) return;
	rmSync(file.sideChat(questionId), { force: true });
	announceQuestions();
}

export function setQuestionAnkiCard(questionId: string, cardId: string): void {
	mutateBank((bank) => {
		const target = bank.questions.find((q) => q.id === questionId);
		if (target) target.ankiCardId = cardId;
	});
}

/** Remove everything (tests). */
export function clearQuestionsForTests(): void {
	rmSync(questionsDir(), { recursive: true, force: true });
	delete globalState[BANK_CACHE];
	delete globalState[ATTEMPTS_CACHE];
}

/** Forget the in-memory caches, as a fresh process would (tests). */
export function clearQuestionsCacheForTests(): void {
	delete globalState[BANK_CACHE];
	delete globalState[ATTEMPTS_CACHE];
}
