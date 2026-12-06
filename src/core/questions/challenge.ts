/**
 * Assembling runs (fork feature, docs/questions-and-mastery.md):
 * deterministic, no model.
 *
 *  - A run is in a mixed context when its questions span more than one
 *    topic: which idea applies is not given away (the ledger's rule for
 *    reaching mastered).
 *  - An exam samples the filtered questions with a seeded shuffle.
 *  - A mastery challenge picks one question per topic, in this order:
 *    topics that regressed, flashcard leeches, topics missed in a linked
 *    concept, fragile ones (attempted or familiar), proficient ones ready to
 *    become mastered (spaced since they became proficient), then mastered
 *    or proficient ones whose freshness is aging or due.
 *  - The question is the one that can move the topic's next gate
 *    (`scoreQuestionForEntity`): rung 3+ for a transfer proof, rung 4+ or
 *    open for a plan challenge or a strong spaced success, rung 2–3 with
 *    hints to rebuild a slipped or shaky topic, application for a leech,
 *    contrast after a confident or discrimination miss. A question never
 *    answered wins a tie; a repeat must be older than a day, and not
 *    answered right within 14 days (the ledger would not credit it).
 *  - Topics left without a usable question, or with only questions that
 *    cannot meet their gate (`no-qualifying-rung`, with the rung and kind
 *    to write), are reported, so questions can be written or generated.
 *  - A root-cause battery tests the prerequisites the radar suspects behind
 *    repeated misses on a topic, nearest first, two questions each.
 *
 * Consecutive questions alternate topics where they can.
 */

import { ancestorsOf, findRootCauseSuspects, type MasteryDag } from "../mastery/dag.ts";
import { computeNextGate, REPEAT_QUESTION_WINDOW_DAYS } from "../mastery/engine.ts";
import { computeFreshness, DAY_MS, isMasterySpaced } from "../mastery/freshness.ts";
import { stageRank, type MasteryEntityState, type MasteryNextGate } from "../mastery/contract.ts";
import {
	questionEntityKeys,
	type BankQuestionKind,
	type ChallengeCategory,
	type QuestionGap,
	type QuestionRecord,
	type QuestionRunMode,
} from "./contract.ts";
import { emptyQuestionStats, type QuestionStats } from "./filter.ts";

/** A repeat must be older than this to be used again (and, when it was
 *  answered right, older than the ledger's 14-day repeat window). */
export const CHALLENGE_REPEAT_AFTER_MS = 24 * 3_600_000;
export const CHALLENGE_DEFAULT_SIZE = 8;
export const ROOT_CAUSE_PER_SUSPECT = 2;

/** The key a question is grouped by: its topic, else its first link. */
export function primaryKeyOf(question: Pick<QuestionRecord, "id" | "topicId" | "links">): string {
	return questionEntityKeys(question)[0] ?? `question:${question.id}`;
}

/** Whether a run spans enough distinct topics to test out of context:
 *  exam & challenge interleave across ≥ 2 topics; a drill needs ≥ 3 topics. */
export function runMixedContext(
	questions: ReadonlyArray<Pick<QuestionRecord, "id" | "topicId" | "links">>,
	mode: QuestionRunMode = "exam",
): boolean {
	const distinct = new Set(questions.map(primaryKeyOf)).size;
	if (mode === "drill") return distinct >= 3;
	return distinct > 1;
}

/**
 * Per-question genuine mixed context:
 *  - False if the run isn't mixed or the learner revealed the hidden topic.
 *  - True for exam/challenge runs (blind & interleaved).
 *  - For sequential drills/root_cause, true only when the previous question
 *    came from a different primary topic (so blocked runs never fake interleaving).
 */
export function questionMixedContext(
	run: { mode: QuestionRunMode; mixedContext: boolean },
	questions: ReadonlyArray<Pick<QuestionRecord, "id" | "topicId" | "links">>,
	questionId: string,
	topicRevealed = false,
): boolean {
	if (!run.mixedContext || topicRevealed) return false;
	if (run.mode === "exam" || run.mode === "challenge") return true;
	const idx = questions.findIndex((q) => q.id === questionId);
	if (idx <= 0) return true;
	return primaryKeyOf(questions[idx]!) !== primaryKeyOf(questions[idx - 1]!);
}

function hashSeed(seed: string): number {
	let h = 2166136261;
	for (let i = 0; i < seed.length; i++) {
		h ^= seed.charCodeAt(i);
		h = Math.imul(h, 16777619);
	}
	return h >>> 0;
}

/** mulberry32: a small seeded generator, so a run can be reproduced. */
function seededRandom(seed: string): () => number {
	let a = hashSeed(seed);
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** A seeded shuffle (Fisher–Yates). */
export function seededShuffle<T>(items: readonly T[], seed: string): T[] {
	const out = [...items];
	const random = seededRandom(seed);
	for (let i = out.length - 1; i > 0; i--) {
		const j = Math.floor(random() * (i + 1));
		[out[i], out[j]] = [out[j]!, out[i]!];
	}
	return out;
}

/** Reorder so consecutive questions come from different topics where the
 *  mix allows; the order within a topic is kept. */
export function interleaveByTopic<T extends Pick<QuestionRecord, "id" | "topicId" | "links">>(questions: readonly T[]): T[] {
	const groups = new Map<string, T[]>();
	for (const question of questions) {
		const key = primaryKeyOf(question);
		const group = groups.get(key) ?? [];
		group.push(question);
		groups.set(key, group);
	}
	const out: T[] = [];
	let previous: string | null = null;
	while (out.length < questions.length) {
		// The largest remaining group other than the previous one (the
		// previous one only when nothing else is left).
		const open = [...groups].filter(([, group]) => group.length > 0);
		const others = open.filter(([key]) => key !== previous);
		let best: [string, T[]] | undefined;
		for (const entry of others.length > 0 ? others : open) if (!best || entry[1].length > best[1].length) best = entry;
		if (!best) break;
		out.push(best[1].shift()!);
		previous = best[0];
	}
	return out;
}

/** An exam: `size` of the filtered questions, sampled with the run's seed. */
export function sampleExam(questions: readonly QuestionRecord[], size: number, seed: string): QuestionRecord[] {
	return seededShuffle(questions, seed).slice(0, Math.max(1, size));
}

export interface ChallengePick {
	questionId: string;
	entityKey: string;
	category: ChallengeCategory;
}

export interface ChallengeResult {
	picks: ChallengePick[];
	gaps: QuestionGap[];
}

export interface ChallengeInput {
	questions: readonly QuestionRecord[];
	stats: ReadonlyMap<string, QuestionStats>;
	states: ReadonlyMap<string, MasteryEntityState>;
	nowMs: number;
	dayKeyOf: (ms: number) => string;
	size?: number;
}

interface Candidate {
	key: string;
	category: ChallengeCategory;
	/** Lower comes first within the category. */
	order: number;
}

function challengeCandidates(states: ReadonlyMap<string, MasteryEntityState>, nowMs: number, dayKeyOf: (ms: number) => string): Candidate[] {
	const nowIso = new Date(nowMs).toISOString();
	const out: Candidate[] = [];
	for (const state of states.values()) {
		const freshness = computeFreshness(state, nowMs);
		if (state.regressedAt && stageRank(state.stage) < stageRank(state.peakStage)) {
			out.push({ key: state.key, category: "regressed", order: -Date.parse(state.regressedAt) });
		} else if (state.leechAt) {
			out.push({ key: state.key, category: "leech", order: -Date.parse(state.leechAt) });
		} else if (state.bridgedAlertAt) {
			out.push({ key: state.key, category: "linked-miss", order: -Date.parse(state.bridgedAlertAt) });
		} else if ((state.stage === "attempted" || state.stage === "familiar") && state.lastGradedAt) {
			out.push({ key: state.key, category: "fragile", order: -Date.parse(state.lastGradedAt) });
		} else if (state.stage === "proficient" && state.openGaps.length === 0 && state.proficientAt && isMasterySpaced(state.proficientAt, nowIso, dayKeyOf)) {
			out.push({ key: state.key, category: "ready", order: Date.parse(state.proficientAt) });
		} else if (stageRank(state.stage) >= stageRank("proficient") && freshness && freshness.state !== "fresh") {
			out.push({ key: state.key, category: "aging", order: -(freshness.elapsedDays / Math.max(freshness.halfLifeDays, 0.001)) });
		}
	}
	const rank: Record<ChallengeCategory, number> = { regressed: 0, leech: 1, "linked-miss": 2, fragile: 3, ready: 4, aging: 5, prerequisite: 6 };
	return out.sort((a, b) => rank[a.category] - rank[b.category] || a.order - b.order || a.key.localeCompare(b.key));
}

// ─── gate-aware question choice ─────────────────────────────────────────────

/**
 * What an answer must be to move a topic's next gate, as a bank question
 * can show it (the ledger's own rules, engine.ts):
 *  - `transfer`: a transfer proof, for familiar → proficient (non-T/F, rung 3+);
 *  - `plan-challenge`: a plan node's challenge (non-T/F, rung 4+, or open at rung 3+);
 *  - `strong`: a strong spaced success, for proficient → mastered (non-T/F, rung 3+);
 *  - `day-strong`: the spacing's strong success (non-T/F, open or rung 4+).
 * A question without a rung shows no rung.
 */
export type GateQuestionNeed = "transfer" | "plan-challenge" | "strong" | "day-strong";

/** The needs of the gate's open requirements. */
export function gateQuestionNeeds(gate: Pick<MasteryNextGate, "requirements"> | null | undefined): GateQuestionNeed[] {
	const needs: GateQuestionNeed[] = [];
	for (const requirement of gate?.requirements ?? []) {
		if (requirement.done) continue;
		if (requirement.code === "transfer-proof") needs.push("transfer");
		else if (requirement.code === "plan-challenge") needs.push("plan-challenge");
		else if (requirement.code === "mixed-spaced-strong") needs.push("strong");
		else if (requirement.code === "mixed-spaced-spacing") needs.push("day-strong");
	}
	return needs;
}

/** Whether an answer to the question could meet the need. */
export function questionMeetsNeed(question: Pick<QuestionRecord, "kind" | "rung">, need: GateQuestionNeed): boolean {
	if (question.kind === "tf") return false;
	const rung = question.rung ?? 0;
	if (need === "transfer" || need === "strong") return rung >= 3;
	if (need === "plan-challenge") return rung >= 4 || (question.kind === "open" && rung >= 3);
	return question.kind === "open" || rung >= 4;
}

/** The questions to write for a gate: the lowest rung and the kind. */
export interface QuestionNeedSpec {
	minRung: number;
	preferredKind: BankQuestionKind;
}

/** The lowest rung and the kind of question that meet these needs (null
 *  when any question does). An open rung-4 question meets them all. */
export function questionNeedSpec(needs: readonly GateQuestionNeed[]): QuestionNeedSpec | null {
	if (needs.length === 0) return null;
	if (needs.includes("plan-challenge") || needs.includes("day-strong")) return { minRung: 4, preferredKind: "open" };
	return { minRung: 3, preferredKind: "mcq" };
}

/** The topic a question is chosen for. */
export interface ChallengeTarget {
	/** Absent for a topic with no evidence (a suspected prerequisite). */
	state?: MasteryEntityState;
	gate: MasteryNextGate | null;
	category: ChallengeCategory;
}

/** A slipped back or shaky topic is rebuilt step by step, not pushed to its gate. */
function rebuilds(target: ChallengeTarget): boolean {
	return target.category === "regressed" || !target.state || target.state.stage === "not_started" || target.state.stage === "attempted";
}

function hasDistractorExplanations(question: Pick<QuestionRecord, "kind" | "options">): boolean {
	return question.kind === "mcq" && (question.options ?? []).some((option) => !option.correct && Boolean(option.explanation?.trim()));
}

/**
 * How much answering the question can do for the topic now (higher is
 * better; docs/questions-and-mastery.md, "Runs"):
 *  - toward the next gate: +40 when it meets every open need, +20 when it
 *    meets some, −50 for true/false or rung 1–2 while a need is open;
 *  - rebuilding (slipped back, attempted, never shown): +20 for rung 2–3
 *    with hints, +10 for rung 2–3 without;
 *  - after a confident or discrimination miss: +15 for multiple choice with
 *    explained distractors or a rung-3+ question;
 *  - a flashcard leech: +20 for a rung-3+ application;
 *  - never answered: +10.
 */
export function scoreQuestionForEntity(
	question: Pick<QuestionRecord, "kind" | "rung" | "hints" | "options">,
	target: ChallengeTarget,
	stats?: Pick<QuestionStats, "attempts">,
): number {
	let score = 0;
	const rung = question.rung;
	const applied = question.kind !== "tf" && (rung ?? 0) >= 3;
	if (rebuilds(target)) {
		if (rung !== undefined && rung >= 2 && rung <= 3) score += question.hints.length > 0 ? 20 : 10;
	} else {
		const needs = gateQuestionNeeds(target.gate);
		if (needs.length > 0) {
			const met = needs.filter((need) => questionMeetsNeed(question, need)).length;
			score += met === needs.length ? 40 : met > 0 ? 20 : 0;
			if (question.kind === "tf" || (rung !== undefined && rung <= 2)) score -= 50;
		}
	}
	const state = target.state;
	if (state && (state.overconfidentMissAt || (state.missClasses.discrimination ?? 0) > 0) && (hasDistractorExplanations(question) || applied)) score += 15;
	if (state?.leechAt && applied) score += 20;
	if ((stats?.attempts ?? 0) === 0) score += 10;
	return score;
}

interface QuestionChoice {
	question?: QuestionRecord;
	/** A usable question was never answered. */
	unseen: boolean;
	/** The topic has questions at all. */
	any: boolean;
	/** The rung and kind its gate needs, when no question meets it. */
	unqualified: QuestionNeedSpec | null;
	/** Questions meeting the gate exist, but none is usable now. */
	qualifiedUsedUp: boolean;
}

/** The best usable question for a topic, or why there is none. Usable:
 *  never answered, or a repeat older than a day that the ledger would
 *  credit again. */
function questionFor(
	key: string,
	byEntity: ReadonlyMap<string, QuestionRecord[]>,
	stats: ReadonlyMap<string, QuestionStats>,
	taken: ReadonlySet<string>,
	nowMs: number,
	target: ChallengeTarget,
): QuestionChoice {
	const all = byEntity.get(key) ?? [];
	const usable: Array<{ question: QuestionRecord; unseen: boolean; score: number; lastAt: string }> = [];
	for (const question of all) {
		if (taken.has(question.id)) continue;
		const stat = stats.get(question.id) ?? emptyQuestionStats();
		const unseen = stat.attempts === 0;
		if (!unseen) {
			if (stat.lastAt === undefined || nowMs - Date.parse(stat.lastAt) < CHALLENGE_REPEAT_AFTER_MS) continue;
			// A right answer the ledger would not credit again moves nothing.
			if (stat.lastCreditedAt !== undefined && nowMs - Date.parse(stat.lastCreditedAt) < REPEAT_QUESTION_WINDOW_DAYS * DAY_MS) continue;
		}
		usable.push({ question, unseen, score: scoreQuestionForEntity(question, target, stat), lastAt: stat.lastAt ?? "" });
	}
	usable.sort(
		(a, b) =>
			b.score - a.score ||
			Number(b.unseen) - Number(a.unseen) ||
			(a.unseen ? a.question.createdAt.localeCompare(b.question.createdAt) : a.lastAt.localeCompare(b.lastAt)) ||
			a.question.id.localeCompare(b.question.id),
	);
	// The gate's hard needs (the spacing's strong success can also come
	// from another study day): no question meets them, or none usable does.
	const hard = rebuilds(target) ? [] : gateQuestionNeeds(target.gate).filter((need) => need !== "day-strong");
	const qualifies = (question: QuestionRecord) => hard.every((need) => questionMeetsNeed(question, need));
	const unqualified = all.length > 0 && hard.length > 0 && !all.some(qualifies) ? questionNeedSpec(gateQuestionNeeds(target.gate)) : null;
	const qualifiedUsedUp = !unqualified && hard.length > 0 && !usable.some((entry) => qualifies(entry.question));
	return { question: usable[0]?.question, unseen: usable.some((entry) => entry.unseen), any: all.length > 0, unqualified, qualifiedUsedUp };
}

/** The gap a topic leaves, if any: no question at all, none that can meet
 *  its gate (only with `gate`: a challenge, not a prerequisite check), or
 *  none never answered (or none usable that meets the gate). */
function gapOf(key: string, category: ChallengeCategory, found: QuestionChoice, gate: boolean): QuestionGap | null {
	if (!found.any) return { entityKey: key, reason: "no-questions", category };
	if (gate && found.unqualified) return { entityKey: key, reason: "no-qualifying-rung", category, ...found.unqualified };
	if (!found.unseen || (gate && found.qualifiedUsedUp)) return { entityKey: key, reason: "no-unseen-questions", category };
	return null;
}

/** A run's gaps for the screen: the topics with no usable question, then
 *  one group per rung and kind their gates need. */
export function groupQuestionGaps(gaps: readonly QuestionGap[]): Array<{ spec: QuestionNeedSpec | null; gaps: QuestionGap[] }> {
	const groups = new Map<string, { spec: QuestionNeedSpec | null; gaps: QuestionGap[] }>();
	for (const gap of gaps) {
		const spec = gap.reason === "no-qualifying-rung" && gap.minRung && gap.preferredKind ? { minRung: gap.minRung, preferredKind: gap.preferredKind } : null;
		const id = spec ? `${spec.minRung}:${spec.preferredKind}` : "";
		const group = groups.get(id) ?? { spec, gaps: [] };
		group.gaps.push(gap);
		groups.set(id, group);
	}
	return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, group]) => group);
}

function targetOf(state: MasteryEntityState | undefined, category: ChallengeCategory, nowMs: number, dayKeyOf: (ms: number) => string): ChallengeTarget {
	return { ...(state ? { state } : {}), gate: state ? computeNextGate(state, nowMs, dayKeyOf) : null, category };
}

function questionsByEntity(questions: readonly QuestionRecord[]): Map<string, QuestionRecord[]> {
	const out = new Map<string, QuestionRecord[]>();
	for (const question of questions) {
		if (question.archived) continue;
		for (const key of questionEntityKeys(question)) {
			const list = out.get(key) ?? [];
			list.push(question);
			out.set(key, list);
		}
	}
	return out;
}

function orderPicks(picks: ChallengePick[], questions: readonly QuestionRecord[]): ChallengePick[] {
	const byId = new Map(questions.map((question) => [question.id, question]));
	const ordered = interleaveByTopic(picks.map((pick) => byId.get(pick.questionId)!).filter(Boolean));
	const byQuestion = new Map(picks.map((pick) => [pick.questionId, pick]));
	return ordered.map((question) => byQuestion.get(question.id)!);
}

/** A short mixed battery over what most needs consolidating. */
export function buildMasteryChallenge(input: ChallengeInput): ChallengeResult {
	const size = Math.max(1, input.size ?? CHALLENGE_DEFAULT_SIZE);
	const byEntity = questionsByEntity(input.questions);
	const taken = new Set<string>();
	const picks: ChallengePick[] = [];
	const gaps: QuestionGap[] = [];
	for (const candidate of challengeCandidates(input.states, input.nowMs, input.dayKeyOf)) {
		if (picks.length >= size) break;
		const target = targetOf(input.states.get(candidate.key), candidate.category, input.nowMs, input.dayKeyOf);
		const found = questionFor(candidate.key, byEntity, input.stats, taken, input.nowMs, target);
		// Gaps are reported only while the battery still has room, so the
		// list stays short.
		const gap = gapOf(candidate.key, candidate.category, found, true);
		if (gap && gaps.length < size) gaps.push(gap);
		if (!found.question) continue;
		taken.add(found.question.id);
		picks.push({ questionId: found.question.id, entityKey: candidate.key, category: candidate.category });
	}
	return { picks: orderPicks(picks, input.questions), gaps };
}

export interface RootCauseInput extends ChallengeInput {
	dag: MasteryDag;
	entityKey: string;
}

/** The prerequisites behind a topic's misses, tested two questions each. */
export function buildRootCauseBattery(input: RootCauseInput): ChallengeResult {
	const size = Math.max(1, input.size ?? CHALLENGE_DEFAULT_SIZE);
	const report = findRootCauseSuspects(input.states, input.dag, input.nowMs).find((item) => item.entityKey === input.entityKey);
	// Without a radar report, every weak ancestor is a suspect.
	const suspects = report
		? report.suspects.map((suspect) => suspect.key)
		: ancestorsOf(input.dag, input.entityKey).filter(({ key }) => {
				const state = input.states.get(key);
				if (!state || stageRank(state.stage) < stageRank("proficient")) return true;
				return computeFreshness(state, input.nowMs)?.state === "due";
			}).map(({ key }) => key);
	const byEntity = questionsByEntity(input.questions);
	const taken = new Set<string>();
	const picks: ChallengePick[] = [];
	const gaps: QuestionGap[] = [];
	for (const key of suspects) {
		if (picks.length >= size) break;
		const target = targetOf(input.states.get(key), "prerequisite", input.nowMs, input.dayKeyOf);
		for (let added = 0; added < ROOT_CAUSE_PER_SUSPECT && picks.length < size; added++) {
			const found = questionFor(key, byEntity, input.stats, taken, input.nowMs, target);
			const gap = added === 0 ? gapOf(key, "prerequisite", found, false) : null;
			if (gap) gaps.push(gap);
			if (!found.question) break;
			taken.add(found.question.id);
			picks.push({ questionId: found.question.id, entityKey: key, category: "prerequisite" });
		}
	}
	return { picks: orderPicks(picks, input.questions), gaps };
}
