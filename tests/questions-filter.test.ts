/**
 * Question bank (fork feature, docs/questions-and-mastery.md): the pure
 * core — the question contract, grading and its ledger evidence, the stats
 * per question, the filters (with the smart notebooks), sorting, counts and
 * the filter parser.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { emptyMasteryState } from "../src/core/mastery/engine.ts";
import type { MasteryEntityState } from "../src/core/mastery/contract.ts";
import {
	parseQuestionAnswerInput,
	parseQuestionDraft,
	parseQuestionRecord,
	questionEntityKeys,
	type QuestionAttempt,
	type QuestionRecord,
	type QuestionTopic,
} from "../src/core/questions/contract.ts";
import { correctOptionId, gradeAnswer, masteryDraftOfAttempt } from "../src/core/questions/grading.ts";
import {
	filterQuestions,
	normalizeSearch,
	parseQuestionFilter,
	questionCounts,
	questionStatsOf,
	smartNotebookCounts,
	sortQuestions,
	tagsInUse,
	topicPath,
	topicWithDescendants,
	type QuestionFilterContext,
} from "../src/core/questions/filter.ts";

const T0 = Date.parse("2026-11-01T12:00:00.000Z");
const iso = (hours: number) => new Date(T0 + hours * 3_600_000).toISOString();

function question(id: string, patch: Partial<QuestionRecord> = {}): QuestionRecord {
	return {
		id,
		kind: "mcq",
		origin: "manual",
		stem: `Statement ${id}`,
		options: [
			{ id: "a", text: "Right", correct: true },
			{ id: "b", text: "Wrong", correct: false, missClass: "discrimination" },
		],
		hints: [],
		links: [],
		tags: [],
		flagged: false,
		archived: false,
		createdAt: iso(0),
		updatedAt: iso(0),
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
		mixedContext: false,
		answer: { kind: "mcq", optionId: outcome === "correct" ? "a" : "b" },
		outcome,
		gradedBy: "auto",
		hintsRevealed: 0,
		hintsTotal: 0,
		glossaryReveals: 0,
		elapsedMs: 1000,
		...patch,
	};
}

const topics: QuestionTopic[] = [
	{ id: "math", name: "Mathematics", parentId: null, createdAt: iso(0), updatedAt: iso(0) },
	{ id: "calc", name: "Calculus", parentId: "math", createdAt: iso(0), updatedAt: iso(0) },
	{ id: "limits", name: "Limits", parentId: "calc", createdAt: iso(0), updatedAt: iso(0) },
	{ id: "law", name: "Law", parentId: null, createdAt: iso(0), updatedAt: iso(0) },
];

function context(attempts: QuestionAttempt[] = [], extra: Partial<QuestionFilterContext> = {}): QuestionFilterContext {
	return { stats: questionStatsOf(attempts), topics, notebooks: [], ...extra };
}

describe("question contract", () => {
	it("a multiple-choice question needs exactly one right option and keeps valid option ids", () => {
		const ok = parseQuestionDraft({ kind: "mcq", stem: " What? ", options: [{ id: "x", text: "1", correct: true }, { id: "x", text: "2" }, { text: "3", missClass: "cue" }] });
		assert.ok(ok.ok);
		assert.equal(ok.value.stem, "What?");
		assert.deepEqual(ok.value.options?.map((option) => option.id), ["x", "o2", "o3"]);
		assert.equal(ok.value.options?.[2]?.missClass, "cue");
		assert.equal(ok.value.origin, "manual");
		assert.equal(parseQuestionDraft({ kind: "mcq", stem: "Q", options: [{ text: "1" }, { text: "2" }] }).ok, false);
		assert.equal(parseQuestionDraft({ kind: "mcq", stem: "Q", options: [{ text: "1", correct: true }, { text: "2", correct: true }] }).ok, false);
		assert.equal(parseQuestionDraft({ kind: "mcq", stem: "Q", options: [{ text: "1", correct: true }] }).ok, false);
		// A right option never carries a miss class.
		const right = parseQuestionDraft({ kind: "mcq", stem: "Q", options: [{ text: "1", correct: true, missClass: "cue" }, { text: "2" }] });
		assert.ok(right.ok);
		assert.equal(right.value.options?.[0]?.missClass, undefined);
	});

	it("true/false needs its verdict; an open question needs a reference", () => {
		assert.equal(parseQuestionDraft({ kind: "tf", stem: "Q" }).ok, false);
		assert.ok(parseQuestionDraft({ kind: "tf", stem: "Q", tf: { answer: false } }).ok);
		assert.equal(parseQuestionDraft({ kind: "open", stem: "Prove it" }).ok, false);
		const open = parseQuestionDraft({ kind: "open", stem: "Prove it", steps: [{ label: "Start", detail: "x = 1" }] });
		assert.ok(open.ok);
		assert.deepEqual(open.value.steps, [{ label: "Start", detail: "x = 1" }]);
		assert.equal(parseQuestionDraft({ kind: "open", stem: "Q", answer: "4", steps: [{ label: "", detail: "x" }] }).ok, false);
	});

	it("links are plan nodes or propositions, never topics; at most three hints", () => {
		const ok = parseQuestionDraft({ kind: "tf", stem: "Q", tf: { answer: true }, topicId: "math", links: ["plan:chat_1:n1", "graph:n_abc", "plan:chat_1:n1"] });
		assert.ok(ok.ok);
		assert.deepEqual(ok.value.links, ["plan:chat_1:n1", "graph:n_abc"]);
		assert.deepEqual(questionEntityKeys({ topicId: "math", links: ok.value.links }), ["topic:math", "plan:chat_1:n1", "graph:n_abc"]);
		assert.equal(parseQuestionDraft({ kind: "tf", stem: "Q", tf: { answer: true }, links: ["topic:math"] }).ok, false);
		assert.equal(parseQuestionDraft({ kind: "tf", stem: "Q", tf: { answer: true }, hints: ["1", "2", "3", "4"] }).ok, false);
		assert.equal(parseQuestionDraft({ kind: "tf", stem: "Q", tf: { answer: true }, rung: 7 }).ok, false);
	});

	it("a stored record keeps its bookkeeping; a malformed one is dropped", () => {
		const record = question("q1");
		assert.deepEqual(parseQuestionRecord(record), record);
		assert.equal(parseQuestionRecord({ ...record, id: "bad id" }), null);
		assert.equal(parseQuestionRecord({ ...record, stem: "" }), null);
	});

	it("an answer drops the confidence of a don't-know and bounds its numbers", () => {
		const parsed = parseQuestionAnswerInput({ questionId: "q1", answer: { kind: "dontKnow" }, confidence: "certain", hintsRevealed: 9, elapsedMs: -5 });
		assert.ok(parsed.ok);
		assert.equal(parsed.value.confidence, undefined);
		assert.equal(parsed.value.hintsRevealed, 0);
		assert.equal(parsed.value.elapsedMs, 0);
		assert.equal(parseQuestionAnswerInput({ questionId: "q1", answer: { kind: "mcq" } }).ok, false);
	});
});

describe("grading", () => {
	it("grades multiple choice and true/false, with the distractor's miss class", () => {
		const mcq = question("q1");
		assert.equal(correctOptionId(mcq), "a");
		assert.deepEqual(gradeAnswer(mcq, { kind: "mcq", optionId: "a" }), { ok: true, outcome: "correct", gradedBy: "auto" });
		assert.deepEqual(gradeAnswer(mcq, { kind: "mcq", optionId: "b" }), { ok: true, outcome: "incorrect", gradedBy: "auto", missClass: "discrimination" });
		assert.equal(gradeAnswer(mcq, { kind: "mcq", optionId: "zzz" }).ok, false);
		const tf = question("q2", { kind: "tf", options: undefined, tf: { answer: false, missClass: "structural" } });
		const right = gradeAnswer(tf, { kind: "tf", value: false });
		assert.ok(right.ok);
		assert.equal(right.outcome, "correct");
		const wrong = gradeAnswer(tf, { kind: "tf", value: true });
		assert.ok(wrong.ok);
		assert.equal(wrong.outcome, "incorrect");
		assert.equal(wrong.missClass, "structural");
		assert.equal(gradeAnswer(mcq, { kind: "tf", value: true }).ok, false);
	});

	it("an open answer takes the learner's grade; don't-know is a miss", () => {
		const open = question("q3", { kind: "open", options: undefined, answer: "42" });
		assert.equal(gradeAnswer(open, { kind: "open", text: "42" }).ok, false);
		const graded = gradeAnswer(open, { kind: "open", text: "41" }, { outcome: "partial", missClass: "careless" });
		assert.ok(graded.ok);
		assert.equal(graded.outcome, "partial");
		assert.equal(graded.gradedBy, "self");
		assert.equal(graded.missClass, "careless");
		const dontKnow = gradeAnswer(open, { kind: "dontKnow" });
		assert.ok(dontKnow.ok);
		assert.equal(dontKnow.outcome, "incorrect");
	});

	it("an answer becomes ledger evidence for the topic and links, at the question's rung", () => {
		const q = question("q1", { topicId: "limits", links: ["graph:n_1"], rung: 4, hints: ["h1", "h2"] });
		const a = attempt("q1", 1, "correct", { confidence: "certain", hintsRevealed: 1, hintsTotal: 2, mixedContext: true });
		const draft = masteryDraftOfAttempt(q, a);
		assert.ok(draft);
		assert.equal(draft.dedupeKey, `questions:${a.id}`);
		assert.equal(draft.source, "questions");
		assert.deepEqual(draft.entityKeys, ["topic:limits", "graph:n_1"]);
		assert.equal(draft.rung, 4);
		assert.equal(draft.hintsRevealed, 1);
		assert.equal(draft.hintsTotal, 2);
		assert.equal(draft.confidenceBand, "certain");
		assert.equal(draft.mixedContext, true);
		assert.deepEqual(draft.ref, { questionId: "q1", attemptId: a.id, runId: "run_1" });
		// No topic and no link: nothing to count for.
		assert.equal(masteryDraftOfAttempt(question("q9"), a), null);
		const dontKnow = masteryDraftOfAttempt(q, attempt("q1", 2, "incorrect", { answer: { kind: "dontKnow" } }));
		assert.equal(dontKnow?.dontKnow, true);
	});
});

describe("stats per question", () => {
	it("counts outcomes and marks lucky guesses and confident misses until recovered", () => {
		const stats = questionStatsOf([
			attempt("q1", 3, "correct", { confidence: "guess" }),
			attempt("q1", 1, "incorrect", { confidence: "certain" }),
			attempt("q2", 1, "incorrect", { confidence: "certain" }),
			attempt("q2", 2, "partial"),
		]);
		const q1 = stats.get("q1")!;
		assert.equal(q1.attempts, 2);
		assert.equal(q1.lastOutcome, "correct");
		assert.equal(q1.lucky, true);
		assert.equal(q1.overconfident, false, "a later right answer clears the confident miss");
		assert.equal(q1.meanElapsedMs, 1000);
		const q2 = stats.get("q2")!;
		assert.equal(q2.overconfident, true);
		assert.equal(q2.lastOutcome, "partial");
	});
});

describe("filters", () => {
	const bank = [
		question("q1", { topicId: "limits", stem: "Cálculo de limites laterais", tags: ["UFPR", "limits"], rung: 2, difficulty: "easy" }),
		question("q2", { topicId: "calc", kind: "tf", options: undefined, tf: { answer: true, explanation: "Because." }, rung: 4, difficulty: "hard", flagged: true }),
		question("q3", { topicId: "law", stem: "Constitutional review", origin: "extracted", note: "Remember art. 5" }),
		question("q4", { stem: "No topic here", links: ["plan:chat_9:n1"], commentary: "Explained" }),
		question("q5", { topicId: "limits", archived: true }),
	];
	const attempts = [attempt("q1", 1, "incorrect", { confidence: "certain" }), attempt("q2", 1, "correct", { confidence: "guess" })];

	it("topics include their subtopics; topic paths read root first", () => {
		assert.deepEqual([...topicWithDescendants(topics, ["math"])].sort(), ["calc", "limits", "math"]);
		assert.deepEqual(topicPath(topics, "limits"), ["Mathematics", "Calculus", "Limits"]);
		const ids = (filter: Parameters<typeof filterQuestions>[1]) => filterQuestions(bank, filter, context(attempts)).map((item) => item.id);
		assert.deepEqual(ids({ topicIds: ["math"] }), ["q1", "q2"]);
		assert.deepEqual(ids({ topicIds: ["limits"] }), ["q1"]);
		assert.deepEqual(ids({ noTopic: true }), ["q4"]);
		assert.deepEqual(ids({ topicIds: ["law"], noTopic: true }), ["q3", "q4"]);
		assert.deepEqual(ids({ archived: true }), ["q5"]);
	});

	it("text search ignores accents and case and reads topics, tags and notes", () => {
		const ids = (text: string) => filterQuestions(bank, { text }, context()).map((item) => item.id);
		assert.equal(normalizeSearch("  Cálculo  DE "), "calculo de");
		assert.deepEqual(ids("calculo LATERAIS"), ["q1"]);
		assert.deepEqual(ids("ufpr"), ["q1"]);
		assert.deepEqual(ids("art. 5"), ["q3"]);
		assert.deepEqual(ids("calculus"), ["q2"], "the topic's name");
		assert.deepEqual(ids("explained"), ["q4"]);
	});

	it("kinds, origins, difficulty, rung range, tags (all) and links", () => {
		const ids = (filter: Parameters<typeof filterQuestions>[1]) => filterQuestions(bank, filter, context()).map((item) => item.id);
		assert.deepEqual(ids({ kinds: ["tf"] }), ["q2"]);
		assert.deepEqual(ids({ origins: ["extracted"] }), ["q3"]);
		assert.deepEqual(ids({ difficulties: ["easy", "hard"] }), ["q1", "q2"]);
		assert.deepEqual(ids({ rungMin: 3 }), ["q2"]);
		assert.deepEqual(ids({ rungMax: 3 }), ["q1"]);
		assert.deepEqual(ids({ tags: ["ufpr", "LIMITS"] }), ["q1"]);
		assert.deepEqual(ids({ tags: ["ufpr", "other"] }), []);
		assert.deepEqual(ids({ links: ["plan:chat_9:n1"] }), ["q4"]);
		assert.deepEqual(ids({ chatId: "chat_9" }), ["q4"]);
	});

	it("statuses match any; a notebook keeps its own questions", () => {
		const ids = (filter: Parameters<typeof filterQuestions>[1], extra: Partial<QuestionFilterContext> = {}) =>
			filterQuestions(bank, filter, context(attempts, extra)).map((item) => item.id);
		assert.deepEqual(ids({ statuses: ["unsolved"] }), ["q3", "q4"]);
		assert.deepEqual(ids({ statuses: ["wrong"] }), ["q1"]);
		assert.deepEqual(ids({ statuses: ["right", "flagged"] }), ["q2"]);
		assert.deepEqual(ids({ statuses: ["overconfident"] }), ["q1"]);
		assert.deepEqual(ids({ statuses: ["lucky"] }), ["q2"]);
		assert.deepEqual(ids({ statuses: ["commented"] }), ["q2", "q4"]);
		assert.deepEqual(ids({ statuses: ["noted"] }), ["q3"]);
		const notebooks = [{ id: "nb1", name: "Mine", questionIds: ["q4", "q1"], createdAt: iso(0), updatedAt: iso(0) }];
		assert.deepEqual(ids({ notebookId: "nb1" }, { notebooks }), ["q1", "q4"]);
		assert.deepEqual(ids({ notebookId: "missing" }, { notebooks }), []);
	});

	it("smart notebooks: misses to recover, sure and wrong, lucky, ready to consolidate and fading", () => {
		const state = (key: string, patch: Partial<MasteryEntityState>): MasteryEntityState => ({ ...emptyMasteryState(key), ...patch });
		const nowMs = T0 + 30 * 3_600_000;
		const states = new Map<string, MasteryEntityState>([
			// Proficient 20 hours ago: spaced, ready to become mastered.
			["topic:limits", state("topic:limits", { stage: "proficient", proficientAt: iso(10), freshnessAnchorAt: iso(10), halfLifeDays: 30 })],
			// Proficient two hours ago: not spaced yet.
			["topic:calc", state("topic:calc", { stage: "proficient", proficientAt: iso(28), freshnessAnchorAt: iso(28), halfLifeDays: 30 })],
			// Mastered long ago with a short half-life: fading.
			["topic:law", state("topic:law", { stage: "mastered", proficientAt: iso(-500), freshnessAnchorAt: iso(-500), halfLifeDays: 3 })],
		]);
		const ctx = context(attempts, { mastery: { states, nowMs, dayKeyOf: (ms) => new Date(ms).toISOString().slice(0, 10) } });
		const ids = (smart: NonNullable<Parameters<typeof filterQuestions>[1]["smart"]>) => filterQuestions(bank, { smart }, ctx).map((item) => item.id);
		assert.deepEqual(ids("unrecovered"), ["q1"]);
		assert.deepEqual(ids("overconfident"), ["q1"]);
		assert.deepEqual(ids("lucky"), ["q2"]);
		assert.deepEqual(ids("ready"), ["q1"]);
		assert.deepEqual(ids("aging"), ["q3"]);
		// Fork, Wave 3: the learner's authored creations (none here).
		assert.deepEqual(smartNotebookCounts(bank, ctx), { unrecovered: 1, overconfident: 1, lucky: 1, ready: 1, aging: 1, authored: 0 });
		// Without the ledger, the mastery notebooks are empty.
		assert.deepEqual(filterQuestions(bank, { smart: "ready" }, context(attempts)), []);
	});

	it("sorts and counts", () => {
		const live = bank.filter((item) => !item.archived);
		const stats = questionStatsOf([...attempts, attempt("q1", 2, "incorrect"), attempt("q4", 5, "correct")]);
		const dated = live.map((item, index) => ({ ...item, createdAt: iso(index) }));
		assert.deepEqual(sortQuestions(dated, "newest", stats).map((item) => item.id), ["q4", "q3", "q2", "q1"]);
		assert.deepEqual(sortQuestions(dated, "oldest", stats).map((item) => item.id), ["q1", "q2", "q3", "q4"]);
		assert.equal(sortQuestions(dated, "most-missed", stats)[0]!.id, "q1");
		assert.deepEqual(sortQuestions(dated, "stale", stats).map((item) => item.id), ["q3", "q2", "q1", "q4"]);
		assert.deepEqual(sortQuestions(dated, "rung", stats).map((item) => item.id).slice(-2), ["q1", "q2"]);
		assert.deepEqual(questionCounts(live, stats), { total: 4, unsolved: 1, wrong: 1, right: 2 });
		assert.deepEqual(tagsInUse([...bank, question("q6", { tags: ["ufpr"] })]), [{ tag: "UFPR", count: 2 }, { tag: "limits", count: 1 }]);
	});

	it("the filter parser keeps only what it knows", () => {
		assert.deepEqual(parseQuestionFilter(null), {});
		assert.deepEqual(
			parseQuestionFilter({
				text: "  x ",
				kinds: ["mcq", "essay", "mcq"],
				statuses: ["wrong", "nope"],
				rungMin: 0,
				rungMax: 4,
				smart: "ready",
				chatId: "bad id",
				archived: "yes",
				noTopic: true,
				tags: [],
			}),
			{ text: "  x ", kinds: ["mcq"], statuses: ["wrong"], rungMax: 4, smart: "ready", noTopic: true },
		);
	});
});
