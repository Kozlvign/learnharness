/**
 * Mastery analytics (fork feature, docs/questions-and-mastery.md): pure
 * aggregations over the replayed ledger for the evolution and diagnosis
 * views. No scores: counts, rates and stage distributions over time.
 * Browser-safe.
 */

import { MISS_CLASSES, type MissClass } from "../evidence.ts";
import {
	CONFIDENCE_BANDS,
	MASTERY_STAGES,
	type ConfidenceBand,
	type MasteryDirection,
	type MasteryEntityKind,
	type MasteryEvent,
	type MasteryRetest,
	type MasteryStage,
	type MasteryTransition,
} from "./contract.ts";
import { confidenceBandOfEvent } from "./engine.ts";
import { DAY_MS } from "./freshness.ts";
import { DEFAULT_FSRS_CALIBRATION, type FsrsCalibration } from "./fsrs.ts";

export type StageCounts = Record<MasteryStage, number>;

export function emptyStageCounts(): StageCounts {
	return Object.fromEntries(MASTERY_STAGES.map((stage) => [stage, 0])) as StageCounts;
}

export interface TimelineFilter {
	/** ISO lower bound (inclusive). */
	from?: string;
	/** ISO upper bound (inclusive). */
	to?: string;
	directions?: readonly MasteryDirection[];
	/** Only transitions with a confident miss (illusions of competence). */
	overconfidentOnly?: boolean;
	entityKeys?: ReadonlySet<string>;
	limit?: number;
}

/** Transitions, newest first. */
export function masteryTimeline(transitions: readonly MasteryTransition[], filter: TimelineFilter = {}): MasteryTransition[] {
	const out = transitions.filter((transition) => {
		if (filter.from && transition.at < filter.from) return false;
		if (filter.to && transition.at > filter.to) return false;
		if (filter.directions && filter.directions.length > 0 && !filter.directions.includes(transition.direction)) return false;
		if (filter.overconfidentOnly && !transition.overconfident) return false;
		if (filter.entityKeys && !filter.entityKeys.has(transition.entityKey)) return false;
		return true;
	});
	out.sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
	return filter.limit !== undefined ? out.slice(0, Math.max(0, filter.limit)) : out;
}

export interface StageSeriesPoint {
	/** The bucket's end (the stages are counted as they stood then). */
	at: string;
	counts: StageCounts;
}

/**
 * Stage distribution at the end of each of `buckets` consecutive periods of
 * `periodDays` ending at `nowMs`. An entity counts from its first sighting,
 * at the stage of its latest transition up to that moment.
 */
export function stageDistributionSeries(
	transitions: readonly MasteryTransition[],
	entities: ReadonlyArray<{ key: string; firstSeenAt: string }>,
	options: { nowMs: number; buckets?: number; periodDays?: number },
): StageSeriesPoint[] {
	const buckets = Math.max(1, Math.min(104, options.buckets ?? 12));
	const periodMs = (options.periodDays ?? 7) * DAY_MS;
	const byEntity = new Map<string, MasteryTransition[]>();
	for (const transition of [...transitions].sort((a, b) => a.at.localeCompare(b.at))) {
		(byEntity.get(transition.entityKey) ?? byEntity.set(transition.entityKey, []).get(transition.entityKey)!).push(transition);
	}
	const points: StageSeriesPoint[] = [];
	for (let i = buckets - 1; i >= 0; i--) {
		const end = new Date(options.nowMs - i * periodMs).toISOString();
		const counts = emptyStageCounts();
		for (const entity of entities) {
			const own = byEntity.get(entity.key) ?? [];
			const firstSeen = own[0] && own[0].at < entity.firstSeenAt ? own[0].at : entity.firstSeenAt;
			if (firstSeen > end) continue;
			let stage: MasteryStage = "not_started";
			for (const transition of own) {
				if (transition.at > end) break;
				stage = transition.to;
			}
			counts[stage] += 1;
		}
		points.push({ at: end, counts });
	}
	return points;
}

export interface CalibrationCell {
	answered: number;
	correct: number;
	partial: number;
	/** correct / answered; null with nothing answered. */
	rate: number | null;
}

export interface CalibrationBin extends CalibrationCell {
	/** Inclusive lower bound of stated confidence (0–100). */
	from: number;
	/** Exclusive upper bound (the last bin includes 100). */
	to: number;
	meanConfidence: number | null;
}

export interface CalibrationReport {
	bands: Record<ConfidenceBand, CalibrationCell>;
	bins: CalibrationBin[];
}

const BIN_EDGES = [0, 20, 40, 60, 80, 90, 101];

function cell(): CalibrationCell {
	return { answered: 0, correct: 0, partial: 0, rate: null };
}

function settle<T extends CalibrationCell>(value: T): T {
	value.rate = value.answered > 0 ? Math.round((value.correct / value.answered) * 1000) / 1000 : null;
	return value;
}

/** Stated confidence against outcomes, over graded answers that carry a
 *  confidence ("I don't know" carries none). */
export function calibrationOf(events: readonly MasteryEvent[]): CalibrationReport {
	const bands = Object.fromEntries(CONFIDENCE_BANDS.map((band) => [band, cell()])) as Record<ConfidenceBand, CalibrationCell>;
	const bins: Array<CalibrationBin & { sum: number }> = BIN_EDGES.slice(0, -1).map((from, i) => ({
		...cell(),
		from,
		to: BIN_EDGES[i + 1]!,
		meanConfidence: null,
		sum: 0,
	}));
	for (const event of events) {
		if (event.outcome === "ungraded") continue;
		const band = confidenceBandOfEvent(event);
		if (!band) continue;
		const target = bands[band];
		target.answered += 1;
		if (event.outcome === "correct") target.correct += 1;
		if (event.outcome === "partial") target.partial += 1;
		if (typeof event.confidence !== "number") continue;
		const bin = bins.find((candidate) => event.confidence! >= candidate.from && event.confidence! < candidate.to);
		if (!bin) continue;
		bin.answered += 1;
		bin.sum += event.confidence;
		if (event.outcome === "correct") bin.correct += 1;
		if (event.outcome === "partial") bin.partial += 1;
	}
	for (const band of CONFIDENCE_BANDS) settle(bands[band]);
	return {
		bands,
		bins: bins.map(({ sum, ...bin }) => settle({ ...bin, to: bin.to > 100 ? 100 : bin.to, meanConfidence: bin.answered > 0 ? Math.round((sum / bin.answered) * 10) / 10 : null })),
	};
}

export interface MissProfile {
	misses: number;
	byClass: Record<MissClass | "unclassified", number>;
	dontKnow: number;
	/** Misses stated with certainty. */
	overconfident: number;
}

/** What kind of misses, over incorrect answers (optionally since `from`). */
export function missProfileOf(events: readonly MasteryEvent[], options: { from?: string } = {}): MissProfile {
	const byClass = Object.fromEntries([...MISS_CLASSES, "unclassified"].map((name) => [name, 0])) as MissProfile["byClass"];
	const profile: MissProfile = { misses: 0, byClass, dontKnow: 0, overconfident: 0 };
	for (const event of events) {
		if (event.outcome !== "incorrect") continue;
		if (options.from && event.at < options.from) continue;
		profile.misses += 1;
		byClass[event.missClass ?? "unclassified"] += 1;
		if (event.dontKnow) profile.dontKnow += 1;
		if (confidenceBandOfEvent(event) === "certain") profile.overconfident += 1;
	}
	return profile;
}

export interface RetentionBucket {
	/** Upper bound of days since the last success; null = no bound. */
	maxDays: number | null;
	retests: number;
	held: number;
	rate: number | null;
}

/** Re-tests grouped by elapsed time over the stability they had (t / S),
 *  the R(t) curve's own axis. */
export interface RetentionStabilityBucket {
	/** Upper bound of t / S; null = no bound. */
	maxRatio: number | null;
	retests: number;
	held: number;
	rate: number | null;
	/** Mean t / S of the bucket's re-tests (where to plot it). */
	meanRatio: number | null;
}

export interface RetentionReport {
	retests: number;
	held: number;
	rate: number | null;
	byElapsed: RetentionBucket[];
	byStability: RetentionStabilityBucket[];
	/** The FSRS memory curve fitted on the learner's re-tests (fsrs.ts). */
	calibration: FsrsCalibration;
}

/** Upper bounds of the t / S buckets. */
export const RETENTION_STABILITY_RATIOS: readonly number[] = [0.5, 1, 2, 4];

/** How spaced re-tests of proficient and mastered entities turned out, by
 *  how long it had been (in days, and over the stability they had). */
export function retentionOf(
	retests: readonly MasteryRetest[],
	options: { bucketDays?: readonly number[]; from?: string; calibration?: FsrsCalibration } = {},
): RetentionReport {
	const edges = [...(options.bucketDays ?? [3, 7, 30])].sort((a, b) => a - b);
	const buckets: RetentionBucket[] = [...edges.map((maxDays) => ({ maxDays, retests: 0, held: 0, rate: null })), { maxDays: null, retests: 0, held: 0, rate: null }];
	const byStability: RetentionStabilityBucket[] = [
		...RETENTION_STABILITY_RATIOS.map((maxRatio) => ({ maxRatio, retests: 0, held: 0, rate: null, meanRatio: null })),
		{ maxRatio: null, retests: 0, held: 0, rate: null, meanRatio: null },
	];
	const ratioSums = byStability.map(() => 0);
	let total = 0;
	let held = 0;
	for (const retest of retests) {
		if (options.from && retest.at < options.from) continue;
		total += 1;
		if (retest.held) held += 1;
		const bucket = buckets.find((candidate) => candidate.maxDays === null || retest.elapsedDays <= candidate.maxDays)!;
		bucket.retests += 1;
		if (retest.held) bucket.held += 1;
		if (retest.stabilityBefore > 0) {
			const ratio = retest.elapsedDays / retest.stabilityBefore;
			const index = byStability.findIndex((candidate) => candidate.maxRatio === null || ratio <= candidate.maxRatio);
			byStability[index]!.retests += 1;
			if (retest.held) byStability[index]!.held += 1;
			ratioSums[index]! += ratio;
		}
	}
	const rateOf = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 1000 : null);
	for (const bucket of buckets) bucket.rate = rateOf(bucket.held, bucket.retests);
	byStability.forEach((bucket, index) => {
		bucket.rate = rateOf(bucket.held, bucket.retests);
		bucket.meanRatio = bucket.retests > 0 ? Math.round((ratioSums[index]! / bucket.retests) * 1000) / 1000 : null;
	});
	return {
		retests: total,
		held,
		rate: rateOf(held, total),
		byElapsed: buckets,
		byStability,
		calibration: options.calibration ?? DEFAULT_FSRS_CALIBRATION,
	};
}

/** Stage counts per entity kind. */
export function stageCountsByKind(
	entities: ReadonlyArray<{ kind: MasteryEntityKind; stage: MasteryStage }>,
): Record<MasteryEntityKind, StageCounts> {
	const out: Record<MasteryEntityKind, StageCounts> = { plan: emptyStageCounts(), graph: emptyStageCounts(), topic: emptyStageCounts() };
	for (const entity of entities) out[entity.kind][entity.stage] += 1;
	return out;
}
