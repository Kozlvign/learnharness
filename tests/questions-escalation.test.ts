/**
 * Question bank M3 tests: AI open-ended grading (+ manual override & mastery
 * sync), persisted streaming side-chat, 1-click Anki export, Practice
 * escalation payload, and extended settings HTTP round-trip.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { PiEngine } from "../src/agent/models.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-q-escalate-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const bank = await import("../src/server/questions/bank.ts");
const store = await import("../src/server/questions/store.ts");
const escalate = await import("../src/server/questions/escalate.ts");
const qAnki = await import("../src/server/questions/anki.ts");
const ankiStore = await import("../src/server/anki/store.ts");
const mastery = await import("../src/server/mastery/store.ts");
const { createQuestionsHttp } = await import("../src/server/questions/http.ts");
const { QUESTIONS_HEADER } = await import("../src/core/questions/contract.ts");
const { stores } = await import("../src/server/stores.ts");

const DATA = process.env.LH_DATA_DIR!;
const T0 = Date.parse("2026-11-21T12:00:00.000Z");
const deps = { ...bank.DEFAULT_QUESTION_BANK_DEPS, now: () => T0 };
const FAKE_ENGINE = { model: { provider: "fake", id: "fake-strong" }, level: "medium" } as unknown as PiEngine;

function resetData(): void {
	store.clearQuestionsForTests();
	mastery.clearMasteryForTests();
	fs.rmSync(DATA, { recursive: true, force: true });
}

beforeEach(resetData);

describe("AI open-ended grading and manual override", () => {
	it("records an AI-graded open attempt, updates mastery, and allows manual override", async () => {
		const topic = bank.createTopic({ name: "Calculus" }, deps);
		const q = bank.createQuestion(
			{
				kind: "open",
				stem: "Prove that if f is differentiable at a, then f is continuous at a.",
				answer: "Use lim_{x->a} (f(x) - f(a)) = lim ((f(x)-f(a))/(x-a)) * (x-a) = f'(a)*0 = 0.",
				topicId: topic.id,
				rung: 5,
			},
			deps,
		);
		const { run } = bank.createRun({ mode: "drill", questionIds: [q.id] }, deps);
		assert.ok(run);

		const graded = await escalate.aiGradeOpenAnswer(
			run.id,
			{
				questionId: q.id,
				answerText: "Because differentiable functions look like straight lines.",
				confidence: "unsure",
				hintsRevealed: 0,
				glossaryReveals: 0,
				elapsedMs: 12000,
			},
			{
				bankDeps: deps,
				resolveEngine: async () => ({ engine: FAKE_ENGINE }),
				gradeWorker: async () => ({
					model: "fake:fake-strong",
					grade: {
						outcome: "partial",
						missClass: "execution",
						summary: "Good intuition, but needs the limit product proof.",
						firstBreak: "Skipped rewriting f(x)-f(a) using the difference quotient.",
						hint: "Multiply and divide f(x) - f(a) by (x - a).",
					},
				}),
			},
		);

		assert.ok(graded.attempt);
		assert.equal(graded.attempt.gradedBy, "ai");
		assert.equal(graded.attempt.outcome, "partial");
		assert.equal(graded.attempt.missClass, "execution");
		assert.equal(graded.attempt.aiFeedback?.firstBreak, "Skipped rewriting f(x)-f(a) using the difference quotient.");
		assert.ok(graded.attempt.masteryEventId);

		// Learner can always override an AI grade manually
		const overridden = bank.regradeAttempt(graded.attempt.id, { selfGrade: { outcome: "correct" } }, deps);
		assert.equal(overridden.attempt?.gradedBy, "self");
		assert.equal(overridden.attempt?.outcome, "correct");
	});
});

describe("question side-chat, Anki export and Practice escalation", () => {
	it("streams and persists a question side-chat thread and clears it cleanly", async () => {
		const q = bank.createQuestion(
			{ kind: "tf", stem: "Every continuous function is differentiable.", tf: { answer: false, explanation: "|x| at 0." }, rung: 3 },
			deps,
		);
		const response = await escalate.askQuestionSideChat(
			q.id,
			{ text: "Give me a counterexample.", includeAttempt: true },
			new AbortController().signal,
			{
				resolveEngine: async () => ({ engine: FAKE_ENGINE }),
				stream: async ({ onText }) => {
					onText?.("Consider $f(x) = |x|$");
					onText?.("Consider $f(x) = |x|$ at $x = 0$.");
					return { text: "Consider $f(x) = |x|$ at $x = 0$.", outcome: "done" };
				},
			},
		);
		const lines = (await response.text()).trim().split("\n").map((l) => JSON.parse(l) as { type: string });
		assert.equal(lines[0]!.type, "thread");
		assert.ok(lines.some((l) => l.type === "text"));
		assert.equal(lines[lines.length - 1]!.type, "done");

		const persisted = escalate.getQuestionSideChat(q.id);
		assert.equal(persisted.messages.length, 2);
		assert.equal(persisted.messages[1]!.text, "Consider $f(x) = |x|$ at $x = 0$.");

		escalate.deleteQuestionSideChat(q.id);
		assert.equal(escalate.getQuestionSideChat(q.id).messages.length, 0);
	});

	it("exports a bank question to Anki idempotently and refuses when Anki is off", async () => {
		const q = bank.createQuestion(
			{
				kind: "mcq",
				stem: "Which theorem bounds f between g and h?",
				options: [
					{ id: "a", text: "Squeeze theorem", correct: true, explanation: "Bounds the limit." },
					{ id: "b", text: "Rolle's theorem", correct: false, explanation: "Requires f(a)=f(b).", missClass: "discrimination" },
				],
				commentary: "Classic limit theorem.",
			},
			deps,
		);

		ankiStore.saveAnkiSettings({ ...ankiStore.ankiSettings(), enabled: false });
		const off = await qAnki.sendQuestionToAnki(q.id, {}, () => {});
		assert.equal(off.ok, false);

		ankiStore.saveAnkiSettings({ ...ankiStore.ankiSettings(), enabled: true });
		let flushed = 0;
		const sent = await qAnki.sendQuestionToAnki(q.id, { missedOptionId: "b" }, () => { flushed += 1; });
		assert.equal(sent.ok, true);
		assert.equal(sent.status, "queued");
		assert.equal(flushed, 1);

		const storedCard = ankiStore.readAnkiLedger().cards.find((c) => c.id === sent.cardId);
		assert.ok(storedCard);
		assert.ok(storedCard.card?.pitfall.includes("Rolle"));

		// Second call is idempotent
		const again = await qAnki.sendQuestionToAnki(q.id, {}, () => { flushed += 1; });
		assert.equal(again.ok, true);
		assert.equal(again.cardId, sent.cardId);
		assert.equal(ankiStore.readAnkiLedger().cards.length, 1);
	});

	it("builds a Practice escalation payload with linked graph propositions", () => {
		stores.graphStore.appendNode({
			id: "prop_sq",
			name: "Squeeze theorem",
			statement: "g <= f <= h",
			aliases: [],
			createdAt: "2026-11-20T12:00:00.000Z",
			provenance: [],
		});
		const q = bank.createQuestion(
			{ kind: "tf", stem: "Does Squeeze theorem apply to sin(1/x)?", tf: { answer: false }, links: ["graph:prop_sq"] },
			deps,
		);
		const payload = escalate.buildPracticeEscalation(q.id);
		assert.equal(payload.propositions.length, 1);
		assert.equal(payload.propositions[0]!.id, "prop_sq");
		assert.ok(payload.openingPrompt.includes("Squeeze theorem"));
	});

	it("round-trips extended QuestionBankSettings (autoCaptureMistakes, model, thinkingLevel) over HTTP", async () => {
		const http = createQuestionsHttp(deps);
		const req = (method: string, body?: unknown) =>
			new Request("http://localhost:3000/api/questions/settings", {
				method,
				headers: {
					origin: "http://localhost:3000",
					...(method !== "GET" ? { "content-type": "application/json", [QUESTIONS_HEADER]: "1" } : {}),
				},
				...(body !== undefined ? { body: JSON.stringify(body) } : {}),
			});

		const r1 = await http.settingsResponse(req("PATCH", {
			autoCaptureMistakes: true,
			model: { provider: "anthropic", id: "claude-sonnet-4-5" },
			thinkingLevel: "high",
		}));
		assert.equal(r1.status, 200);
		const b1 = (await r1.json()) as { settings: { autoCaptureMistakes: boolean; model?: { id: string }; thinkingLevel?: string } };
		assert.equal(b1.settings.autoCaptureMistakes, true);
		assert.equal(b1.settings.model?.id, "claude-sonnet-4-5");
		assert.equal(b1.settings.thinkingLevel, "high");

		// Clearing model with null restores Strong-slot following
		const r2 = await http.settingsResponse(req("PATCH", { model: null, thinkingLevel: null }));
		const b2 = (await r2.json()) as { settings: { model?: unknown; thinkingLevel?: unknown } };
		assert.equal(b2.settings.model, undefined);
		assert.equal(b2.settings.thinkingLevel, undefined);
	});
});
