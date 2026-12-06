/**
 * Fluency / automaticity (fork feature, docs/questions-and-mastery.md): the
 * time of independent correct answers normalized by format and rung, the
 * automatic / developing / labored states, fundamentals by out-degree in the
 * prerequisite DAG, and where a labored fundamental shows up (root causes,
 * the tutor's <learner_mastery> note).
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { masteryContextNote } from "../src/core/mastery/context.ts";
import { FLUENCY_RECENT_MAX, type MasteryEntityState, type MasteryEvent, type MasteryFluencySample } from "../src/core/mastery/contract.ts";
import type { MasteryEntityView } from "../src/core/mastery/views.ts";
import { buildMasteryDag, findRootCauseSuspects, outDegreeOf } from "../src/core/mastery/dag.ts";
import { applyMasteryEvent, emptyMasteryState, type MasteryEngineOptions } from "../src/core/mastery/engine.ts";
import {
	computeFluency,
	expectedElapsedMsOf,
	FLUENCY_MIN_ELAPSED_MS,
	FLUENCY_RATIO_MAX,
	FLUENCY_RATIO_MIN,
	fluencySampleOf,
	fluencyStateOf,
	isFundamentalDegree,
	pushFluencySample,
} from "../src/core/mastery/fluency.ts";
import { DEFAULT_FSRS_CALIBRATION } from "../src/core/mastery/fsrs.ts";

const KEY = "plan:chat_1:node-a";
const HOUR = 3_600_000;
const T0 = Date.parse("2026-11-02T10:00:00.000Z");
const options: MasteryEngineOptions = { dayKeyOf: (ms) => new Date(ms - 4 * HOUR).toISOString().slice(0, 10) };

let seq = 0;
function ev(overrides: Partial<MasteryEvent> & { atMs?: number } = {}): MasteryEvent {
	const { atMs, ...rest } = overrides;
	seq += 1;
	return {
		id: `me_flu_${String(seq).padStart(4, "0")}`,
		dedupeKey: `fluency:${seq}`,
		at: new Date(atMs ?? T0 + seq * 60_000).toISOString(),
		recordedAt: new Date(atMs ?? T0 + seq * 60_000).toISOString(),
		source: "questions",
		entityKeys: [KEY],
		outcome: "correct",
		mixedContext: false,
		format: "mcq",
		rung: 3,
		confidence: 90,
		...rest,
	};
}

function sample(ratio: number, elapsedMs = Math.round(ratio * 35_000)): MasteryFluencySample {
	return { at: new Date(T0).toISOString(), elapsedMs, expectedMs: 35_000, ratio };
}

const withSamples = (key: string, ratios: number[]): MasteryEntityState => ({ ...emptyMasteryState(key), recentFluency: ratios.map((ratio) => sample(ratio)) });

describe("fluency samples", () => {
	it("expects a time by format and rung", () => {
		assert.equal(expectedElapsedMsOf({ format: "tf", rung: 1 }), 9_000);
		assert.equal(expectedElapsedMsOf({ format: "mcq", rung: 3 }), 35_000);
		assert.equal(expectedElapsedMsOf({ format: "open", rung: 4 }), 135_000);
		assert.equal(expectedElapsedMsOf({}), 45_000, "unknown format and rung");
	});

	it("drops noise and winsorizes the ratio", () => {
		assert.equal(fluencySampleOf({ at: "x", format: "mcq", rung: 3 }), null, "no time");
		assert.equal(fluencySampleOf({ at: "x", format: "mcq", rung: 3, elapsedMs: FLUENCY_MIN_ELAPSED_MS - 1 }), null, "a double click");
		assert.equal(fluencySampleOf({ at: "x", format: "mcq", rung: 3, elapsedMs: 70_000 })?.ratio, 2);
		assert.equal(fluencySampleOf({ at: "x", format: "mcq", rung: 3, elapsedMs: 3_600_000 })?.ratio, FLUENCY_RATIO_MAX, "a tab left open");
		assert.equal(fluencySampleOf({ at: "x", format: "open", rung: 6, elapsedMs: 1_000 })?.ratio, FLUENCY_RATIO_MIN);
	});

	it("keeps only the newest samples", () => {
		let samples: MasteryFluencySample[] = [];
		for (let i = 0; i < FLUENCY_RECENT_MAX + 3; i++) samples = pushFluencySample(samples, sample(i + 1));
		assert.equal(samples.length, FLUENCY_RECENT_MAX);
		assert.equal(samples[0]!.ratio, 4);
	});
});

describe("fluency state", () => {
	it("automatic needs two fast answers; developing up to 1.8×; then labored", () => {
		assert.equal(fluencyStateOf(0.9, 1), "developing", "one fast answer is not automaticity yet");
		assert.equal(fluencyStateOf(0.9, 2), "automatic");
		assert.equal(fluencyStateOf(1.5, 4), "developing");
		assert.equal(fluencyStateOf(2.0, 4), "labored");
	});

	it("reads the median of recent samples and the entity's place in the DAG", () => {
		assert.equal(computeFluency(emptyMasteryState(KEY)), null);
		const dag = buildMasteryDag([
			{ from: KEY, to: "b" },
			{ from: KEY, to: "c" },
		]);
		const fluency = computeFluency(withSamples(KEY, [0.5, 2.5, 3, 2.2]), dag)!;
		assert.equal(fluency.ratio, 2.35);
		assert.equal(fluency.state, "labored");
		assert.equal(fluency.samples, 4);
		assert.equal(fluency.directDependents, 2);
		assert.equal(fluency.isFundamental, true);
		assert.equal(computeFluency(withSamples(KEY, [2.5]))!.isFundamental, false, "no DAG, no dependents");
	});

	it("a fundamental has 2 direct or 3 transitive dependents", () => {
		const chain = buildMasteryDag([
			{ from: "a", to: "b" },
			{ from: "b", to: "c" },
			{ from: "c", to: "d" },
		]);
		assert.deepEqual(outDegreeOf(chain, "a"), { direct: 1, transitive: 3 });
		assert.equal(isFundamentalDegree(outDegreeOf(chain, "a")), true);
		assert.equal(isFundamentalDegree(outDegreeOf(chain, "b")), false);
		assert.deepEqual(outDegreeOf(chain, "d"), { direct: 0, transitive: 0 });
	});
});

describe("fluency in the engine", () => {
	it("records independent, non-guess, timed correct answers only — and never changes a stage for it", () => {
		let state = emptyMasteryState(KEY);
		const apply = (event: MasteryEvent) => {
			state = applyMasteryEvent(state, event, options).state;
		};
		apply(ev({ elapsedMs: 70_000 }));
		assert.equal(state.recentFluency.length, 1);
		assert.equal(state.recentFluency[0]!.ratio, 2);
		apply(ev({ elapsedMs: 70_000, hintsRevealed: 1, hintsTotal: 2 }));
		apply(ev({ elapsedMs: 70_000, confidence: 10 }));
		apply(ev({ elapsedMs: 70_000, outcome: "incorrect" }));
		apply(ev({}));
		assert.equal(state.recentFluency.length, 1, "assisted, guessed, wrong and untimed answers are not fluency evidence");

		const slow = applyMasteryEvent(emptyMasteryState(KEY), ev({ elapsedMs: 300_000 }), options).state;
		const fast = applyMasteryEvent(emptyMasteryState(KEY), ev({ elapsedMs: 10_000 }), options).state;
		assert.equal(slow.stage, fast.stage);
	});
});

describe("labored fundamentals downstream", () => {
	const fundamental = "plan:chat_1:limits";
	const target = "plan:chat_1:derivatives";
	const dag = buildMasteryDag([
		{ from: fundamental, to: target },
		{ from: fundamental, to: "plan:chat_1:continuity" },
	]);

	it("a proficient but labored fundamental is a root-cause suspect", () => {
		const states = new Map<string, MasteryEntityState>([
			[
				target,
				{
					...emptyMasteryState(target),
					stage: "attempted",
					recentGraded: [
						{ eventId: "e1", at: new Date(T0 - 2 * HOUR).toISOString(), outcome: "incorrect" },
						{ eventId: "e2", at: new Date(T0 - HOUR).toISOString(), outcome: "incorrect" },
					],
				},
			],
			[
				fundamental,
				{
					...withSamples(fundamental, [2.4, 2.6, 3]),
					stage: "proficient",
					peakStage: "proficient",
					proficientAt: new Date(T0 - HOUR).toISOString(),
					freshnessAnchorAt: new Date(T0 - HOUR).toISOString(),
					stabilityDays: 7,
					halfLifeDays: 7,
				},
			],
		]);
		const report = findRootCauseSuspects(states, dag, T0).find((item) => item.entityKey === target);
		assert.deepEqual(report?.suspects.map((suspect) => [suspect.key, suspect.reasons]), [[fundamental, ["slow-fundamental"]]]);

		// Fluent, it is no suspect.
		states.set(fundamental, { ...states.get(fundamental)!, recentFluency: [sample(0.7), sample(0.8)] });
		assert.equal(findRootCauseSuspects(states, dag, T0).find((item) => item.entityKey === target), undefined);
	});

	it("the tutor's note asks for quick fluency warmups on labored fundamentals", () => {
		const entity = {
			key: fundamental,
			kind: "plan",
			chatId: "chat_1",
			nodeId: "limits",
			title: "Limits",
			firstSeenAt: "2026-11-01T10:00:00.000Z",
			updatedAt: "2026-11-02T10:00:00.000Z",
			stage: "proficient",
			stageSince: null,
			proficientAt: null,
			peakStage: "proficient",
			highestRung: 4,
			lastEventAt: null,
			lastGradedAt: null,
			freshness: null,
			fluency: { state: "labored", ratio: 2.4, medianElapsedMs: 84_000, samples: 3, directDependents: 2, transitiveDependents: 2, isFundamental: true },
			openGaps: [],
			counts: { events: 3, correct: 3, partial: 0, incorrect: 0, ungraded: 0, independent: 3, assisted: 0, luckyGuesses: 0, overconfidentMisses: 0, dontKnow: 0 },
			missClasses: {},
			luckyGuessAt: null,
			overconfidentMissAt: null,
			regressedAt: null,
			challengePassed: false,
			nextGate: { nextStage: "mastered", progress: 0.5, readyToMaster: false, requirements: [] },
		} satisfies MasteryEntityView;
		const note = masteryContextNote(
			{
				generatedAt: "2026-11-02T10:00:00.000Z",
				eventCount: 3,
				counts: {
					plan: { not_started: 0, attempted: 0, familiar: 0, proficient: 1, mastered: 0 },
					graph: { not_started: 0, attempted: 0, familiar: 0, proficient: 0, mastered: 0 },
					topic: { not_started: 0, attempted: 0, familiar: 0, proficient: 0, mastered: 0 },
				},
				freshness: { fresh: 0, aging: 0, due: 0 },
				entities: [entity],
				rootCauses: [],
				calibration: DEFAULT_FSRS_CALIBRATION,
			},
			{ mode: "teach", chatId: "chat_1" },
		);
		assert.ok(note?.includes("Labored fundamentals"), note);
		assert.ok(note?.includes("- Limits [node: limits]: 2.4× the expected time (median 84s over 3 answers; 2 topics build on it)"), note);
	});
});
