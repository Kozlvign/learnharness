/**
 * The memory model behind freshness (fork feature,
 * docs/questions-and-mastery.md): FSRS-4.5's power-law forgetting curve,
 * its stability and difficulty updates with the official default weights,
 * and a calibration of the curve on the learner's own spaced re-tests.
 *
 *  - Retrievability R(t) = (1 + F·t/S)^(−c), F = 0.9^(−1/c) − 1, so
 *    R(0) = 1 and R(S) = 0.90: the stability S is the number of days until
 *    the chance of recalling drops to 90%.
 *  - Difficulty D ∈ [1, 10] rises with lapses and slows the growth of S.
 *  - The engine replays with the default curve (c = 0.5); the calibration
 *    (decay c and a stability scale α) only changes how views read R(t), so
 *    the ledger replay stays deterministic and needs no migration.
 *
 * Pure, deterministic, browser-safe.
 */

/** FSRS-4.5's decay (the curve's power). */
export const FSRS_DEFAULT_DECAY = 0.5;
/** No rescaling of the replayed stability. */
export const FSRS_DEFAULT_STABILITY_SCALE = 1;
/** R at t = S, by definition of the stability. */
export const FSRS_STABILITY_RETRIEVABILITY = 0.9;

/** The stability an entity gets when it reaches a stage, in days. */
export const FSRS_BASE_STABILITY_DAYS: Readonly<Record<"familiar" | "proficient" | "mastered", number>> = {
	familiar: 3,
	proficient: 7,
	mastered: 14,
};
export const FSRS_DEFAULT_DIFFICULTY = 5;
export const FSRS_DIFFICULTY_MIN = 1;
export const FSRS_DIFFICULTY_MAX = 10;
export const FSRS_STABILITY_MAX_DAYS = 365;
/** After a counted miss the stability never drops below this… */
export const FSRS_LAPSE_FLOOR_DAYS = 3;
/** …or this, after a conceptual (cue/structural) or overconfident miss. */
export const FSRS_LAPSE_FLOOR_SEVERE_DAYS = 2;

/** FSRS-4.5's default weights (w0…w16). */
export const FSRS_WEIGHTS = [
	0.4872, 1.4003, 3.7145, 13.8206, 5.1618, 1.2298, 0.8975, 0.031, 1.6474, 0.1367, 1.0461, 2.1072, 0.0793, 0.3246, 1.587,
	0.2272, 2.8755,
] as const;

export const FSRS_RATINGS = ["again", "hard", "good", "easy"] as const;
export type FsrsRating = (typeof FSRS_RATINGS)[number];
const GRADE: Readonly<Record<FsrsRating, number>> = { again: 1, hard: 2, good: 3, easy: 4 };

export interface FsrsMemoryState {
	/** Days until R drops to 0.90. */
	stability: number;
	/** 1 (easy) … 10 (hard). */
	difficulty: number;
}

function round2(n: number): number {
	return Math.round(n * 100) / 100;
}

function clamp(n: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, n));
}

// ─── the curve ──────────────────────────────────────────────────────────────

/** F(c) = 0.9^(−1/c) − 1, which makes R(S) = 0.90 for any decay. */
export function fsrsFactor(decay: number = FSRS_DEFAULT_DECAY): number {
	return FSRS_STABILITY_RETRIEVABILITY ** (-1 / decay) - 1;
}

/** R(t; S, c) ∈ (0, 1]: the chance of recalling `elapsedDays` after the anchor. */
export function retrievabilityAt(elapsedDays: number, stabilityDays: number, decay: number = FSRS_DEFAULT_DECAY): number {
	if (!(stabilityDays > 0)) return 0;
	const t = Math.max(0, elapsedDays);
	return (1 + (fsrsFactor(decay) * t) / stabilityDays) ** -decay;
}

/** The elapsed days at which R(t) reaches `targetRetrievability` (the curve's inverse). */
export function intervalForRetrievability(stabilityDays: number, targetRetrievability: number, decay: number = FSRS_DEFAULT_DECAY): number {
	const target = clamp(targetRetrievability, 1e-6, 1);
	return (stabilityDays * (target ** (-1 / decay) - 1)) / fsrsFactor(decay);
}

// ─── the updates ────────────────────────────────────────────────────────────

/** FSRS-4.5's difficulty step, with mean reversion to the default. */
export function nextDifficulty(difficulty: number, rating: FsrsRating): number {
	const w = FSRS_WEIGHTS;
	const stepped = difficulty - w[6] * (GRADE[rating] - 3);
	const reverted = w[7] * FSRS_DEFAULT_DIFFICULTY + (1 - w[7]) * stepped;
	return round2(clamp(reverted, FSRS_DIFFICULTY_MIN, FSRS_DIFFICULTY_MAX));
}

/**
 * After a successful spaced review `elapsedDays` after the anchor: the
 * lower R was at the review (the closer to forgetting), the more the
 * stability grows; a higher difficulty grows it more slowly. Never shrinks.
 */
export function stabilityAfterSuccess(
	memory: FsrsMemoryState,
	elapsedDays: number,
	rating: Exclude<FsrsRating, "again">,
): FsrsMemoryState {
	const w = FSRS_WEIGHTS;
	const s = Math.max(0.01, memory.stability);
	const d = clamp(memory.difficulty, FSRS_DIFFICULTY_MIN, FSRS_DIFFICULTY_MAX);
	const r = retrievabilityAt(elapsedDays, s);
	const hardPenalty = rating === "hard" ? w[15] : 1;
	const easyBonus = rating === "easy" ? w[16] : 1;
	const growth = Math.exp(w[8]) * (11 - d) * s ** -w[9] * (Math.exp(w[10] * (1 - r)) - 1) * hardPenalty * easyBonus;
	const stability = Math.min(FSRS_STABILITY_MAX_DAYS, Math.max(s, s * (1 + growth)));
	return { stability: round2(stability), difficulty: nextDifficulty(d, rating) };
}

/**
 * After a counted miss: FSRS-4.5's post-lapse stability, floored at 3 days
 * (2 after a conceptual or overconfident miss) and never above the stability
 * before the miss; the difficulty rises.
 */
export function stabilityAfterLapse(
	memory: FsrsMemoryState,
	elapsedDays: number,
	options: { severe?: boolean } = {},
): FsrsMemoryState {
	const w = FSRS_WEIGHTS;
	const s = Math.max(0.01, memory.stability);
	const d = clamp(memory.difficulty, FSRS_DIFFICULTY_MIN, FSRS_DIFFICULTY_MAX);
	const r = retrievabilityAt(elapsedDays, s);
	const forgotten = w[11] * d ** -w[12] * ((s + 1) ** w[13] - 1) * Math.exp(w[14] * (1 - r));
	const floor = options.severe ? FSRS_LAPSE_FLOOR_SEVERE_DAYS : FSRS_LAPSE_FLOOR_DAYS;
	const stability = Math.min(FSRS_STABILITY_MAX_DAYS, s, Math.max(floor, forgotten));
	return { stability: round2(stability), difficulty: nextDifficulty(d, "again") };
}

// ─── calibration ────────────────────────────────────────────────────────────

/** How the learner's own re-tests reshape the curve the views read. */
export interface FsrsCalibration {
	/** The curve's decay c ∈ [0.2, 0.9]; 0.5 by default. */
	decay: number;
	/** α ∈ [0.5, 2]: the replayed stability is read as α·S. 1 by default. */
	stabilityScale: number;
	/** Re-tests used. */
	sampleCount: number;
	/** True when fitted on enough re-tests and better than the default curve. */
	calibrated: boolean;
	/** The fitted curve's mean log-loss (null without samples). */
	logLoss: number | null;
	/** The default curve's mean log-loss on the same samples. */
	priorLogLoss: number | null;
	calibratedAt?: string;
}

/** One spaced re-test, as the calibration reads it. */
export interface FsrsCalibrationSample {
	elapsedDays: number;
	/** The replayed stability before the re-test. */
	stabilityBefore: number;
	held: boolean;
}

export const FSRS_CALIBRATION_MIN_RETESTS = 12;
export const FSRS_CALIBRATION_DECAY_RANGE: readonly [number, number] = [0.2, 0.9];
export const FSRS_CALIBRATION_SCALE_RANGE: readonly [number, number] = [0.5, 2];
/** L2 pull toward the defaults, so a few re-tests cannot bend the curve far. */
export const FSRS_CALIBRATION_DECAY_PENALTY = 0.25;
export const FSRS_CALIBRATION_SCALE_PENALTY = 0.05;

export const DEFAULT_FSRS_CALIBRATION: FsrsCalibration = {
	decay: FSRS_DEFAULT_DECAY,
	stabilityScale: FSRS_DEFAULT_STABILITY_SCALE,
	sampleCount: 0,
	calibrated: false,
	logLoss: null,
	priorLogLoss: null,
};

const P_MIN = 1e-4;

function meanLogLoss(samples: readonly FsrsCalibrationSample[], decay: number, scale: number): number {
	let sum = 0;
	for (const sample of samples) {
		const p = clamp(retrievabilityAt(sample.elapsedDays, scale * sample.stabilityBefore, decay), P_MIN, 1 - P_MIN);
		sum += sample.held ? -Math.log(p) : -Math.log(1 - p);
	}
	return sum / samples.length;
}

function objective(samples: readonly FsrsCalibrationSample[], decay: number, logScale: number): number {
	return (
		meanLogLoss(samples, decay, Math.exp(logScale)) +
		FSRS_CALIBRATION_DECAY_PENALTY * (decay - FSRS_DEFAULT_DECAY) ** 2 +
		FSRS_CALIBRATION_SCALE_PENALTY * logScale ** 2
	);
}

/**
 * Fit the decay and the stability scale on spaced re-tests by regularized
 * log-loss: a coarse grid, then coordinate refinement at three step sizes.
 * Deterministic. Below 12 re-tests, or when the fit is no better than the
 * default curve, the defaults stand (`calibrated: false`).
 */
export function calibrateFsrsParams(
	retests: ReadonlyArray<FsrsCalibrationSample>,
	options: { at?: string } = {},
): FsrsCalibration {
	const samples = retests.filter(
		(sample) => Number.isFinite(sample.elapsedDays) && sample.elapsedDays >= 0 && Number.isFinite(sample.stabilityBefore) && sample.stabilityBefore > 0,
	);
	const stamp = options.at ? { calibratedAt: options.at } : {};
	if (samples.length === 0) return { ...DEFAULT_FSRS_CALIBRATION, ...stamp };
	const priorLogLoss = round4(meanLogLoss(samples, FSRS_DEFAULT_DECAY, FSRS_DEFAULT_STABILITY_SCALE));
	const prior: FsrsCalibration = { ...DEFAULT_FSRS_CALIBRATION, sampleCount: samples.length, logLoss: priorLogLoss, priorLogLoss, ...stamp };
	if (samples.length < FSRS_CALIBRATION_MIN_RETESTS) return prior;

	const [decayMin, decayMax] = FSRS_CALIBRATION_DECAY_RANGE;
	const logScaleMin = Math.log(FSRS_CALIBRATION_SCALE_RANGE[0]);
	const logScaleMax = Math.log(FSRS_CALIBRATION_SCALE_RANGE[1]);
	let best = { decay: FSRS_DEFAULT_DECAY, logScale: 0, value: objective(samples, FSRS_DEFAULT_DECAY, 0) };
	const consider = (decay: number, logScale: number) => {
		const d = clamp(decay, decayMin, decayMax);
		const l = clamp(logScale, logScaleMin, logScaleMax);
		const value = objective(samples, d, l);
		if (value < best.value - 1e-12) best = { decay: d, logScale: l, value };
	};
	for (let i = 0; i <= 7; i++) {
		for (let j = 0; j <= 6; j++) consider(decayMin + i * 0.1, logScaleMin + ((logScaleMax - logScaleMin) * j) / 6);
	}
	for (const [decayStep, scaleStep] of [
		[0.05, 0.1],
		[0.02, 0.04],
		[0.01, 0.02],
	] as const) {
		for (let iteration = 0; iteration < 20; iteration++) {
			const before = best.value;
			consider(best.decay - decayStep, best.logScale);
			consider(best.decay + decayStep, best.logScale);
			consider(best.decay, best.logScale - scaleStep);
			consider(best.decay, best.logScale + scaleStep);
			if (best.value >= before) break;
		}
	}

	const decay = round4(best.decay);
	const stabilityScale = round4(Math.exp(best.logScale));
	const logLoss = round4(meanLogLoss(samples, decay, stabilityScale));
	if (logLoss >= priorLogLoss) return prior;
	return { decay, stabilityScale, sampleCount: samples.length, calibrated: true, logLoss, priorLogLoss, ...stamp };
}

function round4(n: number): number {
	return Math.round(n * 10_000) / 10_000;
}
