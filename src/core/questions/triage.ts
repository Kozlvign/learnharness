/**
 * Structural triage drills (fork feature, docs/questions-and-mastery.md,
 * "Triage sprints"): perceptual-learning items (Kellman's PLMs) that train
 * recognizing a problem's structure fast, without solving it. Pure,
 * deterministic, browser-safe; no runtime import from the bank contract
 * (which imports this file).
 *
 *  - A triage item is a multiple-choice question carrying `triage`
 *    metadata: its subtype (the first move, a surface trap, a dead end),
 *    an optional target time and the structural axis it tests.
 *  - It is tagged `triage` and `triage:<subtype>` so it can be filtered,
 *    edited and saved to notebooks like any question.
 *  - A triage sprint interleaves concepts and subtypes; its report reads
 *    accuracy, latency against the target and the speed change over the
 *    sprint.
 *  - In the mastery ledger a triage hit is light evidence (up to familiar,
 *    a small freshness nudge, the perceptual fluency axis), never proof of
 *    production (engine.ts).
 */

import type { QuestionStats } from "./filter.ts";
import type { QuestionAttempt, QuestionRecord, QuestionRun } from "./contract.ts";

export const TRIAGE_SUBTYPES = ["first_move", "surface_trap", "dead_end"] as const;
export type TriageSubtype = (typeof TRIAGE_SUBTYPES)[number];

export const TRIAGE_DECISION_AXES = ["principle", "constraint", "first_step", "viability", "isomorphism"] as const;
export type TriageDecisionAxis = (typeof TRIAGE_DECISION_AXES)[number];

/** Optional on a question; only on multiple choice. */
export interface QuestionTriageMeta {
	subtype: TriageSubtype;
	/** The perceptual target time (default 12 s, 15 s for a surface trap). */
	targetMs?: number;
	/** The structural dimension tested. */
	decisionAxis?: TriageDecisionAxis;
}

/** The default target: one structural decision in about 12 seconds… */
export const TRIAGE_TARGET_MS_DEFAULT = 12_000;
/** …15 for a surface trap (two near-twin stems to compare). */
export const TRIAGE_TARGET_MS_SURFACE_TRAP = 15_000;
/** The target times a question may set. */
export const TRIAGE_TARGET_MS_MIN = 3_000;
export const TRIAGE_TARGET_MS_MAX = 60_000;

/** The tag every triage question carries, and its subtype's. */
export const TRIAGE_TAG = "triage";
export const triageSubtypeTag = (subtype: TriageSubtype): string => `${TRIAGE_TAG}:${subtype}`;

/** The default target time of a subtype. */
export function triageDefaultTargetMs(subtype: TriageSubtype): number {
	return subtype === "surface_trap" ? TRIAGE_TARGET_MS_SURFACE_TRAP : TRIAGE_TARGET_MS_DEFAULT;
}

/** A question's target time: its own, else its subtype's. */
export function triageTargetMsOf(meta: Pick<QuestionTriageMeta, "subtype" | "targetMs">): number {
	return meta.targetMs ?? triageDefaultTargetMs(meta.subtype);
}

function member<T extends string>(values: readonly T[], value: unknown): T | undefined {
	return typeof value === "string" && (values as readonly string[]).includes(value) ? (value as T) : undefined;
}

/** The metadata as stored or sent; undefined when absent or malformed
 *  (an unknown subtype drops it; a bad target or axis is left out). */
export function parseQuestionTriage(raw: unknown): QuestionTriageMeta | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const r = raw as Record<string, unknown>;
	const subtype = member(TRIAGE_SUBTYPES, r.subtype);
	if (!subtype) return undefined;
	const meta: QuestionTriageMeta = { subtype };
	if (typeof r.targetMs === "number" && Number.isInteger(r.targetMs) && r.targetMs >= TRIAGE_TARGET_MS_MIN && r.targetMs <= TRIAGE_TARGET_MS_MAX) {
		meta.targetMs = r.targetMs;
	}
	const axis = member(TRIAGE_DECISION_AXES, r.decisionAxis);
	if (axis) meta.decisionAxis = axis;
	return meta;
}

/**
 * The question's tags with the triage ones: `triage` and the current
 * subtype's first, a stale `triage:<other>` dropped, at most `max` tags.
 */
export function withTriageTags(tags: readonly string[], meta: Pick<QuestionTriageMeta, "subtype">, max: number): string[] {
	const own = [TRIAGE_TAG, triageSubtypeTag(meta.subtype)];
	const rest = tags.filter((tag) => {
		const lower = tag.toLocaleLowerCase();
		return lower !== TRIAGE_TAG && !lower.startsWith(`${TRIAGE_TAG}:`);
	});
	return [...own, ...rest].slice(0, max);
}

/** A question a triage sprint can use: live multiple choice with triage metadata. */
export function isTriageQuestion(question: Pick<QuestionRecord, "kind" | "archived" | "triage">): boolean {
	return question.kind === "mcq" && !question.archived && Boolean(question.triage);
}

// ─── the sprint ─────────────────────────────────────────────────────────────

/** Items a sprint takes by default. */
export const TRIAGE_SPRINT_DEFAULT_SIZE = 15;
export const TRIAGE_SPRINT_MAX_SIZE = 40;
/** Triage items in scope needed to start a sprint at once (no model call). */
export const TRIAGE_SPRINT_BANK_MIN = 6;

/** The concept a question is grouped by: its topic, else its first link
 *  (the bank's primary key, `challenge.ts`). */
function conceptOf(question: Pick<QuestionRecord, "id" | "topicId" | "links">): string {
	return question.topicId ? `topic:${question.topicId}` : (question.links[0] ?? `question:${question.id}`);
}

function hash(text: string): number {
	let h = 2166136261;
	for (let i = 0; i < text.length; i++) {
		h ^= text.charCodeAt(i);
		h = Math.imul(h, 16777619);
	}
	return h >>> 0;
}

export interface TriageSprintInput {
	questions: readonly QuestionRecord[];
	stats?: ReadonlyMap<string, Pick<QuestionStats, "attempts" | "lastAt">>;
	/** Only questions about these mastery entities (any of their keys)… */
	entityKeys?: readonly string[];
	/** …or in these bank topics… */
	topicIds?: readonly string[];
	/** …or linked to a plan node of these courses. All empty: the whole bank. */
	chatIds?: readonly string[];
	subtypes?: readonly TriageSubtype[];
	size?: number;
	/** Breaks ties reproducibly (the run id). */
	seed: string;
}

/** The triage questions in scope, in no particular order. */
export function triageQuestionsInScope(input: Omit<TriageSprintInput, "seed" | "size" | "stats">): QuestionRecord[] {
	const keys = new Set(input.entityKeys ?? []);
	const topics = new Set(input.topicIds ?? []);
	const coursePrefixes = (input.chatIds ?? []).map((chatId) => `plan:${chatId}:`);
	const subtypes = input.subtypes && input.subtypes.length > 0 ? new Set(input.subtypes) : null;
	const scoped = keys.size > 0 || topics.size > 0 || coursePrefixes.length > 0;
	return input.questions.filter((question) => {
		if (!isTriageQuestion(question)) return false;
		if (subtypes && !subtypes.has(question.triage!.subtype)) return false;
		if (!scoped) return true;
		if (question.topicId && (topics.has(question.topicId) || keys.has(`topic:${question.topicId}`))) return true;
		return question.links.some((key) => keys.has(key) || coursePrefixes.some((prefix) => key.startsWith(prefix)));
	});
}

/**
 * A sprint's questions, in order: never-answered items first, then those
 * answered longest ago; chosen so the subtypes and the concepts stay
 * balanced, and two items in a row differ in concept and subtype whenever
 * the pool allows (interleaving, not blocks).
 */
export function buildTriageSprint(input: TriageSprintInput): QuestionRecord[] {
	const size = Math.max(1, Math.min(TRIAGE_SPRINT_MAX_SIZE, input.size ?? TRIAGE_SPRINT_DEFAULT_SIZE));
	const pool = triageQuestionsInScope(input)
		.map((question) => {
			const stats = input.stats?.get(question.id);
			return { question, unseen: !stats || stats.attempts === 0, lastAt: stats?.lastAt ?? "", tie: hash(`${input.seed}:${question.id}`) };
		})
		.sort((a, b) => Number(b.unseen) - Number(a.unseen) || a.lastAt.localeCompare(b.lastAt) || a.tie - b.tie || a.question.id.localeCompare(b.question.id));
	const bySubtype = new Map<TriageSubtype, number>();
	const byConcept = new Map<string, number>();
	const picked: QuestionRecord[] = [];
	const left = [...pool];
	while (picked.length < size && left.length > 0) {
		const last = picked.at(-1);
		const lastConcept = last ? conceptOf(last) : null;
		const lastSubtype = last?.triage?.subtype ?? null;
		let best = 0;
		let bestScore = Number.POSITIVE_INFINITY;
		left.forEach((item, index) => {
			const concept = conceptOf(item.question);
			const subtype = item.question.triage!.subtype;
			// Repeating the last concept or subtype weighs most, then the
			// balance so far, then the pool's order.
			const score =
				(concept === lastConcept ? 1_000_000 : 0) +
				(subtype === lastSubtype ? 100_000 : 0) +
				(bySubtype.get(subtype) ?? 0) * 1_000 +
				(byConcept.get(concept) ?? 0) * 1_000 +
				index;
			if (score < bestScore) {
				bestScore = score;
				best = index;
			}
		});
		const [chosen] = left.splice(best, 1);
		const question = chosen!.question;
		picked.push(question);
		bySubtype.set(question.triage!.subtype, (bySubtype.get(question.triage!.subtype) ?? 0) + 1);
		byConcept.set(conceptOf(question), (byConcept.get(conceptOf(question)) ?? 0) + 1);
	}
	return picked;
}

// ─── the sprint's report ────────────────────────────────────────────────────

export interface TriageSubtypeMetrics {
	subtype: TriageSubtype;
	answered: number;
	correct: number;
	medianElapsedMs: number | null;
	/** Right and within the item's target time. */
	withinTarget: number;
}

export interface TriageRunMetrics {
	answered: number;
	correct: number;
	/** correct / answered. */
	accuracy: number;
	medianElapsedMs: number | null;
	/** Right and within the target time, of the answered items. */
	withinTargetShare: number;
	/** Median time of the sprint's second half minus its first half (by
	 *  the run's order; negative is faster); from 4 answers on. */
	speedDeltaMs?: number;
	bySubtype: TriageSubtypeMetrics[];
}

function median(values: readonly number[]): number | null {
	if (values.length === 0) return null;
	const sorted = [...values].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	return Math.round(sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2);
}

/** The perceptual metrics of a run's triage answers (its last attempt per
 *  question, `own`), or null when no triage item was answered. */
export function buildTriageMetrics(
	run: Pick<QuestionRun, "questionIds">,
	questions: ReadonlyMap<string, QuestionRecord>,
	own: ReadonlyMap<string, QuestionAttempt>,
): TriageRunMetrics | null {
	const answers: Array<{ subtype: TriageSubtype; elapsedMs: number; correct: boolean; withinTarget: boolean }> = [];
	for (const questionId of run.questionIds) {
		const question = questions.get(questionId);
		const attempt = own.get(questionId);
		if (!question?.triage || !attempt) continue;
		const correct = attempt.outcome === "correct";
		answers.push({
			subtype: question.triage.subtype,
			elapsedMs: attempt.elapsedMs,
			correct,
			withinTarget: correct && attempt.elapsedMs > 0 && attempt.elapsedMs <= triageTargetMsOf(question.triage),
		});
	}
	if (answers.length === 0) return null;
	const correct = answers.filter((answer) => answer.correct).length;
	const metrics: TriageRunMetrics = {
		answered: answers.length,
		correct,
		accuracy: Math.round((correct / answers.length) * 1000) / 1000,
		medianElapsedMs: median(answers.map((answer) => answer.elapsedMs)),
		withinTargetShare: Math.round((answers.filter((answer) => answer.withinTarget).length / answers.length) * 1000) / 1000,
		bySubtype: [],
	};
	if (answers.length >= 4) {
		const half = Math.floor(answers.length / 2);
		const first = median(answers.slice(0, half).map((answer) => answer.elapsedMs));
		const second = median(answers.slice(answers.length - half).map((answer) => answer.elapsedMs));
		if (first !== null && second !== null) metrics.speedDeltaMs = second - first;
	}
	for (const subtype of TRIAGE_SUBTYPES) {
		const own = answers.filter((answer) => answer.subtype === subtype);
		if (own.length === 0) continue;
		metrics.bySubtype.push({
			subtype,
			answered: own.length,
			correct: own.filter((answer) => answer.correct).length,
			medianElapsedMs: median(own.map((answer) => answer.elapsedMs)),
			withinTarget: own.filter((answer) => answer.withinTarget).length,
		});
	}
	return metrics;
}
