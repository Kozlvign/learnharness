/**
 * Mastery ledger (fork feature, docs/questions-and-mastery.md): the pure
 * engine — cumulative weighted evidence, explicit multi-item gates, format &
 * confidence weighting, repeat-question attenuation, multi-entity attenuation,
 * anti-guess & illusion-of-competence recovery, careless vs. conceptual misses,
 * strict mixed-and-spaced mastery, gaps, adaptive FSRS-like freshness,
 * flashcards, retests, replay order, implicit refresh, and `computeNextGate`.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
	applyMasteryEvent,
	assistanceOf,
	computeNextGate,
	emptyMasteryState,
	replayMastery,
	type MasteryEngineOptions,
} from "../src/core/mastery/engine.ts";
import {
	computeFreshness,
	growHalfLifeDays,
	HALF_LIFE_BASE_DAYS,
	isMasterySpaced,
	isSpaced,
} from "../src/core/mastery/freshness.ts";
import { confidenceBandOf, type MasteryEntityState, type MasteryEvent } from "../src/core/mastery/contract.ts";
import { FSRS_LAPSE_FLOOR_SEVERE_DAYS, intervalForRetrievability } from "../src/core/mastery/fsrs.ts";

const KEY = "plan:chat_1:node-a";
const TOPIC_KEY = "topic:t_1";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T0 = Date.parse("2026-11-02T10:00:00.000Z");
/** A study day per calendar day in UTC, independent of the machine's zone. */
const options: MasteryEngineOptions = { dayKeyOf: (ms) => new Date(ms - 4 * HOUR).toISOString().slice(0, 10) };

let seq = 0;
function ev(overrides: Partial<MasteryEvent> & { atMs?: number } = {}): MasteryEvent {
	const { atMs, ...rest } = overrides;
	seq += 1;
	return {
		id: `me_${String(seq).padStart(4, "0")}`,
		dedupeKey: `test:${seq}`,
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

/** Apply events in order to one fresh entity. */
function run(events: MasteryEvent[], start: MasteryEntityState = emptyMasteryState(KEY)) {
	let state = start;
	const transitions = [];
	for (const event of events) {
		const out = applyMasteryEvent(state, event, options);
		state = out.state;
		if (out.transition) transitions.push(out.transition);
	}
	return { state, transitions };
}

/** Reach proficient honestly: 2 distinct independent R4 open items at T0 (1.4 + 1.4 = 2.8 >= 2.5). */
function proficient(key = KEY): MasteryEntityState {
	return run(
		[
			ev({ entityKeys: [key], rung: 4, format: "open", atMs: T0 }),
			ev({ entityKeys: [key], rung: 4, format: "open", intent: "challenge", atMs: T0 + 10 * 60_000 }),
		],
		emptyMasteryState(key),
	).state;
}

/** Reach mastered honestly: proficient at T0, then 2 distinct spaced mixed strong items >=24h later. */
function mastered(key = KEY): MasteryEntityState {
	return run(
		[
			ev({ entityKeys: [key], rung: 4, format: "open", mixedContext: true, atMs: T0 + DAY }),
			ev({ entityKeys: [key], rung: 4, format: "open", mixedContext: true, atMs: T0 + DAY + 10 * 60_000 }),
		],
		proficient(key),
	).state;
}

describe("mastery engine: climbing and anti-inflation gates", () => {
	it("never jumps from not_started to proficient in a single answer", () => {
		const single = run([ev({ rung: 5, format: "open" })]);
		assert.equal(single.state.stage, "familiar");
		assert.equal(single.transitions[0]?.direction, "up");
		const gate = computeNextGate(single.state, T0, options.dayKeyOf);
		assert.equal(gate.nextStage, "proficient");
		assert.ok(gate.progress > 0 && gate.progress < 1);
		assert.equal(gate.requirements.find((r) => r.code === "distinct-items")?.done, false);

		// A second distinct strong R4 open item pushes credit over 2.5 and meets all gates.
		const second = run([ev({ rung: 4, format: "open", atMs: T0 + HOUR })], single.state);
		assert.equal(second.state.stage, "proficient");
		assert.equal(second.state.proficientAt, new Date(T0 + HOUR).toISOString());
		assert.equal(second.state.halfLifeDays, HALF_LIFE_BASE_DAYS.proficient);
		assert.equal(second.transitions[0]?.reason, "independent-transfer");
	});

	it("weights formats honestly: TF never reaches proficient, bare MCQ needs ~4 items, open needs 2", () => {
		// Five TF questions still cannot prove transfer (hasTransferProof stays false).
		const fiveTf = run(
			Array.from({ length: 5 }, (_, i) =>
				ev({ entityKeys: [TOPIC_KEY], source: "questions", format: "tf", reasoning: false, rung: 3, atMs: T0 + i * 60_000 }),
			),
			emptyMasteryState(TOPIC_KEY),
		);
		assert.equal(fiveTf.state.stage, "familiar");
		assert.equal(fiveTf.state.hasTransferProof, false);
		// One single TF coin flip stays attempted (0.35 < 0.5).
		const oneTf = run(
			[ev({ entityKeys: [TOPIC_KEY], source: "questions", format: "tf", reasoning: false, rung: 3 })],
			emptyMasteryState(TOPIC_KEY),
		);
		assert.equal(oneTf.state.stage, "attempted");

		// Bare MCQ at R3 with certainty (0.65 each): 3 items = 1.95 (familiar), 4th = 2.60 (proficient).
		const mcqs = Array.from({ length: 4 }, (_, i) =>
			ev({ entityKeys: [TOPIC_KEY], source: "questions", format: "mcq", reasoning: false, rung: 3, confidenceBand: "certain", atMs: T0 + i * 60_000 }),
		);
		const after3 = run(mcqs.slice(0, 3), emptyMasteryState(TOPIC_KEY));
		assert.equal(after3.state.stage, "familiar");
		const after4 = run([mcqs[3]!], after3.state);
		assert.equal(after4.state.stage, "proficient");
	});

	it("repeating the same bank questionId within 14 days never promotes stages", () => {
		const sameQ = (atMs: number, mixedContext = false) =>
			ev({
				entityKeys: [TOPIC_KEY],
				source: "questions",
				format: "open",
				rung: 4,
				confidenceBand: "certain",
				mixedContext,
				ref: { questionId: "q_same" },
				atMs,
			});
		const first = run([sameQ(T0)], emptyMasteryState(TOPIC_KEY));
		assert.equal(first.state.stage, "familiar");
		// Repeating the exact same question 1 hour later or 2 days later must NOT reach proficient!
		const repeated = run([sameQ(T0 + HOUR), sameQ(T0 + 2 * DAY, true)], first.state);
		assert.equal(repeated.state.stage, "familiar");
		assert.equal(repeated.transitions.length, 0);
	});

	it("a guess stays at attempted; unsure and light help cap at familiar; heavy help caps at attempted", () => {
		const guessed = run([ev({ rung: 5, confidence: 30 })]);
		assert.equal(guessed.state.stage, "attempted");
		assert.equal(guessed.transitions[0]?.reason, "guess-capped");
		assert.ok(guessed.state.luckyGuessAt);
		assert.equal(guessed.state.counts.luckyGuesses, 1);

		// Unsure answers never prove transfer or reach proficient.
		const unsure = run([
			ev({ entityKeys: [TOPIC_KEY], rung: 4, format: "open", confidence: 55, atMs: T0 }),
			ev({ entityKeys: [TOPIC_KEY], rung: 4, format: "open", confidence: 55, atMs: T0 + HOUR }),
			ev({ entityKeys: [TOPIC_KEY], rung: 4, format: "open", confidence: 55, atMs: T0 + 2 * HOUR }),
			ev({ entityKeys: [TOPIC_KEY], rung: 4, format: "open", confidence: 55, atMs: T0 + 3 * HOUR }),
		], emptyMasteryState(TOPIC_KEY));
		assert.equal(unsure.state.stage, "familiar");
		assert.equal(unsure.state.hasTransferProof, false);

		// Light help (1 hint or glossary reveal) never adds independent credit.
		const assisted = run([
			ev({ entityKeys: [TOPIC_KEY], rung: 5, hintsRevealed: 1, atMs: T0 }),
			ev({ entityKeys: [TOPIC_KEY], rung: 5, glossaryReveals: 1, atMs: T0 + HOUR }),
			ev({ entityKeys: [TOPIC_KEY], rung: 5, glossaryReveals: 2, atMs: T0 + 2 * HOUR }),
		], emptyMasteryState(TOPIC_KEY));
		assert.equal(assisted.state.stage, "familiar");
		assert.equal(assisted.state.proficientCredit, 0);

		const heavy = run([ev({ rung: 5, hintsRevealed: 2 })]);
		assert.equal(heavy.state.stage, "attempted");
		assert.equal(heavy.transitions[0]?.reason, "heavy-help");

		const practiceGivenOne = run([ev({ source: "practice", rung: undefined, givenAway: true, mixedContext: false })]);
		assert.equal(practiceGivenOne.state.stage, "attempted", "one given-away solve is below familiar (1.0)");
		const practiceGivenTwo = run(
			[ev({ source: "practice", rung: undefined, givenAway: true, mixedContext: false, atMs: T0 + HOUR })],
			practiceGivenOne.state,
		);
		assert.equal(practiceGivenTwo.state.stage, "familiar");
		assert.equal(practiceGivenTwo.state.proficientCredit, 0, "given-away solves never add independent proficient credit");
	});

	it("plan nodes require a challenge/exam, R4+, or 2 reasoned R3+ checks to reach proficient", () => {
		// 4 bare MCQs at R3 without reasoning reach 2.6 credit on a plan node, but fail plan-challenge gate!
		const bareMcqs = Array.from({ length: 4 }, (_, i) =>
			ev({ entityKeys: [KEY], format: "mcq", reasoning: false, rung: 3, confidence: 90, atMs: T0 + i * 60_000 }),
		);
		const withoutChallenge = run(bareMcqs);
		assert.equal(withoutChallenge.state.stage, "familiar");
		assert.equal(withoutChallenge.state.challengePassed, false);
		assert.equal(computeNextGate(withoutChallenge.state, T0 + HOUR, options.dayKeyOf).requirements.find((r) => r.code === "plan-challenge")?.done, false);

		// Passing a challenge check unlocks proficient!
		const withChallenge = run([ev({ entityKeys: [KEY], intent: "challenge", format: "open", rung: 4, atMs: T0 + 10 * 60_000 })], withoutChallenge.state);
		assert.equal(withChallenge.state.stage, "proficient");
		assert.equal(withChallenge.state.challengePassed, true);
	});

	it("practice problems build to proficient across 2 distinct independent non-recall problems", () => {
		const p1 = run([ev({ entityKeys: ["graph:p1"], source: "practice", format: "open", practiceMode: "composition", rung: undefined, mixedContext: true, confidence: undefined, atMs: T0 })], emptyMasteryState("graph:p1"));
		assert.equal(p1.state.stage, "familiar");
		const p2 = run([ev({ entityKeys: ["graph:p1"], source: "practice", format: "open", practiceMode: "discrimination", rung: undefined, mixedContext: true, confidence: undefined, atMs: T0 + HOUR })], p1.state);
		assert.equal(p2.state.stage, "proficient");

		// Pure recall practice never proves transfer.
		const recallOnly = run([
			ev({ entityKeys: ["graph:p2"], source: "practice", format: "open", practiceMode: "recall", rung: undefined, mixedContext: true, confidence: undefined, atMs: T0 }),
			ev({ entityKeys: ["graph:p2"], source: "practice", format: "open", practiceMode: "recall", rung: undefined, mixedContext: true, confidence: undefined, atMs: T0 + HOUR }),
			ev({ entityKeys: ["graph:p2"], source: "practice", format: "open", practiceMode: "recall", rung: undefined, mixedContext: true, confidence: undefined, atMs: T0 + 2 * HOUR }),
		], emptyMasteryState("graph:p2"));
		assert.equal(recallOnly.state.stage, "familiar");
	});

	it("after a miss, requires clean recovery: two consecutive non-miss strong answers to reach proficient", () => {
		const { state, transitions } = run([
			ev({ outcome: "incorrect", confidence: 60, atMs: T0 }),
			ev({ rung: 4, format: "open", atMs: T0 + HOUR }),
			ev({ rung: 4, format: "open", atMs: T0 + 2 * HOUR }),
		]);
		assert.deepEqual(transitions.map((t) => t.to), ["attempted", "familiar", "proficient"]);
		assert.equal(state.stage, "proficient");
	});

	it("an open gap blocks proficient until a correct review on the same slug closes it, and a passing repair never opens or reopens a gap", () => {
		const missedRepair = ev({ rung: 2, format: "open", intent: "repair", outcome: "partial", missClass: "structural", gap: "cancel-keeps-restriction", atMs: T0 });
		const afterRepair = run([missedRepair]);
		assert.equal(afterRepair.state.stage, "attempted");
		assert.deepEqual(afterRepair.state.openGaps, ["cancel-keeps-restriction"]);

		const climb1 = run([ev({ rung: 4, format: "open", atMs: T0 + HOUR })], afterRepair.state);
		const climb2 = run([ev({ rung: 4, format: "open", intent: "challenge", atMs: T0 + 2 * HOUR })], climb1.state);
		assert.equal(climb2.state.stage, "familiar");

		// A correct review closes the gap and unlocks proficient.
		const review = run([ev({ rung: 4, format: "open", intent: "review", gap: "cancel-keeps-restriction", mixedContext: true, atMs: T0 + DAY })], climb2.state);
		assert.deepEqual(review.state.openGaps, []);
		assert.equal(review.state.stage, "proficient");

		// A subsequent passing repair with the same slug must NOT reopen the gap or demote proficient.
		const passingRepair = run([ev({ rung: 2, format: "mcq", intent: "repair", outcome: "correct", gap: "cancel-keeps-restriction", atMs: T0 + DAY + HOUR })], review.state);
		assert.deepEqual(passingRepair.state.openGaps, []);
		assert.equal(passingRepair.state.stage, "proficient");
	});

	it("a correct review on a sibling node in the same course closes the gap cross-node and promotes when ready", () => {
		const nodeA = "plan:chat_course:node-a";
		const nodeB = "plan:chat_course:node-b";
		const replay = replayMastery(
			[
				ev({ entityKeys: [nodeA], rung: 2, format: "open", intent: "repair", outcome: "partial", missClass: "structural", gap: "barra-fracao", atMs: T0 }),
				ev({ entityKeys: [nodeA], rung: 4, format: "open", outcome: "correct", atMs: T0 + HOUR }),
				ev({ entityKeys: [nodeA], rung: 4, format: "open", intent: "challenge", outcome: "correct", atMs: T0 + 2 * HOUR }),
				// Tutor logs review of nodeA's gap while cursor is on nodeB
				ev({ entityKeys: [nodeB], rung: 3, format: "open", intent: "review", outcome: "correct", gap: "barra-fracao", mixedContext: true, atMs: T0 + DAY }),
			],
			options,
		);
		const stateA = replay.states.get(nodeA)!;
		assert.deepEqual(stateA.openGaps, []);
		assert.equal(stateA.stage, "proficient");
	});

	it("a new gap on a proficient entity lowers it one level", () => {
		const { state, transitions } = run([ev({ rung: 3, intent: "repair", gap: "sign-flip", outcome: "ungraded", atMs: T0 + HOUR })], proficient());
		assert.equal(state.stage, "familiar");
		assert.equal(transitions[0]?.reason, "gap-opened");
		assert.equal(transitions[0]?.direction, "down");
	});
});

describe("mastery engine: mastered requires strict mixed context, distinct items, and real spacing", () => {
	it("in-context successes never reach mastered", () => {
		const { state } = run(
			[
				ev({ rung: 5, format: "open", atMs: T0 + 2 * DAY }),
				ev({ rung: 5, format: "open", atMs: T0 + 3 * DAY }),
			],
			proficient(),
		);
		assert.equal(state.stage, "proficient");
	});

	it("mixed successes too soon (<12h or same study day <24h) do not count toward mastered", () => {
		const tooSoon = run(
			[
				ev({ rung: 4, format: "open", mixedContext: true, atMs: T0 + 2 * HOUR }),
				ev({ rung: 4, format: "open", mixedContext: true, atMs: T0 + 3 * HOUR }),
			],
			proficient(),
		);
		assert.equal(tooSoon.state.stage, "proficient");

		// 5 hours across a study-day rollover (e.g. 02:00 -> 07:00) is NOT enough for mastery spacing (needs >=12h on new day or >=24h).
		const day = (ms: number) => (ms >= T0 + 5 * HOUR ? "d2" : "d1");
		assert.equal(isMasterySpaced(new Date(T0).toISOString(), new Date(T0 + 5 * HOUR).toISOString(), day), false);
		assert.equal(isMasterySpaced(new Date(T0).toISOString(), new Date(T0 + 12 * HOUR).toISOString(), day), true);
		assert.equal(isMasterySpaced(new Date(T0).toISOString(), new Date(T0 + 24 * HOUR).toISOString(), () => "same"), true);
		assert.equal(isSpaced(new Date(T0).toISOString(), new Date(T0 + 12 * HOUR).toISOString(), () => "same"), true);
	});

	it("a single spaced mixed success progresses toward mastered (1/2) without instantly crowning", () => {
		const one = run([ev({ rung: 4, format: "open", mixedContext: true, atMs: T0 + DAY })], proficient());
		assert.equal(one.state.stage, "proficient");
		assert.equal(one.state.masteredSpacedItems.length, 1);

		// A second distinct spaced mixed item >=24h after proficientAt completes mastered.
		const two = run([ev({ rung: 4, format: "open", mixedContext: true, atMs: T0 + DAY + HOUR })], one.state);
		assert.equal(two.state.stage, "mastered");
		assert.equal(two.transitions[0]?.reason, "spaced-mixed");
		assert.equal(two.state.halfLifeDays, HALF_LIFE_BASE_DAYS.mastered);
	});

	it("two distinct study days with mixed R3 MCQs also reach mastered, while 2 TFs never do", () => {
		const p = proficient(TOPIC_KEY);
		const d2 = run([ev({ entityKeys: [TOPIC_KEY], source: "questions", format: "mcq", rung: 3, mixedContext: true, confidenceBand: "certain", atMs: T0 + DAY })], p);
		assert.equal(d2.state.stage, "proficient");
		// Second MCQ on the SAME day (only R3 MCQ, not R4+/open) needs a second study day!
		const sameDay = run([ev({ entityKeys: [TOPIC_KEY], source: "questions", format: "mcq", rung: 3, mixedContext: true, confidenceBand: "certain", atMs: T0 + DAY + HOUR })], d2.state);
		assert.equal(sameDay.state.stage, "proficient");
		// On day 3: reaches mastered!
		const d3 = run([ev({ entityKeys: [TOPIC_KEY], source: "questions", format: "mcq", rung: 3, mixedContext: true, confidenceBand: "certain", atMs: T0 + 2 * DAY })], sameDay.state);
		assert.equal(d3.state.stage, "mastered");

		// Two TFs on two different days never reach mastered.
		const tfOnly = run(
			[
				ev({ entityKeys: [TOPIC_KEY], source: "questions", format: "tf", rung: 3, mixedContext: true, confidenceBand: "certain", atMs: T0 + DAY }),
				ev({ entityKeys: [TOPIC_KEY], source: "questions", format: "tf", rung: 3, mixedContext: true, confidenceBand: "certain", atMs: T0 + 2 * DAY }),
			],
			p,
		);
		assert.equal(tfOnly.state.stage, "proficient");
	});

	it("a guess, unsure answer, or hint never counts toward mastered", () => {
		const p = proficient();
		const blocked = run(
			[
				ev({ rung: 4, format: "open", mixedContext: true, confidence: 0, atMs: T0 + DAY }),
				ev({ rung: 4, format: "open", mixedContext: true, confidence: 55, atMs: T0 + DAY + HOUR }),
				ev({ rung: 4, format: "open", mixedContext: true, hintsRevealed: 1, atMs: T0 + 2 * DAY }),
				ev({ rung: 4, format: "open", mixedContext: true, glossaryReveals: 1, atMs: T0 + 3 * DAY }),
			],
			p,
		);
		assert.equal(blocked.state.stage, "proficient");
		assert.equal(blocked.state.masteredSpacedItems.length, 0);
	});
});

describe("mastery engine: misses, regressions, and flag recovery", () => {
	it("a first careless slip on mastered material changes nothing; a second one in a row does", () => {
		const slip = run([ev({ outcome: "incorrect", missClass: "careless", confidence: 60, mixedContext: true, atMs: T0 + 2 * DAY })], mastered());
		assert.equal(slip.state.stage, "mastered");
		assert.equal(slip.transitions.length, 0);
		assert.equal(slip.state.consecutiveCareless, 1);
		const again = run([ev({ outcome: "incorrect", missClass: "careless", confidence: 60, mixedContext: true, atMs: T0 + 2 * DAY + HOUR })], slip.state);
		assert.equal(again.state.stage, "proficient");
		assert.equal(again.transitions[0]?.reason, "careless-repeat");
	});

	it("an execution miss lowers mastered one level; a structural or cue miss two", () => {
		const execution = run([ev({ outcome: "incorrect", missClass: "execution", confidence: 60, mixedContext: true, atMs: T0 + 2 * DAY })], mastered());
		assert.equal(execution.state.stage, "proficient");
		const structural = run([ev({ outcome: "incorrect", missClass: "structural", confidence: 60, mixedContext: true, atMs: T0 + 2 * DAY })], mastered());
		assert.equal(structural.state.stage, "familiar");
		assert.equal(structural.transitions[0]?.reason, "conceptual-miss");
		// A conceptual miss is a severe FSRS lapse: stability drops below
		// mastered's 14 days, never under the 2-day severe floor.
		const stability = structural.state.stabilityDays!;
		assert.ok(stability >= FSRS_LAPSE_FLOOR_SEVERE_DAYS && stability < 14, `stability ${stability}`);
		assert.equal(structural.state.halfLifeDays, stability, "halfLifeDays mirrors the stability");
		assert.ok(structural.state.regressedAt);
	});

	it("a confident miss is flagged and clears after 2 calibrated independent hits", () => {
		const { state, transitions } = run(
			[ev({ outcome: "incorrect", missClass: "cue", confidence: 90, mixedContext: true, atMs: T0 + HOUR })],
			proficient(),
		);
		assert.equal(state.stage, "attempted");
		assert.equal(transitions[0]?.reason, "overconfident-miss");
		assert.equal(transitions[0]?.overconfident, true);
		assert.equal(state.counts.overconfidentMisses, 1);
		assert.ok(state.overconfidentMissAt);

		const afterOne = run([ev({ rung: 4, format: "open", confidence: 90, atMs: T0 + 2 * HOUR })], state);
		assert.ok(afterOne.state.overconfidentMissAt, "one hit is not enough to clear illusion of competence");
		const afterTwo = run([ev({ rung: 4, format: "open", confidence: 90, atMs: T0 + 3 * HOUR })], afterOne.state);
		assert.equal(afterTwo.state.overconfidentMissAt, null, "cleared after 2 calibrated independent hits");
		assert.equal(afterTwo.state.counts.overconfidentMisses, 1, "historical count is preserved");

		const onMastered = run([ev({ outcome: "incorrect", confidence: 100, mixedContext: true, atMs: T0 + 2 * DAY })], mastered());
		assert.equal(onMastered.state.stage, "familiar");
	});

	it("a miss on a harder climb in context does not lower proficient; one within the shown rung does", () => {
		const climb = run([ev({ outcome: "incorrect", rung: 6, atMs: T0 + HOUR })], proficient());
		assert.equal(climb.state.stage, "proficient");
		assert.equal(climb.transitions.length, 0);
		const within = run([ev({ outcome: "incorrect", rung: 3, atMs: T0 + HOUR })], proficient());
		assert.equal(within.state.stage, "familiar");
		const mixed = run([ev({ outcome: "incorrect", rung: 6, mixedContext: true, atMs: T0 + HOUR })], proficient());
		assert.equal(mixed.state.stage, "familiar");
	});

	it("familiar holds one plain miss; a second in a row, a don't-know or a structural miss lowers it", () => {
		const start = run([ev({ rung: 3, format: "open" })]).state;
		assert.equal(start.stage, "familiar");
		const one = run([ev({ outcome: "incorrect", confidence: 60, atMs: T0 + HOUR })], start);
		assert.equal(one.state.stage, "familiar");
		const two = run([ev({ outcome: "incorrect", confidence: 60, atMs: T0 + 2 * HOUR })], one.state);
		assert.equal(two.state.stage, "attempted");
		assert.equal(two.transitions[0]?.reason, "repeated-miss");
		const dontKnow = run([ev({ outcome: "incorrect", dontKnow: true, confidence: undefined, atMs: T0 + HOUR })], start);
		assert.equal(dontKnow.state.stage, "attempted");
		assert.equal(dontKnow.transitions[0]?.reason, "dont-know");
		assert.equal(dontKnow.state.counts.dontKnow, 1);
		assert.equal(run([ev({ outcome: "incorrect", missClass: "structural", confidence: 60, atMs: T0 + HOUR })], start).state.stage, "attempted");
	});

	it("heavy help on a mixed retest lowers mastered one level", () => {
		const { state, transitions } = run([ev({ rung: 4, hintsRevealed: 3, mixedContext: true, atMs: T0 + 3 * DAY })], mastered());
		assert.equal(state.stage, "proficient");
		assert.equal(transitions[0]?.reason, "heavy-help-retest");
	});

	it("a partial answer lands at attempted from not_started and lowers mastered on a mixed retest", () => {
		assert.equal(run([ev({ outcome: "partial" })]).state.stage, "attempted");
		assert.equal(run([ev({ outcome: "partial", mixedContext: true, atMs: T0 + 3 * DAY })], mastered()).state.stage, "proficient");
		assert.equal(run([ev({ outcome: "partial", atMs: T0 + 3 * DAY })], mastered()).state.stage, "mastered");
	});

	it("an ungraded answer is history only", () => {
		const { state, transitions } = run([ev({ outcome: "ungraded" })]);
		assert.equal(state.stage, "not_started");
		assert.equal(state.counts.ungraded, 1);
		assert.equal(state.counts.events, 1);
		assert.equal(transitions.length, 0);
		assert.equal(state.lastGradedAt, null);
	});

	it("climbing back after a regression is a recovery and clears regressedAt once peak is restored", () => {
		const down = run([ev({ outcome: "incorrect", missClass: "execution", confidence: 60, mixedContext: true, atMs: T0 + 2 * DAY })], mastered());
		assert.equal(down.state.stage, "proficient");
		assert.ok(down.state.regressedAt);

		// Right after the miss: spaced from the regression, not from the old proficient.
		const tooSoon = run([ev({ rung: 4, format: "open", mixedContext: true, atMs: T0 + 2 * DAY + HOUR })], down.state);
		assert.equal(tooSoon.state.stage, "proficient");

		const back = run(
			[
				ev({ rung: 4, format: "open", mixedContext: true, atMs: T0 + 4 * DAY }),
				ev({ rung: 4, format: "open", mixedContext: true, atMs: T0 + 4 * DAY + HOUR }),
			],
			down.state,
		);
		assert.equal(back.state.stage, "mastered");
		assert.equal(back.transitions.at(-1)?.direction, "recovered");
		assert.equal(back.state.regressedAt, null, "active regression flag clears upon restoring peakStage");
	});
});

describe("mastery engine: adaptive freshness", () => {
	it("fresh, aging and due follow the continuous retrievability R(t); nothing below familiar", () => {
		const state = proficient();
		const anchorMs = Date.parse(state.freshnessAnchorAt!);
		const at = (days: number) => computeFreshness(state, anchorMs + days * DAY)?.state;
		// Proficient starts at S = 7 days: R(S) = 90%, so fresh until day 7,
		// aging down to R = 78% (≈ 2.74·S ≈ 19.2 days), then due.
		assert.equal(at(0), "fresh");
		assert.equal(at(6.9), "fresh");
		assert.equal(at(7.5), "aging");
		assert.equal(at(19), "aging");
		assert.equal(at(19.5), "due");
		const now = computeFreshness(state, anchorMs + 7 * DAY)!;
		assert.ok(Math.abs(now.retrievability - 0.9) < 1e-6, `R(S) ${now.retrievability}`);
		assert.equal(now.stabilityDays, 7);
		assert.equal(now.calibrated, false);
		assert.equal(computeFreshness(state, anchorMs)?.dueAt, new Date(anchorMs + intervalForRetrievability(7, 0.78) * DAY).toISOString());
		assert.equal(computeFreshness(run([ev({ outcome: "incorrect" })]).state, T0), null);
	});

	it("time alone never lowers a stage", () => {
		const state = mastered();
		assert.equal(computeFreshness(state, T0 + 400 * DAY)?.state, "due");
		assert.equal(state.stage, "mastered");
	});

	it("spaced reaffirmation scales growth by elapsed maturity and entity difficulty", () => {
		const p = proficient();
		const anchorMs = Date.parse(p.freshnessAnchorAt!);
		const early = run([ev({ rung: 4, format: "open", atMs: anchorMs + DAY })], p);
		const mature = run([ev({ rung: 4, format: "open", atMs: anchorMs + 6 * DAY })], p);
		assert.equal(early.transitions[0]?.direction, "reaffirmed");
		assert.equal(mature.transitions[0]?.direction, "reaffirmed");
		assert.ok(mature.state.halfLifeDays! > early.state.halfLifeDays!, "reviewing near due grows half-life more than reviewing after 1 day");

		// Slippery entity (regressions + conceptual misses) grows slower than clean entity.
		const cleanGrow = growHalfLifeDays(14, 14, { regressionCount: 0, conceptualMissCount: 0 });
		const slipperyGrow = growHalfLifeDays(14, 14, { regressionCount: 3, conceptualMissCount: 3 });
		assert.ok(cleanGrow > slipperyGrow);

		// Same session: no growth.
		const same = run([ev({ rung: 4, format: "open", atMs: anchorMs + HOUR })], p);
		assert.equal(same.state.halfLifeDays, HALF_LIFE_BASE_DAYS.proficient);
		assert.equal(same.transitions.length, 0);
	});
});

describe("mastery engine: flashcards, retests, assistance, replay & multi-entity attenuation", () => {
	it("flashcards start an entity at familiar and refresh it, never more", () => {
		const recall = run([ev({ source: "flashcards", rung: undefined, format: undefined })]);
		assert.equal(recall.state.stage, "familiar");
		assert.equal(recall.transitions[0]?.reason, "flashcard");
		const again = run([ev({ source: "flashcards", rung: 6, mixedContext: true, atMs: T0 + 2 * DAY })], recall.state);
		assert.equal(again.state.stage, "familiar");
		assert.equal(again.state.freshnessAnchorAt, new Date(T0 + 2 * DAY).toISOString());
		const forgot = run([ev({ source: "flashcards", outcome: "incorrect", atMs: T0 + 3 * DAY })], proficient());
		assert.equal(forgot.state.stage, "proficient", "a forgotten card does not lower application");
		assert.equal(forgot.state.halfLifeDays, 3);
	});

	it("a spaced retest of proficient or mastered material is recorded with whether it held", () => {
		const held = applyMasteryEvent(proficient(), ev({ rung: 3, format: "open", mixedContext: true, atMs: T0 + 2 * DAY }), options);
		assert.equal(held.retest?.held, true);
		assert.equal(held.retest?.stageBefore, "proficient");
		const failed = applyMasteryEvent(mastered(), ev({ outcome: "incorrect", mixedContext: true, atMs: T0 + 5 * DAY }), options);
		assert.equal(failed.retest?.held, false);
		assert.equal(applyMasteryEvent(proficient(), ev({ atMs: T0 + HOUR }), options).retest, null, "not spaced: no retest");
	});

	it("assistance reads the practice ladder, opened hints, and glossary reveals", () => {
		assert.equal(assistanceOf({ source: "practice" }), "none");
		assert.equal(assistanceOf({ source: "practice", hintRung: "R0" }), "none");
		assert.equal(assistanceOf({ source: "practice", hintRung: "R2" }), "light");
		assert.equal(assistanceOf({ source: "practice", hintRung: "R3" }), "heavy");
		assert.equal(assistanceOf({ source: "teach", hintsRevealed: 0 }), "none");
		assert.equal(assistanceOf({ source: "questions", hintsRevealed: 1 }), "light");
		assert.equal(assistanceOf({ source: "questions", glossaryReveals: 1 }), "light");
		assert.equal(assistanceOf({ source: "teach", hintsRevealed: 2 }), "heavy");
		assert.equal(confidenceBandOf(39), "guess");
		assert.equal(confidenceBandOf(40), "unsure");
		assert.equal(confidenceBandOf(80), "certain");
	});

	it("replay sorts by time and attenuates secondary links on multi-entity questions", () => {
		const primary = "topic:primary";
		const sec1 = "plan:chat_1:sec1";
		const sec2 = "graph:sec2";
		const e1 = ev({ source: "questions", format: "open", rung: 4, atMs: T0, entityKeys: [primary, sec1, sec2] });
		const e2 = ev({ source: "questions", format: "open", rung: 4, atMs: T0 + HOUR, entityKeys: [primary, sec1, sec2] });
		const replay = replayMastery([e2, e1], options);
		// Primary gets 1.4 + 1.4 = 2.8 -> proficient; secondary links get 0.55x (0.77 + 0.77 = 1.54 -> familiar).
		assert.equal(replay.states.get(primary)?.stage, "proficient");
		assert.equal(replay.states.get(sec1)?.stage, "familiar");
		assert.equal(replay.states.get(sec2)?.stage, "familiar");
	});

	it("an advanced independent success refreshes familiar-or-above prerequisites (FIRe), never past the success", () => {
		const pre = "plan:chat_1:pre";
		const p1 = ev({ rung: 4, format: "open", entityKeys: [pre], atMs: T0 });
		const p2 = ev({ rung: 4, format: "open", entityKeys: [pre], atMs: T0 + 10 * 60_000 });
		const later = ev({ rung: 5, format: "open", atMs: T0 + 4 * DAY });
		const replay = replayMastery([p1, p2, later], { ...options, prerequisitesOf: (key) => (key === KEY ? [pre] : []) });
		const state = replay.states.get(pre)!;
		assert.equal(state.stage, "proficient");
		// Without edge kinds a prerequisite edge carries the default FIRe weight, 0.5.
		assert.equal(state.freshnessAnchorAt, new Date(T0 + 10 * 60_000 + 0.5 * 7 * DAY).toISOString());
		assert.equal(state.implicitRefreshAt, later.at);
		// A prerequisite below familiar gets no credit.
		const weak = ev({ rung: 2, format: "open", entityKeys: [pre] });
		const replay2 = replayMastery([weak, ev({ rung: 5, format: "open", atMs: T0 + 4 * DAY })], { ...options, prerequisitesOf: () => [pre] });
		assert.equal(replay2.states.get(pre)?.implicitRefreshAt, null);
		// A guess gives none either.
		const replay3 = replayMastery([p1, p2, ev({ rung: 5, format: "open", confidence: 0, atMs: T0 + 4 * DAY })], {
			...options,
			prerequisitesOf: () => [pre],
		});
		assert.equal(replay3.states.get(pre)?.implicitRefreshAt, null);
	});
});
