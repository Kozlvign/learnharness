import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import type { LhMessage } from "../src/core/native-messages.ts";
import { captureDraftFromSession, sessionMistakeCallIds } from "../src/core/questions/capture.ts";
import { CHECK_VERDICT_TOOL } from "../src/core/mastery/contract.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-qcapture-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

function assistantCalls(calls: Array<{ id: string; name: string; arguments: Record<string, unknown> }>, ts = 1000): LhMessage {
	return {
		role: "assistant",
		content: calls.map((c) => ({ type: "toolCall" as const, id: c.id, name: c.name, arguments: c.arguments as never })),
		api: "anthropic-messages",
		provider: "anthropic",
		model: "test",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason: "toolUse",
		timestamp: ts,
	} as unknown as LhMessage;
}

function toolResult(toolCallId: string, toolName: string, details: Record<string, unknown>, ts = 2000): LhMessage {
	return {
		role: "toolResult",
		toolCallId,
		toolName,
		content: [{ type: "text", text: "ok" }],
		details: details as never,
		isError: false,
		timestamp: ts,
	} as unknown as LhMessage;
}

describe("questions capture — shuffled MCQ keys, newline healing, and mistake detection", () => {
	it("captures shuffled MCQ correctOptionIds from args.correctAnswer without inverting keys or degrading to open", () => {
		const record = {
			id: "chat_mcq_1",
			title: "Fractions",
			kind: "teach" as const,
			messages: [
				assistantCalls([
					{
						id: "call_quiz_1",
						name: "quiz",
						arguments: {
							type: "check",
							nodeId: "fracoes",
							intent: "step",
							rung: 3,
							question: "Quanto vale $-2/3 + 1/6$?\\nMostre com cuidado ($a \\neq 0$).",
							options: [
								{ label: "$-1/2$", value: "neg-half" },
								{ label: "$+1/2$", value: "pos-half" },
								{ label: "$-3/9$", value: "bad-add" },
								{ label: "$-5/6$", value: "wrong-sign" },
							],
							correctAnswer: "neg-half",
							explanation: "Line 1\\nComo $a \\neq 0$ e $\\neg p$, fica $-4/6 + 1/6 = -1/2$.",
						},
					},
				]),
				toolResult("call_quiz_1", "quiz", {
					correct: false,
					// Shuffled display order: A -> authored 3, B -> authored 2, C -> authored 1 ("neg-half"), D -> authored 4
					optionOrder: { A: 3, B: 2, C: 1, D: 4 },
					correctIndices: [3],
					answers: [{ index: 1, label: "$-3/9$", value: "bad-add" }],
				}),
			],
		};

		const built = captureDraftFromSession(record, "call_quiz_1", []);
		assert.equal(built.ok, true);
		if (!built.ok) return;
		assert.equal(built.draft.kind, "mcq");
		assert.deepEqual(
			built.draft.options?.filter((o) => o.correct).map((o) => o.text),
			["$-1/2$"],
			"authored option 0 maps to $-1/2$ regardless of display shuffle",
		);
		assert.ok(built.draft.stem.includes("\n"), "heals double-escaped \\n into real newline");
		assert.ok(built.draft.stem.includes("\\neq"), "preserves LaTeX \\neq command");
		assert.ok(built.draft.commentary?.includes("\n"), "heals \\n in commentary");
		assert.ok(built.draft.commentary?.includes("\\neq") && built.draft.commentary?.includes("\\neg"), "preserves LaTeX \\neq and \\neg");
	});

	it("unshuffles legacy correctIndices via optionOrder when args.correctAnswer is absent", () => {
		const record = {
			id: "chat_mcq_2",
			title: "Legacy",
			kind: "teach" as const,
			messages: [
				assistantCalls([
					{
						id: "call_quiz_2",
						name: "quiz",
						arguments: {
							type: "check",
							nodeId: "potencias",
							intent: "step",
							rung: 2,
							question: "Qual é $(-2)^3$?",
							options: [
								{ label: "$8$", value: "8" },
								{ label: "$-8$", value: "-8" },
								{ label: "$-6$", value: "-6" },
							],
						},
					},
				]),
				toolResult("call_quiz_2", "quiz", {
					correct: false,
					// Display A -> authored 3, Display B -> authored 1, Display C -> authored 2 ("$-8$")
					optionOrder: { A: 3, B: 1, C: 2 },
					// Displayed position 3 (C) -> authored position 2 ("$-8$")
					correctIndices: [3],
				}),
			],
		};

		const built = captureDraftFromSession(record, "call_quiz_2", []);
		assert.equal(built.ok, true);
		if (!built.ok) return;
		assert.equal(built.draft.kind, "mcq");
		assert.deepEqual(built.draft.options?.filter((o) => o.correct).map((o) => o.text), ["$-8$"]);
	});

	it("sessionMistakeCallIds uses record_check_verdict and excludes careless partials and passing repairs", () => {
		const record = {
			id: "chat_mistakes_1",
			title: "Verdicts",
			kind: "teach" as const,
			messages: [
				assistantCalls([
					{ id: "c_repair_ok", name: "quiz", arguments: { type: "check", nodeId: "n1", intent: "repair", rung: 2, question: "Q1", options: [{ label: "A", value: "a" }, { label: "B", value: "b" }], correctAnswer: "a", explanation: "exp" } },
					{ id: "c_explain_ok", name: "explain", arguments: { type: "check", nodeId: "n1", intent: "step", rung: 3, question: "Q2", correctAnswer: "ans" } },
					{ id: "c_explain_careless", name: "explain", arguments: { type: "check", nodeId: "n1", intent: "challenge", rung: 4, question: "Q3", correctAnswer: "ans" } },
					{ id: "c_explain_exec", name: "explain", arguments: { type: "check", nodeId: "n1", intent: "challenge", rung: 4, question: "Q4", correctAnswer: "ans" } },
					{ id: "c_explain_wrong", name: "explain", arguments: { type: "check", nodeId: "n1", intent: "step", rung: 3, question: "Q5", correctAnswer: "ans" } },
				]),
				toolResult("c_repair_ok", "quiz", { correct: true }),
				toolResult("c_explain_ok", "explain", { text: "right" }),
				toolResult("c_explain_careless", "explain", { text: "forgot last term" }),
				toolResult("c_explain_exec", "explain", { text: "sign dropped" }),
				toolResult("c_explain_wrong", "explain", { text: "wrong model" }),
				toolResult("v1", CHECK_VERDICT_TOOL, { ok: true, toolCallId: "c_explain_ok", verdict: "correct" }),
				toolResult("v2", CHECK_VERDICT_TOOL, { ok: true, toolCallId: "c_explain_careless", verdict: "partial", missClass: "careless" }),
				toolResult("v3", CHECK_VERDICT_TOOL, { ok: true, toolCallId: "c_explain_exec", verdict: "partial", missClass: "execution" }),
				toolResult("v4", CHECK_VERDICT_TOOL, { ok: true, toolCallId: "c_explain_wrong", verdict: "incorrect", missClass: "structural" }),
			],
		};

		const mistakes = sessionMistakeCallIds(record);
		assert.deepEqual(mistakes, ["c_explain_exec", "c_explain_wrong"]);
	});

	it("repairCapturedQuestionsForChat heals corrupted stored MCQ while preserving id, flagged, and topicId", async () => {
		const { stores } = await import("../src/server/stores.ts");
		const { mutateBank, readBank } = await import("../src/server/questions/store.ts");
		const { repairCapturedQuestionsForChat } = await import("../src/server/questions/capture.ts");

		const chat = stores.chatStore.createChat("Repair Test");
		const chatId = chat.id;
		stores.chatStore.saveMessages(chatId, [
			assistantCalls([
				{
					id: "call_corrupt_mcq",
					name: "quiz",
					arguments: {
						type: "check",
						nodeId: "n1",
						intent: "step",
						rung: 3,
						question: "Line 1\\nLine 2",
						options: [
							{ label: "First", value: "first" },
							{ label: "Second", value: "second" },
						],
						correctAnswer: "second",
						explanation: "Because second.",
					},
				},
			]),
			toolResult("call_corrupt_mcq", "quiz", { correct: false, optionOrder: [1, 0], correctIndices: [1] }),
		]);

		mutateBank((bank) => {
			bank.questions.push({
				id: "q_keep_id",
				kind: "open",
				origin: "captured",
				stem: "Line 1\\nLine 2",
				hints: [],
				topicId: "top_keep",
				links: [`plan:${chatId}:n1`],
				tags: ["session-mistake"],
				flagged: true,
				archived: false,
				source: { label: "Repair Test", chatId, callId: "call_corrupt_mcq" },
				createdAt: "2026-12-01T00:01:00.000Z",
				updatedAt: "2026-12-01T00:01:00.000Z",
			});
		});

		const repaired = repairCapturedQuestionsForChat(chatId);
		assert.equal(repaired, 1);

		const saved = readBank().questions.find((q) => q.id === "q_keep_id")!;
		assert.equal(saved.kind, "mcq");
		assert.deepEqual(saved.options?.filter((o) => o.correct).map((o) => o.text), ["Second"]);
		assert.equal(saved.stem, "Line 1\nLine 2");
		assert.equal(saved.topicId, "top_keep");
		assert.equal(saved.flagged, true);
		assert.equal(saved.createdAt, "2026-12-01T00:01:00.000Z");

		// Second pass is idempotent (0 changes)
		assert.equal(repairCapturedQuestionsForChat(chatId), 0);
	});

	it("preserves long provider callIds with pipes (OpenAI Responses) and deduplicates legacy missing-callId captures", async () => {
		const { stores } = await import("../src/server/stores.ts");
		const { mutateBank, readBank } = await import("../src/server/questions/store.ts");
		const { autoCaptureSessionMistakes, deduplicateCapturedQuestionsForChat } = await import("../src/server/questions/capture.ts");

		const longCallId = "call_932f3b3e8fa340d7a70e335fdd15a57c|fc_0bbb453478929256016b1288f96dc887d29e9576463f80f84f";
		const chat = stores.chatStore.createChat("OpenAI Pipe CallId Test");
		const chatId = chat.id;
		stores.chatStore.saveMessages(chatId, [
			assistantCalls([
				{
					id: longCallId,
					name: "explain",
					arguments: {
						type: "check",
						nodeId: "radiciacao",
						intent: "repair",
						rung: 3,
						gap: "quadrado-binomial",
						question: "Simplifique $(\\sqrt{5} - 2)^2$.",
						correctAnswer: "$9 - 4\\sqrt{5}$",
					},
				},
			]),
			toolResult(longCallId, "explain", { text: "5 - 4" }),
			toolResult("v_pipe_1", CHECK_VERDICT_TOOL, { ok: true, toolCallId: longCallId, verdict: "partial", missClass: "execution" }),
		]);

		// Seed legacy duplicates whose source.callId was stripped by the old 64-char ID_RE bug
		mutateBank((bank) => {
			bank.notebooks.push({
				id: "nb_legacy_dup",
				name: "Session mistakes",
				questionIds: ["q_dup_1", "q_dup_2", "q_dup_3"],
				createdAt: "2026-12-03T00:00:00.000Z",
				updatedAt: "2026-12-03T00:00:00.000Z",
			});
			for (const [idx, qid] of ["q_dup_1", "q_dup_2", "q_dup_3"].entries()) {
				bank.questions.push({
					id: qid,
					kind: "open",
					origin: "captured",
					stem: "Simplifique $(\\sqrt{5} - 2)^2$.",
					hints: [],
					links: [`plan:${chatId}:radiciacao`],
					tags: ["quadrado-binomial", "session-mistake"],
					flagged: idx === 1,
					archived: false,
					source: { label: "OpenAI Pipe CallId Test", chatId },
					createdAt: `2026-12-03T00:0${idx}:00.000Z`,
					updatedAt: `2026-12-03T00:0${idx}:00.000Z`,
				});
			}
		});

		const deduped = deduplicateCapturedQuestionsForChat(chatId);
		assert.equal(deduped.removed, 2);
		assert.equal(deduped.restoredCallIds, 1);

		const remaining = readBank().questions.filter((q) => q.source?.chatId === chatId);
		assert.equal(remaining.length, 1);
		assert.equal(remaining[0]!.id, "q_dup_2", "keeps flagged copy over unflagged copies");
		assert.equal(remaining[0]!.source?.callId, longCallId, "restores full pipe callId");

		const nb = readBank().notebooks.find((n) => n.id === "nb_legacy_dup")!;
		assert.deepEqual(nb.questionIds, ["q_dup_2"]);

		// Running autoCaptureSessionMistakes repeatedly adds 0 duplicates
		assert.equal(autoCaptureSessionMistakes(chatId).length, 0);
		assert.equal(autoCaptureSessionMistakes(chatId).length, 0);
		assert.equal(readBank().questions.filter((q) => q.source?.chatId === chatId).length, 1);
	});
});
