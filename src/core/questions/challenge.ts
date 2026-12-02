/**
 * Assembling runs (fork feature, docs/questions-and-mastery.md):
 * deterministic, no model.
 *
 *  - A run is in a mixed context when its questions span more than one
 *    topic: which idea applies is not given away (the ledger's rule for
 *    reaching mastered).
 *  - An exam samples the filtered questions with a seeded shuffle.
 *  - A mastery challenge picks one question per topic, in this order:
 *    topics that regressed, fragile ones (attempted or familiar), proficient
 *    ones ready to become mastered (spaced since they became proficient),
 *    then mastered or proficient ones whose freshness is aging or due. A
 *    question never answered is preferred; else the one answered longest
 *    ago (not within a day, and not answered right within 14 days: the
 *    ledger would not credit it). Topics left without a fresh question are
 *    reported, so new questions can be written or generated for them.
 *  - A root-cause battery tests the prerequisites the radar suspects behind
 *    repeated misses on a topic, nearest first, two questions each.
 *
 * Consecutive questions alternate topics where they can.
 */

import { ancestorsOf, findRootCauseSuspects, type MasteryDag } from "../mastery/dag.ts";
import { REPEAT_QUESTION_WINDOW_DAYS } from "../mastery/engine.ts";
import { computeFreshness, DAY_MS, isMasterySpaced } from "../mastery/freshness.ts";
import { stageRank, type MasteryEntityState } from "../mastery/contract.ts";
import { questionEntityKeys, type ChallengeCategory, type QuestionGap, type QuestionRecord, type QuestionRunMode } from "./contract.ts";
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
		} else if ((state.stage === "attempted" || state.stage === "familiar") && state.lastGradedAt) {
			out.push({ key: state.key, category: "fragile", order: -Date.parse(state.lastGradedAt) });
		} else if (state.stage === "proficient" && state.openGaps.length === 0 && state.proficientAt && isMasterySpaced(state.proficientAt, nowIso, dayKeyOf)) {
			out.push({ key: state.key, category: "ready", order: Date.parse(state.proficientAt) });
		} else if (stageRank(state.stage) >= stageRank("proficient") && freshness && freshness.state !== "fresh") {
			out.push({ key: state.key, category: "aging", order: -(freshness.elapsedDays / Math.max(freshness.halfLifeDays, 0.001)) });
		}
	}
	const rank: Record<ChallengeCategory, number> = { regressed: 0, fragile: 1, ready: 2, aging: 3, prerequisite: 4 };
	return out.sort((a, b) => rank[a.category] - rank[b.category] || a.order - b.order || a.key.localeCompare(b.key));
}

/** The best question for an entity, or why there is none. */
function questionFor(
	key: string,
	byEntity: ReadonlyMap<string, QuestionRecord[]>,
	stats: ReadonlyMap<string, QuestionStats>,
	taken: ReadonlySet<string>,
	nowMs: number,
): { question?: QuestionRecord; unseen: boolean; any: boolean } {
	const linked = (byEntity.get(key) ?? []).filter((question) => !taken.has(question.id));
	const any = (byEntity.get(key) ?? []).length > 0;
	const unseen = linked.filter((question) => (stats.get(question.id) ?? emptyQuestionStats()).attempts === 0).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
	if (unseen.length > 0) return { question: unseen[0], unseen: true, any };
	const repeats = linked
		.filter((question) => {
			const { lastAt, lastCreditedAt } = stats.get(question.id) ?? emptyQuestionStats();
			if (lastAt === undefined || nowMs - Date.parse(lastAt) < CHALLENGE_REPEAT_AFTER_MS) return false;
			// A right answer the ledger would not credit again moves nothing.
			return lastCreditedAt === undefined || nowMs - Date.parse(lastCreditedAt) >= REPEAT_QUESTION_WINDOW_DAYS * DAY_MS;
		})
		.sort((a, b) => (stats.get(a.id)?.lastAt ?? "").localeCompare(stats.get(b.id)?.lastAt ?? "") || a.id.localeCompare(b.id));
	return { question: repeats[0], unseen: false, any };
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
		const found = questionFor(candidate.key, byEntity, input.stats, taken, input.nowMs);
		if (!found.any) {
			// Topics with no question at all are reported only while the
			// battery still has room, so the list stays short.
			if (gaps.length < size) gaps.push({ entityKey: candidate.key, reason: "no-questions", category: candidate.category });
			continue;
		}
		if (!found.unseen && gaps.length < size) gaps.push({ entityKey: candidate.key, reason: "no-unseen-questions", category: candidate.category });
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
		for (let added = 0; added < ROOT_CAUSE_PER_SUSPECT && picks.length < size; added++) {
			const found = questionFor(key, byEntity, input.stats, taken, input.nowMs);
			if (added === 0 && !found.any) gaps.push({ entityKey: key, reason: "no-questions", category: "prerequisite" });
			else if (added === 0 && !found.unseen) gaps.push({ entityKey: key, reason: "no-unseen-questions", category: "prerequisite" });
			if (!found.question) break;
			taken.add(found.question.id);
			picks.push({ questionId: found.question.id, entityKey: key, category: "prerequisite" });
		}
	}
	return { picks: orderPicks(picks, input.questions), gaps };
}
