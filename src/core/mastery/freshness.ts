/**
 * Freshness and spacing (fork feature, docs/questions-and-mastery.md).
 *
 * Freshness is orthogonal to the stage: the stage says what the learner has
 * shown, freshness says how long ago it was last shown to hold. Time alone
 * never lowers a stage; it only turns the entity `aging`, then `due`
 * ("recheck"). Pure; browser-safe.
 */

import { studyDayKey } from "../study-time/calendar.ts";
import {
	stageRank,
	type MasteryEntityState,
	type MasteryFreshness,
	type MasteryStage,
} from "./contract.ts";

export const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/** Two pieces of evidence are spaced when at least this far apart… */
export const SPACING_MIN_HOURS = 12;
/** …or on different study days, at least this far apart (a new class). */
export const SPACING_NEW_DAY_MIN_HOURS = 3;
/** The study day's rollover hour (study time's default). */
export const DEFAULT_DAY_START_HOUR = 4;

/** The half-life an entity gets when it reaches a stage, in days. */
export const HALF_LIFE_BASE_DAYS: Readonly<Record<"familiar" | "proficient" | "mastered", number>> = {
	familiar: 3,
	proficient: 7,
	mastered: 14,
};
/** After a counted miss: recheck soon. */
export const HALF_LIFE_AFTER_MISS_DAYS = 3;
/** A spaced success multiplies the half-life by this… */
export const HALF_LIFE_GROWTH = 1.8;
/** …up to this. */
export const HALF_LIFE_MAX_DAYS = 180;

/** Fresh up to this share of the half-life, aging up to the next, then due. */
export const FRESH_UNTIL = 0.7;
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

/** An entity's freshness at `nowMs`; null below familiar (nothing to keep). */
export function computeFreshness(
	state: Pick<MasteryEntityState, "stage" | "freshnessAnchorAt" | "halfLifeDays">,
	nowMs: number,
): MasteryFreshness | null {
	if (stageRank(state.stage) < stageRank("familiar")) return null;
	if (!state.freshnessAnchorAt || !state.halfLifeDays || state.halfLifeDays <= 0) return null;
	const anchor = Date.parse(state.freshnessAnchorAt);
	if (!Number.isFinite(anchor)) return null;
	const halfLifeDays = state.halfLifeDays;
	const elapsedDays = Math.max(0, (nowMs - anchor) / DAY_MS);
	const ratio = elapsedDays / halfLifeDays;
	return {
		state: ratio <= FRESH_UNTIL ? "fresh" : ratio <= AGING_UNTIL ? "aging" : "due",
		elapsedDays: Math.round(elapsedDays * 100) / 100,
		halfLifeDays: Math.round(halfLifeDays * 100) / 100,
		dueAt: new Date(anchor + AGING_UNTIL * halfLifeDays * DAY_MS).toISOString(),
	};
}
