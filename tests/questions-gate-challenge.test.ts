/**
 * Gate-aware mastery challenge + Wave 1 leech and linked-miss priorities
 * (fork, docs/questions-and-mastery.md, "Runs").
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { emptyMasteryState } from "../src/core/mastery/engine.ts";
import type { MasteryEntityState } from "../src/core/mastery/contract.ts";
import type { QuestionRecord } from "../src/core/questions/contract.ts";
import { emptyQuestionStats, questionStatsOf } from "../src/core/questions/filter.ts";
import {
	buildMasteryChallenge,
	deriveGateSpec,
	questionMatchesGate,
	scoreQuestionForGate,
} from "../src/core/questions/challenge.ts";

const T0 = Date.parse("2026-11-10T12:00:00.000Z");
const iso = (hours: number) => new Date(T0 + hours * 3_600_000).toISOString();
const dayKeyOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const state = (key: string, patch: Partial<MasteryEntityState>): MasteryEntityState => ({ ...emptyMasteryState(key), ...patch });

function q(id: string, kind: QuestionRecord["kind"], rung: number | undefined, patch: Partial<QuestionRecord> = {}): QuestionRecord {
	return {
		id,
		kind,
		origin: "manual",
		stem: id,
		...(kind === "tf" ? { tf: { answer: true } } : {}),
		...(kind === "mcq" ? { options: [{ id: "a", text: "a", correct: true }, { id: "b", text: "b", correct: false }] } : {}),
		...(kind === "open" ? { answer: "x" } : {}),
		...(rung !== undefined ? { rung } : {}),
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

const attempt = (questionId: string, hours: number, outcome: "correct" | "incorrect") => ({
	id: `qa_${questionId}_${hours}`,
	questionId,
	runId: "run_0",
	mode: "drill" as const,
	at: iso(hours),
	mixedContext: true,
	answer: { kind: "dontKnow" as const },
	outcome,
	gradedBy: "auto" as const,
	hintsRevealed: 0,
	hintsTotal: 0,
	glossaryReveals: 0,
	elapsedMs: 1000,
});

const ready = state("topic:ready", { stage: "proficient", peakStage: "proficient", proficientAt: iso(-30), freshnessAnchorAt: iso(-30), halfLifeDays: 10 });
const familiarPlan = state("plan:c:n1", { stage: "familiar", peakStage: "familiar", lastGradedAt: iso(-3) });
const familiarTopic = state("topic:fam", { stage: "familiar", peakStage: "familiar", lastGradedAt: iso(-3) });

describe("gate-aware challenge + Wave 1 priorities", () => {
	it("derives gate specs and matches bank questions against the ledger rules", () => {
		const readySpec = deriveGateSpec(ready, T0, dayKeyOf);
		assert.equal(readySpec.nextStage, "mastered");
		assert.equal(readySpec.minRung, 4);
		assert.equal(readySpec.openMinRung, 3);
		assert.deepEqual(readySpec.excludeKinds, ["tf"]);
		assert.equal(questionMatchesGate(q("a", "open", 3), readySpec), true);
		assert.equal(questionMatchesGate(q("b", "mcq", 4), readySpec), true);
		assert.equal(questionMatchesGate(q("c", "mcq", 3), readySpec), false);
		assert.equal(questionMatchesGate(q("d", "tf", 6), readySpec), false);

		const planSpec = deriveGateSpec(familiarPlan, T0, dayKeyOf);
		assert.equal(planSpec.minRung, 4);
		assert.equal(planSpec.openMinRung, 3);
		assert.equal(questionMatchesGate(q("e", "open", 3), planSpec), true);
		assert.equal(questionMatchesGate(q("f", "mcq", 3), planSpec), false);
	});

	it("scores gate-matching questions ahead of non-matching ones", () => {
		const spec = deriveGateSpec(ready, T0, dayKeyOf);
		const open4 = scoreQuestionForGate(q("open4", "open", 4, { topicId: "ready" }), "topic:ready", ready, spec, emptyQuestionStats());
		const tf = scoreQuestionForGate(q("tf", "tf", 3, { topicId: "ready" }), "topic:ready", ready, spec, emptyQuestionStats());
		assert.equal(open4.matchesGate, true);
		assert.equal(tf.matchesGate, false);
		assert.ok(open4.score > tf.score);
	});

	it("picks a repeat that moves the gate over a new true/false and reports gate gaps", () => {
		const bank = [q("tf-new", "tf", 3, { topicId: "ready" }), q("open-old", "open", 4, { topicId: "ready" })];
		const stats = questionStatsOf([attempt("open-old", -24 * 20, "incorrect")]);
		const result = buildMasteryChallenge({ questions: bank, stats, states: new Map([["topic:ready", ready]]), nowMs: T0, dayKeyOf });
		assert.deepEqual(result.picks.map((pick) => pick.questionId), ["open-old"]);
		assert.equal(result.picks[0]?.gateMatched, true);

		const famBank = [q("tf1", "tf", 5, { topicId: "fam" }), q("mcq2", "mcq", 2, { topicId: "fam" })];
		const famRes = buildMasteryChallenge({ questions: famBank, stats: new Map(), states: new Map([["topic:fam", familiarTopic]]), nowMs: T0, dayKeyOf });
		assert.equal(famRes.picks.length, 1);
		assert.equal(famRes.picks[0]?.gateMatched, false);
		assert.equal(famRes.gaps[0]?.reason, "no-gate-matching-questions");
		assert.equal(famRes.gaps[0]?.gateSpec?.minRung, 3);
	});

	it("puts leeches and linked misses right after slipped topics", () => {
		const states = new Map<string, MasteryEntityState>([
			["topic:fragile", state("topic:fragile", { stage: "familiar", peakStage: "familiar", lastGradedAt: iso(-1) })],
			["topic:linked", state("topic:linked", { stage: "mastered", peakStage: "mastered", proficientAt: iso(-100), freshnessAnchorAt: iso(-1), halfLifeDays: 30, bridgedAlertAt: iso(-3) })],
			["topic:leech", state("topic:leech", { stage: "mastered", peakStage: "mastered", proficientAt: iso(-100), freshnessAnchorAt: iso(-1), halfLifeDays: 30, leechAt: iso(-4) })],
			["topic:slipped", state("topic:slipped", { stage: "familiar", peakStage: "proficient", regressedAt: iso(-5), lastGradedAt: iso(-5) })],
		]);
		const bank = ["fragile", "linked", "leech", "slipped"].map((topic) => q(`${topic}-1`, "mcq", 3, { topicId: topic }));
		const result = buildMasteryChallenge({ questions: bank, stats: new Map(), states, nowMs: T0, dayKeyOf, size: 3 });
		assert.deepEqual(result.picks.map((pick) => pick.category).sort(), ["leech", "linked-miss", "regressed"]);
	});
});
