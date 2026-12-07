/**
 * The question bank's operations (fork feature, docs/questions-and-mastery.md):
 * questions, topics and notebooks; finding questions; runs and answers.
 *
 * Every answer becomes ledger evidence at once (while mastery recording is
 * on) for the question's topic and links, so the mastery stages, the smart
 * notebooks and the challenges move with each answer. Nothing here calls a
 * model.
 */

import type { MasteryDeadline, MasteryEvent, MasteryEventDraft, MasteryEntity, MasteryStage } from "../../core/mastery/contract.ts";
import { parseEntityKey, parseMasteryAutopsy } from "../../core/mastery/contract.ts";
import { MISS_CLASSES } from "../../core/evidence.ts";
import { detectBankRoteRisk, type AntiRoteMilestone } from "../../core/anti-rote/detector.ts";
import { graphMasteryEntity, type MasteryEntityDraft } from "../../core/mastery/backfill.ts";
import type { MasteryLedgerView } from "../../core/mastery/views.ts";
import { defaultDayKeyOf } from "../../core/mastery/freshness.ts";
import {
	isQuestionId,
	newQuestionBankId,
	questionEntityKeys,
	parseNotebookName,
	parseQuestionAnswerInput,
	parseQuestionDraft,
	parseSelfGrade,
	parseTopicName,
	QUESTION_RUN_MAX,
	QUESTION_RUN_MODES,
	topicMasteryKey,
	type BankQuestionDraft,
	type QuestionAiFeedback,
	type QuestionAttempt,
	type QuestionErrorHuntResult,
	type QuestionBankSettings,
	type QuestionNotebook,
	type QuestionRecord,
	type QuestionRun,
	type QuestionRunMode,
	type QuestionTopic,
} from "../../core/questions/contract.ts";
import {
	filterQuestions,
	parseQuestionFilter,
	QUESTION_SORTS,
	questionCounts,
	questionStatsOf,
	smartNotebookCounts,
	sortQuestions,
	tagsInUse,
	topicPath,
	topicWithDescendants,
	normalizeSearch,
	type QuestionCounts,
	type QuestionFilterContext,
	type QuestionSort,
	type QuestionStats,
	type SmartNotebookId,
} from "../../core/questions/filter.ts";
import { buildMasteryChallenge, buildRootCauseBattery, interleaveByTopic, primaryKeyOf, questionMixedContext, runMixedContext, sampleExam, CHALLENGE_DEFAULT_SIZE } from "../../core/questions/challenge.ts";
import { elapsedMsOfAttempt, gradeAnswer, masteryDraftOfAttempt } from "../../core/questions/grading.ts";
import { buildRunReport, runAttempts, type QuestionRunReport } from "../../core/questions/report.ts";
import { buildTriageSprint, isTriageQuestion, TRIAGE_SPRINT_DEFAULT_SIZE, TRIAGE_SUBTYPES, type TriageSubtype } from "../../core/questions/triage.ts";
import {
	amendMasteryEventsElapsedMs,
	DEFAULT_MASTERY_SOURCES,
	masterySnapshot,
	readMasteryEvents,
	readMasterySettings,
	recordMasteryEvents,
	syncMastery,
	upsertMasteryEntities,
} from "../mastery/store.ts";
import { announceQuestions, appendAttempts, mutateBank, mutateRuns, readAttempts, readBank, readQuestionBankSettings, readQuestionStats } from "./store.ts";
import { deadlineScopeResolver } from "../mastery/deadlines.ts";
import { deduplicateCapturedQuestionsForChat } from "./capture.ts";

export class QuestionBankError extends Error {
	constructor(message: string, readonly status: number) {
		super(message);
	}
}

/** The ledger and the graph, as the bank reaches them (swappable in tests). */
export interface QuestionBankDeps {
	now(): number;
	masteryEnabled(): boolean;
	recordMastery(drafts: MasteryEventDraft[]): MasteryEvent[];
	/** Fold what changed in the sessions, then replay. */
	masteryView(options?: { sync?: boolean }): MasteryLedgerView;
	upsertEntities(drafts: MasteryEntityDraft[], retire?: string[]): void;
	dayKeyOf(): (ms: number) => string;
	graphNodes(): Array<{ id: string; name: string; statement?: string }>;
	/** Exam deadlines (deadline.ts), for the challenge's order; none without it. */
	deadlines?(): readonly MasteryDeadline[];
}

export const DEFAULT_QUESTION_BANK_DEPS: QuestionBankDeps = {
	now: () => Date.now(),
	masteryEnabled: () => readMasterySettings().enabled,
	recordMastery: (drafts) => recordMasteryEvents(drafts),
	masteryView: (options) => {
		if (options?.sync) {
			try {
				syncMastery();
			} catch (err) {
				console.error("[questions] the mastery sync failed; using the ledger as it is:", err);
			}
			backfillAttemptElapsedMsOnce();
		}
		return masterySnapshot();
	},
	upsertEntities: (drafts, retire) => {
		upsertMasteryEntities(drafts, retire && retire.length > 0 ? { retire, missing: "topic-deleted" } : {});
	},
	dayKeyOf: () => defaultDayKeyOf(DEFAULT_MASTERY_SOURCES.dayStartHour()),
	graphNodes: () => DEFAULT_MASTERY_SOURCES.readGraph().nodes,
	deadlines: () => readMasterySettings().deadlines ?? [],
};

function nowIso(deps: QuestionBankDeps): string {
	return new Date(deps.now()).toISOString();
}

// ─── answer times in the ledger ─────────────────────────────────────────────

/**
 * Give the ledger the answer times of bank answers recorded before the
 * fluency axis existed: every attempt that was timed and whose event has no
 * `elapsedMs` gets it, under the same event (nothing is duplicated). Safe to
 * run again; does nothing while mastery recording is off. Returns how many
 * events were amended.
 */
export function backfillAttemptElapsedMs(
	options: {
		enabled?: () => boolean;
		events?: () => readonly MasteryEvent[];
		attempts?: () => readonly QuestionAttempt[];
		amend?: (amendments: Array<{ dedupeKey: string; elapsedMs: number }>) => number;
	} = {},
): number {
	if (!(options.enabled ?? (() => readMasterySettings().enabled))()) return 0;
	const missing = new Set(
		(options.events ?? readMasteryEvents)()
			.filter((event) => event.source === "questions" && event.elapsedMs === undefined)
			.map((event) => event.dedupeKey),
	);
	if (missing.size === 0) return 0;
	const amendments: Array<{ dedupeKey: string; elapsedMs: number }> = [];
	for (const attempt of (options.attempts ?? readAttempts)()) {
		const dedupeKey = `questions:${attempt.id}`;
		const elapsedMs = elapsedMsOfAttempt(attempt);
		if (elapsedMs === undefined || !missing.has(dedupeKey)) continue;
		missing.delete(dedupeKey);
		amendments.push({ dedupeKey, elapsedMs });
	}
	if (amendments.length === 0) return 0;
	return (options.amend ?? ((list) => amendMasteryEventsElapsedMs(list)))(amendments);
}

const ELAPSED_BACKFILL_DONE = Symbol.for("lh.questions.elapsedBackfill");

/** `backfillAttemptElapsedMs` once per process (the first synced read). */
export function backfillAttemptElapsedMsOnce(): void {
	const globalState = globalThis as typeof globalThis & { [ELAPSED_BACKFILL_DONE]?: boolean };
	if (globalState[ELAPSED_BACKFILL_DONE]) return;
	globalState[ELAPSED_BACKFILL_DONE] = true;
	try {
		backfillAttemptElapsedMs();
	} catch (err) {
		console.error("[questions] could not add answer times to the mastery ledger:", err);
	}
}

// ─── topics ─────────────────────────────────────────────────────────────────

function topicEntityDrafts(topics: readonly QuestionTopic[]): MasteryEntityDraft[] {
	return topics.map((topic) => {
		const path = topicPath(topics, topic.id);
		return {
			key: topicMasteryKey(topic.id),
			kind: "topic" as const,
			title: topic.name,
			...(path.length > 1 ? { detail: path.join(" › ") } : {}),
			topicId: topic.id,
		};
	});
}

/** Keep the ledger's titles for the bank's topics current. */
export function syncTopicEntities(deps: QuestionBankDeps, retire: string[] = []): void {
	try {
		deps.upsertEntities(topicEntityDrafts(readBank().topics), retire.map(topicMasteryKey));
	} catch (err) {
		console.error("[questions] could not update the topics in the mastery ledger:", err);
	}
}

function assertTopic(bank: { topics: readonly QuestionTopic[] }, id: string | undefined): void {
	if (id && !bank.topics.some((topic) => topic.id === id)) throw new QuestionBankError("No such topic.", 400);
}

export function createTopic(raw: unknown, deps: QuestionBankDeps): QuestionTopic {
	const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
	const name = parseTopicName(r.name);
	if (!name.ok) throw new QuestionBankError(name.error, 400);
	const parentId = typeof r.parentId === "string" && r.parentId ? r.parentId : null;
	const at = nowIso(deps);
	const topic = mutateBank((bank) => {
		assertTopic(bank, parentId ?? undefined);
		const siblings = bank.topics.filter((other) => other.parentId === parentId);
		const existing = siblings.find((other) => normalizeSearch(other.name) === normalizeSearch(name.value));
		if (existing) return existing;
		const created: QuestionTopic = { id: newQuestionBankId("t"), name: name.value, parentId, createdAt: at, updatedAt: at };
		bank.topics.push(created);
		return created;
	});
	syncTopicEntities(deps);
	return topic;
}

export function updateTopic(id: string, raw: unknown, deps: QuestionBankDeps): QuestionTopic {
	const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
	const topic = mutateBank((bank) => {
		const topic = bank.topics.find((candidate) => candidate.id === id);
		if (!topic) throw new QuestionBankError("No such topic.", 404);
		if (r.name !== undefined) {
			const name = parseTopicName(r.name);
			if (!name.ok) throw new QuestionBankError(name.error, 400);
			topic.name = name.value;
		}
		if (r.parentId !== undefined) {
			const parentId = typeof r.parentId === "string" && r.parentId ? r.parentId : null;
			assertTopic(bank, parentId ?? undefined);
			if (parentId && topicWithDescendants(bank.topics, [id]).has(parentId)) throw new QuestionBankError("A topic cannot move under itself.", 400);
			topic.parentId = parentId;
		}
		topic.updatedAt = nowIso(deps);
		return topic;
	});
	syncTopicEntities(deps);
	return topic;
}

/** Delete a topic: its subtopics and questions move up to its parent. */
export function deleteTopic(id: string, deps: QuestionBankDeps): void {
	mutateBank((bank) => {
		const topic = bank.topics.find((candidate) => candidate.id === id);
		if (!topic) throw new QuestionBankError("No such topic.", 404);
		const at = nowIso(deps);
		for (const child of bank.topics) if (child.parentId === id) {
			child.parentId = topic.parentId;
			child.updatedAt = at;
		}
		for (const question of bank.questions) if (question.topicId === id) {
			if (topic.parentId) question.topicId = topic.parentId;
			else delete question.topicId;
			question.updatedAt = at;
		}
		bank.topics = bank.topics.filter((candidate) => candidate.id !== id);
	});
	syncTopicEntities(deps, [id]);
}

// ─── questions ──────────────────────────────────────────────────────────────

export function createQuestion(raw: unknown, deps: QuestionBankDeps): QuestionRecord {
	const draft = parseQuestionDraft(raw);
	if (!draft.ok) throw new QuestionBankError(draft.error, 400);
	const at = nowIso(deps);
	return mutateBank((bank) => {
		assertTopic(bank, draft.value.topicId);
		const question: QuestionRecord = { ...draft.value, id: newQuestionBankId("q"), createdAt: at, updatedAt: at };
		bank.questions.push(question);
		return question;
	});
}

/** Atomically insert a batch of already-validated drafts (optionally attaching to a notebook). */
export function createQuestionsBatch(
	drafts: readonly BankQuestionDraft[],
	deps: QuestionBankDeps,
	opts: { notebookId?: string } = {},
): QuestionRecord[] {
	if (drafts.length === 0) return [];
	const at = nowIso(deps);
	return mutateBank((bank) => {
		const created: QuestionRecord[] = [];
		for (const draft of drafts) {
			assertTopic(bank, draft.topicId);
			const question: QuestionRecord = { ...draft, id: newQuestionBankId("q"), createdAt: at, updatedAt: at };
			bank.questions.push(question);
			created.push(question);
		}
		if (opts.notebookId) {
			const notebook = bank.notebooks.find((n) => n.id === opts.notebookId);
			if (notebook) {
				const known = new Set(notebook.questionIds);
				for (const q of created) {
					if (!known.has(q.id)) {
						notebook.questionIds.push(q.id);
						known.add(q.id);
					}
				}
				notebook.updatedAt = at;
			}
		}
		return created;
	});
}

/** Change a question: the patch's fields replace the stored ones (null
 *  clears an optional field). */
export function updateQuestion(id: string, raw: unknown, deps: QuestionBankDeps): QuestionRecord {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new QuestionBankError("Expected a question object.", 400);
	return mutateBank((bank) => {
		const index = bank.questions.findIndex((question) => question.id === id);
		if (index < 0) throw new QuestionBankError("No such question.", 404);
		const existing = bank.questions[index]!;
		const draft = parseQuestionDraft({ ...existing, ...(raw as Record<string, unknown>) });
		if (!draft.ok) throw new QuestionBankError(draft.error, 400);
		assertTopic(bank, draft.value.topicId);
		const next: QuestionRecord = {
			...draft.value,
			id,
			createdAt: existing.createdAt,
			updatedAt: nowIso(deps),
			...(existing.ankiCardId ? { ankiCardId: existing.ankiCardId } : {}),
		};
		bank.questions[index] = next;
		return next;
	});
}

export function deleteQuestion(id: string): void {
	mutateBank((bank) => {
		if (!bank.questions.some((question) => question.id === id)) throw new QuestionBankError("No such question.", 404);
		bank.questions = bank.questions.filter((question) => question.id !== id);
		for (const notebook of bank.notebooks) notebook.questionIds = notebook.questionIds.filter((questionId) => questionId !== id);
	});
}

// ─── notebooks ──────────────────────────────────────────────────────────────

function questionIdList(raw: unknown, known: ReadonlySet<string>): string[] {
	if (!Array.isArray(raw)) return [];
	return [...new Set(raw.filter((id): id is string => isQuestionId(id) && known.has(id)))];
}

/** A notebook from a list of questions, or from what a filter matches now
 *  ({ filter, sort }: a snapshot, not a live search). */
export function createNotebook(raw: unknown, deps: QuestionBankDeps): QuestionNotebook {
	const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
	const name = parseNotebookName(r.name);
	if (!name.ok) throw new QuestionBankError(name.error, 400);
	const at = nowIso(deps);
	let matched: string[] | null = null;
	if (r.questionIds === undefined && r.filter !== undefined) {
		const filter = parseQuestionFilter(r.filter);
		const sort = (QUESTION_SORTS as readonly string[]).includes(r.sort as string) ? (r.sort as QuestionSort) : "newest";
		const stats = readQuestionStats();
		const context = filterContext(deps, stats, filter.smart === "ready" || filter.smart === "aging");
		matched = sortQuestions(filterQuestions(readBank().questions, filter, context), sort, stats).map((question) => question.id);
	}
	return mutateBank((bank) => {
		const known = new Set(bank.questions.map((question) => question.id));
		const notebook: QuestionNotebook = { id: newQuestionBankId("nb"), name: name.value, questionIds: questionIdList(matched ?? r.questionIds, known), createdAt: at, updatedAt: at };
		bank.notebooks.push(notebook);
		return notebook;
	});
}

/** Rename, add or remove questions, or replace the list. */
export function updateNotebook(id: string, raw: unknown, deps: QuestionBankDeps): QuestionNotebook {
	const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
	return mutateBank((bank) => {
		const notebook = bank.notebooks.find((candidate) => candidate.id === id);
		if (!notebook) throw new QuestionBankError("No such notebook.", 404);
		const known = new Set(bank.questions.map((question) => question.id));
		if (r.name !== undefined) {
			const name = parseNotebookName(r.name);
			if (!name.ok) throw new QuestionBankError(name.error, 400);
			notebook.name = name.value;
		}
		if (r.questionIds !== undefined) notebook.questionIds = questionIdList(r.questionIds, known);
		for (const added of questionIdList(r.add, known)) if (!notebook.questionIds.includes(added)) notebook.questionIds.push(added);
		const removed = new Set(questionIdList(r.remove, known));
		notebook.questionIds = notebook.questionIds.filter((questionId) => !removed.has(questionId));
		notebook.updatedAt = nowIso(deps);
		return notebook;
	});
}

export function deleteNotebook(id: string): void {
	mutateBank((bank) => {
		if (!bank.notebooks.some((notebook) => notebook.id === id)) throw new QuestionBankError("No such notebook.", 404);
		bank.notebooks = bank.notebooks.filter((notebook) => notebook.id !== id);
	});
}

// ─── reading ────────────────────────────────────────────────────────────────

function filterContext(deps: QuestionBankDeps, stats: ReadonlyMap<string, QuestionStats>, withMastery: boolean): QuestionFilterContext {
	const bank = readBank();
	const context: QuestionFilterContext = { stats, topics: bank.topics, notebooks: bank.notebooks };
	if (withMastery) {
		try {
			const view = deps.masteryView({ sync: true });
			context.mastery = { states: view.states, nowMs: deps.now(), dayKeyOf: deps.dayKeyOf(), calibration: view.calibration ?? null, dag: view.dag };
		} catch (err) {
			console.error("[questions] could not read the mastery ledger:", err);
		}
	}
	return context;
}

/** Display titles for mastery keys: the ledger's snapshot, else the topic. */
export function titleResolver(deps: QuestionBankDeps, view?: MasteryLedgerView): (key: string) => string {
	const topics = new Map(readBank().topics.map((topic) => [topicMasteryKey(topic.id), topic.name]));
	let entities: Readonly<Record<string, MasteryEntity>> = {};
	try {
		entities = (view ?? deps.masteryView()).entities;
	} catch {
		entities = {};
	}
	let graph: Map<string, string> | null = null;
	return (key) => {
		const own = topics.get(key) ?? entities[key]?.title;
		if (own) return own;
		const parsed = parseEntityKey(key);
		if (parsed?.kind === "plan") return parsed.nodeId;
		if (parsed?.kind === "graph") {
			graph ??= new Map(safe(() => deps.graphNodes(), []).map((node) => [node.id, node.name]));
			return graph.get(parsed.propositionId) || parsed.propositionId;
		}
		if (parsed?.kind === "topic") return parsed.topicId;
		return key.startsWith("question:") ? "No topic" : key;
	};
}

export interface QuestionListItem {
	question: QuestionRecord;
	stats: QuestionStats;
	topicPath: string[];
	linkTitles: Record<string, string>;
	/** Fork, Wave 3 (Pillar 3.4c): flagged when mature (S >= 14d/45d) with repeated correct answers and no fresh variant. */
	roteRisk?: { milestone: AntiRoteMilestone; stabilityDays: number; correctCount: number };
}

export interface QuestionQueryResult {
	items: QuestionListItem[];
	total: number;
	counts: QuestionCounts;
	offset: number;
}

export function queryQuestions(raw: unknown, deps: QuestionBankDeps): QuestionQueryResult {
	const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
	const filter = parseQuestionFilter(r.filter);
	const sort = (QUESTION_SORTS as readonly string[]).includes(r.sort as string) ? (r.sort as QuestionSort) : "newest";
	const offset = typeof r.offset === "number" && Number.isInteger(r.offset) && r.offset >= 0 ? r.offset : 0;
	const limit = typeof r.limit === "number" && Number.isInteger(r.limit) && r.limit >= 1 && r.limit <= 200 ? r.limit : 50;
	const bank = readBank();
	const stats = readQuestionStats();
	const context = filterContext(deps, stats, filter.smart === "ready" || filter.smart === "aging");
	const matched = sortQuestions(filterQuestions(bank.questions, filter, context), sort, stats);
	const titleOf = titleResolver(deps);
	const roteByQuestion = new Map<string, { milestone: AntiRoteMilestone; stabilityDays: number; correctCount: number }>();
	try {
		const view = deps.masteryView();
		const stability = new Map<string, number>();
		for (const [key, state] of view.states) {
			if (state.stabilityDays !== null && state.stabilityDays >= 14) {
				stability.set(key, state.stabilityDays);
			}
		}
		if (stability.size > 0) {
			for (const c of detectBankRoteRisk(bank.questions, readAttempts(), stability)) {
				roteByQuestion.set(c.questionId, {
					milestone: c.milestone,
					stabilityDays: c.stabilityDays,
					correctCount: c.correctCount,
				});
			}
		}
	} catch {
		/* rote risk hint is optional */
	}
	return {
		items: matched.slice(offset, offset + limit).map((question) => listItem(question, stats, bank.topics, titleOf, roteByQuestion.get(question.id))),
		total: matched.length,
		counts: questionCounts(matched, stats),
		offset,
	};
}

function listItem(
	question: QuestionRecord,
	stats: ReadonlyMap<string, QuestionStats>,
	topics: readonly QuestionTopic[],
	titleOf: (key: string) => string,
	roteRisk?: { milestone: AntiRoteMilestone; stabilityDays: number; correctCount: number },
): QuestionListItem {
	return {
		question,
		stats: stats.get(question.id) ?? { attempts: 0, correct: 0, partial: 0, incorrect: 0, lucky: false, overconfident: false },
		topicPath: question.topicId ? topicPath(topics, question.topicId) : [],
		linkTitles: Object.fromEntries(question.links.map((key) => [key, titleOf(key)])),
		...(roteRisk ? { roteRisk } : {}),
	};
}

export interface QuestionBankOverview {
	settings: QuestionBankSettings;
	masteryEnabled: boolean;
	totals: { questions: number; archived: number; attempts: number };
	topics: Array<QuestionTopic & { count: number }>;
	notebooks: Array<{ id: string; name: string; count: number; updatedAt: string }>;
	smart: Record<SmartNotebookId, number>;
	tags: Array<{ tag: string; count: number }>;
	runs: Array<{ id: string; mode: QuestionRunMode; title: string; total: number; answered: number; createdAt: string; finishedAt?: string }>;
}

export function bankOverview(deps: QuestionBankDeps): QuestionBankOverview {
	safe(() => deduplicateCapturedQuestionsForChat(undefined, deps), { removed: 0, restoredCallIds: 0 });
	const bank = readBank();
	const attempts = readAttempts();
	const stats = readQuestionStats();
	const live = bank.questions.filter((question) => !question.archived);
	const direct = new Map<string, number>();
	for (const question of live) if (question.topicId) direct.set(question.topicId, (direct.get(question.topicId) ?? 0) + 1);
	const answeredByRun = new Map<string, Set<string>>();
	for (const attempt of attempts) {
		const set = answeredByRun.get(attempt.runId) ?? new Set<string>();
		set.add(attempt.questionId);
		answeredByRun.set(attempt.runId, set);
	}
	return {
		settings: readQuestionBankSettings(),
		masteryEnabled: safe(() => deps.masteryEnabled(), false),
		totals: { questions: live.length, archived: bank.questions.length - live.length, attempts: attempts.length },
		topics: bank.topics.map((topic) => ({
			...topic,
			count: [...topicWithDescendants(bank.topics, [topic.id])].reduce((sum, id) => sum + (direct.get(id) ?? 0), 0),
		})),
		notebooks: bank.notebooks.map((notebook) => ({ id: notebook.id, name: notebook.name, count: notebook.questionIds.length, updatedAt: notebook.updatedAt })),
		smart: smartNotebookCounts(bank.questions, filterContext(deps, stats, true)),
		tags: tagsInUse(bank.questions),
		runs: [...bank.runs]
			.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
			.slice(0, 10)
			.map((run) => ({
				id: run.id,
				mode: run.mode,
				title: run.title,
				total: run.questionIds.length,
				answered: answeredByRun.get(run.id)?.size ?? 0,
				createdAt: run.createdAt,
				...(run.finishedAt ? { finishedAt: run.finishedAt } : {}),
			})),
	};
}

function safe<T>(fn: () => T, fallback: T): T {
	try {
		return fn();
	} catch {
		return fallback;
	}
}

export interface QuestionDetail extends QuestionListItem {
	/** Newest first. */
	attempts: QuestionAttempt[];
	notebooks: Array<{ id: string; name: string }>;
}

export function questionDetail(id: string, deps: QuestionBankDeps): QuestionDetail {
	const bank = readBank();
	const question = bank.questions.find((candidate) => candidate.id === id);
	if (!question) throw new QuestionBankError("No such question.", 404);
	const attempts = readAttempts().filter((attempt) => attempt.questionId === id);
	const stats = questionStatsOf(attempts);
	return {
		...listItem(question, stats, bank.topics, titleResolver(deps)),
		attempts: attempts.sort((a, b) => b.at.localeCompare(a.at)),
		notebooks: bank.notebooks.filter((notebook) => notebook.questionIds.includes(id)).map((notebook) => ({ id: notebook.id, name: notebook.name })),
	};
}

export interface MasteryLinkOption {
	key: string;
	/** "topic": a bank topic, only when asked for (the autopsy's "Confused with…"). */
	kind: "plan" | "graph" | "topic";
	title: string;
	/** The course or session (plan nodes), or the statement (propositions). */
	context?: string;
}

/** Plan nodes and propositions to link a question to. */
export function searchLinkTargets(query: string, deps: QuestionBankDeps, limit = 30, options: { topics?: boolean } = {}): MasteryLinkOption[] {
	const words = normalizeSearch(query).split(" ").filter(Boolean);
	const matches = (text: string) => {
		const haystack = normalizeSearch(text);
		return words.every((word) => haystack.includes(word));
	};
	const out: MasteryLinkOption[] = [];
	const seen = new Set<string>();
	if (options.topics) {
		const topics = readBank().topics;
		for (const topic of topics) {
			const path = topicPath(topics, topic.id);
			if (!matches(path.join(" "))) continue;
			out.push({ key: topicMasteryKey(topic.id), kind: "topic", title: topic.name, ...(path.length > 1 ? { context: path.slice(0, -1).join(" › ") } : {}) });
		}
	}
	for (const entity of Object.values(safe(() => deps.masteryView().entities, {} as Record<string, MasteryEntity>))) {
		if (entity.kind !== "plan" || entity.missing) continue;
		const context = [entity.courseTitle ?? entity.chatTitle, entity.planTitle].filter(Boolean).join(" › ");
		if (!matches(`${entity.title} ${context}`)) continue;
		seen.add(entity.key);
		out.push({ key: entity.key, kind: "plan", title: entity.title, ...(context ? { context } : {}) });
	}
	for (const node of safe(() => deps.graphNodes(), [])) {
		const key = `graph:${node.id}`;
		if (seen.has(key) || !parseEntityKey(key) || !matches(`${node.name} ${node.statement ?? ""}`)) continue;
		out.push({ key, kind: "graph", title: node.name, ...(node.statement ? { context: node.statement.slice(0, 160) } : {}) });
	}
	return out.slice(0, limit);
}

// ─── runs ───────────────────────────────────────────────────────────────────

export interface QuestionRunView {
	run: QuestionRun;
	questions: QuestionRecord[];
	/** The run's attempts, by question id. */
	attempts: Record<string, QuestionAttempt>;
	report: QuestionRunReport | null;
	topicPaths: Record<string, string[]>;
	titles: Record<string, string>;
	/** Fork, Wave 2: each error hunt's entity stage, for the solver's
	 *  non-blocking "familiar first" note (docs/deep-rigor.md, EH1). */
	stages?: Record<string, MasteryStage>;
}

const RUN_TITLES: Record<QuestionRunMode, string> = {
	drill: "Practice",
	exam: "Exam",
	challenge: "Mastery challenge",
	root_cause: "Prerequisite check",
	triage: "Triage sprint",
};

/** A list of strings from a request (at most `max`). */
function stringsOf(value: unknown, max = 50): string[] {
	return Array.isArray(value) ? [...new Set(value.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim()))].slice(0, max) : [];
}

/**
 * Start a run.
 *  drill  { filter, sort, questionIds?, startAt? }  every matching question, in
 *         order (from startAt on)
 *  exam   { filter, size, timeLimitMinutes? }  a seeded sample, graded at the end
 *  challenge { size?, deadlineId? }  what most needs consolidating (a
 *         deadline's sprint: its scope, ordered for its exam)
 *  root_cause { entityKey, size? }  the prerequisites behind a topic's misses
 *  triage { questionIds? | entityKeys?, topicIds?, chatIds?, subtypes?, size? }  a
 *         structural triage sprint (triage.ts): the given triage items, or
 *         up to 15 in scope, interleaving concepts and subtypes
 * Returns the run, or null with the gaps when nothing could be picked.
 * `extra` (server callers only, never a request): a reconsolidation check's
 * forced confidence and tasks, a discrimination vaccine's pair, and a
 * blind context for a run that is mixed by design.
 */
export function createRun(
	raw: unknown,
	deps: QuestionBankDeps,
	extra: Pick<QuestionRun, "forceConfidence" | "reconsolidationTaskIds" | "vaccinePairId"> & { mixedContext?: boolean } = {},
): { run: QuestionRun | null; gaps: NonNullable<QuestionRun["gaps"]> } {
	const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
	const mode = (QUESTION_RUN_MODES as readonly string[]).includes(r.mode as string) ? (r.mode as QuestionRunMode) : null;
	if (!mode) throw new QuestionBankError(`mode must be one of ${QUESTION_RUN_MODES.join(", ")}.`, 400);
	const bank = readBank();
	const stats = readQuestionStats();
	const id = newQuestionBankId("run");
	const size = typeof r.size === "number" && Number.isInteger(r.size) && r.size >= 1 && r.size <= 200 ? r.size : undefined;
	let questions: QuestionRecord[];
	let reasons: QuestionRun["reasons"];
	let gaps: NonNullable<QuestionRun["gaps"]> = [];
	let entityKey: string | undefined;
	let deadlineTitle: string | undefined;

	if (mode === "drill" || mode === "exam") {
		const live = new Map(bank.questions.map((question) => [question.id, question]));
		if (Array.isArray(r.questionIds)) {
			questions = r.questionIds.filter(isQuestionId).map((questionId) => live.get(questionId)).filter((question): question is QuestionRecord => Boolean(question));
		} else {
			const filter = parseQuestionFilter(r.filter);
			const sort = (QUESTION_SORTS as readonly string[]).includes(r.sort as string) ? (r.sort as QuestionSort) : "newest";
			const context = filterContext(deps, stats, filter.smart === "ready" || filter.smart === "aging");
			questions = sortQuestions(filterQuestions(bank.questions, filter, context), sort, stats);
		}
		// "Practice from here": the drill starts at that question.
		if (mode === "drill" && typeof r.startAt === "string") {
			const start = questions.findIndex((question) => question.id === r.startAt);
			if (start > 0) questions = questions.slice(start);
		}
		if (mode === "exam") questions = sampleExam(questions, size ?? 10, id);
	} else if (mode === "triage") {
		if (Array.isArray(r.questionIds)) {
			const live = new Map(bank.questions.map((question) => [question.id, question]));
			questions = r.questionIds
				.filter(isQuestionId)
				.map((questionId) => live.get(questionId))
				.filter((question): question is QuestionRecord => Boolean(question) && isTriageQuestion(question!));
		} else {
			questions = buildTriageSprint({
				questions: bank.questions,
				stats,
				entityKeys: stringsOf(r.entityKeys).filter((key) => parseEntityKey(key) !== null),
				topicIds: stringsOf(r.topicIds).filter(isQuestionId),
				chatIds: stringsOf(r.chatIds).filter(isQuestionId),
				subtypes: stringsOf(r.subtypes).filter((subtype): subtype is TriageSubtype => (TRIAGE_SUBTYPES as readonly string[]).includes(subtype)),
				size: size ?? TRIAGE_SPRINT_DEFAULT_SIZE,
				seed: id,
			});
		}
	} else {
		const view = deps.masteryView({ sync: true });
		const deadlines = safe(() => deps.deadlines?.() ?? [], [] as readonly MasteryDeadline[]);
		if (r.deadlineId !== undefined) {
			const deadline = mode === "challenge" && typeof r.deadlineId === "string" ? deadlines.find((candidate) => candidate.id === r.deadlineId) : undefined;
			if (!deadline) throw new QuestionBankError("No such deadline.", 404);
			deadlineTitle = deadline.title;
		}
		const input = {
			questions: bank.questions,
			stats,
			states: view.states,
			nowMs: deps.now(),
			dayKeyOf: deps.dayKeyOf(),
			size: size ?? CHALLENGE_DEFAULT_SIZE,
			calibration: view.calibration ?? null,
			dag: view.dag,
			...(deadlines.length > 0 ? { deadlines, deadlineScopeOf: deadlineScopeResolver(view) } : {}),
			...(deadlineTitle !== undefined ? { deadlineId: r.deadlineId as string } : {}),
		};
		let result;
		if (mode === "challenge") {
			result = buildMasteryChallenge(input);
		} else {
			if (typeof r.entityKey !== "string" || !parseEntityKey(r.entityKey)) throw new QuestionBankError("A root-cause battery needs the topic's mastery key.", 400);
			entityKey = r.entityKey;
			result = buildRootCauseBattery({ ...input, dag: view.dag, entityKey });
		}
		const byId = new Map(bank.questions.map((question) => [question.id, question]));
		questions = result.picks.map((pick) => byId.get(pick.questionId)!).filter(Boolean);
		reasons = Object.fromEntries(
			result.picks.map((pick) => [
				pick.questionId,
				{ entityKey: pick.entityKey, category: pick.category, gateMatched: pick.gateMatched, missingCodes: pick.missingCodes },
			]),
		);
		gaps = result.gaps;
	}

	questions = questions.slice(0, QUESTION_RUN_MAX);
	if (questions.length === 0) return { run: null, gaps };
	if (mode === "exam" || mode === "challenge") questions = interleaveByTopic(questions);
	const title =
		typeof r.title === "string" && r.title.trim()
			? r.title.trim().slice(0, 120)
			: deadlineTitle !== undefined
				? `Exam review: ${deadlineTitle}`.slice(0, 120)
				: RUN_TITLES[mode];
	const minutes = typeof r.timeLimitMinutes === "number" && Number.isInteger(r.timeLimitMinutes) && r.timeLimitMinutes >= 1 && r.timeLimitMinutes <= 600 ? r.timeLimitMinutes : undefined;
	const run: QuestionRun = {
		id,
		mode,
		title,
		questionIds: questions.map((question) => question.id),
		feedback: mode === "exam" ? "end" : "immediate",
		mixedContext: extra.mixedContext ?? runMixedContext(questions, mode),
		...(mode === "exam" && minutes ? { timeLimitMs: minutes * 60_000 } : {}),
		...(extra.forceConfidence ? { forceConfidence: true } : {}),
		...(extra.reconsolidationTaskIds && extra.reconsolidationTaskIds.length > 0 ? { reconsolidationTaskIds: [...extra.reconsolidationTaskIds] } : {}),
		...(extra.vaccinePairId ? { vaccinePairId: extra.vaccinePairId } : {}),
		...(entityKey ? { entityKey } : {}),
		...(reasons && Object.keys(reasons).length > 0 ? { reasons } : {}),
		...(gaps.length > 0 ? { gaps } : {}),
		...(mode === "exam" ? { drafts: {} } : {}),
		createdAt: nowIso(deps),
	};
	mutateRuns((runs) => {
		runs.push(run);
	});
	return { run, gaps };
}

export function runView(id: string, deps: QuestionBankDeps): QuestionRunView {
	const bank = readBank();
	const run = bank.runs.find((candidate) => candidate.id === id);
	if (!run) throw new QuestionBankError("No such run.", 404);
	const byId = new Map(bank.questions.map((question) => [question.id, question]));
	const questions = run.questionIds.map((questionId) => byId.get(questionId)).filter((question): question is QuestionRecord => Boolean(question));
	const attempts = readAttempts();
	const own = runAttempts(run, attempts);
	let report: QuestionRunReport | null = null;
	const view = run.finishedAt ? safe(() => deps.masteryView(), null) : null;
	const titleOf = titleResolver(deps, view ?? undefined);
	if (run.finishedAt) report = buildRunReport(run, byId, attempts, view?.transitions ?? [], titleOf);
	const titles: Record<string, string> = {};
	for (const question of questions) for (const key of [...(question.topicId ? [topicMasteryKey(question.topicId)] : []), ...question.links]) titles[key] = titleOf(key);
	if (run.entityKey) titles[run.entityKey] = titleOf(run.entityKey);
	for (const gap of run.gaps ?? []) titles[gap.entityKey] = titleOf(gap.entityKey);
	// Fork, Wave 2: the hunts' stages (the ledger is read only when the run holds one).
	const hunts = questions.filter((question) => question.kind === "error_hunt");
	const ledger = hunts.length > 0 ? view ?? safe(() => deps.masteryView(), null) : null;
	const stages = ledger ? Object.fromEntries(hunts.map((question) => [question.id, ledger.states.get(primaryKeyOf(question))?.stage ?? "not_started"])) : undefined;
	return {
		run,
		questions,
		attempts: Object.fromEntries(own),
		report,
		topicPaths: Object.fromEntries(questions.filter((question) => question.topicId).map((question) => [question.id, topicPath(bank.topics, question.topicId!)])),
		titles,
		...(stages ? { stages } : {}),
	};
}

/** Snapshots (titles) for the topics and propositions the evidence names:
 *  a reset clears them, and a proposition never practised has none. Only a
 *  changed snapshot is written. */
function keepEvidenceSnapshots(questions: readonly QuestionRecord[], deps: QuestionBankDeps): void {
	const propositions = new Set(questions.flatMap((question) => question.links).filter((key) => key.startsWith("graph:")));
	try {
		const nodes = propositions.size > 0 ? safe(() => deps.graphNodes(), []) : [];
		const drafts = [...topicEntityDrafts(readBank().topics), ...nodes.filter((node) => propositions.has(`graph:${node.id}`)).map(graphMasteryEntity)];
		deps.upsertEntities(drafts);
	} catch (err) {
		console.error("[questions] could not update the mastery ledger's titles:", err);
	}
}

/** Record attempts and their ledger evidence (while recording is on). */
function commitAttempts(pairs: Array<{ question: QuestionRecord; attempt: QuestionAttempt }>, deps: QuestionBankDeps): void {
	if (pairs.length === 0) return;
	if (safe(() => deps.masteryEnabled(), false)) {
		keepEvidenceSnapshots(pairs.map((pair) => pair.question), deps);
		const drafts: MasteryEventDraft[] = [];
		const owners: QuestionAttempt[] = [];
		for (const { question, attempt } of pairs) {
			const draft = masteryDraftOfAttempt(question, attempt);
			if (!draft) continue;
			drafts.push(draft);
			owners.push(attempt);
		}
		try {
			const events = deps.recordMastery(drafts);
			const byDedupe = new Map(events.map((event) => [event.dedupeKey, event.id]));
			for (const attempt of owners) {
				const eventId = byDedupe.get(`questions:${attempt.id}`);
				if (eventId) attempt.masteryEventId = eventId;
			}
		} catch (err) {
			console.error("[questions] could not record the answers in the mastery ledger:", err);
		}
	}
	appendAttempts(pairs.map((pair) => pair.attempt));
	announceQuestions();
}

export interface AnswerResult {
	/** Present once graded (always in a drill; after the end in an exam). */
	attempt?: QuestionAttempt;
	/** The exam's saved answer. */
	saved?: boolean;
	transitions: QuestionRunReport["transitions"];
}

function transitionsOf(attempts: readonly QuestionAttempt[], deps: QuestionBankDeps): QuestionRunReport["transitions"] {
	const ids = new Map(attempts.filter((attempt) => attempt.masteryEventId).map((attempt) => [attempt.masteryEventId!, attempt.questionId]));
	if (ids.size === 0) return [];
	const view = safe(() => deps.masteryView(), null);
	if (!view) return [];
	const titleOf = titleResolver(deps, view);
	return view.transitions
		.filter((transition) => ids.has(transition.eventId))
		.map((transition) => ({
			entityKey: transition.entityKey,
			title: titleOf(transition.entityKey),
			from: transition.from,
			to: transition.to,
			direction: transition.direction,
			reason: transition.reason,
			questionId: ids.get(transition.eventId),
		}));
}

/** Answer a question in a run: graded at once in a drill or challenge; an
 *  exam keeps the answer (changeable) until it is finished. */
export function answerInRun(runId: string, raw: unknown, deps: QuestionBankDeps): AnswerResult {
	const input = parseQuestionAnswerInput(raw);
	if (!input.ok) throw new QuestionBankError(input.error, 400);
	const bank = readBank();
	const run = bank.runs.find((candidate) => candidate.id === runId);
	if (!run) throw new QuestionBankError("No such run.", 404);
	if (run.finishedAt) throw new QuestionBankError("This run is finished.", 409);
	if (!run.questionIds.includes(input.value.questionId)) throw new QuestionBankError("The question is not in this run.", 400);
	const question = bank.questions.find((candidate) => candidate.id === input.value.questionId);
	if (!question) throw new QuestionBankError("The question was deleted.", 409);
	if ((run.forceConfidence || readQuestionBankSettings().requireConfidence) && !input.value.confidence && input.value.answer.kind !== "dontKnow") {
		throw new QuestionBankError("Say how sure you are: guess, unsure or certain.", 400);
	}
	const at = nowIso(deps);

	if (run.feedback === "end") {
		if (run.timeLimitMs && deps.now() > Date.parse(run.createdAt) + run.timeLimitMs + 30_000) throw new QuestionBankError("Time is up for this exam.", 409);
		if (input.value.answer.kind !== "dontKnow" && input.value.answer.kind !== question.kind) throw new QuestionBankError("The answer does not match the question's type.", 400);
		mutateRuns((runs) => {
			const target = runs.find((candidate) => candidate.id === runId)!;
			target.drafts ??= {};
			const { questionId: _questionId, ...rest } = input.value;
			target.drafts[question.id] = { ...rest, at };
		});
		return { saved: true, transitions: [] };
	}

	if (runAttempts(run, readAttempts()).has(question.id)) throw new QuestionBankError("Already answered in this run.", 409);
	const grade = gradeAnswer(question, input.value.answer, input.value.selfGrade);
	if (!grade.ok) throw new QuestionBankError(grade.error, 400);
	const runQuestions = run.questionIds
		.map((id) => bank.questions.find((q) => q.id === id))
		.filter((q): q is QuestionRecord => Boolean(q));
	const attempt = attemptOf(run, runQuestions, question, input.value, grade, at);
	commitAttempts([{ question, attempt }], deps);
	return { attempt, transitions: transitionsOf([attempt], deps) };
}

function attemptOf(
	run: QuestionRun,
	runQuestions: readonly QuestionRecord[],
	question: QuestionRecord,
	input: { answer: QuestionAttempt["answer"]; confidence?: QuestionAttempt["confidence"]; hintsRevealed: number; glossaryReveals: number; topicRevealed?: boolean; elapsedMs: number; eliminated?: string[] },
	grade: { outcome: QuestionAttempt["outcome"]; gradedBy: QuestionAttempt["gradedBy"]; missClass?: QuestionAttempt["missClass"]; errorHunt?: QuestionErrorHuntResult },
	at: string,
): QuestionAttempt {
	return {
		id: newQuestionBankId("qa"),
		questionId: question.id,
		runId: run.id,
		mode: run.mode,
		at,
		mixedContext: questionMixedContext(run, runQuestions, question.id, input.topicRevealed === true),
		answer: input.answer,
		outcome: grade.outcome,
		gradedBy: grade.gradedBy,
		...(input.confidence && input.answer.kind !== "dontKnow" ? { confidence: input.confidence } : {}),
		hintsRevealed: Math.min(input.hintsRevealed, question.hints.length),
		hintsTotal: question.hints.length,
		glossaryReveals: input.glossaryReveals,
		...(input.topicRevealed ? { topicRevealed: true } : {}),
		elapsedMs: input.elapsedMs,
		...(input.eliminated && input.eliminated.length > 0 ? { eliminated: input.eliminated } : {}),
		...(grade.missClass ? { missClass: grade.missClass } : {}),
		...(grade.errorHunt ? { errorHunt: grade.errorHunt } : {}),
	};
}

/** Finish a run. An exam's answers are graded now; open ones wait for the
 *  learner's grade (`gradeOpenAnswer`). */
export function finishRun(runId: string, deps: QuestionBankDeps): QuestionRunView {
	const bank = readBank();
	const run = bank.runs.find((candidate) => candidate.id === runId);
	if (!run) throw new QuestionBankError("No such run.", 404);
	if (!run.finishedAt) {
		const pairs: Array<{ question: QuestionRecord; attempt: QuestionAttempt }> = [];
		const pending: NonNullable<QuestionRun["drafts"]> = {};
		const byId = new Map(bank.questions.map((question) => [question.id, question]));
		const runQuestions = run.questionIds.map((id) => byId.get(id)).filter((q): q is QuestionRecord => Boolean(q));
		for (const [questionId, draft] of Object.entries(run.drafts ?? {})) {
			const question = byId.get(questionId);
			if (!question) continue;
			const grade = gradeAnswer(question, draft.answer, draft.selfGrade);
			if (!grade.ok) {
				pending[questionId] = draft;
				continue;
			}
			pairs.push({ question, attempt: attemptOf(run, runQuestions, question, draft, grade, draft.at) });
		}
		commitAttempts(pairs, deps);
		mutateRuns((runs) => {
			const target = runs.find((candidate) => candidate.id === runId)!;
			target.finishedAt = nowIso(deps);
			if (target.feedback === "end") target.drafts = pending;
		});
	}
	return runView(runId, deps);
}

/** Grade an open exam answer after the exam, against the solution. */
export function gradeOpenAnswer(runId: string, raw: unknown, deps: QuestionBankDeps): AnswerResult {
	const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
	const grade = parseSelfGrade(r.selfGrade);
	if (!grade.ok) throw new QuestionBankError(grade.error, 400);
	const bank = readBank();
	const run = bank.runs.find((candidate) => candidate.id === runId);
	if (!run) throw new QuestionBankError("No such run.", 404);
	const questionId = typeof r.questionId === "string" ? r.questionId : "";
	const draft = run.drafts?.[questionId];
	if (!run.finishedAt || !draft) throw new QuestionBankError("No answer is waiting for a grade.", 409);
	const question = bank.questions.find((candidate) => candidate.id === questionId);
	if (!question) throw new QuestionBankError("The question was deleted.", 409);
	const result = gradeAnswer(question, draft.answer, grade.value);
	if (!result.ok) throw new QuestionBankError(result.error, 400);
	const runQuestions = run.questionIds
		.map((id) => bank.questions.find((q) => q.id === id))
		.filter((q): q is QuestionRecord => Boolean(q));
	const attempt = attemptOf(run, runQuestions, question, draft, result, draft.at);
	commitAttempts([{ question, attempt }], deps);
	mutateRuns((runs) => {
		const target = runs.find((candidate) => candidate.id === runId)!;
		if (target.drafts) delete target.drafts[questionId];
	});
	return { attempt, transitions: transitionsOf([attempt], deps) };
}

/** Change a graded answer: an open answer's grade, the miss class, or a
 *  miss's autopsy (`{ autopsy: { assumedRule?, bugSlug?, confusedWithKey? } }`,
 *  null clears it; mastery/bugs.ts). The ledger evidence is replaced (same
 *  dedupe key). */
export function regradeAttempt(attemptId: string, raw: unknown, deps: QuestionBankDeps): AnswerResult {
	const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
	const attempt = readAttempts().find((candidate) => candidate.id === attemptId);
	if (!attempt) throw new QuestionBankError("No such answer.", 404);
	const question = readBank().questions.find((candidate) => candidate.id === attempt.questionId);
	if (!question) throw new QuestionBankError("The question was deleted.", 409);
	if (r.autopsy !== undefined && r.selfGrade === undefined && r.missClass === undefined) {
		// An autopsy describes the miss; it is not a new grade.
		if (attempt.outcome === "correct") throw new QuestionBankError("Only a miss has an autopsy.", 400);
		const next: QuestionAttempt = { ...attempt };
		if (r.autopsy === null) {
			delete next.autopsy;
		} else {
			const autopsy = parseMasteryAutopsy(r.autopsy && typeof r.autopsy === "object" ? { ...(r.autopsy as Record<string, unknown>), recordedAt: nowIso(deps) } : null);
			if (!autopsy) throw new QuestionBankError("Write the rule you assumed, name the bug, or pick what you confused it with.", 400);
			if (autopsy.confusedWithKey && questionEntityKeys(question).includes(autopsy.confusedWithKey)) {
				throw new QuestionBankError("Pick another idea than the question's own.", 400);
			}
			next.autopsy = autopsy;
		}
		commitAttempts([{ question, attempt: next }], deps);
		return { attempt: next, transitions: transitionsOf([next], deps) };
	}
	// The ledger event keeps its dedupe key; a re-recorded one replaces it.
	const next: QuestionAttempt = { ...attempt, regradedAt: nowIso(deps) };
	if (r.selfGrade !== undefined) {
		if (attempt.gradedBy !== "self" && attempt.gradedBy !== "ai") throw new QuestionBankError("Only an open answer can be graded again.", 400);
		const grade = parseSelfGrade(r.selfGrade);
		if (!grade.ok) throw new QuestionBankError(grade.error, 400);
		next.outcome = grade.value.outcome;
		next.gradedBy = "self";
		if (grade.value.missClass) next.missClass = grade.value.missClass;
		else delete next.missClass;
	} else if (r.missClass !== undefined) {
		if (r.missClass !== null && !(MISS_CLASSES as readonly unknown[]).includes(r.missClass)) throw new QuestionBankError(`missClass must be one of ${MISS_CLASSES.join(", ")}, or null.`, 400);
		const parsed = parseSelfGrade({ outcome: attempt.outcome, missClass: r.missClass });
		if (!parsed.ok || attempt.outcome === "correct") throw new QuestionBankError("Only a miss has a miss class.", 400);
		if (parsed.value.missClass) next.missClass = parsed.value.missClass;
		else delete next.missClass;
	} else {
		throw new QuestionBankError("Nothing to change.", 400);
	}
	commitAttempts([{ question, attempt: next }], deps);
	return { attempt: next, transitions: transitionsOf([next], deps) };
}

/** Record an AI-graded open-ended attempt in a run (creates a new attempt or regrades an existing one).
 *  An error hunt passes its whole answer and the verdict on its pick. */
export function commitAiOpenGrade(
	runId: string,
	questionId: string,
	input: {
		answerText: string;
		answer?: Extract<QuestionAttempt["answer"], { kind: "error_hunt" }>;
		errorHunt?: QuestionErrorHuntResult;
		attachments?: string[];
		confidence?: QuestionAttempt["confidence"];
		hintsRevealed: number;
		glossaryReveals: number;
		topicRevealed?: boolean;
		elapsedMs: number;
		outcome: QuestionAttempt["outcome"];
		missClass?: QuestionAttempt["missClass"];
		aiFeedback: QuestionAiFeedback;
	},
	deps: QuestionBankDeps,
): AnswerResult {
	const bank = readBank();
	const run = bank.runs.find((candidate) => candidate.id === runId);
	if (!run) throw new QuestionBankError("No such run.", 404);
	if (!run.questionIds.includes(questionId)) throw new QuestionBankError("The question is not in this run.", 400);
	const question = bank.questions.find((candidate) => candidate.id === questionId);
	if (!question) throw new QuestionBankError("The question was deleted.", 409);
	if (question.kind !== "open" && !(question.kind === "error_hunt" && input.answer)) throw new QuestionBankError("AI grading is only for open-ended questions.", 400);

	const at = nowIso(deps);
	const answer: QuestionAttempt["answer"] = input.answer ?? { kind: "open", text: input.answerText };
	const existing = runAttempts(run, readAttempts()).get(questionId);
	const runQuestions = run.questionIds
		.map((id) => bank.questions.find((q) => q.id === id))
		.filter((q): q is QuestionRecord => Boolean(q));
	const base = existing
		? { ...existing, regradedAt: at }
		: attemptOf(
			run,
			runQuestions,
			question,
			{
				answer,
				confidence: input.confidence,
				hintsRevealed: input.hintsRevealed,
				glossaryReveals: input.glossaryReveals,
				topicRevealed: input.topicRevealed,
				elapsedMs: input.elapsedMs,
			},
			{ outcome: input.outcome, gradedBy: "ai", missClass: input.missClass },
			at,
		);
	const attempt: QuestionAttempt = {
		...base,
		answer,
		outcome: input.outcome,
		gradedBy: "ai",
		aiFeedback: input.aiFeedback,
		...(input.errorHunt ? { errorHunt: input.errorHunt } : {}),
		...(input.attachments && input.attachments.length > 0 ? { attachments: input.attachments } : {}),
	};
	if (input.outcome !== "correct" && input.missClass) attempt.missClass = input.missClass;
	else delete attempt.missClass;

	commitAttempts([{ question, attempt }], deps);
	if (run.drafts?.[questionId]) {
		mutateRuns((runs) => {
			const target = runs.find((candidate) => candidate.id === runId);
			if (target?.drafts) delete target.drafts[questionId];
		});
	}
	return { attempt, transitions: transitionsOf([attempt], deps) };
}

/** A question's answers, oldest first (for its history). */
export function attemptsOf(questionId: string): QuestionAttempt[] {
	return readAttempts().filter((attempt) => attempt.questionId === questionId).sort((a, b) => a.at.localeCompare(b.at));
}

export { normalizeSearch };
