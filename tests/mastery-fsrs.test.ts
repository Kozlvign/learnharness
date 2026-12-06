/**
 * Continuous retrievability (fork feature, docs/questions-and-mastery.md):
 * the FSRS-4.5 power-law curve R(t; S, c), its stability and difficulty
 * updates, the per-learner calibration on spaced re-tests, and how the
 * engine and the views use them.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { retentionOf } from "../src/core/mastery/analytics.ts";
import type { MasteryEntityState, MasteryEvent, MasteryRetest } from "../src/core/mastery/contract.ts";
import { applyMasteryEvent, emptyMasteryState, type MasteryEngineOptions } from "../src/core/mastery/engine.ts";
import { computeFreshness, stabilityOf } from "../src/core/mastery/freshness.ts";
import {
	calibrateFsrsParams,
	DEFAULT_FSRS_CALIBRATION,
	FSRS_CALIBRATION_MIN_RETESTS,
	FSRS_DEFAULT_DIFFICULTY,
	FSRS_LAPSE_FLOOR_DAYS,
	FSRS_LAPSE_FLOOR_SEVERE_DAYS,
	FSRS_STABILITY_MAX_DAYS,
	intervalForRetrievability,
	nextDifficulty,
	retrievabilityAt,
	stabilityAfterLapse,
	stabilityAfterSuccess,
	type FsrsCalibrationSample,
} from "../src/core/mastery/fsrs.ts";

const KEY = "plan:chat_1:node-a";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T0 = Date.parse("2026-11-02T10:00:00.000Z");
const options: MasteryEngineOptions = { dayKeyOf: (ms) => new Date(ms - 4 * HOUR).toISOString().slice(0, 10) };

let seq = 0;
function ev(overrides: Partial<MasteryEvent> & { atMs?: number } = {}): MasteryEvent {
	const { atMs, ...rest } = overrides;
	seq += 1;
	return {
		id: `me_fsrs_${String(seq).padStart(4, "0")}`,
		dedupeKey: `fsrs:${seq}`,
		at: new Date(atMs ?? T0).toISOString(),
		recordedAt: new Date(atMs ?? T0).toISOString(),
		source: "teach",
		entityKeys: [KEY],
		outcome: "correct",
		mixedContext: false,
		format: "open",
		reasoning: true,
		rung: 4,
		confidence: 90,
		...rest,
	};
}

function run(events: MasteryEvent[], start: MasteryEntityState = emptyMasteryState(KEY)) {
	let state = start;
	const retests: MasteryRetest[] = [];
	for (const event of events) {
		const out = applyMasteryEvent(state, event, options);
		state = out.state;
		if (out.retest) retests.push(out.retest);
	}
	return { state, retests };
}

/** Proficient at T0 (two distinct independent R4 open items): S = 7 days. */
function proficient(): MasteryEntityState {
	return run([ev({ atMs: T0 }), ev({ intent: "challenge", atMs: T0 + 10 * 60_000 })]).state;
}

describe("FSRS curve", () => {
	it("R(0) = 1, R(S) = 90% for any decay, and R falls monotonically", () => {
		for (const decay of [0.2, 0.5, 0.9]) {
			assert.equal(retrievabilityAt(0, 7, decay), 1);
			assert.ok(Math.abs(retrievabilityAt(7, 7, decay) - 0.9) < 1e-12);
			let last = 1;
			for (const t of [1, 3, 10, 30, 100]) {
				const r = retrievabilityAt(t, 7, decay);
				assert.ok(r < last && r > 0);
				last = r;
			}
		}
		assert.equal(retrievabilityAt(5, 0), 0, "no stability, no recall");
	});

	it("the interval for a target R inverts the curve", () => {
		for (const [stability, target, decay] of [
			[3, 0.78, 0.5],
			[14, 0.5, 0.5],
			[30, 0.9, 0.3],
		] as const) {
			const t = intervalForRetrievability(stability, target, decay);
			assert.ok(Math.abs(retrievabilityAt(t, stability, decay) - target) < 1e-9);
		}
		// R = 78% at ≈ 2.74·S with the default decay.
		assert.ok(Math.abs(intervalForRetrievability(1, 0.78) - 2.744) < 0.01);
	});
});

describe("FSRS updates", () => {
	const memory = { stability: 7, difficulty: FSRS_DEFAULT_DIFFICULTY };

	it("a success grows S more the later it comes, never shrinks it, and caps at a year", () => {
		const early = stabilityAfterSuccess(memory, 1, "good");
		const late = stabilityAfterSuccess(memory, 14, "good");
		assert.ok(early.stability >= memory.stability);
		assert.ok(late.stability > early.stability, "reviewing near forgetting grows stability more");
		const huge = stabilityAfterSuccess({ stability: 300, difficulty: 1 }, 2000, "easy");
		assert.equal(huge.stability, FSRS_STABILITY_MAX_DAYS);
	});

	it("easy grows more than good, good more than hard; a higher difficulty grows slower", () => {
		const hard = stabilityAfterSuccess(memory, 7, "hard").stability;
		const good = stabilityAfterSuccess(memory, 7, "good").stability;
		const easy = stabilityAfterSuccess(memory, 7, "easy").stability;
		assert.ok(hard < good && good < easy, `${hard} < ${good} < ${easy}`);
		const difficult = stabilityAfterSuccess({ stability: 7, difficulty: 9 }, 7, "good").stability;
		assert.ok(difficult < good);
	});

	it("difficulty falls after easy, rises after again, and stays within 1–10", () => {
		assert.ok(nextDifficulty(5, "easy") < 5);
		assert.ok(nextDifficulty(5, "again") > 5);
		assert.equal(nextDifficulty(5, "good"), 5);
		assert.ok(nextDifficulty(10, "again") <= 10);
		assert.ok(nextDifficulty(1, "easy") >= 1);
	});

	it("a lapse drops S to the FSRS post-lapse value, floored at 3 days (2 when severe), never above the old S", () => {
		const lapse = stabilityAfterLapse({ stability: 60, difficulty: 5 }, 30);
		assert.ok(lapse.stability >= FSRS_LAPSE_FLOOR_DAYS && lapse.stability < 60);
		assert.ok(lapse.difficulty > 5);
		assert.equal(stabilityAfterLapse({ stability: 3, difficulty: 9 }, 1).stability, FSRS_LAPSE_FLOOR_DAYS);
		assert.equal(stabilityAfterLapse({ stability: 3, difficulty: 9 }, 1, { severe: true }).stability, FSRS_LAPSE_FLOOR_SEVERE_DAYS);
		assert.equal(stabilityAfterLapse({ stability: 1.5, difficulty: 5 }, 1).stability, 1.5, "never above the stability before the miss");
	});
});

describe("FSRS calibration", () => {
	/** Re-tests whose held rate follows R(t; scale·S, decay), 10 per cell. */
	function samplesFrom(decay: number, scale: number): FsrsCalibrationSample[] {
		const out: FsrsCalibrationSample[] = [];
		for (const stabilityBefore of [3, 7, 14]) {
			for (const elapsedDays of [1, 3, 7, 14, 21, 30]) {
				const held = Math.round(10 * retrievabilityAt(elapsedDays, scale * stabilityBefore, decay));
				for (let i = 0; i < 10; i++) out.push({ elapsedDays, stabilityBefore, held: i < held });
			}
		}
		return out;
	}

	it("keeps the default curve below 12 re-tests", () => {
		const few = samplesFrom(0.5, 0.5).slice(0, FSRS_CALIBRATION_MIN_RETESTS - 1);
		const calibration = calibrateFsrsParams(few);
		assert.equal(calibration.calibrated, false);
		assert.equal(calibration.decay, DEFAULT_FSRS_CALIBRATION.decay);
		assert.equal(calibration.stabilityScale, 1);
		assert.equal(calibration.sampleCount, FSRS_CALIBRATION_MIN_RETESTS - 1);
		assert.ok(calibration.priorLogLoss !== null);
		assert.deepEqual(calibrateFsrsParams([]), DEFAULT_FSRS_CALIBRATION);
	});

	it("learns that a learner forgets faster than the default curve", () => {
		const calibration = calibrateFsrsParams(samplesFrom(0.5, 0.6), { at: "2026-12-01T00:00:00.000Z" });
		assert.equal(calibration.calibrated, true);
		assert.ok(calibration.stabilityScale < 0.8, `scale ${calibration.stabilityScale}`);
		assert.ok(calibration.logLoss! < calibration.priorLogLoss!);
		assert.equal(calibration.calibratedAt, "2026-12-01T00:00:00.000Z");
		assert.deepEqual(calibrateFsrsParams(samplesFrom(0.5, 0.6), { at: "2026-12-01T00:00:00.000Z" }), calibration, "deterministic");
	});

	it("stays near the defaults when the re-tests follow them", () => {
		const calibration = calibrateFsrsParams(samplesFrom(0.5, 1));
		assert.ok(Math.abs(calibration.stabilityScale - 1) < 0.15, `scale ${calibration.stabilityScale}`);
		assert.ok(Math.abs(calibration.decay - 0.5) < 0.1, `decay ${calibration.decay}`);
	});

	it("the views read the calibrated curve: a scaled stability, a lower R", () => {
		const state = proficient();
		const nowMs = Date.parse(state.freshnessAnchorAt!) + 7 * DAY;
		const plain = computeFreshness(state, nowMs)!;
		const calibrated = computeFreshness(state, nowMs, { decay: 0.5, stabilityScale: 0.5, calibrated: true })!;
		assert.equal(calibrated.stabilityDays, 3.5);
		assert.equal(calibrated.calibrated, true);
		assert.ok(calibrated.retrievability < plain.retrievability);
		assert.ok(Date.parse(calibrated.dueAt) < Date.parse(plain.dueAt));
	});
});

describe("FSRS in the engine", () => {
	it("reaching a stage sets its base stability (3/7/14 days)", () => {
		const state = proficient();
		assert.equal(state.stabilityDays, 7);
		assert.equal(state.halfLifeDays, 7);
		assert.equal(state.memoryDifficulty, FSRS_DEFAULT_DIFFICULTY);
	});

	it("a strong spaced success grows S by FSRS-4.5 (good), easy when also fluent", () => {
		const p = proficient();
		const anchorMs = Date.parse(p.freshnessAnchorAt!);
		const at = anchorMs + 6 * DAY;
		// Open rung 4 expects 135 s: 200 s is developing → good; 60 s is fluent → easy.
		const good = run([ev({ atMs: at, elapsedMs: 200_000 })], p).state;
		const easy = run([ev({ atMs: at, elapsedMs: 60_000 })], p).state;
		const expected = stabilityAfterSuccess({ stability: 7, difficulty: FSRS_DEFAULT_DIFFICULTY }, (at - anchorMs) / DAY, "good");
		assert.equal(good.stabilityDays, expected.stability);
		assert.equal(good.memoryDifficulty, expected.difficulty);
		assert.ok(easy.stabilityDays! > good.stabilityDays!);
		assert.ok(easy.memoryDifficulty < FSRS_DEFAULT_DIFFICULTY);
		assert.equal(good.freshnessAnchorAt, new Date(at).toISOString());
	});

	it("weak successes refresh nothing: true/false, or assisted", () => {
		const p = proficient();
		const at = Date.parse(p.freshnessAnchorAt!) + 6 * DAY;
		for (const weak of [ev({ atMs: at, format: "tf", rung: 3 }), ev({ atMs: at, hintsRevealed: 2, hintsTotal: 2 })]) {
			const state = run([weak], p).state;
			assert.equal(state.stabilityDays, 7);
			assert.equal(state.freshnessAnchorAt, p.freshnessAnchorAt);
		}
	});

	it("a counted miss is an FSRS lapse: S drops, D rises, the anchor moves", () => {
		const p = proficient();
		const anchorMs = Date.parse(p.freshnessAnchorAt!);
		const at = anchorMs + 2 * DAY;
		const missed = run([ev({ atMs: at, outcome: "incorrect", missClass: "execution", confidence: 60 })], p).state;
		const expected = stabilityAfterLapse({ stability: 7, difficulty: FSRS_DEFAULT_DIFFICULTY }, (at - anchorMs) / DAY);
		assert.equal(missed.stabilityDays, expected.stability);
		assert.ok(missed.memoryDifficulty > FSRS_DEFAULT_DIFFICULTY);
		assert.equal(missed.freshnessAnchorAt, new Date(at).toISOString());
	});

	it("a spaced re-test records the stability and difficulty before it", () => {
		const p = proficient();
		const out = applyMasteryEvent(p, ev({ rung: 3, mixedContext: true, atMs: T0 + 2 * DAY }), options);
		assert.equal(out.retest?.stabilityBefore, 7);
		assert.equal(out.retest?.difficultyBefore, FSRS_DEFAULT_DIFFICULTY);
		assert.equal(out.retest?.held, true);
	});

	it("older states without a stability read their half-life", () => {
		const legacy: MasteryEntityState = { ...proficient(), stabilityDays: null, halfLifeDays: 10 };
		assert.equal(stabilityOf(legacy), 10);
		assert.equal(computeFreshness(legacy, Date.parse(legacy.freshnessAnchorAt!))?.stabilityDays, 10);
	});
});

describe("retention by t / S", () => {
	it("buckets re-tests by how far along their own curve they came", () => {
		const retest = (elapsedDays: number, stabilityBefore: number, held: boolean): MasteryRetest => ({
			at: "2026-11-20T00:00:00.000Z",
			entityKey: "a",
			eventId: `e_${elapsedDays}_${stabilityBefore}`,
			stageBefore: "proficient",
			elapsedDays,
			held,
			stabilityBefore,
			difficultyBefore: 5,
		});
		const report = retentionOf([retest(2, 7, true), retest(7, 7, true), retest(14, 7, false), retest(40, 7, false)]);
		assert.deepEqual(
			report.byStability.map((bucket) => [bucket.maxRatio, bucket.retests, bucket.held]),
			[
				[0.5, 1, 1],
				[1, 1, 1],
				[2, 1, 0],
				[4, 0, 0],
				[null, 1, 0],
			],
		);
		assert.equal(report.byStability[0]!.meanRatio, 0.286);
		assert.deepEqual(report.calibration, DEFAULT_FSRS_CALIBRATION);
	});
});
