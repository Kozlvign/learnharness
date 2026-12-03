import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { LhMessage } from "../src/core/native-messages.ts";
import { CHECK_VERDICT_TOOL } from "../src/core/mastery/contract.ts";
import { findPendingUngradedExplain, makeVerdictGuard } from "../src/agent/verdict-guard.ts";
import { checkVerdictTool } from "../src/agent/tools/check-verdict.ts";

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

describe("verdict-guard — enforcing record_check_verdict after answered teach explain checks", () => {
	it("findPendingUngradedExplain detects ungraded teach explain check and clears once graded", () => {
		const msgs: LhMessage[] = [
			assistantCalls([{ id: "exp_1", name: "explain", arguments: { type: "check", nodeId: "n1", question: "Q1", correctAnswer: "A1" } }]),
			toolResult("exp_1", "explain", { text: "my answer" }),
		];
		assert.equal(findPendingUngradedExplain(msgs), "exp_1");

		// Once graded, returns null
		msgs.push(toolResult("v_1", CHECK_VERDICT_TOOL, { ok: true, toolCallId: "exp_1", verdict: "partial", missClass: "careless" }));
		assert.equal(findPendingUngradedExplain(msgs), null);
	});

	it("ignores predict explain calls and dismissed answers", () => {
		const predictMsgs: LhMessage[] = [
			assistantCalls([{ id: "exp_p", name: "explain", arguments: { type: "predict", nodeId: "n1", question: "Q", correctAnswer: "A" } }]),
			toolResult("exp_p", "explain", { text: "guess" }),
		];
		assert.equal(findPendingUngradedExplain(predictMsgs), null);

		const dismissedMsgs: LhMessage[] = [
			assistantCalls([{ id: "exp_d", name: "explain", arguments: { type: "check", nodeId: "n1", question: "Q", correctAnswer: "A" } }]),
			toolResult("exp_d", "explain", { dismissed: true }),
		];
		assert.equal(findPendingUngradedExplain(dismissedMsgs), null);
	});

	it("beforeToolCall blocks posing next question once, allows same-batch verdict, and checkFinish nudges once", async () => {
		const history: LhMessage[] = [
			assistantCalls([{ id: "exp_1", name: "explain", arguments: { type: "check", nodeId: "n1", question: "Q1", correctAnswer: "A1" } }]),
			toolResult("exp_1", "explain", { text: "my work" }),
		];
		const guard = makeVerdictGuard(history as never);

		// Batch WITHOUT record_check_verdict: blocks posing next quiz once
		const nextQuizOnly = assistantCalls([{ id: "quiz_2", name: "quiz", arguments: { type: "check", nodeId: "n1" } }]);
		const firstBlock = await guard.beforeToolCall!({
			assistantMessage: nextQuizOnly as never,
			toolCall: (nextQuizOnly.content as Array<unknown>)[0] as never,
			args: {},
			context: { messages: history as never },
		});
		assert.equal(firstBlock?.block, true);
		assert.match(firstBlock?.reason ?? "", /exp_1/);

		// Second attempt for the same exp_1 does NOT loop forever
		const secondTry = await guard.beforeToolCall!({
			assistantMessage: nextQuizOnly as never,
			toolCall: (nextQuizOnly.content as Array<unknown>)[0] as never,
			args: {},
			context: { messages: history as never },
		});
		assert.equal(secondTry, undefined);

		// Batch WITH record_check_verdict in same turn is immediately allowed on a fresh guard
		const freshGuard = makeVerdictGuard(history as never);
		const pairedBatch = assistantCalls([
			{ id: "v_1", name: CHECK_VERDICT_TOOL, arguments: { toolCallId: "exp_1", verdict: "correct" } },
			{ id: "quiz_2", name: "quiz", arguments: { type: "check", nodeId: "n1" } },
		]);
		const allowed = await freshGuard.beforeToolCall!({
			assistantMessage: pairedBatch as never,
			toolCall: (pairedBatch.content as Array<unknown>)[1] as never,
			args: {},
			context: { messages: history as never },
		});
		assert.equal(allowed, undefined);

		// checkFinish nudges once if assistant ends with prose only and no verdict recorded
		const nudgeGuard = makeVerdictGuard(history as never);
		const proseStop = { ...assistantCalls([]), content: [{ type: "text" as const, text: "Almost right!" }], stopReason: "stop" as const };
		assert.equal(nudgeGuard.checkFinish({ message: proseStop } as never, false), true);
		const nudges = nudgeGuard.takeNudge();
		assert.equal(nudges.length, 1);
		assert.match(JSON.stringify(nudges[0]), /exp_1/);
		// Does not nudge a second time for the same call
		assert.equal(nudgeGuard.checkFinish({ message: proseStop } as never, false), false);
		assert.deepEqual(nudgeGuard.takeNudge(), []);
	});

	it("checkVerdictTool rejects stale already-graded toolCallId when a newer explain is ungraded", async () => {
		const history: LhMessage[] = [
			assistantCalls([{ id: "exp_old", name: "explain", arguments: { type: "check", nodeId: "n1", question: "Old", correctAnswer: "A" } }]),
			toolResult("exp_old", "explain", { text: "old answer" }),
			toolResult("v_old", CHECK_VERDICT_TOOL, { ok: true, toolCallId: "exp_old", verdict: "partial", missClass: "execution" }),
			assistantCalls([{ id: "exp_new", name: "explain", arguments: { type: "check", nodeId: "n1", question: "New", correctAnswer: "B" } }]),
			toolResult("exp_new", "explain", { text: "new answer" }),
		];
		const tool = checkVerdictTool({
			chatId: "chat_stale",
			chatStore: { getChat: () => ({ messages: history }) as never },
		});

		const rejected = await tool.execute("call_v_dup", { toolCallId: "exp_old", verdict: "correct" });
		const rejectedDetails = rejected.details as { ok?: boolean; error?: string };
		assert.equal(rejectedDetails.ok, false);
		assert.ok(rejectedDetails.error?.includes("exp_old") && rejectedDetails.error?.includes("exp_new"));

		// Passing the actual pending newer toolCallId succeeds
		const ok = await tool.execute("call_v_ok", { toolCallId: "exp_new", verdict: "correct" });
		assert.equal((ok.details as { ok?: boolean; toolCallId?: string }).ok, true);
		assert.equal((ok.details as { toolCallId?: string }).toolCallId, "exp_new");
	});
});
