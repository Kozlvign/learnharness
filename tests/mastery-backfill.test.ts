/**
 * Mastery ledger (fork feature, docs/questions-and-mastery.md): the pure
 * fold of session records into evidence drafts, entity snapshots and plan
 * edges — the real golden sessions first, then each teach and practice rule.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import type { ChatRecord } from "../src/core/contracts/chat.ts";
import type { CourseAtlas } from "../src/core/contracts/atlas.ts";
import type { GraphNode } from "../src/core/contracts/graph.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import {
	masteryFoldOfChat,
	planMasteryEntities,
	practiceMasteryEvents,
	teachMasteryEvents,
} from "../src/core/mastery/backfill.ts";

const golden = (name: string) =>
	JSON.parse(readFileSync(new URL(`./fixtures/golden-data/chats/${name}.json`, import.meta.url), "utf8")) as ChatRecord;

const goldenNodes = (): GraphNode[] =>
	readFileSync(new URL("./fixtures/golden-data/graph/nodes.jsonl", import.meta.url), "utf8")
		.split("\n")
		.filter((line) => line.trim())
		.map((line) => JSON.parse(line) as GraphNode);

// ── record builders ──────────────────────────────────────────────────────────

let seq = 0;
type Call = { id: string; name: string; arguments: unknown };

function assistant(timestamp: number, calls: Call[], extra: Record<string, unknown> = {}): LhMessage {
	return {
		id: `msg_${++seq}`,
		role: "assistant",
		content: calls.map((call) => ({ type: "toolCall", ...call })),
		api: "faux",
		provider: "faux",
		model: "faux",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason: "toolUse",
		timestamp,
		...extra,
	} as unknown as LhMessage;
}

function result(toolCallId: string, toolName: string, timestamp: number, details: unknown, isError = false): LhMessage {
	return { id: `msg_${++seq}`, role: "toolResult", toolCallId, toolName, content: [{ type: "text", text: "ok" }], details, isError, timestamp } as unknown as LhMessage;
}

const T = Date.parse("2026-11-10T12:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

/** A teach check posed and answered. */
function check(id: string, at: number, args: Record<string, unknown>, details: unknown, name = "quiz"): LhMessage[] {
	return [assistant(at, [{ id, name, arguments: { type: "check", question: `Question ${id}?`, ...args } }]), result(id, name, at + 1000, details)];
}

const teachChat = (messages: LhMessage[]) => ({ id: "chat_t", kind: "teach" as const, messages });

// ── the golden sessions ──────────────────────────────────────────────────────

describe("mastery fold: the golden sessions", () => {
	it("the teach session gives its answered, node-tagged checks and its whole plan", () => {
		const rec = golden("chat_mv27rrra_feff23b6");
		const fold = masteryFoldOfChat(rec, []);
		assert.deepEqual(
			fold.events.map((event) => [event.entityKeys[0], event.outcome]),
			[
				["plan:chat_mv27rrra_feff23b6:transition", "incorrect"],
				["plan:chat_mv27rrra_feff23b6:four", "ungraded"],
			],
			"predictions, the dismissed check and the errored call are left out",
		);
		const [miss] = fold.events;
		assert.equal(miss?.confidence, 0);
		assert.equal(miss?.source, "teach");
		assert.equal(miss?.dedupeKey, "teach:chat_mv27rrra_feff23b6:call_f1ec47cb3eb94cc6b180ba2c318ee065");
		assert.equal(miss?.at, iso(1791626629256));
		assert.equal(miss?.mixedContext, false);
		assert.ok(miss?.label?.startsWith("Two students enter the gap"));
		assert.equal(fold.entities.length, rec.tree!.nodes.length);
		assert.deepEqual(
			fold.entities.map((entity) => entity.nodeOrder),
			rec.tree!.nodes.map((_, index) => index),
		);
		assert.equal(fold.entities[0]?.chatTitle, rec.title);
		assert.equal(fold.edges.length > 0, true);
		assert.ok(fold.edges.every((edge) => edge.from.startsWith("plan:chat_mv27rrra_feff23b6:")));
	});

	it("the practice session gives its solved problem against the proposition it targeted", () => {
		const rec = golden("chat_mv293wv5_10656952");
		const fold = masteryFoldOfChat(rec, goldenNodes());
		assert.equal(fold.events.length, 1, "the dismissed problem is no practice");
		const [solved] = fold.events;
		assert.deepEqual(solved?.entityKeys, ["graph:n_9b19474daaf7"]);
		assert.equal(solved?.outcome, "correct");
		assert.equal(solved?.source, "practice");
		assert.equal(solved?.hintRung, undefined);
		assert.ok(solved?.dedupeKey.startsWith("practice:chat_mv293wv5_10656952:"));
		assert.ok(solved?.label);
		assert.deepEqual(fold.entities.map((entity) => entity.key), ["graph:n_9b19474daaf7"]);
		assert.equal(fold.entities[0]?.kind, "graph");
		assert.equal(fold.entities[0]?.propositionId, "n_9b19474daaf7");
		assert.deepEqual(fold.edges, []);
	});

	it("folding the same record twice gives the same drafts", () => {
		const rec = golden("chat_mv27rrra_feff23b6");
		assert.deepEqual(masteryFoldOfChat(rec, []), masteryFoldOfChat(rec, []));
	});
});

// ── teach rules ──────────────────────────────────────────────────────────────

describe("mastery fold: teach checks", () => {
	it("grades a quiz by its option and carries rung, intent, gap, hints and confidence", () => {
		const [event] = teachMasteryEvents(
			teachChat(check("c1", T, { nodeId: "limits", intent: "review", rung: 3, gap: "sign-error", hints: ["h1", "h2"] }, { correct: true, confidence: 70, hintsRevealed: 1, hintsTotal: 2 })),
		);
		assert.deepEqual(event, {
			dedupeKey: "teach:chat_t:c1",
			at: iso(T + 1000),
			source: "teach",
			entityKeys: ["plan:chat_t:limits"],
			outcome: "correct",
			mixedContext: true,
			format: "mcq",
			rung: 3,
			hintsRevealed: 1,
			hintsTotal: 2,
			confidence: 70,
			intent: "review",
			gap: "sign-error",
			ref: { chatId: "chat_t", callId: "c1" },
			label: "Question c1?",
		});
	});

	it("\"I don't know\" is a miss without a confidence; an explain graded only in prose is ungraded", () => {
		const events = teachMasteryEvents(
			teachChat([
				...check("c1", T, { nodeId: "a" }, { dontKnow: true, confidence: 50 }),
				...check("c2", T + 10_000, { nodeId: "b", intent: "step" }, { text: "my recall" }, "explain"),
			]),
		);
		assert.equal(events[0]?.outcome, "incorrect");
		assert.equal(events[0]?.dontKnow, true);
		assert.equal(events[0]?.confidence, undefined);
		assert.equal(events[1]?.outcome, "ungraded");
		assert.equal(events[1]?.mixedContext, false);
	});

	it("leaves out predictions, untagged, unanswered, errored and dismissed checks, and practice sessions", () => {
		const messages = [
			...check("p", T, { type: "predict", nodeId: "a" }, { correct: false }),
			...check("u", T, {}, { correct: true }),
			assistant(T, [{ id: "open", name: "quiz", arguments: { type: "check", nodeId: "a", question: "q" } }]),
			...check("bad-key", T, { nodeId: "has space" }, { correct: true }),
			assistant(T, [{ id: "err", name: "quiz", arguments: { type: "check", nodeId: "a", question: "q" } }]),
			result("err", "quiz", T + 1, { problems: ["x"] }, true),
			...check("d", T, { nodeId: "a" }, { dismissed: true }),
			...check("other", T, { nodeId: "a" }, { correct: true }, "ask_user_question"),
		];
		assert.deepEqual(teachMasteryEvents(teachChat(messages)), []);
		assert.deepEqual(teachMasteryEvents({ id: "chat_p", kind: "practice", messages: check("c", T, { nodeId: "a" }, { correct: true }) }), []);
	});

	it("heals raw string arguments", () => {
		const [event] = teachMasteryEvents(
			teachChat([assistant(T, [{ id: "h", name: "quiz", arguments: { type: '"check"', nodeId: "a", rung: "2", intent: '"exam"', question: "Q" } }]), result("h", "quiz", T + 5, { correct: false })]),
		);
		assert.equal(event?.rung, 2);
		assert.equal(event?.intent, "exam");
		assert.equal(event?.mixedContext, true);
		assert.equal(event?.outcome, "incorrect");
	});

	it("a teach-variant plugin question reads its saved input, not the raw call; probe variants are left out", () => {
		const snapshot = (variant: "teach" | "probe", callId: string, messageId: string) => ({
			protocolVersion: 1,
			pluginId: "fixture",
			typeId: "code",
			label: "Code",
			variant,
			questionId: `q-${callId}`,
			occurrence: { messageId, contentIndex: 0, toolCallId: callId, toolName: "plugin_code" },
			contractVersion: 1,
			input: { type: "check", nodeId: "saved-node", question: "Write code", payload: {} },
			questionSchema: { type: "object", properties: {} },
			answerSchema: { type: "string" },
			showThinking: false,
			requiresAnswerRefinement: false,
		});
		const pose = (variant: "teach" | "probe", callId: string): LhMessage => {
			const id = `msg_${callId}`;
			return assistant(T, [{ id: callId, name: "plugin_code", arguments: { nodeId: "raw-node", question: "RAW" } }], { id, lhQuestions: { "0": snapshot(variant, callId, id) } });
		};
		const answer = (callId: string) => result(callId, "plugin_code", T + 1000, { kind: "plugin-question", answer: "print(1)" });
		const events = teachMasteryEvents(teachChat([pose("teach", "pt"), answer("pt"), pose("probe", "pp"), answer("pp")]));
		assert.deepEqual(events.map((event) => [event.entityKeys[0], event.outcome, event.label]), [["plan:chat_t:saved-node", "ungraded", "Write code"]]);
	});
});

// ── practice rules ───────────────────────────────────────────────────────────

describe("mastery fold: practice problems", () => {
	const NODES = [
		{ id: "n_a", name: "Alpha", statement: "Alpha holds." },
		{ id: "n_b", name: "Beta" },
	];
	const marker = (customType: string, details: unknown, timestamp: number) =>
		({ id: `msg_${++seq}`, role: "custom", customType, content: "", display: true, details, timestamp }) as unknown as LhMessage;
	const context = (ids: string[]) => marker("graph-context", { propositions: ids.map((id) => ({ id, name: id, statement: id })), chains: [] }, 1);
	const problem = (id: string, at: number, target: string[]) => [
		assistant(at, [{ id, name: "problem", arguments: { statement: `Statement ${id}`, modelSolution: "M", mode: "recall", target } }]),
		result(id, "problem", at + 1, null),
	];
	const conclude = (id: string, at: number, args: Record<string, unknown>) => [
		assistant(at, [{ id, name: "conclude", arguments: { verdict: "V", retest: false, missClass: null, rung: null, ...args } }]),
		result(id, "conclude", at + 1, null),
	];
	const practice = (messages: LhMessage[]) => ({ id: "chat_p", kind: "practice" as const, messages });

	it("maps outcomes, rungs, miss classes and the target context", () => {
		const events = practiceMasteryEvents(
			practice([
				context(["n_a", "n_b"]),
				...problem("p1", T, ["n_a"]),
				...conclude("c1", T + 1000, { outcome: "solved" }),
				...problem("p2", T + 2000, ["n_a", "n_b"]),
				...conclude("c2", T + 3000, { outcome: "solvedWithHints", rung: "R3", missClass: "cue" }),
				...problem("p3", T + 4000, ["n_b"]),
				...conclude("c3", T + 5000, { outcome: "surrendered", rung: "R5", missClass: "structural" }),
			]),
			NODES,
		);
		assert.deepEqual(
			events.map((event) => [event.entityKeys.join(","), event.outcome, event.hintRung ?? null, event.missClass ?? null, event.mixedContext]),
			[
				["graph:n_a", "correct", null, null, true],
				["graph:n_a,graph:n_b", "correct", "R3", "cue", true],
				["graph:n_b", "incorrect", "R5", "structural", true],
			],
		);
		assert.equal(events[0]?.at, iso(T + 1000), "dated at the conclusion");
		assert.deepEqual(events[0]?.ref, { chatId: "chat_p", callId: "p1", concludeCallId: "c1" });
		assert.equal(events[0]?.label, "Statement p1");
	});

	it("the session's only pick as a target is given away and not mixed", () => {
		const [event] = practiceMasteryEvents(practice([context(["n_a"]), ...problem("p", T, ["n_a"]), ...conclude("c", T + 1, { outcome: "solved" })]), NODES);
		assert.equal(event?.givenAway, true);
		assert.equal(event?.mixedContext, false);
	});

	it("skips dismissed and targetless problems, and teach sessions", () => {
		const messages = [
			...problem("p", T, ["n_zzz"]),
			...conclude("c", T + 1, { outcome: "solved" }),
		];
		assert.deepEqual(practiceMasteryEvents(practice(messages), NODES), []);
		assert.deepEqual(practiceMasteryEvents({ id: "chat_t", kind: "teach", messages: [...problem("p", T, ["n_a"]), ...conclude("c", T + 1, { outcome: "solved" })] }, NODES), []);
	});

	it("the fold snapshots only the propositions its problems touched", () => {
		const fold = masteryFoldOfChat(
			{ ...practice([...problem("p", T, ["n_a"]), ...conclude("c", T + 1, { outcome: "movedOn", missClass: "execution" })]), title: "P" },
			NODES,
		);
		assert.deepEqual(fold.entities, [{ key: "graph:n_a", kind: "graph", title: "Alpha", detail: "Alpha holds.", propositionId: "n_a" }]);
	});
});

// ── plan entities ────────────────────────────────────────────────────────────

describe("mastery fold: plan entities", () => {
	const tree = (ids: string[]) => ({ nodes: ids.map((id) => ({ id, title: `T-${id}`, summary: `S-${id}` })), edges: [], version: 1 });

	it("a single plan gives its nodes in order", () => {
		const entities = planMasteryEntities({ id: "chat_s", title: "Session", tree: tree(["a", "b"]) } as never);
		assert.deepEqual(entities, [
			{ key: "plan:chat_s:a", kind: "plan", title: "T-a", detail: "S-a", chatId: "chat_s", chatTitle: "Session", nodeId: "a", nodeOrder: 0 },
			{ key: "plan:chat_s:b", kind: "plan", title: "T-b", detail: "S-b", chatId: "chat_s", chatTitle: "Session", nodeId: "b", nodeOrder: 1 },
		]);
	});

	it("an Atlas gives every plan's nodes with the course and plan, once each", () => {
		const atlas = {
			title: "Course",
			plans: [
				{ id: "p1", title: "Plan 1", tree: tree(["a", "b"]) },
				{ id: "p2", title: "Plan 2", tree: tree(["c", "a"]) },
				{ id: "p3", title: "Seed" },
			],
			edges: [],
		} as unknown as CourseAtlas;
		const entities = planMasteryEntities({ id: "chat_a", title: "Session", tree: tree(["ignored"]), atlas } as never);
		assert.deepEqual(
			entities.map((entity) => [entity.key, entity.courseTitle, entity.planId, entity.planOrder, entity.nodeOrder]),
			[
				["plan:chat_a:a", "Course", "p1", 0, 0],
				["plan:chat_a:b", "Course", "p1", 0, 1],
				["plan:chat_a:c", "Course", "p2", 1, 0],
			],
		);
	});
});
