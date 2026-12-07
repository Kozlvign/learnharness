/**
 * Finding questions in the bank (fork feature, docs/questions-and-mastery.md):
 * each question's answer history in short, the filters, the orderings, the
 * live counts and the smart notebooks. Pure and browser-safe; no model.
 *
 * Smart notebooks are filters that keep themselves current:
 *  - unrecovered: the last answer was a miss;
 *  - overconfident: a miss stated with certainty, not answered right since;
 *  - lucky: the last answer was right, but a guess;
 *  - ready: a linked topic is proficient and spaced from the answer that
 *    made it so (one more mixed success makes it mastered);
 *  - aging: a linked topic's freshness is aging or due;
 *  - authored: the learner's own creations (Wave 3 problem posing).
 */

import { computeFreshness, isMasterySpaced, type FreshnessCalibration } from "../mastery/freshness.ts";
import type { MasteryEntityState } from "../mastery/contract.ts";
import type { MasteryDag } from "../mastery/dag.ts";
import { retrievabilityTargetsOf } from "../mastery/fire.ts";
import {
	QUESTION_DIFFICULTIES,
	QUESTION_KINDS,
	QUESTION_ORIGINS,
	QUESTION_RUNG_MAX,
	QUESTION_RUNG_MIN,
	questionEntityKeys,
	type QuestionAttempt,
	type QuestionDifficulty,
	type BankQuestionKind,
	type QuestionNotebook,
	type QuestionOrigin,
	type QuestionOutcome,
	type QuestionRecord,
	type QuestionTopic,
} from "./contract.ts";

export const QUESTION_STATUSES = ["unsolved", "wrong", "right", "flagged", "overconfident", "lucky", "commented", "noted"] as const;
export type QuestionStatus = (typeof QUESTION_STATUSES)[number];

export const SMART_NOTEBOOKS = ["unrecovered", "overconfident", "lucky", "ready", "aging", "authored"] as const;
export type SmartNotebookId = (typeof SMART_NOTEBOOKS)[number];

export const QUESTION_SORTS = ["newest", "oldest", "most-missed", "stale", "rung"] as const;
export type QuestionSort = (typeof QUESTION_SORTS)[number];

/** A question's answers in short. */
export interface QuestionStats {
	attempts: number;
	correct: number;
	partial: number;
	incorrect: number;
	lastOutcome?: QuestionOutcome;
	lastAt?: string;
	/** The last right answer that was neither a guess nor heavily helped:
	 *  the ledger credits the question again only 14 days after it. */
	lastCreditedAt?: string;
	/** The last answer was right but stated as a guess. */
	lucky: boolean;
	/** A certain miss not answered right since. */
	overconfident: boolean;
	/** Mean answering time, in ms. */
	meanElapsedMs?: number;
}

export function emptyQuestionStats(): QuestionStats {
	return { attempts: 0, correct: 0, partial: 0, incorrect: 0, lucky: false, overconfident: false };
}

/** Every question's stats, from its attempts (any order). */
export function questionStatsOf(attempts: readonly QuestionAttempt[]): Map<string, QuestionStats> {
	const ordered = [...attempts].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
	const out = new Map<string, QuestionStats>();
	const elapsed = new Map<string, number>();
	for (const attempt of ordered) {
		const stats = out.get(attempt.questionId) ?? emptyQuestionStats();
		stats.attempts += 1;
		stats[attempt.outcome] += 1;
		stats.lastOutcome = attempt.outcome;
		stats.lastAt = attempt.at;
		if (attempt.outcome === "correct" && attempt.confidence !== "guess" && attempt.hintsRevealed < 2) stats.lastCreditedAt = attempt.at;
		stats.lucky = attempt.outcome === "correct" && attempt.confidence === "guess";
		if (attempt.outcome === "incorrect" && attempt.confidence === "certain") stats.overconfident = true;
		else if (attempt.outcome === "correct") stats.overconfident = false;
		elapsed.set(attempt.questionId, (elapsed.get(attempt.questionId) ?? 0) + attempt.elapsedMs);
		out.set(attempt.questionId, stats);
	}
	for (const [id, stats] of out) stats.meanElapsedMs = Math.round((elapsed.get(id) ?? 0) / stats.attempts);
	return out;
}

export interface QuestionFilter {
	/** Words, all of which must appear (accents and case ignored). */
	text?: string;
	/** Topics, with their subtopics. */
	topicIds?: string[];
	/** Questions without a topic. */
	noTopic?: boolean;
	/** Linked to any of these mastery keys. */
	links?: string[];
	/** Linked to a node of this session's plans. */
	chatId?: string;
	kinds?: BankQuestionKind[];
	origins?: QuestionOrigin[];
	difficulties?: QuestionDifficulty[];
	rungMin?: number;
	rungMax?: number;
	/** Any of these. */
	statuses?: QuestionStatus[];
	/** All of these. */
	tags?: string[];
	notebookId?: string;
	smart?: SmartNotebookId;
	/** Archived questions only (default: never archived ones). */
	archived?: boolean;
	/** Wave 3.4a: Wild Mode items only. */
	wildOnly?: boolean;
	/** Wave 3.4c: anti-rote variants only (`variantOf` set). */
	hasVariantOf?: boolean;
}

/** What filtering needs beyond the questions. */
export interface QuestionFilterContext {
	stats: ReadonlyMap<string, QuestionStats>;
	topics: readonly QuestionTopic[];
	notebooks: readonly QuestionNotebook[];
	/** Needed by the ready and aging notebooks. */
	mastery?: {
		states: ReadonlyMap<string, MasteryEntityState>;
		nowMs: number;
		dayKeyOf: (ms: number) => string;
		/** The learner's calibrated FSRS curve (aging reads R(t)). */
		calibration?: FreshnessCalibration | null;
		/** The prerequisite DAG: each entity's own R target (fire.ts). */
		dag?: MasteryDag | null;
	};
}

/** Lowercase, without accents, words only. */
export function normalizeSearch(value: string): string {
	return value
		.normalize("NFD")
		.replace(/[̀-ͯ]/g, "")
		.toLocaleLowerCase()
		.replace(/\s+/g, " ")
		.trim();
}

function searchableText(question: QuestionRecord, topicNames: ReadonlyMap<string, string>): string {
	return normalizeSearch(
		[
			question.stem,
			...(question.options ?? []).map((option) => option.text),
			question.answer ?? "",
			question.commentary ?? "",
			question.tags.join(" "),
			question.source?.label ?? "",
			question.source?.board ?? "",
			question.note ?? "",
			question.topicId ? (topicNames.get(question.topicId) ?? "") : "",
		].join(" \n "),
	);
}

/** A topic and every topic below it. */
export function topicWithDescendants(topics: readonly QuestionTopic[], ids: readonly string[]): Set<string> {
	const children = new Map<string, string[]>();
	for (const topic of topics) {
		if (!topic.parentId) continue;
		const list = children.get(topic.parentId) ?? [];
		list.push(topic.id);
		children.set(topic.parentId, list);
	}
	const out = new Set<string>();
	const stack = [...ids];
	while (stack.length > 0) {
		const id = stack.pop()!;
		if (out.has(id)) continue;
		out.add(id);
		stack.push(...(children.get(id) ?? []));
	}
	return out;
}

/** "Subject › Topic › Subtopic". */
export function topicPath(topics: readonly QuestionTopic[], id: string): string[] {
	const byId = new Map(topics.map((topic) => [topic.id, topic]));
	const path: string[] = [];
	const seen = new Set<string>();
	let current = byId.get(id);
	while (current && !seen.has(current.id)) {
		seen.add(current.id);
		path.unshift(current.name);
		current = current.parentId ? byId.get(current.parentId) : undefined;
	}
	return path;
}

function hasStatus(question: QuestionRecord, stats: QuestionStats, status: QuestionStatus): boolean {
	switch (status) {
		case "unsolved":
			return stats.attempts === 0;
		case "wrong":
			return stats.lastOutcome === "incorrect" || stats.lastOutcome === "partial";
		case "right":
			return stats.lastOutcome === "correct";
		case "flagged":
			return question.flagged;
		case "overconfident":
			return stats.overconfident;
		case "lucky":
			return stats.lucky;
		case "commented":
			return Boolean(question.commentary) || (question.options ?? []).some((option) => option.explanation) || Boolean(question.tf?.explanation);
		case "noted":
			return Boolean(question.note);
	}
}

/** Whether the question belongs to a smart notebook. */
export function inSmartNotebook(question: QuestionRecord, id: SmartNotebookId, context: QuestionFilterContext): boolean {
	const stats = context.stats.get(question.id) ?? emptyQuestionStats();
	switch (id) {
		case "unrecovered":
			return stats.lastOutcome === "incorrect" || stats.lastOutcome === "partial";
		case "overconfident":
			return stats.overconfident;
		case "lucky":
			return stats.lucky;
		case "authored":
			return question.origin === "authored";
		case "ready":
		case "aging": {
			const mastery = context.mastery;
			if (!mastery) return false;
			return questionEntityKeys(question).some((key) => {
				const state = mastery.states.get(key);
				if (!state) return false;
				if (id === "ready") {
					return (
						state.stage === "proficient" &&
						state.openGaps.length === 0 &&
						Boolean(state.proficientAt) &&
						isMasterySpaced(state.proficientAt!, new Date(mastery.nowMs).toISOString(), mastery.dayKeyOf)
					);
				}
				const freshness = computeFreshness(state, mastery.nowMs, mastery.calibration, retrievabilityTargetsOf(mastery.dag, key));
				return freshness !== null && freshness.state !== "fresh";
			});
		}
	}
}

/** The questions that pass the filter, in store order. */
export function filterQuestions(questions: readonly QuestionRecord[], filter: QuestionFilter, context: QuestionFilterContext): QuestionRecord[] {
	const topicIds = filter.topicIds && filter.topicIds.length > 0 ? topicWithDescendants(context.topics, filter.topicIds) : null;
	const words = filter.text ? normalizeSearch(filter.text).split(" ").filter(Boolean) : [];
	const topicNames = new Map(context.topics.map((topic) => [topic.id, topic.name]));
	const notebook = filter.notebookId ? new Set(context.notebooks.find((candidate) => candidate.id === filter.notebookId)?.questionIds ?? []) : null;
	const chatPrefix = filter.chatId ? `plan:${filter.chatId}:` : null;
	const tags = (filter.tags ?? []).map((tag) => tag.toLocaleLowerCase());
	return questions.filter((question) => {
		if (question.archived !== (filter.archived === true)) return false;
		if (notebook && !notebook.has(question.id)) return false;
		if (topicIds || filter.noTopic) {
			const inTopic = topicIds !== null && question.topicId !== undefined && topicIds.has(question.topicId);
			const untopiced = filter.noTopic === true && !question.topicId;
			if (!inTopic && !untopiced) return false;
		}
		if (filter.links && filter.links.length > 0 && !filter.links.some((key) => question.links.includes(key))) return false;
		if (chatPrefix && !question.links.some((key) => key.startsWith(chatPrefix))) return false;
		if (filter.kinds && filter.kinds.length > 0 && !filter.kinds.includes(question.kind)) return false;
		if (filter.origins && filter.origins.length > 0 && !filter.origins.includes(question.origin)) return false;
		if (filter.wildOnly && !question.wildKind) return false;
		if (filter.hasVariantOf && !question.variantOf) return false;
		if (filter.difficulties && filter.difficulties.length > 0 && (!question.difficulty || !filter.difficulties.includes(question.difficulty))) return false;
		if (filter.rungMin !== undefined && (question.rung ?? 0) < filter.rungMin) return false;
		if (filter.rungMax !== undefined && (question.rung === undefined || question.rung > filter.rungMax)) return false;
		if (tags.length > 0) {
			const own = new Set(question.tags.map((tag) => tag.toLocaleLowerCase()));
			if (!tags.every((tag) => own.has(tag))) return false;
		}
		if (filter.statuses && filter.statuses.length > 0) {
			const stats = context.stats.get(question.id) ?? emptyQuestionStats();
			if (!filter.statuses.some((status) => hasStatus(question, stats, status))) return false;
		}
		if (filter.smart && !inSmartNotebook(question, filter.smart, context)) return false;
		if (words.length > 0) {
			const haystack = searchableText(question, topicNames);
			if (!words.every((word) => haystack.includes(word))) return false;
		}
		return true;
	});
}

/** Order questions; ties fall back to the newest first. Ids grow with
 *  time, so they break ties of the creation instant. */
export function sortQuestions(questions: readonly QuestionRecord[], sort: QuestionSort, stats: ReadonlyMap<string, QuestionStats>): QuestionRecord[] {
	const newest = (a: QuestionRecord, b: QuestionRecord) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id);
	const of = (question: QuestionRecord) => stats.get(question.id) ?? emptyQuestionStats();
	const compare: Record<QuestionSort, (a: QuestionRecord, b: QuestionRecord) => number> = {
		newest,
		oldest: (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
		"most-missed": (a, b) => of(b).incorrect + of(b).partial - (of(a).incorrect + of(a).partial) || newest(a, b),
		// Never answered first, then the longest since the last answer.
		stale: (a, b) => (of(a).lastAt ?? "").localeCompare(of(b).lastAt ?? "") || newest(a, b),
		rung: (a, b) => (a.rung ?? 0) - (b.rung ?? 0) || QUESTION_DIFFICULTIES.indexOf(a.difficulty ?? "medium") - QUESTION_DIFFICULTIES.indexOf(b.difficulty ?? "medium") || newest(a, b),
	};
	return [...questions].sort(compare[sort]);
}

export interface QuestionCounts {
	total: number;
	unsolved: number;
	wrong: number;
	right: number;
}

/** Live counts over a filtered set. */
export function questionCounts(questions: readonly QuestionRecord[], stats: ReadonlyMap<string, QuestionStats>): QuestionCounts {
	const counts: QuestionCounts = { total: questions.length, unsolved: 0, wrong: 0, right: 0 };
	for (const question of questions) {
		const own = stats.get(question.id) ?? emptyQuestionStats();
		if (own.attempts === 0) counts.unsolved += 1;
		else if (own.lastOutcome === "correct") counts.right += 1;
		else counts.wrong += 1;
	}
	return counts;
}

/** How many live (not archived) questions each smart notebook holds. */
export function smartNotebookCounts(questions: readonly QuestionRecord[], context: QuestionFilterContext): Record<SmartNotebookId, number> {
	const counts = Object.fromEntries(SMART_NOTEBOOKS.map((id) => [id, 0])) as Record<SmartNotebookId, number>;
	for (const question of questions) {
		if (question.archived) continue;
		for (const id of SMART_NOTEBOOKS) if (inSmartNotebook(question, id, context)) counts[id] += 1;
	}
	return counts;
}

function stringList<T extends string>(raw: unknown, allowed?: readonly T[], max = 50): T[] | undefined {
	if (!Array.isArray(raw)) return undefined;
	const out = raw.filter((item): item is T => typeof item === "string" && item.length > 0 && item.length <= 200 && (!allowed || (allowed as readonly string[]).includes(item)));
	return out.length > 0 ? [...new Set(out)].slice(0, max) : undefined;
}

/** A filter as the page sends it; unknown or malformed parts are dropped. */
export function parseQuestionFilter(raw: unknown): QuestionFilter {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const r = raw as Record<string, unknown>;
	const filter: QuestionFilter = {};
	if (typeof r.text === "string" && r.text.trim()) filter.text = r.text.slice(0, 500);
	const topicIds = stringList<string>(r.topicIds);
	if (topicIds) filter.topicIds = topicIds;
	if (r.noTopic === true) filter.noTopic = true;
	const links = stringList<string>(r.links);
	if (links) filter.links = links;
	if (typeof r.chatId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(r.chatId)) filter.chatId = r.chatId;
	const kinds = stringList(r.kinds, QUESTION_KINDS);
	if (kinds) filter.kinds = kinds;
	const origins = stringList(r.origins, QUESTION_ORIGINS);
	if (origins) filter.origins = origins;
	const difficulties = stringList(r.difficulties, QUESTION_DIFFICULTIES);
	if (difficulties) filter.difficulties = difficulties;
	for (const field of ["rungMin", "rungMax"] as const) {
		const value = r[field];
		if (typeof value === "number" && Number.isInteger(value) && value >= QUESTION_RUNG_MIN && value <= QUESTION_RUNG_MAX) filter[field] = value;
	}
	const statuses = stringList(r.statuses, QUESTION_STATUSES);
	if (statuses) filter.statuses = statuses;
	const tags = stringList<string>(r.tags);
	if (tags) filter.tags = tags;
	if (typeof r.notebookId === "string" && r.notebookId) filter.notebookId = r.notebookId;
	if (typeof r.smart === "string" && (SMART_NOTEBOOKS as readonly string[]).includes(r.smart)) filter.smart = r.smart as SmartNotebookId;
	if (r.archived === true) filter.archived = true;
	if (r.wildOnly === true) filter.wildOnly = true;
	if (r.hasVariantOf === true) filter.hasVariantOf = true;
	return filter;
}

/** Every tag in use, most used first. */
export function tagsInUse(questions: readonly QuestionRecord[]): Array<{ tag: string; count: number }> {
	const counts = new Map<string, { tag: string; count: number }>();
	for (const question of questions) {
		if (question.archived) continue;
		for (const tag of question.tags) {
			const key = tag.toLocaleLowerCase();
			const entry = counts.get(key) ?? { tag, count: 0 };
			entry.count += 1;
			counts.set(key, entry);
		}
	}
	return [...counts.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}
