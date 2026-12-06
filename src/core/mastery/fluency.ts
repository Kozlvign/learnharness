/**
 * Fluency (automaticity) (fork feature, docs/questions-and-mastery.md): an
 * axis orthogonal to the stage and to freshness. Accurate but slow answers
 * on a fundamental many entities build on overload working memory later, so
 * the time of each independent correct answer, normalized by its format and
 * rung, says whether the entity is automatic, developing or labored. It
 * never changes a stage or an evidence weight.
 *
 * Triage items (questions/triage.ts) feed a separate perceptual axis: how
 * fast the structure is recognized, against the triage target (12 s, 15 s
 * for a surface trap), so quick recognition never reads as fluent solving.
 *
 * Pure; browser-safe.
 */

import {
	FLUENCY_RECENT_MAX,
	PERCEPTUAL_FLUENCY_RECENT_MAX,
	type MasteryEntityState,
	type MasteryEvent,
	type MasteryFluency,
	type MasteryFluencySample,
	type MasteryPerceptualFluency,
	type FluencyState,
} from "./contract.ts";
import { outDegreeOf, type MasteryDag } from "./dag.ts";
import { TRIAGE_TARGET_MS_DEFAULT, TRIAGE_TARGET_MS_SURFACE_TRAP, triageDefaultTargetMs } from "../questions/triage.ts";

/** The time an independent answer is expected to take, by format, in ms. */
export const FLUENCY_EXPECTED_MS_BY_FORMAT: Readonly<Record<"tf" | "mcq" | "open", number>> = {
	tf: 15_000,
	mcq: 35_000,
	open: 90_000,
};
/** Expected time when the format is unknown (older events). */
export const FLUENCY_EXPECTED_MS_FALLBACK = 45_000;
/** Harder rungs take longer (rung 1–6; absent = 1.0). */
export const FLUENCY_RUNG_MULTIPLIER: Readonly<Record<number, number>> = { 1: 0.6, 2: 0.85, 3: 1.0, 4: 1.5, 5: 2.2, 6: 3.0 };
/** Faster than this is a double click, not an answer. */
export const FLUENCY_MIN_ELAPSED_MS = 800;
/** The normalized ratio is winsorized to this range (a tab left open). */
export const FLUENCY_RATIO_MIN = 0.1;
export const FLUENCY_RATIO_MAX = 6;
/** Median ratio up to this is automatic (with two samples or more)… */
export const FLUENCY_AUTOMATIC_MAX_RATIO = 1.0;
/** …up to this developing, then labored. */
export const FLUENCY_DEVELOPING_MAX_RATIO = 1.8;
export const FLUENCY_AUTOMATIC_MIN_SAMPLES = 2;

/** A fundamental: at least this many direct dependents… */
export const FUNDAMENTAL_MIN_DIRECT_DEPENDENTS = 2;
/** …or this many transitive ones. */
export const FUNDAMENTAL_MIN_TRANSITIVE_DEPENDENTS = 3;

/** The time expected for an answer of this format and rung, in ms. */
export function expectedElapsedMsOf(event: Pick<MasteryEvent, "format" | "rung">): number {
	const base = event.format ? FLUENCY_EXPECTED_MS_BY_FORMAT[event.format] : FLUENCY_EXPECTED_MS_FALLBACK;
	const multiplier = typeof event.rung === "number" ? (FLUENCY_RUNG_MULTIPLIER[event.rung] ?? 1) : 1;
	return Math.round(base * multiplier);
}

/**
 * The fluency sample of a timed answer, or null when its time is noise
 * (missing, zero, or under 800 ms). The caller decides which answers count
 * (the engine: independent, non-guess correct answers).
 */
export function fluencySampleOf(event: Pick<MasteryEvent, "at" | "format" | "rung" | "elapsedMs">): MasteryFluencySample | null {
	const elapsedMs = event.elapsedMs;
	if (typeof elapsedMs !== "number" || !Number.isFinite(elapsedMs) || elapsedMs < FLUENCY_MIN_ELAPSED_MS) return null;
	const expectedMs = expectedElapsedMsOf(event);
	const ratio = Math.min(FLUENCY_RATIO_MAX, Math.max(FLUENCY_RATIO_MIN, elapsedMs / expectedMs));
	return { at: event.at, elapsedMs, expectedMs, ratio: Math.round(ratio * 1000) / 1000 };
}

/** Append a sample, keeping the newest FLUENCY_RECENT_MAX. */
export function pushFluencySample(samples: readonly MasteryFluencySample[], sample: MasteryFluencySample): MasteryFluencySample[] {
	const next = [...samples, sample];
	return next.length > FLUENCY_RECENT_MAX ? next.slice(next.length - FLUENCY_RECENT_MAX) : next;
}

function median(values: readonly number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function fluencyStateOf(ratio: number, samples: number): FluencyState {
	if (ratio <= FLUENCY_AUTOMATIC_MAX_RATIO) return samples >= FLUENCY_AUTOMATIC_MIN_SAMPLES ? "automatic" : "developing";
	if (ratio <= FLUENCY_DEVELOPING_MAX_RATIO) return "developing";
	return "labored";
}

/**
 * The entity's fluency from its recent timed answers and its place in the
 * prerequisite DAG; null without a timed sample.
 */
export function computeFluency(state: Pick<MasteryEntityState, "key" | "recentFluency">, dag?: MasteryDag | null): MasteryFluency | null {
	const samples = (state.recentFluency ?? []).slice(-FLUENCY_RECENT_MAX);
	if (samples.length === 0) return null;
	const ratio = Math.round(median(samples.map((sample) => sample.ratio)) * 1000) / 1000;
	const degree = dag ? outDegreeOf(dag, state.key) : { direct: 0, transitive: 0 };
	return {
		state: fluencyStateOf(ratio, samples.length),
		ratio,
		medianElapsedMs: Math.round(median(samples.map((sample) => sample.elapsedMs))),
		samples: samples.length,
		directDependents: degree.direct,
		transitiveDependents: degree.transitive,
		isFundamental: isFundamentalDegree(degree),
	};
}

export function isFundamentalDegree(degree: { direct: number; transitive: number }): boolean {
	return degree.direct >= FUNDAMENTAL_MIN_DIRECT_DEPENDENTS || degree.transitive >= FUNDAMENTAL_MIN_TRANSITIVE_DEPENDENTS;
}

// ─── perceptual fluency (triage items) ──────────────────────────────────────

/** The time a triage item is expected to take: one structural decision… */
export const FLUENCY_EXPECTED_MS_TRIAGE = TRIAGE_TARGET_MS_DEFAULT;
/** …a surface trap compares two near-twin stems. */
export const FLUENCY_EXPECTED_MS_TRIAGE_SURFACE_TRAP = TRIAGE_TARGET_MS_SURFACE_TRAP;
/** The trend needs this many samples. */
export const PERCEPTUAL_TREND_MIN_SAMPLES = 4;

/** The perceptual sample of a timed triage answer, or null (not a triage
 *  item, or its time is noise). The engine takes independent, non-guess
 *  correct answers. */
export function perceptualFluencySampleOf(
	event: Pick<MasteryEvent, "at" | "elapsedMs" | "triageSubtype">,
): MasteryFluencySample | null {
	const elapsedMs = event.elapsedMs;
	if (!event.triageSubtype) return null;
	if (typeof elapsedMs !== "number" || !Number.isFinite(elapsedMs) || elapsedMs < FLUENCY_MIN_ELAPSED_MS) return null;
	const expectedMs = triageDefaultTargetMs(event.triageSubtype);
	const ratio = Math.min(FLUENCY_RATIO_MAX, Math.max(FLUENCY_RATIO_MIN, elapsedMs / expectedMs));
	return { at: event.at, elapsedMs, expectedMs, ratio: Math.round(ratio * 1000) / 1000 };
}

/** Append a perceptual sample, keeping the newest PERCEPTUAL_FLUENCY_RECENT_MAX. */
export function pushPerceptualFluencySample(samples: readonly MasteryFluencySample[], sample: MasteryFluencySample): MasteryFluencySample[] {
	const next = [...samples, sample];
	return next.length > PERCEPTUAL_FLUENCY_RECENT_MAX ? next.slice(next.length - PERCEPTUAL_FLUENCY_RECENT_MAX) : next;
}

/** The entity's perceptual fluency from its recent triage answers; null
 *  without one. */
export function computePerceptualFluency(state: Pick<MasteryEntityState, "recentPerceptualFluency">): MasteryPerceptualFluency | null {
	const samples = (state.recentPerceptualFluency ?? []).slice(-PERCEPTUAL_FLUENCY_RECENT_MAX);
	if (samples.length === 0) return null;
	const ratio = Math.round(median(samples.map((sample) => sample.ratio)) * 1000) / 1000;
	const out: MasteryPerceptualFluency = {
		state: fluencyStateOf(ratio, samples.length),
		ratio,
		medianElapsedMs: Math.round(median(samples.map((sample) => sample.elapsedMs))),
		samples: samples.length,
	};
	if (samples.length >= PERCEPTUAL_TREND_MIN_SAMPLES) {
		const half = Math.floor(samples.length / 2);
		const older = median(samples.slice(0, half).map((sample) => sample.elapsedMs));
		const newer = median(samples.slice(samples.length - half).map((sample) => sample.elapsedMs));
		out.trendMs = Math.round(newer - older);
	}
	return out;
}
