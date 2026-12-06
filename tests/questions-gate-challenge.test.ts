/**
 * The gate-aware mastery challenge (fork, docs/questions-and-mastery.md,
 * "Runs"): what a topic's next gate needs, how a question is scored for
 * it, the leech and linked-miss priorities, and the `no-qualifying-rung`
 * gap with the rung and kind to write.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { computeNextGate, emptyMasteryState } from "../src/core/mastery/engine.ts";
import type { MasteryEntityState } from "../src/core/mastery/contract.ts";
import type { QuestionRecord } from "../src/core/questions/contract.ts";
import { questionStatsOf } from "../src/core/questions/filter.ts";
import {
	buildMasteryChallenge,
	buildRootCauseBattery,
	gateQuestionNeeds,
	questionMeetsNeed,
	questionNeedSpec,
	scoreQuestionForEntity,
} from "../src/core/questions/challenge.ts";
import { buildMasteryDag } from "../src/core/mastery/dag.ts";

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

describe("what the next gate needs", () => {
	it("maps the open requirements to question needs", () => {
		assert.deepEqual(gateQuestionNeeds(computeNextGate(ready, T0, dayKeyOf)), ["strong", "day-strong"]);
		assert.deepEqual(gateQuestionNeeds(computeNextGate(familiarPlan, T0, dayKeyOf)), ["transfer", "plan-challenge"]);
		assert.deepEqual(gateQuestionNeeds(computeNextGate(familiarTopic, T0, dayKeyOf)), ["transfer"]);
		assert.deepEqual(gateQuestionNeeds(computeNextGate(state("topic:x", { stage: "attempted" }), T0, dayKeyOf)), []);
		assert.deepEqual(gateQuestionNeeds(null), []);
	});

	it("follows the ledger's rules for a bank answer", () => {
		assert.equal(questionMeetsNeed(q("a", "mcq", 3), "transfer"), true);
		assert.equal(questionMeetsNeed(q("a", "tf", 6), "transfer"), false);
		assert.equal(questionMeetsNeed(q("a", "open", undefined), "transfer"), false, "no rung, no transfer");
		assert.equal(questionMeetsNeed(q("a", "open", undefined), "day-strong"), true);
		assert.equal(questionMeetsNeed(q("a", "mcq", 3), "day-strong"), false);
		assert.equal(questionMeetsNeed(q("a", "mcq", 4), "plan-challenge"), true);
		assert.equal(questionMeetsNeed(q("a", "open", 3), "plan-challenge"), true);
		assert.equal(questionMeetsNeed(q("a", "mcq", 3), "plan-challenge"), false);
		assert.deepEqual(questionNeedSpec(["transfer"]), { minRung: 3, preferredKind: "mcq" });
		assert.deepEqual(questionNeedSpec(["strong", "day-strong"]), { minRung: 4, preferredKind: "open" });
		assert.equal(questionNeedSpec([]), null);
	});
});

describe("scoring a question for a topic", () => {
	const gate = computeNextGate(ready, T0, dayKeyOf);
	const target = { state: ready, gate, category: "ready" as const };

	it("ready to master: an open or rung-4 question first, true/false and rung 1–2 last", () => {
		const scores = Object.fromEntries(
			[q("open4", "open", 4), q("mcq4", "mcq", 4), q("mcq3", "mcq", 3), q("tf", "tf", 3), q("mcq2", "mcq", 2)].map((question) => [question.id, scoreQuestionForEntity(question, target)]),
		);
		assert.deepEqual(scores, { open4: 50, mcq4: 50, mcq3: 30, tf: -40, mcq2: -40 });
	});

	it("rebuilds a slipped topic with rung 2–3 and hints, not a jump", () => {
		const slipped = state("topic:s", { stage: "familiar", peakStage: "mastered", regressedAt: iso(-2), lastGradedAt: iso(-2) });
		const t = { state: slipped, gate: computeNextGate(slipped, T0, dayKeyOf), category: "regressed" as const };
		assert.equal(scoreQuestionForEntity(q("h", "mcq", 2, { hints: ["look at the sign"] }), t), 30);
		assert.equal(scoreQuestionForEntity(q("n", "mcq", 3), t), 20);
		assert.equal(scoreQuestionForEntity(q("hard", "open", 5), t), 10);
	});

	it("contrasts after a confident miss, applies for a leech, and prefers a new question", () => {
		const shaky = state("topic:o", { stage: "mastered", peakStage: "mastered", overconfidentMissAt: iso(-1), leechAt: iso(-1) });
		const t = { state: shaky, gate: computeNextGate(shaky, T0, dayKeyOf), category: "leech" as const };
		const explained = q("e", "mcq", 2, { options: [{ id: "a", text: "a", correct: true }, { id: "b", text: "b", correct: false, explanation: "tempting because…" }] });
		assert.equal(scoreQuestionForEntity(explained, t), 25);
		assert.equal(scoreQuestionForEntity(q("r3", "mcq", 3), t), 45);
		assert.equal(scoreQuestionForEntity(q("r3", "mcq", 3), t, { attempts: 2 }), 35);
	});
});

describe("the gate-aware challenge", () => {
	it("picks the question that can move the gate, even a repeat over a new true/false", () => {
		const bank = [q("tf-new", "tf", 3, { topicId: "ready" }), q("open-old", "open", 4, { topicId: "ready" }), q("mcq-new", "mcq", 3, { topicId: "ready" })];
		const stats = questionStatsOf([attempt("open-old", -24 * 20, "incorrect")]);
		const result = buildMasteryChallenge({ questions: bank, stats, states: new Map([["topic:ready", ready]]), nowMs: T0, dayKeyOf });
		assert.deepEqual(result.picks.map((pick) => pick.questionId), ["open-old"]);
		assert.deepEqual(result.gaps, []);
	});

	it("reports a topic whose questions cannot meet its gate, with the rung and kind to write", () => {
		const bank = [q("tf1", "tf", 5, { topicId: "fam" }), q("mcq2", "mcq", 2, { topicId: "fam" })];
		const result = buildMasteryChallenge({ questions: bank, stats: new Map(), states: new Map([["topic:fam", familiarTopic]]), nowMs: T0, dayKeyOf });
		assert.equal(result.picks.length, 1, "it still serves the best it has");
		assert.deepEqual(result.gaps, [{ entityKey: "topic:fam", reason: "no-qualifying-rung", category: "fragile", minRung: 3, preferredKind: "mcq" }]);
		// A plan node also needs its challenge: an open rung-4 question.
		const planBank = [q("tf2", "tf", 5, { links: ["plan:c:n1"] })];
		const plan = buildMasteryChallenge({ questions: planBank, stats: new Map(), states: new Map([["plan:c:n1", familiarPlan]]), nowMs: T0, dayKeyOf });
		assert.deepEqual(plan.gaps[0], { entityKey: "plan:c:n1", reason: "no-qualifying-rung", category: "fragile", minRung: 4, preferredKind: "open" });
	});

	it("says so when the questions that meet the gate are used up", () => {
		const bank = [q("good", "mcq", 3, { topicId: "fam" }), q("weak", "tf", 2, { topicId: "fam" })];
		const stats = questionStatsOf([attempt("good", -2, "incorrect")]);
		const result = buildMasteryChallenge({ questions: bank, stats, states: new Map([["topic:fam", familiarTopic]]), nowMs: T0, dayKeyOf });
		assert.deepEqual(result.picks.map((pick) => pick.questionId), ["weak"]);
		assert.deepEqual(result.gaps, [{ entityKey: "topic:fam", reason: "no-unseen-questions", category: "fragile" }]);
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

	it("a prerequisite check scores questions but never reports gate gaps", () => {
		const target = "plan:c:target";
		const dag = buildMasteryDag([{ from: "plan:c:n1", to: target }]);
		const states = new Map<string, MasteryEntityState>([
			[target, state(target, { stage: "attempted", recentGraded: [{ eventId: "e1", at: iso(-5), outcome: "incorrect" }, { eventId: "e2", at: iso(-2), outcome: "incorrect" }] })],
			["plan:c:n1", familiarPlan],
		]);
		const bank = [q("tf", "tf", 2, { links: ["plan:c:n1"] }), q("r4", "mcq", 4, { links: ["plan:c:n1"], createdAt: iso(-1) })];
		const result = buildRootCauseBattery({ questions: bank, stats: new Map(), states, nowMs: T0, dayKeyOf, dag, entityKey: target });
		assert.deepEqual(result.picks.map((pick) => pick.questionId), ["r4", "tf"]);
		assert.deepEqual(result.gaps, []);
	});
});
