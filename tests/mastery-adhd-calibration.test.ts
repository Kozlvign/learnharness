import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ChatRecord } from "../src/core/contracts/chat.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import { ankiMissesOf } from "../src/core/anki/misses.ts";
import { DEFAULT_ANKI_SETTINGS } from "../src/core/anki/contract.ts";
import { masteryFoldOfChat } from "../src/core/mastery/backfill.ts";
import { CHECK_VERDICT_TOOL, planEntityKey, type MasteryEvent } from "../src/core/mastery/contract.ts";
import { applyMasteryEvent, emptyMasteryState, replayMastery } from "../src/core/mastery/engine.ts";
import { buildMasteryDag } from "../src/core/mastery/dag.ts";
import { buildMasteryOverview } from "../src/core/mastery/views.ts";
import { masteryContextNote } from "../src/core/mastery/context.ts";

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

function toolResult(
	toolCallId: string,
	toolName: string,
	details: Record<string, unknown>,
	content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }> = [{ type: "text", text: "ok" }],
	ts = 2000,
): LhMessage {
	return {
		role: "toolResult",
		toolCallId,
		toolName,
		content,
		details: details as never,
		isError: false,
		timestamp: ts,
	} as unknown as LhMessage;
}

describe("ADHD mastery calibration, backfill image reasoning, and Anki careless filtering", () => {
	it("masteryFoldOfChat sets reasoning: true for image-only explain answers (handwritten sketches)", () => {
		const chat: ChatRecord = {
			id: "chat_img_1",
			title: "Arithmetic",
			kind: "teach",
			createdAt: "2026-12-01T10:00:00.000Z",
			updatedAt: "2026-12-01T10:05:00.000Z",
			tree: {
				version: 1,
				nodes: [{ id: "fracoes", title: "Frações", summary: "Operações com frações" }],
				edges: [],
			},
			messages: [
				assistantCalls([
					{
						id: "exp_img",
						name: "explain",
						arguments: { type: "check", nodeId: "fracoes", intent: "challenge", rung: 4, question: "Resolva", correctAnswer: "3/4" },
					},
				], Date.parse("2026-12-01T10:01:00.000Z")),
				toolResult(
					"exp_img",
					"explain",
					{
						text: "",
						attachments: { answer: [{ id: "img_1", mimeType: "image/png", width: 400, height: 200 }] },
						submittedAt: "2026-12-01T10:02:00.000Z",
					},
					[{ type: "text", text: "(image attached)" }],
					Date.parse("2026-12-01T10:02:00.000Z"),
				),
				toolResult("v_img", CHECK_VERDICT_TOOL, { ok: true, toolCallId: "exp_img", verdict: "correct" }, [{ type: "text", text: "Recorded." }], Date.parse("2026-12-01T10:02:10.000Z")),
			],
		};

		const { events } = masteryFoldOfChat(chat, []);
		assert.equal(events.length, 1);
		assert.equal(events[0]!.outcome, "correct");
		assert.equal(events[0]!.reasoning, true, "handwritten/attached answer image counts as shown reasoning");
	});

	it("partial verdicts record missClass, careless slips do not open permanent gaps or demote mastered", () => {
		const key = planEntityKey("chat_1", "n1");
		const mastered = {
			...emptyMasteryState(key),
			stage: "mastered" as const,
			peakStage: "mastered" as const,
		};

		const carelessPartial: MasteryEvent = {
			id: "ev_1",
			dedupeKey: "k1",
			at: "2026-12-01T10:00:00.000Z",
			recordedAt: "2026-12-01T10:00:00.000Z",
			source: "teach",
			entityKeys: [key],
			outcome: "partial",
			missClass: "careless",
			intent: "repair",
			gap: "dropped-sign",
			mixedContext: true,
			rung: 4,
			format: "open",
		};

		const res = applyMasteryEvent(mastered, carelessPartial);
		assert.equal(res.state.missClasses.careless, 1, "partial records missClass");
		assert.equal(res.state.consecutiveCareless, 1);
		assert.equal(res.state.stage, "mastered", "careless partial does not demote mastered");
		assert.deepEqual(res.state.openGaps, [], "careless slip does not open a permanent gap");
	});

	it("masteryContextNote surfaces executive-overload guidance after 2 trailing execution/careless slips and clears on a clean pass", () => {
		const key = planEntityKey("chat_exec", "notacao");
		const baseEvents: MasteryEvent[] = [
			{
				id: "e1", dedupeKey: "d1", at: "2026-12-01T10:00:00.000Z", recordedAt: "2026-12-01T10:00:00.000Z",
				source: "teach", entityKeys: [key], outcome: "correct", rung: 3, format: "open", mixedContext: false,
			},
			{
				id: "e2", dedupeKey: "d2", at: "2026-12-01T10:05:00.000Z", recordedAt: "2026-12-01T10:05:00.000Z",
				source: "teach", entityKeys: [key], outcome: "partial", missClass: "execution", rung: 4, format: "open", mixedContext: false,
			},
			{
				id: "e3", dedupeKey: "d3", at: "2026-12-01T10:10:00.000Z", recordedAt: "2026-12-01T10:10:00.000Z",
				source: "teach", entityKeys: [key], outcome: "partial", missClass: "careless", rung: 4, format: "open", mixedContext: false,
			},
		];

		const entities = {
			[key]: {
				key,
				kind: "plan" as const,
				chatId: "chat_exec",
				nodeId: "notacao",
				title: "Notação científica",
				firstSeenAt: "2026-12-01T10:00:00.000Z",
				updatedAt: "2026-12-01T10:10:00.000Z",
			},
		};
		const emptyDag = buildMasteryDag([]);

		const replay1 = replayMastery(baseEvents);
		const overview1 = buildMasteryOverview({ events: baseEvents, entities, states: replay1.states, transitions: replay1.transitions, retests: replay1.retests, dag: emptyDag }, Date.parse("2026-12-01T10:15:00.000Z"));
		const note1 = masteryContextNote(overview1, { mode: "teach", chatId: "chat_exec" });
		assert.ok(note1 && note1.includes("Repeated execution/careless slips"), "digest surfaces executive overload");
		assert.ok(note1.includes("Notação científica") && note1.includes("2 recent slips"));

		// A subsequent clean correct answer clears trailing executive slips
		const recoveredEvents: MasteryEvent[] = [
			...baseEvents,
			{
				id: "e4", dedupeKey: "d4", at: "2026-12-01T10:12:00.000Z", recordedAt: "2026-12-01T10:12:00.000Z",
				source: "teach", entityKeys: [key], outcome: "correct", rung: 4, format: "open", mixedContext: false,
			},
		];
		const replay2 = replayMastery(recoveredEvents);
		const overview2 = buildMasteryOverview({ events: recoveredEvents, entities, states: replay2.states, transitions: replay2.transitions, retests: replay2.retests, dag: emptyDag }, Date.parse("2026-12-01T10:15:00.000Z"));
		const note2 = masteryContextNote(overview2, { mode: "teach", chatId: "chat_exec" });
		assert.ok(!note2 || !note2.includes("Repeated execution/careless slips"), "clean pass clears executive overload signal");
	});

	it("ankiMissesOf skips explain answers graded correct or careless via record_check_verdict", () => {
		const chat: ChatRecord = {
			id: "chat_anki_filter",
			title: "Anki Filter",
			kind: "teach",
			createdAt: "2026-12-01T10:00:00.000Z",
			updatedAt: "2026-12-01T10:05:00.000Z",
			messages: [
				assistantCalls([
					{ id: "e_correct", name: "explain", arguments: { type: "check", nodeId: "n1", intent: "step", rung: 3, question: "Q1", correctAnswer: "A1" } },
					{ id: "e_careless", name: "explain", arguments: { type: "check", nodeId: "n1", intent: "challenge", rung: 4, question: "Q2", correctAnswer: "A2" } },
					{ id: "e_structural", name: "explain", arguments: { type: "check", nodeId: "n1", intent: "step", rung: 3, question: "Q3", correctAnswer: "A3" } },
				], Date.parse("2026-12-01T10:01:00.000Z")),
				toolResult("e_correct", "explain", { text: "right answer", answeredAt: "2026-12-01T10:02:00.000Z" }),
				toolResult("e_careless", "explain", { text: "forgot sign", answeredAt: "2026-12-01T10:03:00.000Z" }),
				toolResult("e_structural", "explain", { text: "wrong rule", answeredAt: "2026-12-01T10:04:00.000Z" }),
				toolResult("v1", CHECK_VERDICT_TOOL, { ok: true, toolCallId: "e_correct", verdict: "correct" }),
				toolResult("v2", CHECK_VERDICT_TOOL, { ok: true, toolCallId: "e_careless", verdict: "partial", missClass: "careless" }),
				toolResult("v3", CHECK_VERDICT_TOOL, { ok: true, toolCallId: "e_structural", verdict: "incorrect", missClass: "structural" }),
			],
		};

		const misses = ankiMissesOf(chat, { ...DEFAULT_ANKI_SETTINGS, enabled: true, enabledAt: "2026-12-01T00:00:00.000Z" });
		assert.equal(misses.length, 1);
		assert.equal(misses[0]!.toolCallId, "e_structural");
		assert.equal(misses[0]!.missClass, "structural");
	});
});
