/**
 * Exam deadlines (fork feature, docs/questions-and-mastery.md, "Exam
 * deadlines"): given a day T (an exam), which reviews today most raise the
 * expected retrievability E[R(T)] on that day. Pure, deterministic,
 * browser-safe.
 *
 *  - The exam is at 09:00 local time on its day.
 *  - For each entity with a memory state (familiar or above) in the
 *    deadline's scope: R at the exam if nothing is reviewed (`rAtExam`), and
 *    if a successful review happened now (`rAtExamIfReviewed`: one FSRS
 *    `good` step, then the curve read from now). The marginal gain is the
 *    difference.
 *  - The reviews worth doing are the ones that reach the exam below the
 *    deadline's target R; they are ordered by marginal gain weighted by
 *    centrality (fundamentals 1.35, intermediate 1.0, leaves 0.8). What
 *    already reaches the exam above target is left alone.
 */

import {
	DEADLINE_TARGET_R_DEFAULT,
	stageRank,
	type MasteryDeadline,
	type MasteryEntityState,
} from "./contract.ts";
import type { MasteryDag } from "./dag.ts";
import { centralityProfileOf, type CentralityTier } from "./fire.ts";
import { DAY_MS, stabilityOf, type FreshnessCalibration } from "./freshness.ts";
import {
	FSRS_DEFAULT_DECAY,
	FSRS_DEFAULT_DIFFICULTY,
	FSRS_DEFAULT_STABILITY_SCALE,
	retrievabilityAt,
	stabilityAfterSuccess,
} from "./fsrs.ts";

/** The exam's hour on its day, local time. */
export const DEADLINE_EXAM_HOUR = 9;
/** How much a review of each tier counts toward the exam. */
export const DEADLINE_CENTRALITY_WEIGHT: Readonly<Record<CentralityTier, number>> = {
	fundamental: 1.35,
	intermediate: 1,
	leaf: 0.8,
};
/** Outside the DAG. */
export const DEADLINE_DEFAULT_WEIGHT = 1;
/** Entities listed in a projection's `top`. */
export const DEADLINE_TOP_MAX = 8;

/** The exam instant: 09:00 local time on the deadline's day. */
export function deadlineTargetMs(deadline: Pick<MasteryDeadline, "targetDate">): number {
	const [year, month, day] = deadline.targetDate.split("-").map(Number) as [number, number, number];
	return new Date(year, month - 1, day, DEADLINE_EXAM_HOUR, 0, 0, 0).getTime();
}

export function deadlineTargetR(deadline: Pick<MasteryDeadline, "targetR">): number {
	return deadline.targetR ?? DEADLINE_TARGET_R_DEFAULT;
}

type MemoryState = Pick<MasteryEntityState, "stage" | "freshnessAnchorAt" | "halfLifeDays"> &
	Partial<Pick<MasteryEntityState, "stabilityDays" | "memoryDifficulty">>;

/**
 * R at `targetMs` (the calibrated curve when given) if nothing is reviewed
 * before; null without a memory state (below familiar, no anchor).
 */
export function expectedRetentionAt(state: MemoryState, targetMs: number, calibration?: FreshnessCalibration | null): number | null {
	if (stageRank(state.stage) < stageRank("familiar")) return null;
	const stability = stabilityOf(state);
	const anchor = state.freshnessAnchorAt ? Date.parse(state.freshnessAnchorAt) : Number.NaN;
	if (stability === null || !Number.isFinite(anchor)) return null;
	const decay = calibration?.decay ?? FSRS_DEFAULT_DECAY;
	const scale = calibration?.stabilityScale ?? FSRS_DEFAULT_STABILITY_SCALE;
	return retrievabilityAt(Math.max(0, (targetMs - anchor) / DAY_MS), stability * scale, decay);
}

export interface DeadlineEntityProjection {
	key: string;
	/** R now. */
	rNow: number;
	/** R at the exam without a review. */
	rAtExam: number;
	/** R at the exam after a successful review now. */
	rAtExamIfReviewed: number;
	/** `rAtExamIfReviewed − rAtExam`. */
	marginalGain: number;
	/** The marginal gain weighted by centrality (0 when it reaches the exam above target). */
	priority: number;
	/** Reaches the exam below the target R. */
	belowTarget: boolean;
	tier: CentralityTier | null;
}

function round4(n: number): number {
	return Math.round(n * 10_000) / 10_000;
}

/** One entity's projection for an exam at `targetMs`; null without a memory state. */
export function projectEntityForDeadline(
	key: string,
	state: MemoryState,
	input: { nowMs: number; targetMs: number; targetR: number; calibration?: FreshnessCalibration | null; tier?: CentralityTier | null },
): DeadlineEntityProjection | null {
	const rAtExam = expectedRetentionAt(state, input.targetMs, input.calibration);
	const rNow = expectedRetentionAt(state, input.nowMs, input.calibration);
	if (rAtExam === null || rNow === null) return null;
	const stability = stabilityOf(state)!;
	const anchor = Date.parse(state.freshnessAnchorAt!);
	const decay = input.calibration?.decay ?? FSRS_DEFAULT_DECAY;
	const scale = input.calibration?.stabilityScale ?? FSRS_DEFAULT_STABILITY_SCALE;
	const reviewed = stabilityAfterSuccess(
		{ stability, difficulty: state.memoryDifficulty ?? FSRS_DEFAULT_DIFFICULTY },
		Math.max(0, (input.nowMs - anchor) / DAY_MS),
		"good",
	);
	const rAtExamIfReviewed = retrievabilityAt(Math.max(0, (input.targetMs - input.nowMs) / DAY_MS), reviewed.stability * scale, decay);
	const marginalGain = Math.max(0, rAtExamIfReviewed - rAtExam);
	const belowTarget = rAtExam < input.targetR;
	const tier = input.tier ?? null;
	const weight = tier ? DEADLINE_CENTRALITY_WEIGHT[tier] : DEADLINE_DEFAULT_WEIGHT;
	return {
		key,
		rNow: round4(rNow),
		rAtExam: round4(rAtExam),
		rAtExamIfReviewed: round4(rAtExamIfReviewed),
		marginalGain: round4(marginalGain),
		priority: belowTarget ? round4(marginalGain * weight) : 0,
		belowTarget,
		tier,
	};
}

export interface DeadlineProjection {
	deadline: MasteryDeadline;
	/** The exam instant (ISO). */
	targetAt: string;
	/** Whole days left (0 on the day, negative once past). */
	daysLeft: number;
	/** The exam is still ahead. */
	active: boolean;
	targetR: number;
	/** Entities in the scope. */
	entities: number;
	/** With a memory state (familiar or above): the ones projected. */
	tracked: number;
	/** Below familiar: nothing to keep yet. */
	unlearned: number;
	/** Mean R at the exam over the tracked entities (null without one). */
	expectedR: number | null;
	/** Tracked entities reaching the exam below the target. */
	belowTarget: number;
	/** The reviews worth the most, best first. */
	top: DeadlineEntityProjection[];
}

export interface DeadlineInput {
	deadline: MasteryDeadline;
	/** The entities in the deadline's scope (the caller resolves it). */
	keys: Iterable<string>;
	states: ReadonlyMap<string, MasteryEntityState>;
	nowMs: number;
	calibration?: FreshnessCalibration | null;
	dag?: MasteryDag | null;
}

/** Every tracked entity's projection, best review first (priority, then
 *  lowest R at the exam, then key). */
export function deadlineProjections(input: DeadlineInput): { projections: DeadlineEntityProjection[]; entities: number; unlearned: number } {
	const targetMs = deadlineTargetMs(input.deadline);
	const targetR = deadlineTargetR(input.deadline);
	const projections: DeadlineEntityProjection[] = [];
	let entities = 0;
	let unlearned = 0;
	for (const key of new Set(input.keys)) {
		entities += 1;
		const state = input.states.get(key);
		const projection = state
			? projectEntityForDeadline(key, state, {
					nowMs: input.nowMs,
					targetMs,
					targetR,
					calibration: input.calibration,
					tier: centralityProfileOf(input.dag, key).tier,
				})
			: null;
		if (projection) projections.push(projection);
		else unlearned += 1;
	}
	projections.sort((a, b) => b.priority - a.priority || a.rAtExam - b.rAtExam || a.key.localeCompare(b.key));
	return { projections, entities, unlearned };
}

/** A deadline's summary for its scope at `nowMs`. */
export function projectDeadline(input: DeadlineInput): DeadlineProjection {
	const targetMs = deadlineTargetMs(input.deadline);
	const targetR = deadlineTargetR(input.deadline);
	const { projections, entities, unlearned } = deadlineProjections(input);
	const expectedR = projections.length > 0 ? round4(projections.reduce((sum, item) => sum + item.rAtExam, 0) / projections.length) : null;
	const msLeft = targetMs - input.nowMs;
	return {
		deadline: input.deadline,
		targetAt: new Date(targetMs).toISOString(),
		daysLeft: msLeft >= 0 ? Math.ceil(msLeft / DAY_MS) : -Math.ceil(-msLeft / DAY_MS),
		active: msLeft > 0,
		targetR,
		entities,
		tracked: projections.length,
		unlearned,
		expectedR,
		belowTarget: projections.filter((item) => item.belowTarget).length,
		top: projections.filter((item) => item.priority > 0).slice(0, DEADLINE_TOP_MAX),
	};
}

/** The review priority of each entity under the active deadlines (the
 *  highest when several cover it); entities reaching every exam above
 *  target are absent. `scopeOf` resolves a deadline's entities. */
export function deadlinePriorities(
	deadlines: readonly MasteryDeadline[],
	scopeOf: (deadline: MasteryDeadline) => Iterable<string>,
	input: Omit<DeadlineInput, "deadline" | "keys">,
): Map<string, number> {
	const out = new Map<string, number>();
	for (const deadline of deadlines) {
		if (deadlineTargetMs(deadline) <= input.nowMs) continue;
		for (const projection of deadlineProjections({ ...input, deadline, keys: scopeOf(deadline) }).projections) {
			if (projection.priority <= 0) continue;
			out.set(projection.key, Math.max(out.get(projection.key) ?? 0, projection.priority));
		}
	}
	return out;
}
