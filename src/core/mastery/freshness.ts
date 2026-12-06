/**
 * Freshness and spacing (fork feature, docs/questions-and-mastery.md).
 *
 * Freshness is orthogonal to the stage: the stage says what the learner has
 * shown, freshness says how likely it still holds. It reads the continuous
 * retrievability R(t) of the FSRS curve (fsrs.ts), optionally calibrated on
 * the learner's own re-tests: fresh while R ≥ 0.90, aging while R ≥ 0.78,
 * then due ("recheck"), or the entity's own bands by its centrality in the
 * prerequisite DAG (fire.ts). Time alone never lowers a stage. Pure;
 * browser-safe.
 */

import { studyDayKey } from "../study-time/calendar.ts";
import {
	stageRank,
	type MasteryEntityState,
	type MasteryFreshness,
	type MasteryStage,
} from "./contract.ts";
import {
	FSRS_BASE_STABILITY_DAYS,
	FSRS_DEFAULT_DECAY,
	FSRS_DEFAULT_DIFFICULTY,
	FSRS_DEFAULT_STABILITY_SCALE,
	FSRS_LAPSE_FLOOR_DAYS,
	intervalForRetrievability,
	retrievabilityAt,
	type FsrsCalibration,
} from "./fsrs.ts";

export const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/** Two pieces of evidence are spaced for freshness/retests when at least this far apart… */
export const SPACING_MIN_HOURS = 12;
/** …or on different study days, at least this far apart (a new class). */
export const SPACING_NEW_DAY_MIN_HOURS = 3;
/** Consolidation into `mastered` requires stricter spacing: at least 24 hours,
 *  or on a different study day at least 12 hours later. */
export const MASTERY_SPACING_MIN_HOURS = 24;
export const MASTERY_SPACING_NEW_DAY_MIN_HOURS = 12;
/** The study day's rollover hour (study time's default). */
export const DEFAULT_DAY_START_HOUR = 4;

/** Fresh while R(t) is at least this (by definition, up to t = S)… */
export const RETRIEVABILITY_FRESH_MIN = 0.9;
/** …aging while at least this, then due. `dueAt` is when R crosses it. */
export const RETRIEVABILITY_AGING_MIN = 0.78;
/** `MasteryFreshness.halfLifeDays` is when R crosses this. */
export const RETRIEVABILITY_HALF = 0.5;

/** The stability an entity gets when it reaches a stage, in days (the
 *  FSRS base stability; the old name is kept for older imports). */
export const HALF_LIFE_BASE_DAYS = FSRS_BASE_STABILITY_DAYS;
/** @deprecated The FSRS lapse floor (fsrs.ts) replaced the fixed post-miss value. */
export const HALF_LIFE_AFTER_MISS_DAYS = FSRS_LAPSE_FLOOR_DAYS;
/** @deprecated Growth bounds of the pre-FSRS heuristic (`growHalfLifeDays`). */
export const HALF_LIFE_GROWTH = 1.8;
/** @deprecated */
export const HALF_LIFE_GROWTH_MAX = 2.0;
/** @deprecated */
export const HALF_LIFE_GROWTH_MIN = 1.25;
/** @deprecated */
export const HALF_LIFE_MAX_DAYS = 180;

/** @deprecated The pre-FSRS buckets, as shares of the half-life; freshness
 *  now reads R(t) (RETRIEVABILITY_FRESH_MIN / RETRIEVABILITY_AGING_MIN). */
export const FRESH_UNTIL = 0.7;
/** @deprecated */
export const AGING_UNTIL = 1.3;

export function baseHalfLifeOf(stage: MasteryStage): number | null {
	return stage === "familiar" || stage === "proficient" || stage === "mastered" ? HALF_LIFE_BASE_DAYS[stage] : null;
}

/** The study day of an instant, in local time, with the rollover hour. */
export function defaultDayKeyOf(dayStartHour: number = DEFAULT_DAY_START_HOUR): (ms: number) => string {
	return (ms) => studyDayKey(ms, dayStartHour);
}

/**
 * Whether `toIso` is spaced from `fromIso`: at least 12 hours later, or on
 * another study day at least 3 hours later (so a class that crosses the
 * rollover hour does not count as spaced).
 */
export function isSpaced(fromIso: string, toIso: string, dayKeyOf: (ms: number) => string = defaultDayKeyOf()): boolean {
	const from = Date.parse(fromIso);
	const to = Date.parse(toIso);
	if (!Number.isFinite(from) || !Number.isFinite(to)) return false;
	const elapsed = to - from;
	if (elapsed >= SPACING_MIN_HOURS * HOUR_MS) return true;
	return elapsed >= SPACING_NEW_DAY_MIN_HOURS * HOUR_MS && dayKeyOf(from) !== dayKeyOf(to);
}

/**
 * Stricter spacing for consolidating `proficient → mastered`: at least 24h,
 * or at least 12h across different study days (e.g., evening → next morning).
 */
export function isMasterySpaced(fromIso: string, toIso: string, dayKeyOf: (ms: number) => string = defaultDayKeyOf()): boolean {
	const from = Date.parse(fromIso);
	const to = Date.parse(toIso);
	if (!Number.isFinite(from) || !Number.isFinite(to)) return false;
	const elapsed = to - from;
	if (elapsed >= MASTERY_SPACING_MIN_HOURS * HOUR_MS) return true;
	return elapsed >= MASTERY_SPACING_NEW_DAY_MIN_HOURS * HOUR_MS && dayKeyOf(from) !== dayKeyOf(to);
}

/**
 * @deprecated The engine grows the stability with FSRS-4.5 (fsrs.ts); kept
 * for older imports. Pre-FSRS adaptive next half-life after a spaced
 * independent success:
 *  - Slippery entities (regressions / conceptual misses) grow slower.
 *  - Reviewing very early (elapsed << halfLife) yields smaller growth than
 *    reviewing near or past the due window.
 */
export function growHalfLifeDays(
	currentHalfLifeDays: number,
	elapsedDays: number,
	difficulty: { regressionCount: number; conceptualMissCount: number },
): number {
	const penalty = difficulty.regressionCount * 0.15 + difficulty.conceptualMissCount * 0.1;
	const maxGrowth = Math.max(HALF_LIFE_GROWTH_MIN, Math.min(HALF_LIFE_GROWTH_MAX, HALF_LIFE_GROWTH_MAX - penalty));
	const maturity = Math.max(0, Math.min(1, elapsedDays / Math.max(1, currentHalfLifeDays * FRESH_UNTIL)));
	const multiplier = 1 + (maxGrowth - 1) * maturity;
	return Math.round(Math.min(HALF_LIFE_MAX_DAYS, currentHalfLifeDays * multiplier) * 100) / 100;
}

/** The calibration fields freshness reads (a full `FsrsCalibration` fits). */
export type FreshnessCalibration = Pick<FsrsCalibration, "decay" | "stabilityScale" | "calibrated">;

/** The state fields freshness reads; states written before FSRS carry only
 *  `halfLifeDays`, which then stands for the stability. */
export type FreshnessInput = Pick<MasteryEntityState, "stage" | "freshnessAnchorAt" | "halfLifeDays"> &
	Partial<Pick<MasteryEntityState, "stabilityDays" | "memoryDifficulty">>;

/** The replayed stability of a state (null when it has none). */
export function stabilityOf(state: Pick<MasteryEntityState, "halfLifeDays"> & Partial<Pick<MasteryEntityState, "stabilityDays">>): number | null {
	const stability = state.stabilityDays ?? state.halfLifeDays;
	return typeof stability === "number" && stability > 0 ? stability : null;
}

/** The retrievability bands freshness reads (fire.ts `retrievabilityTargetsOf`). */
export interface FreshnessTargets {
	/** Fresh while R is at least this… */
	freshMin: number;
	/** …due below this. */
	dueBelow: number;
	/** The entity's place in the DAG, echoed in the result. */
	tier?: MasteryFreshness["centralityTier"] | null;
}

/**
 * An entity's freshness at `nowMs`, read from R(t) with the calibrated
 * curve when one is given; null below familiar (nothing to keep). With
 * `targets` (the entity's dynamic R target by centrality, fire.ts) the
 * bands and `dueAt` follow them; without, the default 0.90 / 0.78.
 */
export function computeFreshness(
	state: FreshnessInput,
	nowMs: number,
	calibration?: FreshnessCalibration | null,
	targets?: FreshnessTargets | null,
): MasteryFreshness | null {
	if (stageRank(state.stage) < stageRank("familiar")) return null;
	const stability = stabilityOf(state);
	if (!state.freshnessAnchorAt || stability === null) return null;
	const anchor = Date.parse(state.freshnessAnchorAt);
	if (!Number.isFinite(anchor)) return null;
	const decay = calibration?.decay ?? FSRS_DEFAULT_DECAY;
	const effective = stability * (calibration?.stabilityScale ?? FSRS_DEFAULT_STABILITY_SCALE);
	const elapsedDays = Math.max(0, (nowMs - anchor) / DAY_MS);
	const retrievability = retrievabilityAt(elapsedDays, effective, decay);
	const freshMin = targets?.freshMin ?? RETRIEVABILITY_FRESH_MIN;
	const dueBelow = targets?.dueBelow ?? RETRIEVABILITY_AGING_MIN;
	return {
		state: retrievability >= freshMin ? "fresh" : retrievability >= dueBelow ? "aging" : "due",
		retrievability: Math.round(retrievability * 10_000) / 10_000,
		stabilityDays: Math.round(effective * 100) / 100,
		difficulty: Math.round((state.memoryDifficulty ?? FSRS_DEFAULT_DIFFICULTY) * 100) / 100,
		elapsedDays: Math.round(elapsedDays * 100) / 100,
		halfLifeDays: Math.round(intervalForRetrievability(effective, RETRIEVABILITY_HALF, decay) * 100) / 100,
		dueAt: new Date(anchor + intervalForRetrievability(effective, dueBelow, decay) * DAY_MS).toISOString(),
		calibrated: calibration?.calibrated ?? false,
		...(targets ? { targetFreshMin: freshMin, targetDueBelow: dueBelow, ...(targets.tier ? { centralityTier: targets.tier } : {}) } : {}),
	};
}
