/**
 * Question bank M3 tests: Commit & Check generation validation and batching,
 * plus 1-click session capture & optional mistake auto-capture trigger.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { PiEngine } from "../src/agent/models.ts";
import type { ChatRecord } from "../src/core/contracts/chat.ts";
import type { ServerEvent, ServerEventListener } from "../src/core/events.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-q-gen-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const worker = await import("../src/agent/subagents/question-worker.ts");
const store = await import("../src/server/questions/store.ts");
const gen = await import("../src/server/questions/generate-pipeline.ts");
const captureCore = await import("../src/core/questions/capture.ts");
const captureSrv = await import("../src/server/questions/capture.ts");
const trigger = await import("../src/server/questions/trigger.ts");
const { stores } = await import("../src/server/stores.ts");
const { parseQuestionDraft } = await import("../src/core/questions/contract.ts");

const DATA = process.env.LH_DATA_DIR!;
const FAKE_ENGINE = { model: { provider: "fake", id: "fake-strong" }, level: "high" } as unknown as PiEngine;

function resetData(): void {
	store.clearQuestionsForTests();
	fs.rmSync(DATA, { recursive: true, force: true });
}

beforeEach(resetData);

describe("Commit & Check semantic validator", () => {
	const baseInput = {
		count: 1,
		kinds: ["mcq" as const],
		rungMin: 2,
		rungMax: 4,
		title: "Limits",
		contextBody: "Squeeze theorem and lateral limits",
		links: [],
		tags: ["calculus"],
		existingStems: ["Already in the bank?"],
	};

	const validItem = () => ({
		kind: "mcq" as const,
		stem: "Which function fails to have a limit at x = 0?",
		options: [
			{ text: "f(x) = |x|/x", correct: true, explanation: "Left limit is -1, right limit is +1." },
			{ text: "f(x) = x^2", correct: false, explanation: "Continuous at 0.", missClass: "discrimination" as const },
		],
		hints: ["Check left and right limits separately."],
		rung: 3,
		commitProof: "For |x|/x, as x->0+ value is 1 and as x->0- value is -1, so limit does not exist.",
		shortcutCheck: "Cannot be solved by direct substitution without splitting sign.",
		uniquenessCheck: "Only option A has differing one-sided limits.",
	});

	it("accepts a Commit & Check verified question and stamps verified metadata", () => {
		const res = worker.validateGeneratedBatch({ questions: [validItem()] }, baseInput);
		assert.ok(res.ok);
		assert.equal(res.drafts.length, 1);
		assert.equal(res.drafts[0]!.origin, "generated");
		assert.equal(res.drafts[0]!.verified?.note, "Commit & check");
	});

	it("rejects missing distractor diagnostics, duplicate stems, and disallowed kinds", () => {
		const missingMissClass = validItem();
		delete (missingMissClass.options[1] as { missClass?: string }).missClass;
		const r1 = worker.validateGeneratedBatch({ questions: [missingMissClass] }, baseInput);
		assert.equal(r1.ok, false);
		assert.match(r1.error, /diagnostic missClass/);

		const dup = { ...validItem(), stem: "Already in the bank?" };
		const r2 = worker.validateGeneratedBatch({ questions: [dup] }, baseInput);
		assert.equal(r2.ok, false);
		assert.match(r2.error, /duplicates an existing question/);

		const wrongKind = { ...validItem(), kind: "tf" as const, tfAnswer: true };
		const r3 = worker.validateGeneratedBatch({ questions: [wrongKind] }, baseInput);
		assert.equal(r3.ok, false);
		assert.match(r3.error, /was not requested/);
	});
});

describe("generation preflight and sequential batch execution", () => {
	it("splits 8 questions into 2 sequential batches and feeds earlier stems to batch 2", async () => {
		const pre = gen.preflightGenerate({
			source: { mode: "prompt", prompt: "Lateral limits and continuity" },
			count: 8,
			kinds: ["tf"],
			rungMin: 2,
			rungMax: 4,
		});
		assert.equal(pre.batchCount, 2);
		assert.equal(pre.questionCount, 8);

		const seenExistingCounts: number[] = [];
		let n = 0;
		const job = await gen.startGenerateJob(
			{
				source: { mode: "prompt", prompt: "Lateral limits and continuity" },
				count: 8,
				kinds: ["tf"],
				rungMin: 2,
				rungMax: 4,
			},
			{
				wait: true,
				resolveEngine: async () => ({ engine: FAKE_ENGINE }),
				generateBatch: async ({ input }) => {
					seenExistingCounts.push(input.existingStems?.length ?? 0);
					return Array.from({ length: input.count }, () => {
						n += 1;
						const parsed = parseQuestionDraft({
							kind: "tf",
							origin: "generated",
							stem: `Generated limit statement #${n}`,
							tf: { answer: n % 2 === 0, explanation: "Proof." },
							rung: 3,
						});
						assert.ok(parsed.ok);
						return parsed.value;
					});
				},
			},
		);
		assert.equal(job.status, "done");
		assert.equal(job.totalCreated, 8);
		assert.deepEqual(seenExistingCounts, [0, 6]);
		assert.equal(store.readBank().questions.length, 8);
	});
});

describe("session capture and optional mistake auto-capture", () => {
	const teachChat: ChatRecord = {
		id: "chat_teach_1",
		title: "Calculus 1 — Limits",
		createdAt: "2026-11-20T10:00:00.000Z",
		updatedAt: "2026-11-20T10:10:00.000Z",
		messages: [
			{
				id: "m1",
				role: "assistant",
				timestamp: Date.parse("2026-11-20T10:05:00.000Z"),
				content: [
					{
						type: "toolCall",
						id: "call_quiz_1",
						name: "quiz",
						arguments: {
							type: "check",
							intent: "step",
							nodeId: "one-sided",
							rung: 3,
							question: "Does lim_{x->0} |x|/x exist?",
							options: [
								{ text: "Yes, it equals 1", explanation: "Only from the right." },
								{ text: "No, left and right limits differ", explanation: "Left is -1, right is +1." },
							],
							correctIndex: 2,
							hints: ["Check x > 0 and x < 0 separately."],
						},
					},
				],
			} as unknown as ChatRecord["messages"][number],
			{
				id: "m2",
				role: "toolResult",
				toolCallId: "call_quiz_1",
				toolName: "quiz",
				isError: false,
				timestamp: Date.parse("2026-11-20T10:06:00.000Z"),
				content: [{ type: "text", text: "Wrong" }],
				details: { correct: false, correctIndices: [2], selectedIndices: [1] },
			} as unknown as ChatRecord["messages"][number],
		],
	};

	function seedTeachChat(): ChatRecord {
		const created = stores.chatStore.createChat("Calculus 1 — Limits");
		stores.chatStore.saveMessages(created.id, teachChat.messages);
		return stores.chatStore.getChat(created.id)!;
	}

	it("captures a teach quiz deterministically and idempotently, preserving links and options", () => {
		const chat = seedTeachChat();
		const first = captureSrv.captureQuestionFromSession({ chatId: chat.id, callId: "call_quiz_1" });
		assert.equal(first.alreadyExisted, false);
		assert.equal(first.question.kind, "mcq");
		assert.equal(first.question.origin, "captured");
		assert.deepEqual(first.question.links, [`plan:${chat.id}:one-sided`]);
		assert.equal(first.question.options?.length, 2);
		assert.equal(first.question.options?.[1]?.correct, true);

		const second = captureSrv.captureQuestionFromSession({ chatId: chat.id, callId: "call_quiz_1" });
		assert.equal(second.alreadyExisted, true);
		assert.equal(second.question.id, first.question.id);
		assert.equal(store.readBank().questions.length, 1);
	});

	it("identifies session mistakes and auto-captures into the Session mistakes notebook", () => {
		const chat = seedTeachChat();
		const mistakes = captureCore.sessionMistakeCallIds(chat);
		assert.deepEqual(mistakes, ["call_quiz_1"]);

		const created = captureSrv.autoCaptureSessionMistakes(chat.id);
		assert.equal(created.length, 1);
		const nb = store.readBank().notebooks.find((n) => n.name === "Session mistakes");
		assert.ok(nb);
		assert.ok(nb.questionIds.includes(created[0]!.id));

		// Running again creates nothing duplicate.
		assert.equal(captureSrv.autoCaptureSessionMistakes(chat.id).length, 0);
	});

	it("auto-capture trigger fires only when enabled on turn-settled", () => {
		const listeners = new Set<ServerEventListener>();
		const captured: string[] = [];
		let on = false;
		const stop = trigger.startQuestionCaptureTrigger({
			subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
			enabled: () => on,
			capture: (chatId) => captured.push(chatId),
		});
		const fire = (event: ServerEvent) => { for (const fn of listeners) fn(event); };
		fire({ type: "turn-settled", chatId: "c1" });
		assert.deepEqual(captured, []);
		on = true;
		fire({ type: "turn-started", chatId: "c1" });
		fire({ type: "turn-settled", chatId: "c1" });
		assert.deepEqual(captured, ["c1"]);
		stop();
	});

	it("startExecutionDrill starts an instant drill when ≥3 bank items exist and falls back to 5-item executionDrill generation otherwise", async () => {
		const chat = seedTeachChat();
		const entityKey = `plan:${chat.id}:one-sided`;
		// Fewer than 3 items -> triggers executionDrill AI generation job
		let capturedPrompt = "";
		const jobRes = await gen.startExecutionDrill(
			{ entityKey, title: "One-sided limits", gaps: ["sign-flip"] },
			{
				wait: true,
				resolveEngine: async () => ({ engine: FAKE_ENGINE }),
				generateBatch: async ({ input }) => {
					capturedPrompt = input.contextBody;
					return Array.from({ length: input.count }, (_, i) => ({
						kind: "open" as const,
						origin: "generated" as const,
						stem: `Short sign drill ${i + 1}`,
						commentary: "Check sign.",
						hints: [],
						links: [...(input.links ?? [])],
						tags: [...(input.tags ?? [])],
						rung: 2,
						flagged: false,
						archived: false,
					}));
				},
			},
		);
		assert.equal(jobRes.kind, "job");
		assert.equal(jobRes.job.totalCreated, 5);
		assert.ok(capturedPrompt.includes("EXECUTION PRECISION MICRO-DRILL MODE"));

		// Now ≥3 items exist -> hybrid mode starts an immediate drill run with zero AI calls
		const runRes = await gen.startExecutionDrill({ entityKey, title: "One-sided limits", gaps: ["sign-flip"] });
		assert.equal(runRes.kind, "run");
		assert.equal(runRes.count, 5);
	});

	/** A fake Commit & Check batch that records what it was asked for. */
	function recordingBatch(seen: Array<{ contextBody: string; kinds: readonly string[]; rungMin: number; rungMax: number; tags: readonly string[]; count: number }>, rung: number) {
		return async ({ input }: Parameters<typeof worker.generateQuestionsCommitCheck>[0]) => {
			seen.push({ contextBody: input.contextBody, kinds: [...input.kinds], rungMin: input.rungMin, rungMax: input.rungMax, tags: [...(input.tags ?? [])], count: input.count });
			return Array.from({ length: input.count }, (_, i) => ({
				kind: "open" as const,
				origin: "generated" as const,
				stem: `Generated item ${seen.length}.${i + 1}`,
				commentary: "Check it.",
				hints: [],
				links: [...(input.links ?? [])],
				tags: [...(input.tags ?? [])],
				rung,
				flagged: false,
				archived: false,
			}));
		};
	}

	it("startFluencyDrill drills quick bank items at once, else generates 5 atomic rung 1–2 items tagged fluency-drill", async () => {
		const chat = seedTeachChat();
		const entityKey = `plan:${chat.id}:one-sided`;
		const seen: Parameters<typeof recordingBatch>[0] = [];
		const jobRes = await gen.startFluencyDrill(
			{ entityKey, title: "One-sided limits" },
			{ wait: true, resolveEngine: async () => ({ engine: FAKE_ENGINE }), generateBatch: recordingBatch(seen, 1) },
		);
		assert.equal(jobRes.kind, "job");
		assert.equal(jobRes.job.totalCreated, 5);
		assert.equal(seen.length, 1);
		assert.ok(seen[0]!.contextBody.includes("FLUENCY (AUTOMATICITY) MICRO-DRILL MODE"));
		assert.deepEqual(seen[0]!.kinds, ["mcq"]);
		assert.equal(seen[0]!.rungMin, 1);
		assert.equal(seen[0]!.rungMax, 2);
		assert.deepEqual(seen[0]!.tags, ["fluency-drill"]);

		// Now the bank has quick items about it: a drill starts with zero AI calls.
		const runRes = await gen.startFluencyDrill({ entityKey, title: "One-sided limits" });
		assert.equal(runRes.kind, "run");
		assert.equal(runRes.count, 5);
		assert.ok(runRes.title.startsWith("Fluency drill · "));
		// forceGenerate skips the bank.
		const forced = await gen.startFluencyDrill(
			{ entityKey, title: "One-sided limits", forceGenerate: true },
			{ wait: true, resolveEngine: async () => ({ engine: FAKE_ENGINE }), generateBatch: recordingBatch(seen, 1) },
		);
		assert.equal(forced.kind, "job");
		await assert.rejects(gen.startFluencyDrill({ entityKey: "nope" }), /entityKey/);
	});

	it("startGateGenerate writes 3 gate-target items matching the gate spec, derived from the ledger when absent", async () => {
		const chat = seedTeachChat();
		const entityKey = `plan:${chat.id}:one-sided`;
		const seen: Parameters<typeof recordingBatch>[0] = [];
		const deps = { wait: true, resolveEngine: async () => ({ engine: FAKE_ENGINE }), generateBatch: recordingBatch(seen, 4) };

		const job = await gen.startGateGenerate(
			{
				entityKey,
				title: "One-sided limits",
				gateSpec: { nextStage: "proficient", missingCodes: ["transfer-proof", "plan-challenge"], minRung: 4, openMinRung: 3, preferredKinds: ["open", "mcq"], excludeKinds: ["tf"] },
			},
			deps,
		);
		assert.equal(job.totalCreated, 3);
		assert.deepEqual(seen[0]!.kinds, ["open", "mcq"]);
		assert.equal(seen[0]!.rungMin, 4, "the stricter floor, so every format matches the gate");
		assert.equal(seen[0]!.rungMax, 5);
		assert.deepEqual(seen[0]!.tags, ["gate-target"]);
		assert.ok(seen[0]!.contextBody.includes("transfer"), seen[0]!.contextBody);

		// No spec: derived from the ledger (the teach quiz was missed → toward familiar, rung ≤ 3).
		await gen.startGateGenerate({ entityKey, count: 2 }, deps);
		assert.equal(seen[1]!.count, 2);
		assert.equal(seen[1]!.rungMin, 1);
		assert.ok(seen[1]!.rungMax <= 3);
		assert.ok(!seen[1]!.kinds.includes("tf"));

		assert.deepEqual(gen.parseQuestionGateSpec({ nextStage: "bogus" }), null);
		assert.deepEqual(gen.parseQuestionGateSpec({ nextStage: null, missingCodes: ["nope", "transfer-proof"], minRung: 9, preferredKinds: ["open", "x"] }), {
			nextStage: null,
			missingCodes: ["transfer-proof"],
			preferredKinds: ["open"],
		});
		assert.deepEqual(gen.gateGenerationOf({ nextStage: "familiar", missingCodes: ["valid-evidence"], maxRung: 3, preferredKinds: ["open", "mcq"] }).rungMax, 3);
	});
});
