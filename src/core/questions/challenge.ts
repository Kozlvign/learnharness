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
 *    concept, topics whose prerequisite was knocked out (fire.ts), fragile
 *    ones (attempted or familiar), proficient ones ready to become mastered
 *    (spaced since they became proficient), then mastered or proficient
 *    ones whose freshness is aging or due by their own R target (lowest
 *    retrievability R(t) first). Under an exam deadline (deadline.ts),
 *    what reaches the exam below its target comes first among those, by
 *    the expected gain on the day; a deadline's sprint (`deadlineId`)
 *    keeps to its scope.
 *  - The question is chosen for the topic's pending gate (gate-aware):
 *    `deriveGateSpec` reads the engine's next gate and says which format and
 *    rung a correct answer must have to move it; every eligible question
 *    (never answered, or answered long enough ago: not within a day, and not
 *    credited within 14 days) is scored on matching the gate, being new and
 *    distinct, its rung, its format and the topic being its primary one. The
 *    best one is used even when nothing matches the gate, and the topic is
 *    then reported with what its gate needs, so matching questions can be
 *    written or generated (1 click). Topics without a question are reported
 *    the same way.
 *  - A root-cause battery tests the prerequisites the radar suspects behind
 *    repeated misses on a topic, nearest first, two questions each,
 *    preferring diagnostic non-true/false questions of rung 2–3.
 *
 * Consecutive questions alternate topics where they can.
 */

import { ancestorsOf, findRootCauseSuspects, type MasteryDag } from "../mastery/dag.ts";
import { deadlinePriorities } from "../mastery/deadline.ts";
import { computeNextGate, emptyMasteryState, REPEAT_QUESTION_WINDOW_DAYS } from "../mastery/engine.ts";
import { retrievabilityTargetsOf } from "../mastery/fire.ts";
import { computeFreshness, DAY_MS, isMasterySpaced, MASTERY_SPACING_MIN_HOURS, type FreshnessCalibration } from "../mastery/freshness.ts";
import { stageRank, type MasteryDeadline, type MasteryEntityState, type MasteryGateRequirement } from "../mastery/contract.ts";
import {
	questionEntityKeys,
	type BankQuestionKind,
	type ChallengeCategory,
	type QuestionGap,
	type QuestionGateSpec,
	type QuestionRecord,
	type QuestionRunMode,
} from "./contract.ts";
import { emptyQuestionStats, type QuestionStats } from "./filter.ts";
import { errorHuntBlockedByGate, errorHuntGateKinds } from "./error-hunt.ts";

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
 *  - True for exam/challenge/triage runs (blind & interleaved).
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
	if (run.mode === "exam" || run.mode === "challenge" || run.mode === "triage") return true;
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
	/** A correct, independent, confident answer can move the entity's pending gate. */
	gateMatched: boolean;
	/** What the gate still lacks. */
	missingCodes: MasteryGateRequirement["code"][];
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
	/** The learner's calibrated FSRS curve (fsrs.ts), for the aging order. */
	calibration?: FreshnessCalibration | null;
	/** The prerequisite DAG: each entity's own R target (fire.ts). */
	dag?: MasteryDag | null;
	/** Exam deadlines (deadline.ts) and how to resolve their scopes. */
	deadlines?: readonly MasteryDeadline[];
	deadlineScopeOf?: (deadline: MasteryDeadline) => Iterable<string>;
	/** A deadline's sprint: only its scope, ordered for its exam. */
	deadlineId?: string;
}

interface Candidate {
	key: string;
	category: ChallengeCategory;
	/** Lower comes first within the category. */
	order: number;
}

/** The entities a deadline sprint keeps to, and each one's exam priority. */
function deadlineContext(input: ChallengeInput): { scope: ReadonlySet<string> | null; priorities: ReadonlyMap<string, number> } {
	const deadlines = input.deadlines ?? [];
	if (deadlines.length === 0 || !input.deadlineScopeOf) return { scope: null, priorities: new Map() };
	const sprint = input.deadlineId ? deadlines.find((deadline) => deadline.id === input.deadlineId) : undefined;
	const active = sprint ? [sprint] : deadlines;
	const priorities = deadlinePriorities(active, input.deadlineScopeOf, {
		states: input.states,
		nowMs: input.nowMs,
		calibration: input.calibration,
		dag: input.dag,
	});
	return { scope: sprint ? new Set(input.deadlineScopeOf(sprint)) : null, priorities };
}

function challengeCandidates(input: ChallengeInput): Candidate[] {
	const { states, nowMs, dayKeyOf, calibration } = input;
	const nowIso = new Date(nowMs).toISOString();
	const { scope, priorities } = deadlineContext(input);
	const out: Candidate[] = [];
	for (const state of states.values()) {
		if (scope && !scope.has(state.key)) continue;
		const freshness = computeFreshness(state, nowMs, calibration, retrievabilityTargetsOf(input.dag, state.key));
		const examPriority = priorities.get(state.key) ?? 0;
		if (state.regressedAt && stageRank(state.stage) < stageRank(state.peakStage)) {
			out.push({ key: state.key, category: "regressed", order: -Date.parse(state.regressedAt) });
		} else if (state.leechAt) {
			out.push({ key: state.key, category: "leech", order: -Date.parse(state.leechAt) });
		} else if (state.bridgedAlertAt) {
			out.push({ key: state.key, category: "linked-miss", order: -Date.parse(state.bridgedAlertAt) });
		} else if (state.prereqAlertAt) {
			out.push({ key: state.key, category: "prereq-alert", order: -Date.parse(state.prereqAlertAt) });
		} else if ((state.stage === "attempted" || state.stage === "familiar") && state.lastGradedAt) {
			out.push({ key: state.key, category: "fragile", order: -Date.parse(state.lastGradedAt) });
		} else if (state.stage === "proficient" && state.openGaps.length === 0 && state.proficientAt && isMasterySpaced(state.proficientAt, nowIso, dayKeyOf)) {
			out.push({ key: state.key, category: "ready", order: Date.parse(state.proficientAt) });
		} else if (stageRank(state.stage) >= stageRank("proficient") && examPriority > 0) {
			// Reaches an exam below its target: the biggest gain on the day first
			// (negative orders sort before every retrievability).
			out.push({ key: state.key, category: "aging", order: -examPriority });
		} else if (stageRank(state.stage) >= stageRank("proficient") && freshness && freshness.state !== "fresh") {
			// Lowest retrievability first: the closest to being forgotten.
			out.push({ key: state.key, category: "aging", order: freshness.retrievability });
		}
	}
	const rank: Record<ChallengeCategory, number> = {
		regressed: 0,
		leech: 1,
		"linked-miss": 2,
		"prereq-alert": 3,
		fragile: 4,
		ready: 5,
		aging: 6,
		prerequisite: 7,
	};
	return out.sort((a, b) => rank[a.category] - rank[b.category] || a.order - b.order || a.key.localeCompare(b.key));
}

// ─── gate-aware selection ───────────────────────────────────────────────────

/** Formats that carry the most epistemic weight, best first. */
const STRONG_KINDS: BankQuestionKind[] = ["open", "mcq"];

/** What one pending requirement asks of a question. */
interface RequirementNeed {
	minRung?: number;
	/** Open questions count from this rung (defaults to `minRung`). */
	openMinRung?: number;
	excludeTf?: boolean;
	strongKinds?: boolean;
	excludeCredited?: "proficient" | "mastered";
}

const HOUR_MS = 3_600_000;

function needOf(code: MasteryGateRequirement["code"], state: MasteryEntityState, nowMs: number): RequirementNeed | null {
	switch (code) {
		case "valid-evidence":
			// A true/false answer carries little weight on its own.
			return { strongKinds: true };
		case "evidence-points":
		case "distinct-items":
			return { strongKinds: true, excludeCredited: "proficient" };
		case "transfer-proof":
			return { minRung: 3, excludeTf: true, strongKinds: true };
		case "plan-challenge":
			// Bank questions carry no challenge intent: rung 4+, or reasoned/open rung 3+.
			return { minRung: 4, openMinRung: 3, excludeTf: true, strongKinds: true };
		case "mixed-spaced-count":
			return { excludeCredited: "mastered" };
		case "mixed-spaced-strong":
			return { minRung: 3, excludeTf: true, strongKinds: true };
		case "mixed-spaced-spacing": {
			// A day-strong success (24h+ after proficient: open, or rung 4+)
			// closes it at once; before that, any success on a second day does.
			const since = state.proficientAt ? nowMs - Date.parse(state.proficientAt) : Number.NaN;
			if (!(since >= MASTERY_SPACING_MIN_HOURS * HOUR_MS) || state.masteredSpacedDays.length >= 2) return null;
			return { minRung: 4, openMinRung: 1, excludeTf: true, strongKinds: true };
		}
		default:
			// clean-recent, close-gaps, wait-spacing: no format can move them.
			return null;
	}
}

function creditedQuestionIds(itemKeys: readonly string[]): string[] {
	return itemKeys.filter((key) => key.startsWith("q:")).map((key) => key.slice(2));
}

/**
 * What a question must be for a correct, independent, confident answer to
 * move the entity through its pending gate (the engine's `computeNextGate`):
 *  - toward familiar: open or multiple-choice, rung 1–3, over true/false;
 *  - toward proficient: transfer (non-TF, rung 3+), a plan challenge (non-TF
 *    rung 4+, or open rung 3+), or distinct items not yet credited;
 *  - toward mastered: strong out-of-context items (non-TF, rung 3+), a
 *    day-strong one (open or rung 4+) once a day has passed, items not yet
 *    credited for mastered;
 *  - mastered, or proficient waiting for spacing: a reaffirmation (non-TF,
 *    rung 3+), the only success that grows its stability.
 */
export function deriveGateSpec(state: MasteryEntityState, nowMs: number, dayKeyOf: (ms: number) => string): QuestionGateSpec {
	const gate = computeNextGate(state, nowMs, dayKeyOf);
	const missingCodes = gate.requirements.filter((requirement) => !requirement.done).map((requirement) => requirement.code);
	const reaffirm = gate.nextStage === null || missingCodes.includes("wait-spacing");
	const needs = reaffirm
		? [{ minRung: 3, excludeTf: true, strongKinds: true } satisfies RequirementNeed]
		: missingCodes.map((code) => needOf(code, state, nowMs)).filter((need): need is RequirementNeed => need !== null);

	let minRung: number | undefined;
	let openMinRung: number | undefined;
	for (const need of needs) {
		if (need.minRung === undefined) continue;
		minRung = Math.max(minRung ?? 0, need.minRung);
		openMinRung = Math.max(openMinRung ?? 0, need.openMinRung ?? need.minRung);
	}
	const excludeTf = needs.some((need) => need.excludeTf);
	const credited = new Set<string>();
	for (const need of needs) {
		if (need.excludeCredited === "proficient") for (const id of creditedQuestionIds(state.proficientDistinctItems)) credited.add(id);
		if (need.excludeCredited === "mastered") for (const id of creditedQuestionIds(state.masteredSpacedItems)) credited.add(id);
	}
	return {
		nextStage: gate.nextStage,
		missingCodes,
		...(minRung !== undefined ? { minRung } : {}),
		...(openMinRung !== undefined && minRung !== undefined && openMinRung < minRung ? { openMinRung } : {}),
		...(gate.nextStage === "familiar" ? { maxRung: 3 } : {}),
		preferredKinds: needs.some((need) => need.strongKinds) || needs.length === 0 ? [...STRONG_KINDS, ...errorHuntGateKinds(state.stage, minRung)] : [],
		...(excludeTf ? { excludeKinds: ["tf"] as BankQuestionKind[] } : {}),
		...(credited.size > 0 ? { excludeQuestionIds: [...credited].sort() } : {}),
	};
}

/** The spec a root-cause battery probes a suspected prerequisite with:
 *  diagnostic non-true/false questions, rung 2–3 preferred. */
export function diagnosticGateSpec(state: MasteryEntityState, nowMs: number, dayKeyOf: (ms: number) => string): QuestionGateSpec {
	const gate = computeNextGate(state, nowMs, dayKeyOf);
	return {
		nextStage: gate.nextStage,
		missingCodes: gate.requirements.filter((requirement) => !requirement.done).map((requirement) => requirement.code),
		minRung: 2,
		maxRung: 3,
		preferredKinds: [...STRONG_KINDS],
		excludeKinds: ["tf"],
	};
}

/** Whether a correct answer to `question` can move the gate `spec` describes
 *  (a triage item moves nothing past familiar; triage.ts). */
export function questionMatchesGate(question: Pick<QuestionRecord, "id" | "kind" | "rung"> & Partial<Pick<QuestionRecord, "triage">>, spec: QuestionGateSpec): boolean {
	if (question.triage && spec.nextStage !== "attempted" && spec.nextStage !== "familiar") return false;
	if (spec.excludeKinds?.includes(question.kind) || errorHuntBlockedByGate(question.kind, spec.nextStage)) return false;
	if (spec.excludeQuestionIds?.includes(question.id)) return false;
	const min = question.kind === "open" || question.kind === "error_hunt" ? (spec.openMinRung ?? spec.minRung) : spec.minRung;
	return min === undefined || (question.rung ?? 0) >= min;
}

/** Scores of `scoreQuestionForGate` (an information-value heuristic). */
export const GATE_SCORE = { gate: 100, unseen: 40, distinct: 25, rung: 20, format: 15, primary: 10 } as const;

export interface GateScore {
	score: number;
	matchesGate: boolean;
}

/**
 * How much a question would tell about, and move, the entity's gate:
 * matching the gate first, then never answered, distinct from the items
 * already credited, a rung on target (no extreme jump above the highest rung
 * shown), a preferred format, and the entity being its primary topic.
 */
export function scoreQuestionForGate(
	question: QuestionRecord,
	entityKey: string,
	state: Pick<MasteryEntityState, "highestRung">,
	spec: QuestionGateSpec,
	stats: QuestionStats,
): GateScore {
	const matchesGate = questionMatchesGate(question, spec);
	let score = matchesGate ? GATE_SCORE.gate : 0;
	if (stats.attempts === 0) score += GATE_SCORE.unseen;
	if (!spec.excludeQuestionIds?.includes(question.id)) score += GATE_SCORE.distinct;
	const floor = (question.kind === "open" || question.kind === "error_hunt" ? (spec.openMinRung ?? spec.minRung) : spec.minRung) ?? 1;
	const ceiling = spec.maxRung ?? Math.max(floor, (state.highestRung ?? 2) + 1);
	if (typeof question.rung === "number" && question.rung >= floor && question.rung <= ceiling) score += GATE_SCORE.rung;
	if (spec.preferredKinds.includes(question.kind)) score += GATE_SCORE.format;
	if (primaryKeyOf(question) === entityKey) score += GATE_SCORE.primary;
	return { score, matchesGate };
}

interface QuestionChoice {
	question?: QuestionRecord;
	/** The pool had a never-answered question. */
	unseen: boolean;
	/** The entity has any (live) linked question at all. */
	any: boolean;
	matchesGate: boolean;
}

/** The best question for an entity's gate, or why there is none. */
function questionFor(
	key: string,
	spec: QuestionGateSpec,
	state: Pick<MasteryEntityState, "highestRung">,
	byEntity: ReadonlyMap<string, QuestionRecord[]>,
	stats: ReadonlyMap<string, QuestionStats>,
	taken: ReadonlySet<string>,
	nowMs: number,
): QuestionChoice {
	const linked = (byEntity.get(key) ?? []).filter((question) => !taken.has(question.id));
	const any = (byEntity.get(key) ?? []).length > 0;
	const pool = linked.filter((question) => {
		const { attempts, lastAt, lastCreditedAt } = stats.get(question.id) ?? emptyQuestionStats();
		if (attempts === 0) return true;
		if (lastAt === undefined || nowMs - Date.parse(lastAt) < CHALLENGE_REPEAT_AFTER_MS) return false;
		// A right answer the ledger would not credit again moves nothing.
		return lastCreditedAt === undefined || nowMs - Date.parse(lastCreditedAt) >= REPEAT_QUESTION_WINDOW_DAYS * DAY_MS;
	});
	const unseen = pool.some((question) => (stats.get(question.id) ?? emptyQuestionStats()).attempts === 0);
	const ranked = pool
		.map((question) => {
			const questionStats = stats.get(question.id) ?? emptyQuestionStats();
			// Never answered: oldest first; repeats: answered longest ago first.
			const age = questionStats.attempts === 0 ? question.createdAt : (questionStats.lastAt ?? "");
			return { question, age, ...scoreQuestionForGate(question, key, state, spec, questionStats) };
		})
		.sort((a, b) => b.score - a.score || a.age.localeCompare(b.age) || a.question.id.localeCompare(b.question.id));
	const best = ranked[0];
	return { ...(best ? { question: best.question } : {}), unseen, any, matchesGate: best?.matchesGate ?? false };
}

/** The gap to report for an entity's choice, if any (one per entity: a
 *  question that cannot move the gate says more than a repeat). */
function gapOf(key: string, category: ChallengeCategory, choice: QuestionChoice, gateSpec: QuestionGateSpec): QuestionGap | null {
	if (!choice.any) return { entityKey: key, reason: "no-questions", category, gateSpec };
	if (choice.question && !choice.matchesGate) return { entityKey: key, reason: "no-gate-matching-questions", category, gateSpec };
	if (!choice.unseen) return { entityKey: key, reason: "no-unseen-questions", category, gateSpec };
	return null;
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
	for (const candidate of challengeCandidates(input)) {
		if (picks.length >= size) break;
		const state = input.states.get(candidate.key) ?? emptyMasteryState(candidate.key);
		const spec = deriveGateSpec(state, input.nowMs, input.dayKeyOf);
		const found = questionFor(candidate.key, spec, state, byEntity, input.stats, taken, input.nowMs);
		// Gaps are reported only while the battery still has room, so the
		// list stays short.
		const gap = gapOf(candidate.key, candidate.category, found, spec);
		if (gap && gaps.length < size) gaps.push(gap);
		if (!found.question) continue;
		taken.add(found.question.id);
		picks.push({
			questionId: found.question.id,
			entityKey: candidate.key,
			category: candidate.category,
			gateMatched: found.matchesGate,
			missingCodes: spec.missingCodes,
		});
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
	const report = findRootCauseSuspects(input.states, input.dag, input.nowMs, { calibration: input.calibration }).find(
		(item) => item.entityKey === input.entityKey,
	);
	// Without a radar report, every weak ancestor is a suspect.
	const suspects = report
		? report.suspects.map((suspect) => suspect.key)
		: ancestorsOf(input.dag, input.entityKey).filter(({ key }) => {
				const state = input.states.get(key);
				if (!state || stageRank(state.stage) < stageRank("proficient")) return true;
				return computeFreshness(state, input.nowMs, input.calibration, retrievabilityTargetsOf(input.dag, key))?.state === "due";
			}).map(({ key }) => key);
	const byEntity = questionsByEntity(input.questions);
	const taken = new Set<string>();
	const picks: ChallengePick[] = [];
	const gaps: QuestionGap[] = [];
	for (const key of suspects) {
		if (picks.length >= size) break;
		const state = input.states.get(key) ?? emptyMasteryState(key);
		const spec = diagnosticGateSpec(state, input.nowMs, input.dayKeyOf);
		for (let added = 0; added < ROOT_CAUSE_PER_SUSPECT && picks.length < size; added++) {
			const found = questionFor(key, spec, state, byEntity, input.stats, taken, input.nowMs);
			const gap = added === 0 ? gapOf(key, "prerequisite", found, spec) : null;
			if (gap) gaps.push(gap);
			if (!found.question) break;
			taken.add(found.question.id);
			picks.push({ questionId: found.question.id, entityKey: key, category: "prerequisite", gateMatched: found.matchesGate, missingCodes: spec.missingCodes });
		}
	}
	return { picks: orderPicks(picks, input.questions), gaps };
}
