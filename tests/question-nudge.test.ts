/** The question nudge (src/agent/question-nudge.ts): a turn that introduces a
 * question with a colon and stops without the card continues once to ask for
 * it. Closed-network synthetic fixtures only. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai";
import type { AgentMessage, AgentTurnContext } from "@earendil-works/pi-agent-core";
import type { PiEngine } from "../src/agent/models.ts";
import type { AgentBuildOptions } from "../src/agent/teacher-agent.ts";
import type { LhMessage } from "../src/core/native-messages.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-question-nudge-"));
const originalEnv = process.env;
const originalFetch = globalThis.fetch;
process.env = {
	...(originalEnv.NODE_TEST_CONTEXT ? { NODE_TEST_CONTEXT: originalEnv.NODE_TEST_CONTEXT } : {}),
	...(originalEnv.NODE_OPTIONS ? { NODE_OPTIONS: originalEnv.NODE_OPTIONS } : {}),
	NODE_ENV: "test",
	LH_DATA_DIR: path.join(scratch, "data"),
	LH_AUTH_FILE: path.join(scratch, "auth.json"),
	HOME: path.join(scratch, "home"),
};
globalThis.fetch = async () => { throw new Error("CLOSED: unexpected network request"); };
after(() => {
	process.env = originalEnv;
	globalThis.fetch = originalFetch;
	fs.rmSync(scratch, { recursive: true, force: true });
});

const {
	QUESTION_NUDGE_MAX, QUESTION_NUDGE_TEXT, endsWithQuestionLeadIn, lastShownText, makeQuestionNudge,
	questionNudgeApplies, shouldNudgeMissingQuestion,
} = await import("../src/agent/question-nudge.ts");
const { bareQuestionTools, createPracticeAgent, createProberAgent, createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { SEND_TO_USER_TOOL, nativeInputCause, newQuestionNudgeMessage, newUserMessage, toLlmMessages } = await import("../src/core/native-messages.ts");
const { projectView } = await import("../src/core/view.ts");
const { compactionCutIndex, serializeForSummary } = await import("../src/core/compaction.ts");
const { auditChat } = await import("../src/core/teaching-audit.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");

const chatId = chatStore.createChat("Synthetic question nudge").id;
const lesson = "Synthetic explanation of the step. Now answer:";
const quizInput = {
	type: "check", nodeId: "synthetic", question: "What is two plus two?",
	options: [{ label: "Four", value: "4", explanation: "Two pairs." }, { label: "Five", value: "5", explanation: "One too many." }],
	correctAnswer: "4", explanation: "Add two pairs.",
};
const quizCall = (id = "quiz-1") => fauxToolCall("quiz", quizInput, { id });
const outputCall = (message: string, id = "send-1") => ({ type: "toolCall" as const, id, name: SEND_TO_USER_TOOL, arguments: { message } });

function scripted(provider: string, id: string, steps: FauxResponseStep[]) {
	const faux = createFauxCore({ provider, models: [{ id }] });
	faux.setResponses(steps);
	const engine: PiEngine = { model: faux.getModel(), streamFn: faux.streamSimple };
	return { engine, faux };
}
const teacher = (opts: AgentBuildOptions) => createTeacherAgent(undefined, opts);
const prober = (opts: AgentBuildOptions) => createProberAgent({ chatId, chatStore, jobStore, deliver: () => {}, spawn: () => {} }, opts);
const nudges = (messages: readonly AgentMessage[]) => messages.filter((m) => m.role === "custom" && m.customType === "question-nudge");
const lastLlmText = (context: { messages: readonly { role: string; content?: unknown }[] }) => {
	const last = context.messages.at(-1)!;
	return last.role === "user" && Array.isArray(last.content) ? (last.content[0] as { text?: string }).text : undefined;
};

/** A synthetic finished turn: `run` are this run's messages, after `before`. */
function turn(run: AgentMessage[], before: AgentMessage[] = [newUserMessage("Teach me.") as AgentMessage]): AgentTurnContext {
	const message = run.at(-1) as Extract<AgentMessage, { role: "assistant" }>;
	return { message, toolResults: [], context: { systemPrompt: "", messages: [...before, ...run], tools: [] }, newMessages: run } as unknown as AgentTurnContext;
}
const said = (content: unknown[], stopReason: "stop" | "toolUse" = "stop") => fauxAssistantMessage(content as never, { stopReason }) as AgentMessage;
const result = (toolCallId: string, toolName: string, isError = false) => ({
	role: "toolResult", toolCallId, toolName, content: [{ type: "text", text: "ok" }], details: null, isError, timestamp: 1,
}) as AgentMessage;

describe("question nudge rules", () => {
	it("recognizes a colon lead-in, ignoring trailing whitespace and emphasis", () => {
		for (const text of ["Responda:", "Responda:  \n", "**Pergunta:**", "_Answer this:_ "]) assert.equal(endsWithQuestionLeadIn(text), true, text);
		for (const text of ["Done.", "Ready?", "Great!", "```\nkey: value\n```", "$$x:$$", ""]) assert.equal(endsWithQuestionLeadIn(text), false, text);
	});

	it("applies to the teacher and the prober with their builtin question tools only", () => {
		assert.equal(questionNudgeApplies("teacher", false, ["quiz", "plan_init"]), true);
		assert.equal(questionNudgeApplies("prober", false, ["probe", "probe_done"]), true);
		assert.equal(questionNudgeApplies("practice", false, ["quiz"]), false);
		assert.equal(questionNudgeApplies("teacher", true, ["quiz"]), false);
		assert.equal(questionNudgeApplies("teacher", false, ["plan_init", "read"]), false);
	});

	it("reads the text the turn ended on, through send_to_user, up to the turn's input", () => {
		assert.equal(lastShownText([said([fauxText(lesson)])]), lesson);
		assert.equal(lastShownText([said([outputCall(lesson)], "toolUse"), result("send-1", SEND_TO_USER_TOOL), said([fauxText("")])]), lesson);
		assert.equal(lastShownText([said([outputCall(lesson)], "toolUse"), result("send-1", SEND_TO_USER_TOOL, true), said([fauxText("")])]), undefined, "a refused output was never shown");
		assert.equal(lastShownText([said([fauxText(lesson), fauxToolCall("plan_init", {})], "toolUse"), result("t", "plan_init"), said([])]), undefined, "a later tool's output came after the text");
		assert.equal(lastShownText([said([fauxText(lesson)]), newUserMessage("And now?") as AgentMessage]), undefined);
	});

	it("nudges a turn ending on a colon, never one with a call, a full stop or a non-stop reason", () => {
		assert.equal(shouldNudgeMissingQuestion(turn([said([fauxText(lesson)])]), "teacher"), true);
		assert.equal(shouldNudgeMissingQuestion(turn([said([fauxText("That is all for today.")])]), "teacher"), false);
		assert.equal(shouldNudgeMissingQuestion(turn([said([fauxText(lesson), quizCall()], "toolUse")]), "teacher"), false);
		assert.equal(shouldNudgeMissingQuestion(turn([{ ...said([fauxText(lesson)]), stopReason: "length" } as AgentMessage]), "teacher"), false);
	});

	it("exempts the teacher's plan presentation until a teaching question exists", () => {
		const probeEnd = [said([fauxToolCall("probe_done", {}, { id: "pd" })], "toolUse"), result("pd", "probe_done")];
		const presentation = [said([fauxToolCall("plan_init", {}, { id: "pl" })], "toolUse"), result("pl", "plan_init"), said([fauxText("Here is the plan:")])];
		assert.equal(shouldNudgeMissingQuestion(turn(presentation, probeEnd), "teacher"), false);
		const taught = [...probeEnd, said([quizCall("q-old")], "toolUse"), result("q-old", "quiz")];
		assert.equal(shouldNudgeMissingQuestion(turn(presentation, taught), "teacher"), true, "a revision after teaching started is not the presentation");
		const failedPlan = [said([fauxToolCall("plan_init", {}, { id: "pl" })], "toolUse"), result("pl", "plan_init", true), said([fauxText("Here is the plan:")])];
		assert.equal(shouldNudgeMissingQuestion(turn(failedPlan, probeEnd), "teacher"), true);
	});

	it("leaves the prober alone once its assessment is in", () => {
		assert.equal(shouldNudgeMissingQuestion(turn([said([fauxText(lesson)])]), "prober"), true);
		const done = [said([fauxToolCall("probe_done", {}, { id: "pd" })], "toolUse"), result("pd", "probe_done"), said([fauxText("Moving on to the plan:")])];
		assert.equal(shouldNudgeMissingQuestion(turn(done), "prober"), false);
	});

	it("nudges at most once per run, never with input queued, and hands one note per nudge", () => {
		const ending = turn([said([fauxText(lesson)])]);
		const queued = makeQuestionNudge("teacher");
		assert.equal(queued.check(ending, true), false);
		assert.deepEqual(queued.take(), []);
		const nudge = makeQuestionNudge("teacher");
		assert.equal(QUESTION_NUDGE_MAX, 1);
		assert.equal(nudge.check(ending, false), true);
		const [note, ...rest] = nudge.take();
		assert.deepEqual(rest, []);
		assert.deepEqual({ ...note, id: undefined, timestamp: undefined }, { id: undefined, timestamp: undefined, role: "custom", customType: "question-nudge", content: QUESTION_NUDGE_TEXT, display: false, details: {} });
		assert.deepEqual(nudge.take(), []);
		assert.equal(nudge.check(ending, false), false);
	});
});

describe("question nudge in the teaching loop (offline)", () => {
	it("continues once with the note, and the card ends the run", async () => {
		const { engine, faux } = scripted("openai", "gpt-synthetic", [
			fauxAssistantMessage(lesson),
			(context) => {
				assert.equal(lastLlmText(context), QUESTION_NUDGE_TEXT);
				return fauxAssistantMessage([quizCall()], { stopReason: "toolUse" });
			},
		]);
		const agent = teacher({ engine });
		await agent.prompt("Teach me.");
		assert.equal(faux.state.callCount, 2);
		const roles = agent.state.messages.filter((m) => m.role !== "system").map((m) => m.role === "custom" ? m.customType : m.role);
		assert.deepEqual(roles, ["user", "assistant", "question-nudge", "assistant", "toolResult"]);
		const record = agent.state.messages.filter((m) => m.role !== "system").map((m, i) => ({ ...m, id: `m${i}` })) as LhMessage[];
		const view = projectView(record);
		assert.deepEqual(view.map((m) => m.role), ["user", "assistant"], "the note shows nothing; the card joins the same tutor message");
		assert.deepEqual(view[1]!.parts.map((p) => p.type), ["step-start", "text", "step-start", "tool-quiz"]);
	});

	for (const ending of ["That is all for today.", "Ready for the next step?"]) {
		it(`does not continue a turn ending "${ending}"`, async () => {
			const { engine, faux } = scripted("openai", "gpt-synthetic", [fauxAssistantMessage(ending)]);
			const agent = teacher({ engine });
			await agent.prompt("Teach me.");
			assert.equal(faux.state.callCount, 1);
			assert.deepEqual(nudges(agent.state.messages), []);
		});
	}

	it("gives up after one nudge", async () => {
		const { engine, faux } = scripted("openai", "gpt-synthetic", [fauxAssistantMessage(lesson), fauxAssistantMessage("Still introducing:"), fauxAssistantMessage("Unreached.")]);
		const agent = teacher({ engine });
		await agent.prompt("Teach me.");
		assert.equal(faux.state.callCount, 2);
		assert.equal(nudges(agent.state.messages).length, 1);
	});

	it("reads the lead-in from send_to_user when the final response is empty", async () => {
		const { engine, faux } = scripted("anthropic", "claude-sonnet-5-5", [
			fauxAssistantMessage([outputCall(lesson)], { stopReason: "toolUse" }),
			fauxAssistantMessage(""),
			(context) => {
				assert.equal(lastLlmText(context), QUESTION_NUDGE_TEXT);
				return fauxAssistantMessage([quizCall()], { stopReason: "toolUse" });
			},
		]);
		const agent = teacher({ engine });
		await agent.prompt("Teach me.");
		assert.equal(faux.state.callCount, 3);
		assert.equal(nudges(agent.state.messages).length, 1);
	});

	it("runs for the prober too", async () => {
		const { engine, faux } = scripted("openai", "gpt-synthetic", [fauxAssistantMessage("Let me check what you know:"), fauxAssistantMessage("Unscripted card.")]);
		const agent = prober({ engine });
		await agent.prompt("Start.");
		assert.equal(faux.state.callCount, 2);
		assert.equal(nudges(agent.state.messages).length, 1);
	});

	it("never runs for practice or for an explicit tool registry", async () => {
		const practice = scripted("openai", "gpt-synthetic", [fauxAssistantMessage(lesson), fauxAssistantMessage("Unreached.")]);
		const practiceAgent = createPracticeAgent({ chatId, chatStore }, { engine: practice.engine });
		await practiceAgent.prompt("Practice.");
		assert.equal(practice.faux.state.callCount, 1);
		const explicit = scripted("openai", "gpt-synthetic", [fauxAssistantMessage(lesson), fauxAssistantMessage("Unreached.")]);
		const explicitAgent = teacher({ engine: explicit.engine, tools: bareQuestionTools() });
		await explicitAgent.prompt("Teach me.");
		assert.equal(explicit.faux.state.callCount, 1);
	});

	it("lets queued learner input continue the run instead", async () => {
		let agent: ReturnType<typeof teacher>;
		const { engine, faux } = scripted("openai", "gpt-synthetic", [
			() => { agent.steer(newUserMessage("Wait, one question first.") as AgentMessage); return fauxAssistantMessage(lesson); },
			(context) => {
				assert.equal(lastLlmText(context), "Wait, one question first.");
				return fauxAssistantMessage("Sure.");
			},
		]);
		agent = teacher({ engine });
		await agent.prompt("Teach me.");
		assert.equal(faux.state.callCount, 2);
		assert.deepEqual(nudges(agent.state.messages), []);
	});
});

describe("question nudge in the record", () => {
	const at = 1_000;
	const assistantAt = (id: string, content: unknown[], stopReason: string, timestamp: number) =>
		({ ...fauxAssistantMessage(content as never), id, stopReason, timestamp }) as LhMessage;
	const nudge = { ...newQuestionNudgeMessage(QUESTION_NUDGE_TEXT), id: "nudge", timestamp: at + 2 } as LhMessage;
	const intro = assistantAt("intro", [fauxText("A synthetic explanation. Answer:")], "stop", at + 1);
	const card = assistantAt("card", [quizCall()], "toolUse", at + 3);
	const learner = { ...newUserMessage("Teach me."), id: "u", timestamp: at } as LhMessage;

	it("is neutral input and reaches the model as a user note", () => {
		assert.equal(nativeInputCause(nudge as AgentMessage, []), "neutral");
		const wire = toLlmMessages([learner, intro, nudge, card] as AgentMessage[]);
		assert.deepEqual(wire[2], { role: "user", content: [{ type: "text", text: QUESTION_NUDGE_TEXT }], timestamp: at + 2 });
	});

	it("stays out of the summary and travels with the response it asked for", () => {
		assert.ok(!serializeForSummary([learner, intro, nudge, card]).includes(QUESTION_NUDGE_TEXT));
		assert.equal(compactionCutIndex([learner, intro, nudge, card], 1), 2, "a cut at the card keeps its note");
	});

	it("does not flag C7 on the response it continued; a failed recovery is flagged once, with the lead-in", () => {
		const handoff = { id: "h", role: "custom", customType: "probe-handoff", content: "plan", display: true, details: {}, timestamp: at - 2 } as unknown as LhMessage;
		const accepted = { ...newUserMessage("Start."), id: "acc", timestamp: at - 1 } as LhMessage;
		const recovered = auditChat({ id: "c", title: "t", messages: [handoff, accepted, intro, nudge, card] });
		assert.deepEqual(recovered.flags.filter((f) => f.rule === "C7"), []);
		const stalled = assistantAt("stalled", [fauxText("Sorry.")], "stop", at + 3);
		const failed = auditChat({ id: "c", title: "t", messages: [handoff, accepted, intro, nudge, stalled] });
		const c7 = failed.flags.filter((f) => f.rule === "C7");
		assert.equal(c7.length, 1);
		assert.equal(c7[0]!.index, 4);
		assert.match(c7[0]!.message, /Answer:.*Sorry\./s);
	});
});
