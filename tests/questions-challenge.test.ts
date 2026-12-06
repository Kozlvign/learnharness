/**
 * Question bank (fork feature, docs/questions-and-mastery.md): assembling
 * runs — the mixed-context rule, the topic interleave, the seeded exam
 * sample, the mastery challenge's priorities and gaps, the root-cause
 * battery, and a finished run's report.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildMasteryDag } from "../src/core/mastery/dag.ts";
import { emptyMasteryState } from "../src/core/mastery/engine.ts";
import type { MasteryEntityState, MasteryTransition } from "../src/core/mastery/contract.ts";
import type { QuestionAttempt, QuestionRecord, QuestionRun } from "../src/core/questions/contract.ts";
import { questionStatsOf } from "../src/core/questions/filter.ts";
import {
	buildMasteryChallenge,
	buildRootCauseBattery,
	CHALLENGE_REPEAT_AFTER_MS,
	interleaveByTopic,
	primaryKeyOf,
	questionMixedContext,
	runMixedContext,
	sampleExam,
	seededShuffle,
} from "../src/core/questions/challenge.ts";
import { buildRunReport, runAttempts } from "../src/core/questions/report.ts";

const T0 = Date.parse("2026-11-10T12:00:00.000Z");
const iso = (hours: number) => new Date(T0 + hours * 3_600_000).toISOString();
const dayKeyOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function question(id: string, patch: Partial<QuestionRecord> = {}): QuestionRecord {
	return {
		id,
		kind: "tf",
		origin: "manual",
		stem: id,
		tf: { answer: true },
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

function attempt(questionId: string, at: number, outcome: QuestionAttempt["outcome"], patch: Partial<QuestionAttempt> = {}): QuestionAttempt {
	return {
		id: `qa_${questionId}_${at}`,
		questionId,
		runId: "run_1",
		mode: "drill",
		at: iso(at),
		mixedContext: true,
		answer: { kind: "tf", value: outcome === "correct" },
		outcome,
		gradedBy: "auto",
		hintsRevealed: 0,
		hintsTotal: 0,
		glossaryReveals: 0,
		elapsedMs: 2000,
		...patch,
	};
}

const state = (key: string, patch: Partial<MasteryEntityState>): MasteryEntityState => ({ ...emptyMasteryState(key), ...patch });
/** A rung-3 multiple-choice question: it can prove transfer. */
const applied = (id: string, patch: Partial<QuestionRecord> = {}) =>
	question(id, { kind: "mcq", tf: undefined, rung: 3, options: [{ id: "a", text: "a", correct: true }, { id: "b", text: "b", correct: false }], ...patch });

describe("run assembly", () => {
	it("groups by topic, else the first link, else the question itself", () => {
		assert.equal(primaryKeyOf(question("q1", { topicId: "a", links: ["graph:n_1"] })), "topic:a");
		assert.equal(primaryKeyOf(question("q2", { links: ["graph:n_1"] })), "graph:n_1");
		assert.equal(primaryKeyOf(question("q3")), "question:q3");
		assert.equal(runMixedContext([question("q1", { topicId: "a" }), question("q2", { topicId: "a" })]), false);
		assert.equal(runMixedContext([question("q1", { topicId: "a" }), question("q2", { topicId: "b" })]), true);
	});

	it("interleaves topics, keeping each topic's order", () => {
		const items = ["a1", "a2", "a3", "b1", "b2", "c1"].map((id) => question(id, { topicId: id[0] }));
		const order = interleaveByTopic(items).map((item) => item.id);
		assert.deepEqual(order, ["a1", "b1", "a2", "b2", "a3", "c1"]);
		for (let i = 1; i < order.length; i++) assert.notEqual(order[i]![0], order[i - 1]![0]);
		// One topic only: the order stays.
		assert.deepEqual(interleaveByTopic(items.slice(0, 3)).map((item) => item.id), ["a1", "a2", "a3"]);
	});

	it("an exam sample is reproducible from its seed", () => {
		const items = Array.from({ length: 30 }, (_, i) => question(`q${i}`));
		const first = sampleExam(items, 10, "run_x").map((item) => item.id);
		assert.equal(first.length, 10);
		assert.equal(new Set(first).size, 10);
		assert.deepEqual(sampleExam(items, 10, "run_x").map((item) => item.id), first);
		assert.notDeepEqual(sampleExam(items, 10, "run_y").map((item) => item.id), first);
		assert.equal(sampleExam(items, 100, "run_x").length, 30);
		assert.deepEqual([...seededShuffle([1, 2, 3, 4], "s")].sort(), [1, 2, 3, 4]);
	});
});

describe("mastery challenge", () => {
	const nowMs = T0;
	const states = new Map<string, MasteryEntityState>([
		["topic:mastered-fresh", state("topic:mastered-fresh", { stage: "mastered", peakStage: "mastered", proficientAt: iso(-48), freshnessAnchorAt: iso(-2), halfLifeDays: 30 })],
		["topic:fading", state("topic:fading", { stage: "mastered", peakStage: "mastered", proficientAt: iso(-900), freshnessAnchorAt: iso(-900), halfLifeDays: 5 })],
		["topic:ready", state("topic:ready", { stage: "proficient", peakStage: "proficient", proficientAt: iso(-20), freshnessAnchorAt: iso(-20), halfLifeDays: 10 })],
		["topic:too-soon", state("topic:too-soon", { stage: "proficient", peakStage: "proficient", proficientAt: iso(-1), freshnessAnchorAt: iso(-1), halfLifeDays: 10 })],
		["topic:fragile", state("topic:fragile", { stage: "familiar", peakStage: "familiar", lastGradedAt: iso(-3) })],
		["topic:slipped", state("topic:slipped", { stage: "familiar", peakStage: "mastered", regressedAt: iso(-5), lastGradedAt: iso(-5) })],
		["topic:empty", state("topic:empty", { stage: "attempted", peakStage: "attempted", lastGradedAt: iso(-4) })],
	]);
	const bank = [
		question("fading-1", { topicId: "fading" }),
		question("ready-1", { topicId: "ready" }),
		question("too-soon-1", { topicId: "too-soon" }),
		question("fragile-old", { topicId: "fragile", createdAt: iso(-200) }),
		question("fragile-new", { topicId: "fragile", createdAt: iso(-10) }),
		question("slipped-1", { topicId: "slipped" }),
		question("fresh-1", { topicId: "mastered-fresh" }),
	];

	it("orders by need: slipped, fragile, ready to master, fading; fresh and unspaced topics wait", () => {
		const result = buildMasteryChallenge({ questions: bank, stats: new Map(), states, nowMs, dayKeyOf });
		const categories = new Map(result.picks.map((pick) => [pick.questionId, pick.category]));
		assert.deepEqual([...categories.keys()].sort(), ["fading-1", "fragile-old", "ready-1", "slipped-1"]);
		assert.equal(categories.get("slipped-1"), "regressed");
		assert.equal(categories.get("fragile-old"), "fragile", "the oldest unseen question first");
		assert.equal(categories.get("ready-1"), "ready");
		assert.equal(categories.get("fading-1"), "aging");
		// A topic with no question is reported; so is every topic whose only
		// questions (true/false, no rung) cannot close its next gate — they
		// are still picked as fallbacks.
		assert.deepEqual(result.gaps.map((gap) => [gap.entityKey, gap.reason, gap.category]), [
			["topic:slipped", "no-gate-matching-questions", "regressed"],
			["topic:fragile", "no-gate-matching-questions", "fragile"],
			["topic:empty", "no-questions", "fragile"],
			["topic:ready", "no-gate-matching-questions", "ready"],
			["topic:fading", "no-gate-matching-questions", "aging"],
		]);
		assert.equal(result.gaps.find((gap) => gap.entityKey === "topic:empty")?.gateSpec?.nextStage, "familiar");
		assert.ok(result.picks.every((pick) => pick.gateMatched === false));
		// The size caps the battery, by priority.
		const small = buildMasteryChallenge({ questions: bank, stats: new Map(), states, nowMs, dayKeyOf, size: 2 });
		assert.deepEqual(small.picks.map((pick) => pick.category).sort(), ["fragile", "regressed"]);
	});

	it("repeats a question only after a day, and says so", () => {
		const onlyFragile = new Map([["topic:fragile", states.get("topic:fragile")!]]);
		const recent = questionStatsOf([attempt("fragile-old", -2, "incorrect"), attempt("fragile-new", -3, "incorrect")]);
		const none = buildMasteryChallenge({ questions: bank, stats: recent, states: onlyFragile, nowMs, dayKeyOf });
		assert.deepEqual(none.picks, []);
		assert.deepEqual(none.gaps.map((gap) => [gap.entityKey, gap.reason, gap.category]), [["topic:fragile", "no-unseen-questions", "fragile"]]);
		assert.equal(none.gaps[0]?.gateSpec?.nextStage, "proficient");
		const days = CHALLENGE_REPEAT_AFTER_MS / 3_600_000;
		const older = questionStatsOf([attempt("fragile-old", -days - 5, "incorrect"), attempt("fragile-new", -days - 1, "incorrect")]);
		const repeat = buildMasteryChallenge({ questions: bank, stats: older, states: onlyFragile, nowMs, dayKeyOf });
		assert.deepEqual(repeat.picks.map((pick) => pick.questionId), ["fragile-old"], "the one answered longest ago");
	});

	it("archived questions are never picked", () => {
		const result = buildMasteryChallenge({
			questions: [question("slipped-1", { topicId: "slipped", archived: true })],
			stats: new Map(),
			states: new Map([["topic:slipped", states.get("topic:slipped")!]]),
			nowMs,
			dayKeyOf,
		});
		assert.deepEqual(result.picks, []);
		assert.equal(result.gaps[0]?.reason, "no-questions");
	});
});

describe("root-cause battery", () => {
	const target = "plan:chat_1:derivatives";
	const dag = buildMasteryDag([
		{ from: "plan:chat_1:limits", to: target },
		{ from: "plan:chat_1:functions", to: "plan:chat_1:limits" },
		{ from: "plan:chat_1:algebra", to: target },
	]);
	const misses = [
		{ eventId: "e1", at: iso(-5), outcome: "incorrect" as const },
		{ eventId: "e2", at: iso(-2), outcome: "incorrect" as const },
	];
	const states = new Map<string, MasteryEntityState>([
		[target, state(target, { stage: "attempted", recentGraded: misses })],
		["plan:chat_1:limits", state("plan:chat_1:limits", { stage: "familiar" })],
		["plan:chat_1:algebra", state("plan:chat_1:algebra", { stage: "mastered", proficientAt: iso(-48), freshnessAnchorAt: iso(-2), halfLifeDays: 30 })],
	]);
	const bank = [
		question("lim-1", { links: ["plan:chat_1:limits"], createdAt: iso(-50) }),
		question("lim-2", { links: ["plan:chat_1:limits"], createdAt: iso(-40) }),
		question("lim-3", { links: ["plan:chat_1:limits"], createdAt: iso(-30) }),
		question("alg-1", { links: ["plan:chat_1:algebra"] }),
	];

	it("tests the suspects nearest first, two questions each, and reports untested ones", () => {
		const result = buildRootCauseBattery({ questions: bank, stats: new Map(), states, nowMs: T0, dayKeyOf, dag, entityKey: target });
		assert.deepEqual(result.picks.map((pick) => pick.questionId).sort(), ["lim-1", "lim-2"]);
		assert.ok(result.picks.every((pick) => pick.category === "prerequisite" && pick.entityKey === "plan:chat_1:limits"));
		// The mastered, fresh prerequisite is no suspect; the unverified one has
		// no question; the limits items (true/false) fit no diagnostic gate.
		assert.deepEqual(result.gaps.map((gap) => [gap.entityKey, gap.reason, gap.category]), [
			["plan:chat_1:limits", "no-gate-matching-questions", "prerequisite"],
			["plan:chat_1:functions", "no-questions", "prerequisite"],
		]);
	});

	it("without a radar report every weak or due ancestor is a suspect", () => {
		const quiet = new Map(states);
		quiet.set(target, state(target, { stage: "attempted" }));
		const result = buildRootCauseBattery({ questions: bank, stats: new Map(), states: quiet, nowMs: T0, dayKeyOf, dag, entityKey: target, size: 1 });
		assert.deepEqual(result.picks.map((pick) => pick.questionId), ["lim-1"]);
	});
});

describe("run report", () => {
	const questions = new Map([
		["q1", question("q1", { topicId: "a" })],
		["q2", question("q2", { topicId: "a" })],
		["q3", question("q3", { topicId: "b" })],
		["q4", question("q4", { kind: "open", tf: undefined, answer: "x" })],
		["q5", question("q5", { topicId: "b" })],
	]);
	const run: QuestionRun = {
		id: "run_1",
		mode: "exam",
		title: "Exam",
		questionIds: ["q1", "q2", "q3", "q4", "q5"],
		feedback: "end",
		mixedContext: true,
		drafts: { q4: { answer: { kind: "open", text: "y" }, hintsRevealed: 0, glossaryReveals: 0, elapsedMs: 0, at: iso(0) } },
		createdAt: iso(-1),
		finishedAt: iso(0),
	};
	const attempts = [
		attempt("q1", 0, "correct", { masteryEventId: "ev1", elapsedMs: 1000 }),
		attempt("q2", 0, "incorrect", { masteryEventId: "ev2", elapsedMs: 3000 }),
		attempt("q3", 0, "partial", { elapsedMs: 2000 }),
		attempt("q3", -5, "correct", { runId: "run_old" }),
	];
	const transition = (id: string, eventId: string, entityKey: string, from: MasteryTransition["from"], to: MasteryTransition["to"]): MasteryTransition => ({
		id,
		entityKey,
		eventId,
		at: iso(0),
		from,
		to,
		source: "questions",
		direction: "up",
		reason: "correct",
		mixedContext: true,
	});

	it("counts answered, skipped and pending grades, time, topics and the run's own mastery changes", () => {
		assert.equal(runAttempts(run, attempts).size, 3);
		const report = buildRunReport(run, questions, attempts, [
			transition("t1", "ev1", "topic:a", "attempted", "familiar"),
			transition("t2", "other", "topic:z", "familiar", "proficient"),
		], (key) => key.toUpperCase());
		assert.equal(report.total, 5);
		assert.equal(report.answered, 3);
		assert.equal(report.pendingGrade, 1);
		assert.equal(report.skipped, 1);
		assert.deepEqual([report.correct, report.partial, report.incorrect], [1, 1, 1]);
		assert.equal(report.totalElapsedMs, 6000);
		assert.equal(report.meanElapsedMs, 2000);
		assert.deepEqual(report.byTopic.map((topic) => [topic.key, topic.answered, topic.correct]), [["topic:a", 2, 1], ["topic:b", 1, 0]]);
		assert.deepEqual(report.transitions.map((item) => [item.entityKey, item.title, item.from, item.to, item.questionId]), [["topic:a", "TOPIC:A", "attempted", "familiar", "q1"]]);
	});

	it("questionMixedContext rejects blocked consecutive drill items and revealed topics", () => {
		const blocked = [
			question("q1", { topicId: "a" }),
			question("q2", { topicId: "a" }),
			question("q3", { topicId: "b" }),
			question("q4", { topicId: "c" }),
		];
		assert.equal(runMixedContext(blocked.slice(0, 3), "drill"), false, "drill needs >= 3 topics");
		assert.equal(runMixedContext(blocked, "drill"), true);
		const drillRun = { mode: "drill" as const, mixedContext: true };
		assert.equal(questionMixedContext(drillRun, blocked, "q2", false), false, "same topic as previous question in drill");
		assert.equal(questionMixedContext(drillRun, blocked, "q3", false), true, "topic switched from previous question");
		assert.equal(questionMixedContext(drillRun, blocked, "q3", true), false, "topic revealed disables mixed context");
		const examRun = { mode: "exam" as const, mixedContext: true };
		assert.equal(questionMixedContext(examRun, blocked, "q2", false), true);
		assert.equal(questionMixedContext(examRun, blocked, "q2", true), false);
	});

	it("mastery challenge skips questions answered right within the 14-day repeat window", () => {
		const q1 = applied("q_recent_ok", { topicId: "a" });
		const q2 = applied("q_recent_miss", { topicId: "b" });
		const states = new Map<string, MasteryEntityState>([
			["topic:a", { ...emptyMasteryState("topic:a"), stage: "familiar", lastGradedAt: iso(-48) }],
			["topic:b", { ...emptyMasteryState("topic:b"), stage: "familiar", lastGradedAt: iso(-48) }],
		]);
		const stats = questionStatsOf([
			attempt("q_recent_ok", -72, "correct"),
			attempt("q_recent_miss", -72, "incorrect"),
		]);
		const res = buildMasteryChallenge({ questions: [q1, q2], stats, states, nowMs: T0, dayKeyOf });
		// q_recent_ok was credited 3 days ago (< 14 days), so skipped; q_recent_miss was missed (> 24h ago), so eligible!
		assert.deepEqual(res.picks.map((p) => p.questionId), ["q_recent_miss"]);
		assert.ok(res.gaps.some((g) => g.entityKey === "topic:a" && g.reason === "no-unseen-questions"));
	});
});
