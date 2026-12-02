/**
 * Question bank (fork feature, docs/questions-and-mastery.md): server tests
 * — topics, questions and notebooks on disk; drills graded at once and
 * recorded in the mastery ledger; exams graded at the end (with the time
 * limit and open answers graded afterwards); regrades replacing the
 * ledger's evidence; the off switch; the challenge; the HTTP routes
 * (same-origin + header); announcements; torn attempt lines.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { ServerEvent } from "../src/core/events.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-questions-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const bank = await import("../src/server/questions/bank.ts");
const store = await import("../src/server/questions/store.ts");
const { createQuestionsHttp } = await import("../src/server/questions/http.ts");
const mastery = await import("../src/server/mastery/store.ts");
const { QUESTIONS_HEADER } = await import("../src/core/questions/contract.ts");
const { subscribe } = await import("../src/core/events.ts");

const DATA = process.env.LH_DATA_DIR!;
const T0 = Date.parse("2026-11-20T15:00:00.000Z");
let clock = T0;
const deps = { ...bank.DEFAULT_QUESTION_BANK_DEPS, now: () => clock, graphNodes: () => [{ id: "n_prop1", name: "Squeeze theorem", statement: "If g ≤ f ≤ h and g, h → L, then f → L." }] };

function resetData(): void {
	store.clearQuestionsForTests();
	mastery.clearMasteryForTests();
	fs.rmSync(DATA, { recursive: true, force: true });
	clock = T0;
}

beforeEach(resetData);

function mcq(patch: Record<string, unknown> = {}) {
	return {
		kind: "mcq",
		stem: "Which limit is 1?",
		options: [
			{ id: "a", text: "sin(x)/x at 0", correct: true, explanation: "The classic limit." },
			{ id: "b", text: "x at 0", missClass: "discrimination" },
			{ id: "c", text: "1/x at 0" },
		],
		rung: 3,
		...patch,
	};
}

function answer(questionId: string, optionId: string, patch: Record<string, unknown> = {}) {
	return { questionId, answer: { kind: "mcq", optionId }, hintsRevealed: 0, glossaryReveals: 0, elapsedMs: 4000, ...patch };
}

function announcements<T>(fn: () => T): { result: T; count: number } {
	let count = 0;
	const stop = subscribe((event: ServerEvent) => {
		if (event.type === "questions-changed") count += 1;
	});
	try {
		return { result: fn(), count };
	} finally {
		stop();
	}
}

function errorOf(fn: () => unknown): { status: number; message: string } {
	try {
		fn();
	} catch (err) {
		assert.ok(err instanceof bank.QuestionBankError, String(err));
		return { status: err.status, message: err.message };
	}
	assert.fail("expected a refusal");
}

describe("topics, questions and notebooks", () => {
	it("topics nest, dedupe by name among siblings, refuse cycles and keep the ledger's titles", () => {
		const math = bank.createTopic({ name: "Mathematics" }, deps);
		const calc = bank.createTopic({ name: "Calculus", parentId: math.id }, deps);
		assert.equal(bank.createTopic({ name: " calculus ", parentId: math.id }, deps).id, calc.id);
		assert.equal(errorOf(() => bank.createTopic({ name: "x", parentId: "missing" }, deps)).status, 400);
		assert.equal(errorOf(() => bank.updateTopic(math.id, { parentId: calc.id }, deps)).status, 400);
		const entity = mastery.masterySnapshot().entities[`topic:${calc.id}`];
		assert.equal(entity?.kind, "topic");
		assert.equal(entity?.title, "Calculus");
		assert.equal(entity?.detail, "Mathematics › Calculus");
		bank.updateTopic(calc.id, { name: "Differential calculus" }, deps);
		assert.equal(mastery.masterySnapshot().entities[`topic:${calc.id}`]?.title, "Differential calculus");
	});

	it("deleting a topic moves its subtopics and questions up and retires its entity", () => {
		const math = bank.createTopic({ name: "Mathematics" }, deps);
		const calc = bank.createTopic({ name: "Calculus", parentId: math.id }, deps);
		const limits = bank.createTopic({ name: "Limits", parentId: calc.id }, deps);
		const q = bank.createQuestion(mcq({ topicId: calc.id }), deps);
		const run = bank.createRun({ mode: "drill", questionIds: [q.id] }, deps).run!;
		bank.answerInRun(run.id, answer(q.id, "a"), deps);
		bank.deleteTopic(calc.id, deps);
		const after = store.readBank();
		assert.equal(after.topics.find((topic) => topic.id === limits.id)?.parentId, math.id);
		assert.equal(after.questions[0]?.topicId, math.id);
		// Evidence names it: the history stays, marked.
		assert.equal(mastery.masterySnapshot().entities[`topic:${calc.id}`]?.missing, "topic-deleted");
		// No evidence: the snapshot goes.
		bank.deleteTopic(limits.id, deps);
		assert.equal(mastery.masterySnapshot().entities[`topic:${limits.id}`], undefined);
	});

	it("questions validate their topic, merge patches, and leave notebooks when deleted", () => {
		assert.equal(errorOf(() => bank.createQuestion(mcq({ topicId: "missing" }), deps)).status, 400);
		assert.equal(errorOf(() => bank.createQuestion({ kind: "mcq", stem: "x" }, deps)).status, 400);
		const q = bank.createQuestion(mcq({ note: "first" }), deps);
		assert.equal(q.origin, "manual");
		clock += 1000;
		const updated = bank.updateQuestion(q.id, { flagged: true, note: "" }, deps);
		assert.equal(updated.flagged, true);
		assert.equal(updated.note, undefined, "an empty note clears it");
		assert.equal(updated.options?.length, 3);
		assert.equal(updated.createdAt, q.createdAt);
		assert.notEqual(updated.updatedAt, q.updatedAt);
		const notebook = bank.createNotebook({ name: "Review", questionIds: [q.id, "missing", q.id] }, deps);
		assert.deepEqual(notebook.questionIds, [q.id]);
		bank.deleteQuestion(q.id);
		assert.deepEqual(store.readBank().notebooks[0]?.questionIds, []);
		assert.equal(errorOf(() => bank.deleteQuestion(q.id)).status, 404);
	});

	it("notebooks: from a filter (a snapshot), add, remove, rename, delete", () => {
		const a = bank.createQuestion(mcq({ tags: ["ufpr"] }), deps);
		const b = bank.createQuestion(mcq({ stem: "Other" }), deps);
		const snapshot = bank.createNotebook({ name: "UFPR", filter: { tags: ["ufpr"] } }, deps);
		assert.deepEqual(snapshot.questionIds, [a.id]);
		const changed = bank.updateNotebook(snapshot.id, { name: "UFPR 2025", add: [b.id, "missing"], remove: [a.id] }, deps);
		assert.equal(changed.name, "UFPR 2025");
		assert.deepEqual(changed.questionIds, [b.id]);
		assert.equal(errorOf(() => bank.updateNotebook(snapshot.id, { name: "" }, deps)).status, 400);
		bank.deleteNotebook(snapshot.id);
		assert.equal(store.readBank().notebooks.length, 0);
	});

	it("the list pages, counts and resolves topic paths and link titles", () => {
		const math = bank.createTopic({ name: "Mathematics" }, deps);
		for (let i = 0; i < 5; i++) {
			clock += 1000;
			bank.createQuestion(mcq({ stem: `Question ${i}`, topicId: math.id, links: ["graph:n_prop1"] }), deps);
		}
		const page = bank.queryQuestions({ filter: {}, sort: "oldest", offset: 2, limit: 2 }, deps);
		assert.equal(page.total, 5);
		assert.deepEqual(page.items.map((item) => item.question.stem), ["Question 2", "Question 3"]);
		assert.deepEqual(page.items[0]!.topicPath, ["Mathematics"]);
		assert.equal(page.items[0]!.linkTitles["graph:n_prop1"], "Squeeze theorem");
		assert.deepEqual(page.counts, { total: 5, unsolved: 5, wrong: 0, right: 0 });
		const overview = bank.bankOverview(deps);
		assert.equal(overview.totals.questions, 5);
		assert.equal(overview.topics[0]?.count, 5);
		assert.equal(overview.masteryEnabled, true);
	});

	it("persists across a restart", () => {
		const q = bank.createQuestion(mcq(), deps);
		store.clearQuestionsCacheForTests();
		assert.equal(store.readBank().questions[0]?.id, q.id);
	});
});

describe("drills", () => {
	it("grade at once, record ledger evidence and report the stage changes", () => {
		const topic = bank.createTopic({ name: "Limits" }, deps);
		const q1 = bank.createQuestion(mcq({ topicId: topic.id, links: ["graph:n_prop1"] }), deps);
		clock += 1000;
		const q2 = bank.createQuestion(mcq({ stem: "No topic" }), deps);
		const run = bank.createRun({ mode: "drill", filter: {}, sort: "oldest" }, deps).run!;
		assert.deepEqual(run.questionIds, [q1.id, q2.id]);
		assert.equal(run.feedback, "immediate");
		const { result, count } = announcements(() => bank.answerInRun(run.id, answer(q1.id, "b", { confidence: "certain", eliminated: ["c"] }), deps));
		assert.ok(count >= 1, "an answer announces the bank");
		const attempt = result.attempt!;
		assert.equal(attempt.outcome, "incorrect");
		assert.equal(attempt.missClass, "discrimination");
		assert.deepEqual(attempt.eliminated, ["c"]);
		assert.ok(attempt.masteryEventId);
		const event = mastery.readMasteryEvents().find((item) => item.id === attempt.masteryEventId);
		assert.deepEqual(event?.entityKeys, [`topic:${topic.id}`, "graph:n_prop1"]);
		assert.equal(event?.source, "questions");
		assert.equal(event?.confidenceBand, "certain");
		assert.deepEqual(result.transitions.map((item) => [item.entityKey, item.to]), [[`topic:${topic.id}`, "attempted"], ["graph:n_prop1", "attempted"]]);
		assert.equal(result.transitions[1]?.title, "Squeeze theorem");
		// The proposition got a snapshot from the graph.
		assert.equal(mastery.masterySnapshot().entities["graph:n_prop1"]?.title, "Squeeze theorem");
		assert.equal(errorOf(() => bank.answerInRun(run.id, answer(q1.id, "a"), deps)).status, 409);
		// No topic, no link: kept, but no evidence.
		const second = bank.answerInRun(run.id, answer(q2.id, "a"), deps).attempt!;
		assert.equal(second.masteryEventId, undefined);
		assert.equal(errorOf(() => bank.answerInRun(run.id, answer("q_missing", "a"), deps)).status, 400);
		const finished = bank.finishRun(run.id, deps);
		assert.equal(finished.report?.answered, 2);
		assert.equal(errorOf(() => bank.answerInRun(run.id, answer(q1.id, "a"), deps)).status, 409);
		// The stats follow.
		assert.deepEqual(bank.questionDetail(q1.id, deps).stats.overconfident, true);
	});

	it("start at a question, and can require a confidence", () => {
		const q1 = bank.createQuestion(mcq({ stem: "First" }), deps);
		clock += 1000;
		const q2 = bank.createQuestion(mcq({ stem: "Second" }), deps);
		const run = bank.createRun({ mode: "drill", filter: {}, sort: "oldest", startAt: q2.id }, deps).run!;
		assert.deepEqual(run.questionIds, [q2.id]);
		store.saveQuestionBankSettings({ requireConfidence: true });
		assert.equal(errorOf(() => bank.answerInRun(run.id, answer(q2.id, "a"), deps)).status, 400);
		assert.ok(bank.answerInRun(run.id, answer(q2.id, "a", { confidence: "unsure" }), deps).attempt);
		assert.ok(bank.answerInRun(bank.createRun({ mode: "drill", questionIds: [q1.id] }, deps).run!.id, { questionId: q1.id, answer: { kind: "dontKnow" } }, deps).attempt, "don't-know needs no confidence");
	});

	it("an empty selection starts nothing", () => {
		assert.deepEqual(bank.createRun({ mode: "drill", filter: { tags: ["none"] } }, deps), { run: null, gaps: [] });
		assert.equal(errorOf(() => bank.createRun({ mode: "marathon" }, deps)).status, 400);
	});

	it("with recording off, answers are kept without evidence", () => {
		mastery.saveMasterySettings({ enabled: false });
		const topic = bank.createTopic({ name: "Limits" }, deps);
		const q = bank.createQuestion(mcq({ topicId: topic.id }), deps);
		const run = bank.createRun({ mode: "drill", questionIds: [q.id] }, deps).run!;
		const result = bank.answerInRun(run.id, answer(q.id, "a"), deps);
		assert.equal(result.attempt?.masteryEventId, undefined);
		assert.deepEqual(result.transitions, []);
		assert.equal(mastery.readMasteryEvents().length, 0);
		assert.equal(store.readAttempts().length, 1);
		assert.equal(bank.bankOverview(deps).masteryEnabled, false);
	});
});

describe("exams", () => {
	function setup() {
		const topic = bank.createTopic({ name: "Law" }, deps);
		const other = bank.createTopic({ name: "Logic" }, deps);
		const q1 = bank.createQuestion(mcq({ topicId: topic.id }), deps);
		const q2 = bank.createQuestion({ kind: "tf", stem: "True?", tf: { answer: true }, topicId: other.id }, deps);
		const q3 = bank.createQuestion({ kind: "open", stem: "Prove it", answer: "QED", topicId: topic.id }, deps);
		const created = bank.createRun({ mode: "exam", filter: {}, size: 10, timeLimitMinutes: 30 }, deps).run!;
		return { topic, q1, q2, q3, run: created };
	}

	it("keep changeable answers until the end, then grade them and record the evidence", () => {
		const { q1, q2, q3, run } = setup();
		assert.equal(run.feedback, "end");
		assert.equal(run.mixedContext, true);
		assert.equal(run.timeLimitMs, 30 * 60_000);
		assert.equal(run.questionIds.length, 3);
		assert.deepEqual(bank.answerInRun(run.id, answer(q1.id, "b"), deps), { saved: true, transitions: [] });
		bank.answerInRun(run.id, answer(q1.id, "a", { confidence: "certain" }), deps);
		bank.answerInRun(run.id, { questionId: q3.id, answer: { kind: "open", text: "My proof" } }, deps);
		assert.equal(errorOf(() => bank.answerInRun(run.id, { questionId: q2.id, answer: { kind: "mcq", optionId: "a" } }, deps)).status, 400);
		assert.equal(store.readAttempts().length, 0, "nothing graded before the end");
		assert.equal(mastery.readMasteryEvents().length, 0);
		clock += 10 * 60_000;
		const view = bank.finishRun(run.id, deps);
		assert.equal(view.attempts[q1.id]?.outcome, "correct");
		assert.equal(view.attempts[q1.id]?.confidence, "certain");
		assert.equal(view.attempts[q2.id], undefined, "unanswered: skipped");
		assert.equal(view.attempts[q3.id], undefined, "open: waiting for the grade");
		assert.equal(view.report?.pendingGrade, 1);
		assert.equal(view.report?.skipped, 1);
		assert.equal(mastery.readMasteryEvents().length, 1);
		assert.ok(view.report?.transitions.length);
		// Finishing twice changes nothing.
		assert.equal(bank.finishRun(run.id, deps).report?.answered, 1);
		// The open answer, graded afterwards.
		assert.equal(errorOf(() => bank.gradeOpenAnswer(run.id, { questionId: q1.id, selfGrade: { outcome: "correct" } }, deps)).status, 409);
		const graded = bank.gradeOpenAnswer(run.id, { questionId: q3.id, selfGrade: { outcome: "partial", missClass: "execution" } }, deps);
		assert.equal(graded.attempt?.gradedBy, "self");
		assert.equal(graded.attempt?.missClass, "execution");
		const final = bank.runView(run.id, deps);
		assert.equal(final.report?.pendingGrade, 0);
		assert.equal(final.report?.answered, 2);
	});

	it("refuse answers after the time limit (with a grace)", () => {
		const { q1, run } = setup();
		clock += 30 * 60_000 + 20_000;
		assert.ok(bank.answerInRun(run.id, answer(q1.id, "a"), deps).saved, "inside the grace");
		clock += 20_000;
		assert.equal(errorOf(() => bank.answerInRun(run.id, answer(q1.id, "a"), deps)).status, 409);
	});

	it("sample with the run's seed", () => {
		for (let i = 0; i < 12; i++) bank.createQuestion(mcq({ stem: `Q${i}` }), deps);
		const run = bank.createRun({ mode: "exam", filter: {}, size: 5 }, deps).run!;
		assert.equal(run.questionIds.length, 5);
		assert.equal(run.timeLimitMs, undefined);
	});
});

describe("regrades", () => {
	it("replace the ledger's evidence under the same answer", () => {
		const topic = bank.createTopic({ name: "Proofs" }, deps);
		const q = bank.createQuestion({ kind: "open", stem: "Prove", answer: "QED", topicId: topic.id, rung: 4 }, deps);
		const run = bank.createRun({ mode: "drill", questionIds: [q.id] }, deps).run!;
		const first = bank.answerInRun(run.id, { questionId: q.id, answer: { kind: "open", text: "attempt" }, selfGrade: { outcome: "correct" } }, deps).attempt!;
		assert.equal(errorOf(() => bank.answerInRun(bank.createRun({ mode: "drill", questionIds: [q.id] }, deps).run!.id, { questionId: q.id, answer: { kind: "open", text: "x" } }, deps)).status, 400, "an open answer needs a grade");
		clock += 60_000;
		const regraded = bank.regradeAttempt(first.id, { selfGrade: { outcome: "incorrect", missClass: "structural" } }, deps).attempt!;
		assert.equal(regraded.id, first.id);
		assert.equal(regraded.outcome, "incorrect");
		assert.ok(regraded.regradedAt);
		assert.equal(store.readAttempts().length, 1);
		const events = mastery.readMasteryEvents().filter((event) => event.dedupeKey === `questions:${first.id}`);
		assert.equal(events.length, 1);
		assert.equal(events[0]?.outcome, "incorrect");
		assert.equal(events[0]?.missClass, "structural");
		assert.equal(mastery.masterySnapshot().states.get(`topic:${topic.id}`)?.counts.incorrect, 1);
	});

	it("change an auto-graded miss's class, never a right answer's", () => {
		const q = bank.createQuestion(mcq({ topicId: bank.createTopic({ name: "T" }, deps).id }), deps);
		const run = bank.createRun({ mode: "drill", questionIds: [q.id] }, deps).run!;
		const miss = bank.answerInRun(run.id, answer(q.id, "c"), deps).attempt!;
		assert.equal(bank.regradeAttempt(miss.id, { missClass: "careless" }, deps).attempt?.missClass, "careless");
		assert.equal(bank.regradeAttempt(miss.id, { missClass: null }, deps).attempt?.missClass, undefined);
		assert.equal(errorOf(() => bank.regradeAttempt(miss.id, { missClass: "lazy" }, deps)).status, 400);
		assert.equal(errorOf(() => bank.regradeAttempt(miss.id, { selfGrade: { outcome: "correct" } }, deps)).status, 400, "an auto grade stays");
		const run2 = bank.createRun({ mode: "drill", questionIds: [q.id] }, deps).run!;
		const right = bank.answerInRun(run2.id, answer(q.id, "a"), deps).attempt!;
		assert.equal(errorOf(() => bank.regradeAttempt(right.id, { missClass: "careless" }, deps)).status, 400);
		assert.equal(errorOf(() => bank.regradeAttempt("qa_missing", { missClass: "careless" }, deps)).status, 404);
	});
});

describe("challenges", () => {
	it("pick from what the ledger says needs work, and report topics without questions", () => {
		const fragile = bank.createTopic({ name: "Fragile" }, deps);
		const empty = bank.createTopic({ name: "Empty" }, deps);
		const q1 = bank.createQuestion(mcq({ topicId: fragile.id }), deps);
		const q2 = bank.createQuestion(mcq({ topicId: fragile.id, stem: "Another" }), deps);
		const q3 = bank.createQuestion(mcq({ topicId: empty.id, stem: "Will be archived", archived: true }), deps);
		const drill = bank.createRun({ mode: "drill", questionIds: [q1.id, q3.id] }, deps).run!;
		bank.answerInRun(drill.id, answer(q1.id, "b"), deps);
		mastery.recordMasteryEvents([{ dedupeKey: "manual:empty", at: new Date(clock).toISOString(), source: "questions", entityKeys: [`topic:${empty.id}`], outcome: "incorrect", mixedContext: false }]);
		clock += 60_000;
		const { run, gaps } = bank.createRun({ mode: "challenge" }, deps);
		assert.deepEqual(run?.questionIds, [q2.id], "the unseen question of the fragile topic");
		assert.equal(run?.reasons?.[q2.id]?.category, "fragile");
		assert.deepEqual(gaps.map((gap) => [gap.entityKey, gap.reason]), [[`topic:${empty.id}`, "no-questions"]]);
		assert.equal(bank.runView(run!.id, deps).titles[`topic:${empty.id}`], "Empty");
		assert.equal(errorOf(() => bank.createRun({ mode: "root_cause", entityKey: "nope" }, deps)).status, 400);
	});
});

describe("link search", () => {
	it("finds plan nodes in the ledger and propositions in the graph", () => {
		mastery.upsertMasteryEntities([{ key: "plan:chat_1:n1", kind: "plan", title: "Limits at infinity", chatId: "chat_1", chatTitle: "Calculus I", nodeId: "n1" }]);
		const plan = bank.searchLinkTargets("infinity", deps);
		assert.deepEqual(plan.map((option) => [option.key, option.kind, option.context]), [["plan:chat_1:n1", "plan", "Calculus I"]]);
		const graph = bank.searchLinkTargets("squeeze", deps);
		assert.deepEqual(graph.map((option) => option.key), ["graph:n_prop1"]);
		assert.equal(bank.searchLinkTargets("calculus limits", deps).length, 1, "every word, anywhere");
	});
});

describe("storage", () => {
	it("a torn attempt line is skipped and the next append starts clean", () => {
		const q = bank.createQuestion(mcq({ topicId: bank.createTopic({ name: "T" }, deps).id }), deps);
		const file = path.join(store.questionsDir(), "attempts.jsonl");
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, '{"id":"qa_torn","questionId"');
		store.clearQuestionsCacheForTests();
		const run = bank.createRun({ mode: "drill", questionIds: [q.id] }, deps).run!;
		const result = bank.answerInRun(run.id, answer(q.id, "a"), deps);
		store.clearQuestionsCacheForTests();
		assert.deepEqual(store.readAttempts().map((item) => item.id), [result.attempt!.id]);
	});

	it("keeps the newest finished runs and every unfinished one", () => {
		const q = bank.createQuestion(mcq(), deps);
		const open = bank.createRun({ mode: "drill", questionIds: [q.id] }, deps).run!;
		for (let i = 0; i < store.QUESTION_RUNS_KEPT + 3; i++) {
			clock += 1000;
			const run = bank.createRun({ mode: "drill", questionIds: [q.id] }, deps).run!;
			bank.finishRun(run.id, deps);
		}
		const runs = store.readBank().runs;
		assert.equal(runs.filter((run) => run.finishedAt).length, store.QUESTION_RUNS_KEPT);
		assert.ok(runs.some((run) => run.id === open.id));
	});
});

describe("HTTP", () => {
	const http = createQuestionsHttp({ now: () => clock, graphNodes: () => [] });
	function req(url: string, init: RequestInit & { json?: unknown } = {}, origin: string | null = "http://localhost:3000", header = true): Request {
		const headers = new Headers(init.headers);
		if (origin) headers.set("origin", origin);
		if (header && init.method && init.method !== "GET") headers.set(QUESTIONS_HEADER, "1");
		if (init.json !== undefined) headers.set("content-type", "application/json");
		return new Request(`http://localhost:3000${url}`, { ...init, headers, ...(init.json !== undefined ? { body: JSON.stringify(init.json) } : {}) });
	}

	it("reads the bank; writes need the same origin and the header", async () => {
		const overview = await http.rootResponse(req("/api/questions"));
		assert.equal(overview.status, 200);
		assert.equal(((await overview.json()) as { totals: { questions: number } }).totals.questions, 0);
		assert.equal((await http.rootResponse(req("/api/questions", { method: "POST", json: mcq() }, "http://evil.test"))).status, 403);
		assert.equal((await http.rootResponse(req("/api/questions", { method: "POST", json: mcq() }, "http://localhost:3000", false))).status, 403);
		assert.equal((await http.rootResponse(req("/api/questions", { headers: { origin: "http://evil.test" } }, null))).status, 403);
		const created = await http.rootResponse(req("/api/questions", { method: "POST", json: mcq() }));
		assert.equal(created.status, 201);
		const { question } = (await created.json()) as { question: { id: string } };
		const item = await http.itemResponse(req(`/api/questions/item/${question.id}`), question.id);
		assert.equal(item.status, 200);
		assert.equal((await http.itemResponse(req("/api/questions/item/bad%20id"), "bad id")).status, 404);
		assert.equal((await http.itemResponse(req("/api/questions/item/q_none"), "q_none")).status, 404);
	});

	it("maps the bank's refusals to statuses and runs a drill end to end", async () => {
		const bad = await http.rootResponse(req("/api/questions", { method: "POST", json: { kind: "mcq", stem: "x" } }));
		assert.equal(bad.status, 400);
		assert.match(((await bad.json()) as { error: string }).error, /options/);
		const notJson = await http.queryResponse(req("/api/questions/query", { method: "POST", body: "x", headers: { "content-type": "text/plain" } }));
		assert.equal(notJson.status, 415);
		const { question } = (await (await http.rootResponse(req("/api/questions", { method: "POST", json: mcq() }))).json()) as { question: { id: string } };
		const started = (await (await http.runsResponse(req("/api/questions/runs", { method: "POST", json: { mode: "drill", filter: {} } }))).json()) as { run: { id: string } };
		const answered = await http.answerResponse(req(`/api/questions/runs/${started.run.id}/answer`, { method: "POST", json: answer(question.id, "a") }), started.run.id);
		assert.equal(answered.status, 200);
		assert.equal(((await answered.json()) as { attempt: { outcome: string } }).attempt.outcome, "correct");
		const again = await http.answerResponse(req(`/api/questions/runs/${started.run.id}/answer`, { method: "POST", json: answer(question.id, "a") }), started.run.id);
		assert.equal(again.status, 409);
		const finished = await http.finishResponse(req(`/api/questions/runs/${started.run.id}/finish`, { method: "POST" }), started.run.id);
		assert.equal(((await finished.json()) as { report: { correct: number } }).report.correct, 1);
		const query = (await (await http.queryResponse(req("/api/questions/query", { method: "POST", json: { filter: { statuses: ["right"] } } }))).json()) as { total: number };
		assert.equal(query.total, 1);
		const settings = await http.settingsResponse(req("/api/questions/settings", { method: "PATCH", json: { requireConfidence: "yes" } }));
		assert.equal(settings.status, 400);
		const saved = await http.settingsResponse(req("/api/questions/settings", { method: "PATCH", json: { requireConfidence: true } }));
		assert.deepEqual(((await saved.json()) as { settings: unknown }).settings, { requireConfidence: true, autoCaptureMistakes: false });
		const links = await http.linksResponse(req("/api/questions/links?q=zz"));
		assert.deepEqual(((await links.json()) as { options: unknown[] }).options, []);
	});
});
