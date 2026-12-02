/**
 * Mastery ledger (fork feature, docs/questions-and-mastery.md): the pure
 * engine — every stage transition, the anti-guess and illusion-of-competence
 * rules, careless versus conceptual misses, the mixed-and-spaced rule for
 * mastered, gaps, freshness and its half-life, flashcards as a complementary
 * signal, retests, replay order and the implicit refresh of prerequisites.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
	applyMasteryEvent,
	assistanceOf,
	emptyMasteryState,
	replayMastery,
	type MasteryEngineOptions,
} from "../src/core/mastery/engine.ts";
import { computeFreshness, HALF_LIFE_BASE_DAYS, HALF_LIFE_GROWTH, isSpaced } from "../src/core/mastery/freshness.ts";
import { confidenceBandOf, type MasteryEntityState, type MasteryEvent } from "../src/core/mastery/contract.ts";

const KEY = "plan:chat_1:node-a";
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
		rung: 3,
		confidence: 70,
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

/** A proficient entity reached at T0 with an independent rung-4 answer. */
function proficient(): MasteryEntityState {
	return run([ev({ rung: 4 })]).state;
}

/** A mastered entity: proficient at T0, then a spaced mixed success. */
function mastered(): MasteryEntityState {
	return run([ev({ rung: 4 }), ev({ rung: 4, mixedContext: true, atMs: T0 + DAY })]).state;
}

describe("mastery engine: climbing", () => {
	it("an independent transfer answer starts an entity at proficient", () => {
		const { state, transitions } = run([ev({ rung: 3 })]);
		assert.equal(state.stage, "proficient");
		assert.equal(state.proficientAt, new Date(T0).toISOString());
		assert.equal(state.halfLifeDays, HALF_LIFE_BASE_DAYS.proficient);
		assert.equal(transitions[0]?.reason, "independent-transfer");
		assert.equal(transitions[0]?.direction, "up");
	});

	it("a low rung, light help or a guess reaches familiar at most", () => {
		assert.equal(run([ev({ rung: 2 })]).state.stage, "familiar");
		assert.equal(run([ev({ rung: 5, hintsRevealed: 1 })]).state.stage, "familiar");
		const guessed = run([ev({ rung: 5, confidence: 30 })]);
		assert.equal(guessed.state.stage, "familiar");
		assert.equal(guessed.transitions[0]?.reason, "guess-capped");
		assert.ok(guessed.state.luckyGuessAt, "the lucky guess is flagged");
		assert.equal(guessed.state.counts.luckyGuesses, 1);
		// Untagged old checks carry no rung: familiar.
		assert.equal(run([ev({ rung: undefined })]).state.stage, "familiar");
	});

	it("heavy help only reaches attempted, and a given-away target is not independent", () => {
		const heavy = run([ev({ rung: 5, hintsRevealed: 2 })]);
		assert.equal(heavy.state.stage, "attempted");
		assert.equal(heavy.transitions[0]?.reason, "heavy-help");
		const practiceGiven = run([ev({ source: "practice", rung: undefined, givenAway: true, mixedContext: false })]);
		assert.equal(practiceGiven.state.stage, "familiar");
	});

	it("any independent practice solve counts as transfer", () => {
		const { state } = run([ev({ source: "practice", rung: undefined, mixedContext: true, confidence: undefined })]);
		assert.equal(state.stage, "proficient");
	});

	it("after a miss, one correct answer only reaches familiar; a second strong one proficient", () => {
		const { state, transitions } = run([ev({ outcome: "incorrect" }), ev({ rung: 4, atMs: T0 + HOUR }), ev({ rung: 4, atMs: T0 + 2 * HOUR })]);
		assert.deepEqual(transitions.map((t) => t.to), ["attempted", "familiar", "proficient"]);
		assert.equal(state.stage, "proficient");
	});

	it("an open gap blocks proficient until a correct review on the same slug closes it", () => {
		const repair = ev({ rung: 4, intent: "repair", gap: "cancel-keeps-restriction" });
		const afterRepair = run([repair]);
		assert.equal(afterRepair.state.stage, "familiar", "the repair opened the gap (attempted), its correct answer reached familiar");
		assert.deepEqual(afterRepair.state.openGaps, ["cancel-keeps-restriction"]);
		const stillOpen = run([ev({ rung: 4, atMs: T0 + HOUR })], afterRepair.state);
		assert.equal(stillOpen.state.stage, "familiar");
		const review = run([ev({ rung: 4, intent: "review", gap: "cancel-keeps-restriction", mixedContext: true, atMs: T0 + DAY })], stillOpen.state);
		assert.deepEqual(review.state.openGaps, []);
		const after = run([ev({ rung: 4, atMs: T0 + DAY + HOUR })], review.state);
		assert.equal(after.state.stage, "proficient");
	});

	it("a new gap on a proficient entity lowers it one level", () => {
		const { state, transitions } = run([ev({ rung: 3, intent: "repair", gap: "sign-flip", outcome: "ungraded", atMs: T0 + HOUR })], proficient());
		assert.equal(state.stage, "familiar");
		assert.equal(transitions[0]?.reason, "gap-opened");
		assert.equal(transitions[0]?.direction, "down");
	});
});

describe("mastery engine: mastered needs mixed context and spacing", () => {
	it("an in-context success never reaches mastered", () => {
		const { state } = run([ev({ rung: 5, atMs: T0 + 2 * DAY })], proficient());
		assert.equal(state.stage, "proficient");
	});

	it("a mixed success too soon is not spaced", () => {
		const { state } = run([ev({ rung: 4, mixedContext: true, atMs: T0 + 2 * HOUR })], proficient());
		assert.equal(state.stage, "proficient");
	});

	it("a mixed success 12 hours later reaches mastered", () => {
		const { state, transitions } = run([ev({ rung: 4, mixedContext: true, atMs: T0 + 12 * HOUR })], proficient());
		assert.equal(state.stage, "mastered");
		assert.equal(transitions[0]?.reason, "spaced-mixed");
		assert.equal(state.halfLifeDays, HALF_LIFE_BASE_DAYS.mastered);
	});

	it("a new study day counts as spaced after three hours, not before", () => {
		const day = (ms: number) => (ms >= T0 + 5 * HOUR ? "d2" : "d1");
		const opts: MasteryEngineOptions = { dayKeyOf: day };
		const p = applyMasteryEvent(emptyMasteryState(KEY), ev({ rung: 4 }), opts).state;
		assert.equal(applyMasteryEvent(p, ev({ rung: 4, mixedContext: true, atMs: T0 + 5 * HOUR }), opts).state.stage, "mastered");
		const close = (ms: number) => (ms >= T0 + 2 * HOUR ? "d2" : "d1");
		const q = applyMasteryEvent(emptyMasteryState(KEY), ev({ rung: 4 }), { dayKeyOf: close }).state;
		assert.equal(applyMasteryEvent(q, ev({ rung: 4, mixedContext: true, atMs: T0 + 2 * HOUR }), { dayKeyOf: close }).state.stage, "proficient");
		assert.equal(isSpaced(new Date(T0).toISOString(), new Date(T0 + 12 * HOUR).toISOString(), () => "same"), true);
	});

	it("a guess or hint never reaches mastered", () => {
		assert.equal(run([ev({ rung: 4, mixedContext: true, confidence: 0, atMs: T0 + DAY })], proficient()).state.stage, "proficient");
		assert.equal(run([ev({ rung: 4, mixedContext: true, hintsRevealed: 1, atMs: T0 + DAY })], proficient()).state.stage, "proficient");
	});
});

describe("mastery engine: misses", () => {
	it("a first careless slip on mastered material changes nothing; a second one in a row does", () => {
		const slip = run([ev({ outcome: "incorrect", missClass: "careless", mixedContext: true, atMs: T0 + 2 * DAY })], mastered());
		assert.equal(slip.state.stage, "mastered");
		assert.equal(slip.transitions.length, 0);
		assert.equal(slip.state.consecutiveCareless, 1);
		const again = run([ev({ outcome: "incorrect", missClass: "careless", mixedContext: true, atMs: T0 + 2 * DAY + HOUR })], slip.state);
		assert.equal(again.state.stage, "proficient");
		assert.equal(again.transitions[0]?.reason, "careless-repeat");
	});

	it("an execution miss lowers mastered one level; a structural or cue miss two", () => {
		const execution = run([ev({ outcome: "incorrect", missClass: "execution", mixedContext: true, atMs: T0 + 2 * DAY })], mastered());
		assert.equal(execution.state.stage, "proficient");
		const structural = run([ev({ outcome: "incorrect", missClass: "structural", mixedContext: true, atMs: T0 + 2 * DAY })], mastered());
		assert.equal(structural.state.stage, "familiar");
		assert.equal(structural.transitions[0]?.reason, "conceptual-miss");
		assert.equal(structural.state.halfLifeDays, 3);
		assert.ok(structural.state.regressedAt);
	});

	it("a confident miss is an illusion of competence: flagged, and two levels on a cue or structure", () => {
		const { state, transitions } = run([ev({ outcome: "incorrect", missClass: "cue", confidence: 90, mixedContext: true, atMs: T0 + HOUR })], proficient());
		assert.equal(state.stage, "attempted");
		assert.equal(transitions[0]?.reason, "overconfident-miss");
		assert.equal(transitions[0]?.overconfident, true);
		assert.equal(state.counts.overconfidentMisses, 1);
		assert.ok(state.overconfidentMissAt);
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
		const start = run([ev({ rung: 2 })]).state;
		const one = run([ev({ outcome: "incorrect", atMs: T0 + HOUR })], start);
		assert.equal(one.state.stage, "familiar");
		const two = run([ev({ outcome: "incorrect", atMs: T0 + 2 * HOUR })], one.state);
		assert.equal(two.state.stage, "attempted");
		assert.equal(two.transitions[0]?.reason, "repeated-miss");
		const dontKnow = run([ev({ outcome: "incorrect", dontKnow: true, confidence: undefined, atMs: T0 + HOUR })], start);
		assert.equal(dontKnow.state.stage, "attempted");
		assert.equal(dontKnow.transitions[0]?.reason, "dont-know");
		assert.equal(dontKnow.state.counts.dontKnow, 1);
		assert.equal(run([ev({ outcome: "incorrect", missClass: "structural", atMs: T0 + HOUR })], start).state.stage, "attempted");
	});

	it("heavy help on a mixed retest lowers mastered one level", () => {
		const { state, transitions } = run([ev({ rung: 4, hintsRevealed: 3, mixedContext: true, atMs: T0 + 3 * DAY })], mastered());
		assert.equal(state.stage, "proficient");
		assert.equal(transitions[0]?.reason, "heavy-help-retest");
	});

	it("a partial answer reaches familiar from below and lowers mastered on a mixed retest", () => {
		assert.equal(run([ev({ outcome: "partial" })]).state.stage, "familiar");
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

	it("climbing back after a regression is a recovery", () => {
		const down = run([ev({ outcome: "incorrect", missClass: "execution", mixedContext: true, atMs: T0 + 2 * DAY })], mastered());
		// Right after the miss: spaced from the regression, not from the old proficient.
		const tooSoon = run([ev({ rung: 4, mixedContext: true, atMs: T0 + 2 * DAY + HOUR })], down.state);
		assert.equal(tooSoon.state.stage, "proficient");
		const back = run([ev({ rung: 4, mixedContext: true, atMs: T0 + 4 * DAY })], down.state);
		assert.equal(back.state.stage, "mastered");
		assert.equal(back.transitions[0]?.direction, "recovered");
	});
});

describe("mastery engine: freshness", () => {
	it("fresh, aging and due follow the half-life; nothing below familiar", () => {
		const state = proficient();
		const at = (days: number) => computeFreshness(state, T0 + days * DAY)?.state;
		assert.equal(at(0), "fresh");
		assert.equal(at(4.8), "fresh");
		assert.equal(at(6), "aging");
		assert.equal(at(9.2), "due");
		assert.equal(computeFreshness(state, T0)?.dueAt, new Date(T0 + 1.3 * 7 * DAY).toISOString());
		assert.equal(computeFreshness(run([ev({ outcome: "incorrect" })]).state, T0), null);
	});

	it("time alone never lowers a stage", () => {
		const state = mastered();
		assert.equal(computeFreshness(state, T0 + 400 * DAY)?.state, "due");
		assert.equal(state.stage, "mastered");
	});

	it("a spaced independent success reaffirms: the half-life grows", () => {
		const { state, transitions } = run([ev({ rung: 4, atMs: T0 + 3 * DAY })], proficient());
		assert.equal(state.stage, "proficient");
		assert.equal(state.halfLifeDays, HALF_LIFE_BASE_DAYS.proficient * HALF_LIFE_GROWTH);
		assert.equal(transitions[0]?.direction, "reaffirmed");
		assert.equal(state.freshnessAnchorAt, new Date(T0 + 3 * DAY).toISOString());
		// The same session: re-anchored, no growth.
		const same = run([ev({ rung: 4, atMs: T0 + HOUR })], proficient());
		assert.equal(same.state.halfLifeDays, HALF_LIFE_BASE_DAYS.proficient);
		assert.equal(same.transitions.length, 0);
	});
});

describe("mastery engine: flashcards, retests, assistance, replay", () => {
	it("flashcards start an entity at familiar and refresh it, never more", () => {
		const recall = run([ev({ source: "flashcards", rung: undefined })]);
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
		const held = applyMasteryEvent(proficient(), ev({ rung: 3, mixedContext: true, atMs: T0 + 2 * DAY }), options);
		assert.equal(held.retest?.held, true);
		assert.equal(held.retest?.stageBefore, "proficient");
		assert.equal(held.retest?.elapsedDays, 2);
		const failed = applyMasteryEvent(mastered(), ev({ outcome: "incorrect", mixedContext: true, atMs: T0 + 5 * DAY }), options);
		assert.equal(failed.retest?.held, false);
		assert.equal(applyMasteryEvent(proficient(), ev({ atMs: T0 + HOUR }), options).retest, null, "not spaced: no retest");
	});

	it("assistance reads the practice ladder and the opened hints", () => {
		assert.equal(assistanceOf({ source: "practice" }), "none");
		assert.equal(assistanceOf({ source: "practice", hintRung: "R0" }), "none");
		assert.equal(assistanceOf({ source: "practice", hintRung: "R2" }), "light");
		assert.equal(assistanceOf({ source: "practice", hintRung: "R3" }), "heavy");
		assert.equal(assistanceOf({ source: "teach", hintsRevealed: 0 }), "none");
		assert.equal(assistanceOf({ source: "questions", hintsRevealed: 1 }), "light");
		assert.equal(assistanceOf({ source: "teach", hintsRevealed: 2 }), "heavy");
		assert.equal(confidenceBandOf(39), "guess");
		assert.equal(confidenceBandOf(40), "unsure");
		assert.equal(confidenceBandOf(80), "certain");
	});

	it("the replay sorts by time and applies an event to each of its entities", () => {
		const other = "graph:n_1";
		const late = ev({ rung: 4, mixedContext: true, atMs: T0 + DAY, entityKeys: [KEY, other] });
		const early = ev({ rung: 4, atMs: T0, entityKeys: [KEY] });
		const replay = replayMastery([late, early], options);
		assert.equal(replay.states.get(KEY)?.stage, "mastered");
		assert.equal(replay.states.get(other)?.stage, "proficient");
		assert.deepEqual(replay.transitions.map((t) => t.at), [early.at, late.at, late.at]);
	});

	it("an advanced independent success refreshes proficient prerequisites, never past the success", () => {
		const pre = "plan:chat_1:pre";
		const base = ev({ rung: 4, entityKeys: [pre] });
		const later = ev({ rung: 5, atMs: T0 + 4 * DAY });
		const replay = replayMastery([base, later], { ...options, prerequisitesOf: (key) => (key === KEY ? [pre] : []) });
		const state = replay.states.get(pre)!;
		assert.equal(state.stage, "proficient");
		assert.equal(state.freshnessAnchorAt, new Date(T0 + 0.35 * 7 * DAY).toISOString());
		assert.equal(state.implicitRefreshAt, later.at);
		// A familiar prerequisite gets no credit.
		const weak = ev({ rung: 2, entityKeys: [pre] });
		const replay2 = replayMastery([weak, ev({ rung: 5, atMs: T0 + 4 * DAY })], { ...options, prerequisitesOf: () => [pre] });
		assert.equal(replay2.states.get(pre)?.implicitRefreshAt, null);
		// A guess gives none either.
		const replay3 = replayMastery([ev({ rung: 4, entityKeys: [pre] }), ev({ rung: 5, confidence: 0, atMs: T0 + 4 * DAY })], {
			...options,
			prerequisitesOf: () => [pre],
		});
		assert.equal(replay3.states.get(pre)?.implicitRefreshAt, null);
	});
});
