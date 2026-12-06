/**
 * Gate-aware selection (fork feature, docs/questions-and-mastery.md): the
 * mastery challenge and the root-cause battery pick, for each topic, the
 * question whose correct answer can move its pending mastery gate
 * (`computeNextGate`), and report the topics whose bank cannot.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildMasteryDag } from "../src/core/mastery/dag.ts";
import { emptyMasteryState } from "../src/core/mastery/engine.ts";
import type { MasteryEntityState } from "../src/core/mastery/contract.ts";
import type { QuestionAttempt, QuestionGateSpec, QuestionRecord } from "../src/core/questions/contract.ts";
import { questionStatsOf } from "../src/core/questions/filter.ts";
import {
	buildMasteryChallenge,
	buildRootCauseBattery,
	deriveGateSpec,
	diagnosticGateSpec,
	GATE_SCORE,
	questionMatchesGate,
	scoreQuestionForGate,
} from "../src/core/questions/challenge.ts";

const T0 = Date.parse("2026-11-10T12:00:00.000Z");
const HOUR = 3_600_000;
const iso = (hours: number) => new Date(T0 + hours * HOUR).toISOString();
const dayKeyOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function question(id: string, patch: Partial<QuestionRecord> = {}): QuestionRecord {
	return {
		id,
		kind: "mcq",
		origin: "manual",
		stem: id,
		hints: [],
		links: [],
		tags: [],
		flagged: false,
		archived: false,
		createdAt: iso(-100),
		updatedAt: iso(-100),
		...patch,
	};
}

function attempt(questionId: string, at: number, outcome: QuestionAttempt["outcome"]): QuestionAttempt {
	return {
		id: `qa_${questionId}_${at}`,
		questionId,
		runId: "run_1",
		mode: "drill",
		at: iso(at),
		mixedContext: true,
		answer: { kind: "mcq", optionId: "a" },
		outcome,
		gradedBy: "auto",
		hintsRevealed: 0,
		hintsTotal: 0,
		glossaryReveals: 0,
		elapsedMs: 20_000,
	};
}

const state = (key: string, patch: Partial<MasteryEntityState> = {}): MasteryEntityState => ({ ...emptyMasteryState(key), ...patch });
const emptyStats = { attempts: 0, correct: 0 } as Parameters<typeof scoreQuestionForGate>[4];

describe("deriveGateSpec", () => {
	it("toward familiar: open or multiple-choice up to rung 3", () => {
		const spec = deriveGateSpec(state("topic:a", { stage: "attempted", peakStage: "attempted", lastGradedAt: iso(-2) }), T0, dayKeyOf);
		assert.equal(spec.nextStage, "familiar");
		assert.deepEqual(spec.missingCodes, ["valid-evidence"]);
		assert.equal(spec.maxRung, 3);
		assert.equal(spec.minRung, undefined);
		assert.deepEqual(spec.preferredKinds, ["open", "mcq"]);
		assert.equal(spec.excludeKinds, undefined);
	});

	it("toward proficient: transfer, non-true/false rung 3+", () => {
		const spec = deriveGateSpec(state("topic:a", { stage: "familiar", peakStage: "familiar" }), T0, dayKeyOf);
		assert.equal(spec.nextStage, "proficient");
		assert.deepEqual(spec.missingCodes, ["evidence-points", "distinct-items", "transfer-proof"]);
		assert.equal(spec.minRung, 3);
		assert.deepEqual(spec.excludeKinds, ["tf"]);
	});

	it("a plan topic also needs its challenge: rung 4+, or open from rung 3", () => {
		const spec = deriveGateSpec(state("plan:chat_1:n1", { stage: "familiar", peakStage: "familiar" }), T0, dayKeyOf);
		assert.ok(spec.missingCodes.includes("plan-challenge"));
		assert.equal(spec.minRung, 4);
		assert.equal(spec.openMinRung, 3);
		assert.equal(questionMatchesGate(question("o", { kind: "open", rung: 3 }), spec), true);
		assert.equal(questionMatchesGate(question("m", { kind: "mcq", rung: 3 }), spec), false);
	});

	it("credited items are excluded from the distinct-items need", () => {
		const spec = deriveGateSpec(state("topic:a", { stage: "familiar", peakStage: "familiar", proficientDistinctItems: ["q:done", "event:x"] }), T0, dayKeyOf);
		assert.deepEqual(spec.excludeQuestionIds, ["done"]);
		assert.equal(questionMatchesGate(question("done", { rung: 4 }), spec), false);
	});

	it("mastered (or waiting for spacing): a reaffirmation, non-true/false rung 3+", () => {
		const spec = deriveGateSpec(state("topic:a", { stage: "mastered", peakStage: "mastered", proficientAt: iso(-100), freshnessAnchorAt: iso(-2), stabilityDays: 14, halfLifeDays: 14 }), T0, dayKeyOf);
		assert.equal(spec.nextStage, null);
		assert.equal(spec.minRung, 3);
		assert.deepEqual(spec.excludeKinds, ["tf"]);
	});

	it("a day after proficient, a day-strong item can close the spacing", () => {
		const spec = deriveGateSpec(state("topic:a", { stage: "proficient", peakStage: "proficient", proficientAt: iso(-30), freshnessAnchorAt: iso(-30), stabilityDays: 7, halfLifeDays: 7 }), T0, dayKeyOf);
		assert.equal(spec.nextStage, "mastered");
		assert.ok(spec.missingCodes.includes("mixed-spaced-spacing"));
		assert.equal(spec.minRung, 4);
		assert.equal(spec.openMinRung, 3);
	});

	it("the diagnostic spec probes rung 2–3, never true/false", () => {
		const spec = diagnosticGateSpec(state("topic:a", { stage: "familiar", peakStage: "familiar" }), T0, dayKeyOf);
		assert.equal(spec.minRung, 2);
		assert.equal(spec.maxRung, 3);
		assert.deepEqual(spec.excludeKinds, ["tf"]);
	});
});

describe("questionMatchesGate & scoreQuestionForGate", () => {
	const spec: QuestionGateSpec = { nextStage: "proficient", missingCodes: ["transfer-proof"], minRung: 3, preferredKinds: ["open", "mcq"], excludeKinds: ["tf"] };

	it("matches format and rung", () => {
		assert.equal(questionMatchesGate(question("a", { kind: "tf", rung: 5 }), spec), false);
		assert.equal(questionMatchesGate(question("b", { rung: 2 }), spec), false);
		assert.equal(questionMatchesGate(question("c", { rung: 3 }), spec), true);
		assert.equal(questionMatchesGate(question("d", { kind: "open" }), spec), false, "no rung is below any minimum");
	});

	it("scores the gate first, then unseen, distinct, rung on target, format and primary topic", () => {
		const best = scoreQuestionForGate(question("q", { rung: 3, topicId: "a" }), "topic:a", { highestRung: 2 }, spec, emptyStats);
		assert.equal(best.matchesGate, true);
		assert.equal(best.score, GATE_SCORE.gate + GATE_SCORE.unseen + GATE_SCORE.distinct + GATE_SCORE.rung + GATE_SCORE.format + GATE_SCORE.primary);
		const jump = scoreQuestionForGate(question("q", { rung: 6, topicId: "a" }), "topic:a", { highestRung: 2 }, spec, emptyStats);
		assert.equal(best.score - jump.score, GATE_SCORE.rung, "no extreme jump above the highest rung shown");
		const tf = scoreQuestionForGate(question("q", { kind: "tf", rung: 3, topicId: "a" }), "topic:a", { highestRung: 2 }, spec, emptyStats);
		assert.equal(tf.matchesGate, false);
		assert.ok(tf.score < jump.score);
	});
});

describe("gate-aware mastery challenge", () => {
	const states = new Map([["topic:a", state("topic:a", { stage: "familiar", peakStage: "familiar", lastGradedAt: iso(-3), highestRung: 2 })]]);

	it("picks the question that can move the gate over an older one that cannot", () => {
		const bank = [
			question("tf-old", { kind: "tf", tf: { answer: true }, rung: 3, topicId: "a", createdAt: iso(-300) }),
			question("mcq-r2", { rung: 2, topicId: "a", createdAt: iso(-200) }),
			question("mcq-r3", { rung: 3, topicId: "a", createdAt: iso(-10) }),
		];
		const result = buildMasteryChallenge({ questions: bank, stats: new Map(), states, nowMs: T0, dayKeyOf });
		assert.deepEqual(result.picks, [
			{ questionId: "mcq-r3", entityKey: "topic:a", category: "fragile", gateMatched: true, missingCodes: ["evidence-points", "distinct-items", "transfer-proof"] },
		]);
		assert.deepEqual(result.gaps, []);
	});

	it("among questions that match, the never-answered one comes before a repeat", () => {
		const bank = [question("seen", { rung: 3, topicId: "a", createdAt: iso(-300) }), question("fresh", { rung: 3, topicId: "a", createdAt: iso(-10) })];
		const stats = questionStatsOf([attempt("seen", -100, "incorrect")]);
		const result = buildMasteryChallenge({ questions: bank, stats, states, nowMs: T0, dayKeyOf });
		assert.deepEqual(result.picks.map((pick) => pick.questionId), ["fresh"]);
	});

	it("without a matching question it still picks one, and reports what the gate needs", () => {
		const bank = [question("tf", { kind: "tf", tf: { answer: true }, topicId: "a" })];
		const result = buildMasteryChallenge({ questions: bank, stats: new Map(), states, nowMs: T0, dayKeyOf });
		assert.equal(result.picks[0]?.gateMatched, false);
		assert.equal(result.gaps.length, 1);
		assert.equal(result.gaps[0]!.reason, "no-gate-matching-questions");
		assert.equal(result.gaps[0]!.gateSpec?.nextStage, "proficient");
		assert.equal(result.gaps[0]!.gateSpec?.minRung, 3);
	});
});

describe("gate-aware root-cause battery", () => {
	const target = "plan:chat_1:derivatives";
	const suspect = "plan:chat_1:limits";
	const dag = buildMasteryDag([{ from: suspect, to: target }]);
	const states = new Map<string, MasteryEntityState>([
		[target, state(target, { stage: "attempted", recentGraded: [{ eventId: "e1", at: iso(-5), outcome: "incorrect" }, { eventId: "e2", at: iso(-2), outcome: "incorrect" }] })],
		[suspect, state(suspect, { stage: "familiar", peakStage: "familiar" })],
	]);

	it("probes each suspect with diagnostic rung 2–3 items, never true/false", () => {
		const bank = [
			question("lim-tf", { kind: "tf", tf: { answer: true }, rung: 2, links: [suspect], createdAt: iso(-400) }),
			question("lim-r5", { rung: 5, links: [suspect], createdAt: iso(-300) }),
			question("lim-r2", { rung: 2, links: [suspect], createdAt: iso(-200) }),
			question("lim-r3", { kind: "open", answer: "x", rung: 3, links: [suspect], createdAt: iso(-100) }),
		];
		const result = buildRootCauseBattery({ questions: bank, stats: new Map(), states, nowMs: T0, dayKeyOf, dag, entityKey: target });
		assert.deepEqual(result.picks.map((pick) => pick.questionId).sort(), ["lim-r2", "lim-r3"]);
		assert.ok(result.picks.every((pick) => pick.gateMatched));
		assert.deepEqual(result.gaps, []);
	});
});
