/**
 * The passive fatigue detector (fork, Wave 3 — Pillar 3.4b): zero tokens,
 * from signals the app already records. Four weights over a moving window
 * (the last 45 minutes of the ledger and the current study-time sitting):
 *
 *  1. sitting without a stop: ≥ 50 min → 1, ≥ 75 min → 2;
 *  2. latency drift: the last 5 timed answers' median time ratio against
 *     the learner's own earlier median, ≥ 1.6× → 1, ≥ 2.1× → 2;
 *  3. slips: ≥ 2 careless or execution misses in the last 4 answers → 2;
 *  4. help escalation: hints (or ≥ 3 glossary reveals) on ≥ 3 of the
 *     last 5 answers → 1.
 *
 * fresh 0–1 · warming down 2–3 · elevated 4–5 · saturated ≥ 6. The tutor
 * hears of it only when elevated or saturated.
 *
 * Pure; browser-safe.
 */
import type { MasteryEvent } from "../mastery/contract.ts";
import { fluencySampleOf } from "../mastery/fluency.ts";
import type { FatigueFactor, FatigueLevel, FatigueSnapshot } from "./contract.ts";

export const FATIGUE_WINDOW_MS = 45 * 60_000;
export const FATIGUE_SITTING_MINUTES = [50, 75] as const;
export const FATIGUE_DRIFT_RATIOS = [1.6, 2.1] as const;
const DRIFT_RECENT = 5;
const DRIFT_RECENT_MIN = 3;
const DRIFT_HISTORY_MIN = 5;
const DRIFT_HISTORY_MAX = 100;
const SLIP_WINDOW = 4;
const SLIP_MIN = 2;
const HELP_WINDOW = 5;
const HELP_MIN = 3;

export type FatigueEvent = Pick<MasteryEvent, "at" | "missClass" | "hintsRevealed" | "glossaryReveals" | "elapsedMs" | "format" | "rung">;

export interface FatigueSignalInput {
	nowMs: number;
	/** The study-time sitting (persisted segments + the live one); null
	 *  when no sitting is open. */
	sittingElapsedMs: number | null;
	/** Ledger events, in any order. */
	events: readonly FatigueEvent[];
	/** Wave 1 telemetry, when a producer supplies it. A latency drift ratio
	 *  joins the learner's own (the larger counts); the hypercorrection
	 *  count is carried, not scored. */
	extraSignals?: { hypercorrectionCount?: number; plmLatencyDrift?: number };
}

function median(values: readonly number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function fatigueLevelOf(score: number): FatigueLevel {
	if (score >= 6) return "saturated";
	if (score >= 4) return "elevated";
	if (score >= 2) return "warming_down";
	return "fresh";
}

/** The learner's latency drift: recent median ratio over their earlier one
 *  (null without enough timed answers on either side). */
export function latencyDrift(events: readonly FatigueEvent[], windowStartMs: number): number | null {
	const timed = events
		.map((event) => ({ ms: Date.parse(event.at), sample: fluencySampleOf(event) }))
		.filter((entry): entry is { ms: number; sample: NonNullable<typeof entry.sample> } => Number.isFinite(entry.ms) && entry.sample !== null)
		.sort((a, b) => a.ms - b.ms);
	const recent = timed.filter((entry) => entry.ms >= windowStartMs).slice(-DRIFT_RECENT);
	const history = timed.filter((entry) => entry.ms < windowStartMs).slice(-DRIFT_HISTORY_MAX);
	if (recent.length < DRIFT_RECENT_MIN || history.length < DRIFT_HISTORY_MIN) return null;
	const base = median(history.map((entry) => entry.sample.ratio));
	if (base <= 0) return null;
	return Math.round((median(recent.map((entry) => entry.sample.ratio)) / base) * 100) / 100;
}

export function computeFatigueSnapshot(input: FatigueSignalInput): FatigueSnapshot {
	const factors: FatigueFactor[] = [];
	const windowStart = input.nowMs - FATIGUE_WINDOW_MS;

	const sittingMinutes = input.sittingElapsedMs === null ? 0 : Math.floor(input.sittingElapsedMs / 60_000);
	if (sittingMinutes >= FATIGUE_SITTING_MINUTES[0]) {
		factors.push({ signal: "sitting", weight: sittingMinutes >= FATIGUE_SITTING_MINUTES[1] ? 2 : 1, reason: `${sittingMinutes} min without a stop` });
	}

	const own = latencyDrift(input.events, windowStart);
	const extra = input.extraSignals?.plmLatencyDrift;
	const drift = Math.max(own ?? 0, typeof extra === "number" && Number.isFinite(extra) ? extra : 0);
	if (drift >= FATIGUE_DRIFT_RATIOS[0]) {
		factors.push({ signal: "latency_drift", weight: drift >= FATIGUE_DRIFT_RATIOS[1] ? 2 : 1, reason: `answers ${drift.toFixed(1)}× slower than usual` });
	}

	const recent = input.events
		.filter((event) => {
			const ms = Date.parse(event.at);
			return Number.isFinite(ms) && ms >= windowStart && ms <= input.nowMs;
		})
		.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
	const slips = recent.slice(-SLIP_WINDOW).filter((event) => event.missClass === "careless" || event.missClass === "execution").length;
	if (slips >= SLIP_MIN) factors.push({ signal: "slips", weight: 2, reason: `${slips} slips in the last ${Math.min(SLIP_WINDOW, recent.length)} answers` });

	const lastHelp = recent.slice(-HELP_WINDOW);
	const helped = lastHelp.filter((event) => (event.hintsRevealed ?? 0) > 0 || (event.glossaryReveals ?? 0) >= 3).length;
	if (helped >= HELP_MIN) factors.push({ signal: "assistance", weight: 1, reason: `help on ${helped} of the last ${lastHelp.length} answers` });

	const score = factors.reduce((sum, factor) => sum + factor.weight, 0);
	return {
		level: fatigueLevelOf(score),
		score,
		factors,
		summary: factors.map((factor) => factor.reason).join(" · "),
		computedAt: new Date(input.nowMs).toISOString(),
	};
}

/** The tutor's `<neuro_pacing_state>` (NP1), only when elevated or saturated. */
export function neuroPacingStateNote(snapshot: FatigueSnapshot | null): string | undefined {
	if (!snapshot || (snapshot.level !== "elevated" && snapshot.level !== "saturated")) return undefined;
	return [
		`<neuro_pacing_state level="${snapshot.level}">`,
		`Signals: ${snapshot.summary}.`,
		snapshot.level === "saturated"
			? "The learner is likely saturated. Acknowledge it drily in one sentence and offer a short rest or a light consolidation step; do not stack new dense derivations this turn."
			: "Fatigue is rising. Acknowledge it drily in one sentence if it fits, and prefer a lighter consolidation step or a short rest over a new dense derivation.",
		"</neuro_pacing_state>",
	].join("\n");
}
