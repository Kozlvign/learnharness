/** The Claude connection's stream (src/agent/claude/stream.ts) against
 * scripted Agent SDK messages: the fork's counterparts of upstream's Claude
 * Code fixes #423 (abandoned stream retries), #1018 (initial block text),
 * #1014 (refusal details), #907 (bare send_to_user) and #1129 (call input
 * Claude Code cannot parse). Offline: no CLI, no network. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, beforeEach, test } from "node:test";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-claude-hardening-"));
process.env.LH_DATA_DIR = scratch;
const { normalizeContext } = await import("@earendil-works/pi-ai");
const connection = await import("../src/agent/claude/connection.ts");
const sessions = await import("../src/agent/claude/session.ts");
const { claudeModel } = await import("../src/agent/claude/catalog.ts");
const { claudeStream } = await import("../src/agent/claude/stream.ts");
const { rejectedSendToUserReason } = await import("../src/agent/claude-code/rejected-output.ts");
const { BARE_SEND_TO_USER_BLOCK_REASON, INVALID_JSON_SEND_TO_USER_BLOCK_REASON, makeNarrationGuard } = await import("../src/agent/narration-guard.ts");
after(() => { sessions.resetClaudeSessions(); fs.rmSync(scratch, { recursive: true, force: true }); });

/** A scripted Claude Code: every prompt plays the next list of SDK messages. */
class ScriptedClaude {
	turns: unknown[][] = [];
	factory = ({ prompt }: { prompt: AsyncIterable<unknown> }) => {
		const events = new sessions.AsyncQueue<unknown>();
		void (async () => {
			for await (const _ of prompt) for (const message of this.turns.shift() ?? []) events.push(message);
		})();
		return {
			next: () => events.next(),
			[Symbol.asyncIterator]() { return { next: () => events.next() }; },
			interrupt: async () => { events.push({ type: "result", subtype: "error_during_execution", is_error: true, errors: [] }); },
			close: () => events.close(),
			setModel: async () => {},
		} as never;
	};
}

const ev = (event: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ type: "stream_event", event, parent_tool_use_id: null, ...extra });
let counter = 0;
const start = (input = 5) => ev({ type: "message_start", message: { id: `msg_${++counter}`, model: "claude-fake", usage: { input_tokens: input } } });
const text = (index: number, chunks: string[], initial = "") => [
	ev({ type: "content_block_start", index, content_block: { type: "text", text: initial } }),
	...chunks.map((chunk) => ev({ type: "content_block_delta", index, delta: { type: "text_delta", text: chunk } })),
	ev({ type: "content_block_stop", index }),
];
const tool = (index: number, id: string, name: string, input: string) => [
	ev({ type: "content_block_start", index, content_block: { type: "tool_use", id, name, input: {} } }),
	ev({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: input } }),
	ev({ type: "content_block_stop", index }),
];
const end = (stopReason: string, extra: Record<string, unknown> = {}) => [
	ev({ type: "message_delta", delta: { stop_reason: stopReason, ...extra }, usage: { output_tokens: 7 } }),
	ev({ type: "message_stop" }),
];
const success = { type: "result", subtype: "success", is_error: false, result: "", modelUsage: {} };
const quizInput = JSON.stringify({ question: "7 × 8?" });

let fake: ScriptedClaude;
/** Every LiveSession that noted a call, to inspect what it waits on. */
let noted: Array<InstanceType<typeof sessions.LiveSession>> = [];
const realNoteCall = sessions.LiveSession.prototype.noteCall;
beforeEach(() => {
	fake = new ScriptedClaude();
	noted = [];
	sessions.LiveSession.prototype.noteCall = function (this: InstanceType<typeof sessions.LiveSession>, ...args: Parameters<typeof realNoteCall>) {
		if (!noted.includes(this)) noted.push(this);
		return realNoteCall.apply(this, args);
	};
	sessions.setClaudeQueryFactory(fake.factory as never);
	sessions.resetClaudeSessions();
	connection.setClaudeStateForTests({
		status: { state: "connected", connected: true, account: { email: "learner@example.invalid", plan: "Claude Max" }, allowBackgroundUse: true } as never,
		models: [{ value: "haiku", resolvedModel: "claude-haiku-5-5", displayName: "Haiku 5.5", description: "", supportsEffort: true, supportedEffortLevels: ["low", "medium", "high"] }] as never,
		executable: { path: "claude-fixture.exe", script: false },
	});
});
afterEach(() => {
	sessions.LiveSession.prototype.noteCall = realNoteCall;
	sessions.resetClaudeSessions();
	sessions.setClaudeQueryFactory(undefined);
	connection.setClaudeStateForTests(undefined);
});

const quizTool = { name: "quiz", description: "Pose a question.", parameters: { type: "object", properties: { question: { type: "string" } } } };
const sendTool = { name: "send_to_user", description: "Deliver prose.", parameters: { type: "object", properties: { message: { type: "string" } } } };

async function run(turn: unknown[]) {
	fake.turns.push(turn);
	const stream = claudeStream(() => false)(
		claudeModel("claude-haiku")!,
		normalizeContext({ systemPrompt: "You are a tutor.", tools: [quizTool, sendTool] as never, messages: [{ role: "user", content: "Teach me.", timestamp: 1 }] }),
		{ sessionId: `chat-${++counter}` },
	);
	const events: Array<Record<string, any>> = [];
	for await (const event of stream) events.push(event as never);
	return { events, message: await stream.result() };
}

const calls = (message: { content: ReadonlyArray<{ type: string }> }) => message.content.filter((block) => block.type === "toolCall") as unknown as Array<{ id: string; name: string; arguments: unknown }>;

test("initial block text and thinking stream as deltas; a redacted block stays empty (#1018)", async () => {
	const { events, message } = await run([
		start(),
		ev({ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "Plan: " } }),
		ev({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "multiply." } }),
		ev({ type: "content_block_stop", index: 0 }),
		ev({ type: "content_block_start", index: 1, content_block: { type: "redacted_thinking", data: "opaque" } }),
		ev({ type: "content_block_stop", index: 1 }),
		...text(2, [" is 56."], "7 × 8"),
		...end("end_turn"),
		success,
	]);
	assert.equal(message.stopReason, "stop");
	assert.deepEqual(message.content.map((block) => block.type === "text" ? block.text : block.type === "thinking" ? block.thinking : block.type), ["Plan: multiply.", "", "7 × 8 is 56."]);
	assert.deepEqual(events.filter((e) => e.type === "text_delta").map((e) => e.delta), ["7 × 8", " is 56."]);
	assert.deepEqual(events.filter((e) => e.type === "thinking_delta").map((e) => e.delta), ["Plan: ", "multiply."]);
	assert.equal((message.content[1] as { redacted?: boolean }).redacted, true);
});

for (const [label, marker] of [
	["a synthetic message_stop with abandoned_blocks", [ev({ type: "message_stop" }, { abandoned_blocks: [{ index: 0 }] })]],
	["a second message_start before any message_delta", []],
] as const) {
	test(`${label} rolls the attempt back: content, usage and its noted calls (#423)`, async () => {
		const { message } = await run([
			start(5),
			...text(0, ["Half an expla"]),
			...tool(1, "toolu_dropped", "mcp__lh__quiz", quizInput),
			...marker,
			start(5),
			...text(0, ["A whole explanation."]),
			...tool(1, "toolu_retried", "mcp__lh__quiz", quizInput),
			...end("tool_use"),
		]);
		assert.equal(message.stopReason, "toolUse");
		assert.deepEqual(message.content.map((block) => block.type === "text" ? block.text : block.type === "toolCall" ? block.id : block.type), ["A whole explanation.", "toolu_retried"]);
		assert.equal(message.usage.input, 5, "the dropped attempt's input is not counted twice");
		assert.equal(message.usage.output, 7);
		assert.equal((message as { contextTokens?: number }).contextTokens, 12, "the context measure is the retry's request alone");
		assert.equal(noted.length, 1);
		assert.deepEqual([...noted[0]!.awaiting], ["toolu_retried"], "the dropped call is no longer awaited");
	});
}

test("a success result after an abandoned attempt, with no streamed retry, is a clear error (#423)", async () => {
	const { message } = await run([
		start(),
		...text(0, ["Half"]),
		ev({ type: "message_stop" }, { abandoned_blocks: [{ index: 0 }] }),
		success,
	]);
	assert.equal(message.stopReason, "error");
	assert.match(message.errorMessage ?? "", /Claude Code finished without streaming its response/);
	assert.deepEqual(message.content, []);
	assert.ok(!("contextTokens" in message), "a rolled-back first attempt leaves no context measure behind");
});

test("an ordinary end of turn is unaffected by the rollback bookkeeping", async () => {
	const { message } = await run([start(), ...text(0, ["Hello."]), ...end("end_turn"), success]);
	assert.equal(message.stopReason, "stop");
	assert.deepEqual(message.content, [{ type: "text", text: "Hello." }]);
});

const refusal = "The model refused to complete the request (cyber): This request asks for exploit code.";
for (const [label, turn] of [
	["stop_details on message_delta", [start(), ...end("refusal", { stop_details: { type: "refusal", category: "cyber", explanation: "This request asks for exploit code." } }), success]],
	["the assistant message", [start(), ...end("refusal"), { type: "assistant", parent_tool_use_id: null, message: { stop_reason: "refusal", stop_details: { category: "cyber", explanation: "This request asks for exploit code." }, content: [] } }, success]],
	["a model_refusal_no_fallback notice before an error result", [start(), ...end("refusal"), { type: "system", subtype: "model_refusal_no_fallback", api_refusal_category: "cyber", api_refusal_explanation: "This request asks for exploit code.", content: "" }, { type: "result", subtype: "error_during_execution", is_error: true, errors: ["stopped"] }]],
] as const) {
	test(`a refusal reported through ${label} fails with its category and explanation (#1014)`, async () => {
		const { message } = await run(turn as unknown as unknown[]);
		assert.equal(message.stopReason, "error");
		assert.ok(message.errorMessage?.includes(refusal), message.errorMessage);
	});
}

test("a refusal without details still fails instead of finishing empty (#1014)", async () => {
	const { message } = await run([start(), ...end("refusal"), success]);
	assert.equal(message.stopReason, "error");
	assert.match(message.errorMessage ?? "", /The model refused to complete the request\. Retry/);
});

test("a bare send_to_user beside a question marks the response; the guard names mcp__lh__send_to_user (#907)", async () => {
	const { message } = await run([
		start(),
		...tool(0, "toolu_bare", "send_to_user", JSON.stringify({ message: "A SYN carries the sequence number." })),
		...tool(1, "toolu_quiz", "mcp__lh__quiz", quizInput),
		...end("tool_use"),
	]);
	assert.equal(message.stopReason, "toolUse");
	assert.deepEqual(calls(message).map((call) => call.id), ["toolu_quiz"], "the bare call never reaches the agent loop");
	assert.equal(rejectedSendToUserReason(message), "bare-name");
	const guard = makeNarrationGuard();
	const verdict = await guard.beforeToolCall!({ assistantMessage: message, toolCall: calls(message)[0] } as never);
	assert.equal(verdict?.block, true);
	assert.match(verdict?.reason ?? "", /bare tool name/);
	assert.ok(verdict?.reason?.includes("`mcp__lh__send_to_user`"), verdict?.reason);
	assert.ok(!verdict?.reason?.includes("mcp__learnharness__"), "upstream's server name is not the fork's");
});

test("upstream's guard reasons keep naming its own MCP server", async () => {
	assert.ok(BARE_SEND_TO_USER_BLOCK_REASON.includes("`mcp__learnharness__send_to_user`"));
	assert.ok(INVALID_JSON_SEND_TO_USER_BLOCK_REASON.includes("`mcp__learnharness__send_to_user`"));
});

test("a response spanning two requests sums usage for accounting, but its context measure is the last request alone (2026-12-09 compaction loop)", async () => {
	// The real 2026-12-09 turn: after a compaction replay, the model called
	// tools by bare names, Claude Code rejected them, and the retry used the
	// mcp__lh__ names — two API requests inside one response.
	const request = (usage: Record<string, number>) => ev({ type: "message_start", message: { id: `msg_${++counter}`, model: "claude-fake", usage } });
	const stop = (output: number) => [ev({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: output } }), ev({ type: "message_stop" })];
	const { message } = await run([
		request({ input_tokens: 2, cache_read_input_tokens: 59_805, cache_creation_input_tokens: 43_622 }),
		...tool(0, "toolu_bare_verdict", "record_check_verdict", "{}"),
		...tool(1, "toolu_bare_quiz", "quiz", quizInput),
		...stop(3_916),
		request({ input_tokens: 2, cache_read_input_tokens: 103_427, cache_creation_input_tokens: 4_189 }),
		...tool(0, "toolu_quiz", "mcp__lh__quiz", quizInput),
		...stop(3_251),
	]);
	assert.equal(message.stopReason, "toolUse");
	assert.deepEqual(calls(message).map((call) => call.id), ["toolu_quiz"], "the rejected bare-name calls never reach the agent loop");
	assert.deepEqual(
		{ input: message.usage.input, output: message.usage.output, cacheRead: message.usage.cacheRead, cacheWrite: message.usage.cacheWrite },
		{ input: 4, output: 7_167, cacheRead: 163_232, cacheWrite: 47_811 },
		"accounting keeps both requests (the numbers the 2026-12-09 record saved)",
	);
	assert.equal((message as { contextTokens?: number }).contextTokens, 2 + 103_427 + 4_189 + 3_251, "the model's context held only the last request");
});

test("calls whose input Claude Code cannot parse are dropped, not awaited, and the stream reads the retry (#1129)", async () => {
	const { events, message } = await run([
		// Claude Code rejects both calls itself and lets the model retry.
		start(),
		...tool(0, "toolu_bad_json", "mcp__lh__send_to_user", "{\"message\": \"A SYN"),
		...tool(1, "toolu_not_object", "mcp__lh__quiz", "[1, 2]"),
		...text(2, ["Let me resend that."]),
		...end("tool_use"),
		start(),
		...tool(0, "toolu_quiz", "mcp__lh__quiz", quizInput),
		...end("tool_use"),
	]);
	assert.equal(message.stopReason, "toolUse");
	assert.deepEqual(message.content.map((block) => block.type === "text" ? block.text : block.type === "toolCall" ? block.id : block.type), ["Let me resend that.", "toolu_quiz"]);
	assert.deepEqual(calls(message)[0]!.arguments, { question: "7 × 8?" });
	assert.deepEqual(events.filter((e) => e.type === "toolcall_end").map((e) => e.toolCall.id), ["toolu_quiz"]);
	assert.deepEqual([...noted[0]!.awaiting], ["toolu_quiz"], "a rejected call is never awaited");
	assert.equal(rejectedSendToUserReason(message), "invalid-json");
	const verdict = await makeNarrationGuard().beforeToolCall!({ assistantMessage: message, toolCall: calls(message)[0] } as never);
	assert.ok(verdict?.reason?.includes("invalid JSON input") && verdict.reason.includes("`mcp__lh__send_to_user`"), verdict?.reason);
});
