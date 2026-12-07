/**
 * KST probing — the flow (fork, Wave 2 — docs/deep-rigor.md): kst_init →
 * kst_update (in-turn and across turns through the record) → probe_done
 * attaching the frontier → the teacher's <kst_frontier> → the probe-done
 * card's map → the audit's L2-KST section.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { createProberTools } from "../src/agent/tools.ts";
import { CONVERSATION_TOOL_NAMES, teacherTutorState } from "../src/agent/teacher-agent.ts";
import { jobStore } from "../src/store/jobs.ts";
import { chatStore } from "../src/store/chats.ts";
import { PATHS } from "../config.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { GraphStore } from "../src/core/ports.ts";
import type { MasteryTagView } from "../src/core/mastery/tags.ts";
import { kstEventsOf, kstFrontierNote, kstFrontierOfMessages, parseKstFrontier, type KstFrontierSummary } from "../src/core/prober/kst-context.ts";
import { auditChat, renderAuditMarkdown } from "../src/core/teaching-audit.ts";
import { ProbeDoneCard } from "../components/artifacts/probe-done-card.tsx";

fs.mkdirSync(path.join(PATHS.root, "data"), { recursive: true });
const created: string[] = [];
after(() => {
	for (const id of created) {
		try {
			fs.unlinkSync(path.join(PATHS.chats, `${id}.json`));
		} catch {
			/* best effort */
		}
	}
});
function newChat(title: string): string {
	const chat = chatStore.createChat(title, undefined, { titleSource: "user" });
	created.push(chat.id);
	return chat.id;
}

const NODES = [
	{ id: "functions", title: "Functions" },
	{ id: "limits", title: "Limits" },
	{ id: "slope", title: "Slope of a line" },
	{ id: "derivative", title: "Derivative as a limit" },
	{ id: "rules", title: "Differentiation rules" },
	{ id: "chain", title: "Chain rule" },
];
const EDGES = [
	{ from: "functions", to: "limits" },
	{ from: "functions", to: "slope" },
	{ from: "limits", to: "derivative" },
	{ from: "slope", to: "derivative" },
	{ from: "derivative", to: "rules" },
	{ from: "rules", to: "chain" },
];

async function run(tool: AgentTool<any>, callId: string, input: unknown): Promise<AgentToolResult<any>> {
	return tool.execute(callId, input as never, undefined);
}
const reply = (r: AgentToolResult<any>) => JSON.parse((r.content[0] as { text: string }).text);

let seq = 0;
function call(id: string, name: string, args: unknown): LhMessage {
	return {
		id: `a_${++seq}`,
		role: "assistant",
		content: [{ type: "toolCall", id, name, arguments: args }],
		api: "faux", provider: "faux", model: "faux-model",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason: "toolUse",
		timestamp: Date.now(),
	} as unknown as LhMessage;
}
function resultOf(id: string, name: string, r: AgentToolResult<any>): LhMessage {
	return { id: `r_${id}`, role: "toolResult", toolCallId: id, toolName: name, content: r.content, details: r.details, isError: false, timestamp: Date.now() } as unknown as LhMessage;
}
const ctxOf = (chatId: string, extra: Record<string, unknown> = {}) => ({ chatId, chatStore, deliver: () => {}, jobStore, spawn: () => {}, ...extra });

describe("KST probing flow", () => {
	it("joins the conversation tool catalog", () => {
		assert.ok((CONVERSATION_TOOL_NAMES as readonly string[]).includes("kst_init"));
		assert.ok((CONVERSATION_TOOL_NAMES as readonly string[]).includes("kst_update"));
	});

	it("kst_init refuses a cyclic map with the cycle named; kst_update needs a map", async () => {
		const chatId = newChat("KST refusals");
		const tools = createProberTools(ctxOf(chatId));
		const cyclic = await run(tools.kst_init!, "k0", { nodes: NODES, edges: [...EDGES, { from: "chain", to: "functions" }] });
		assert.equal(cyclic.details.ok, false);
		assert.match(cyclic.details.error, /cycle/);
		const orphan = await run(tools.kst_update!, "u0", { nodeId: "limits", outcome: "correct" });
		assert.equal(orphan.details.ok, false);
		assert.match(orphan.details.error, /kst_init first/);
	});

	it("init → update in the same turn → update next turn through the record → probe_done carries the frontier", async () => {
		const chatId = newChat("Derivatives");
		// Turn 1: the map, one probe already answered earlier in the turn.
		let tools = createProberTools(ctxOf(chatId));
		const init = await run(tools.kst_init!, "k1", { nodes: NODES, edges: EDGES, maxQuestions: 6 });
		assert.equal(init.details.ok, true);
		const first = reply(init);
		assert.equal(first.ok, true);
		assert.equal(first.inferenceMode, "exact");
		assert.equal(first.recommendedNext.length > 0, true);
		assert.equal(init.details.init.maxQuestions, 6);
		const u1 = await run(tools.kst_update!, "u1", { nodeId: "functions", outcome: "correct", format: "recall" });
		assert.equal(reply(u1).questions, 1, "the in-turn init is folded without the record");
		const unknown = await run(tools.kst_update!, "u1b", { nodeId: "nope", outcome: "correct" });
		assert.match(unknown.details.error, /Unknown nodeId "nope"/);

		// The turn lands in the record; the next turn rebuilds the tools.
		const record = chatStore.getChat(chatId)!;
		chatStore.saveMessages(chatId, [
			...record.messages,
			call("k1", "kst_init", { nodes: NODES, edges: EDGES, maxQuestions: 6 }), resultOf("k1", "kst_init", init),
			call("u1", "kst_update", { nodeId: "functions", outcome: "correct", format: "recall" }), resultOf("u1", "kst_update", u1),
		]);
		tools = createProberTools(ctxOf(chatId));
		const answers: Array<[string, string, Record<string, unknown>]> = [
			["limits", "correct", { confidence: 85 }],
			["slope", "correct", { format: "recall" }],
			["derivative", "incorrect", { confidence: 90 }],
		];
		let last: Record<string, any> = {};
		for (const [i, [nodeId, outcome, extra]] of answers.entries()) {
			const r = await run(tools.kst_update!, `u${i + 2}`, { nodeId, outcome, ...extra });
			last = reply(r);
		}
		assert.equal(last.questions, 4);
		assert.deepEqual(last.held, ["functions", "slope"]);
		// One multiple-choice hit leaves Limits just short of held: it is asked again.
		assert.deepEqual(last.unverified, ["limits"]);
		assert.equal(last.recommendedNext[0].nodeId, "limits");
		assert.ok(last.notHeld.includes("derivative"));
		assert.equal(kstEventsOf(chatStore.getChat(chatId)!.messages).length, 2, "the record holds the persisted turn only");

		const done = await run(tools.probe_done!, "pd", { assessment: { strands: [{ strand: "Limits", assessment: "Solid." }] } });
		assert.equal(done.details.ok, true);
		const frontier = parseKstFrontier(done.details.kstFrontier);
		assert.ok(frontier, "probe_done attached the map");
		assert.equal(frontier.questions, 4);
		assert.ok(frontier.entropyReductionPct > 0);
		assert.equal(frontier.nodes.length, 6);
		assert.equal(frontier.nodes[0]!.id, "functions", "roots first");
		assert.ok(!(done.content[0] as { text: string }).text.includes("kst"), "the model sees the fixed ack only");
	});

	it("probe_done without kst_init keeps its {ok:true} details", async () => {
		const chatId = newChat("No KST");
		const tools = createProberTools(ctxOf(chatId));
		const done = await run(tools.probe_done!, "pd0", { assessment: { strands: [{ strand: "A", assessment: "B" }] } });
		assert.deepEqual(done.details, { ok: true });
	});

	it("seeds priors from the ledger by exact proposition name or graph entity key", async () => {
		const chatId = newChat("Seeded");
		const graphStore = {
			readNodes: () => [
				{ id: "n_lim", name: "Limits", statement: "", aliases: [], createdAt: "", provenance: [] },
				{ id: "n_fn", name: "Functions", statement: "", aliases: [], createdAt: "", provenance: [] },
			],
		} as unknown as GraphStore;
		const mastered = { stage: "mastered", peakStage: "mastered", freshness: { state: "fresh", retrievability: 0.95, stabilityDays: 30, elapsedDays: 1 }, openGaps: [], overconfidentMissAt: null, regressedAt: null, bridgedAlertAt: null, leechCount: 0 } as unknown as MasteryTagView;
		const gap = { ...mastered, stage: "proficient", openGaps: ["sign"] } as unknown as MasteryTagView;
		const tools = createProberTools(ctxOf(chatId, { graphStore, graphMastery: () => new Map([["n_lim", mastered], ["n_fn", gap], ["n_slope", mastered]]) }));
		const nodes = NODES.map((n) => (n.id === "slope" ? { ...n, entityKey: "graph:n_slope" } : n));
		const init = await run(tools.kst_init!, "k", { nodes, edges: EDGES });
		const priors = Object.fromEntries(init.details.init.nodes.map((n: { id: string; prior: number; priorSource: string }) => [n.id, [n.prior, n.priorSource]]));
		assert.deepEqual(priors.limits, [0.92, "ledger"]);
		assert.deepEqual(priors.functions, [0.25, "ledger"], "an open gap outranks the stage");
		assert.deepEqual(priors.slope, [0.92, "ledger"], "the entity key");
		assert.deepEqual(priors.chain, [0.5, "default"]);
		assert.equal(reply(init).priorsFromRecord, 3);
	});
});

// ─── the teacher, the card and the audit read the persisted map ─────────────

const summary: KstFrontierSummary = {
	questions: 5,
	entropyReductionPct: 64,
	inferenceMode: "exact",
	stopReason: "frontier-confident",
	nodes: [
		{ id: "functions", title: "Functions", status: "held", probability: 0.97, layer: 0, asked: 1 },
		{ id: "limits", title: "Limits", status: "held", probability: 0.9, layer: 1, asked: 1 },
		{ id: "slope", title: "Slope of a line", status: "unverified", probability: 0.55, layer: 1, asked: 0 },
		{ id: "derivative", title: "Derivative as a limit", status: "outer_fringe", probability: 0.12, layer: 2, asked: 1 },
		{ id: "rules", title: "Differentiation rules", status: "not_held", probability: 0.05, layer: 3, asked: 0 },
	],
	edges: EDGES.filter((e) => e.to !== "chain"),
};
const probeDone = (s: KstFrontierSummary | null): LhMessage[] => [
	call("pd", "probe_done", { assessment: { strands: [{ strand: "Limits", assessment: "Solid." }] } }),
	{ id: "r_pd", role: "toolResult", toolCallId: "pd", toolName: "probe_done", content: [{ type: "text", text: "ack" }], details: s ? { ok: true, kstFrontier: s } : { ok: true }, isError: false, timestamp: Date.now() } as unknown as LhMessage,
];

describe("KST frontier consumers", () => {
	it("the teacher's tutor state carries the whole map before the plan, only the unverified after", () => {
		const chatId = newChat("Teacher view");
		chatStore.saveMessages(chatId, probeDone(summary));
		const before = teacherTutorState({ chatId, chatStore })!;
		assert.match(before, /<kst_frontier>/);
		assert.match(before, /Held \(build on it, don't re-teach\): Functions; Limits\./);
		assert.match(before, /Outer fringe \(ready to learn — start the main path here\): Derivative as a limit\./);
		assert.match(before, /Unverified .*L2.*: Slope of a line \(p≈0\.55\)/);
		const after = kstFrontierNote(summary, true)!;
		assert.match(after, /Left unverified by the probe/);
		assert.ok(!after.includes("Functions"));
		assert.equal(kstFrontierNote({ ...summary, nodes: summary.nodes.filter((n) => n.status !== "unverified") }, true), undefined);
		assert.equal(kstFrontierNote(null, false), undefined);
		assert.equal(kstFrontierOfMessages(probeDone(null)), null, "no map, no note");
	});

	it("the probe-done card shows the badge and the expandable frontier map", () => {
		const part = { input: { assessment: { strands: [{ strand: "Limits", assessment: "Solid." }] } }, output: { ok: true, kstFrontier: summary }, state: "output-available" };
		const html = renderToStaticMarkup(React.createElement(ProbeDoneCard, { part }));
		assert.match(html, /data-testid="kst-badge"/);
		assert.match(html, /KST · 5 questions · −64% entropy/);
		assert.match(html, /data-testid="kst-frontier-map"/);
		assert.match(html, /data-testid="kst-band-held"/);
		assert.match(html, /data-testid="kst-band-outer_fringe"/);
		assert.match(html, /data-testid="kst-band-unverified"/);
		assert.match(html, /data-testid="kst-node-rules" data-status="not_held"/);
		const plain = renderToStaticMarkup(React.createElement(ProbeDoneCard, { part: { ...part, output: { ok: true } } }));
		assert.ok(!plain.includes("kst-"), "no map without KST");
		const garbled = renderToStaticMarkup(React.createElement(ProbeDoneCard, { part: { ...part, output: { ok: true, kstFrontier: { nodes: "x" } } } }));
		assert.ok(!garbled.includes("kst-frontier-map"), "a malformed map is ignored");
	});

	it("the audit reports the KST probe and checks the unverified nodes (L2)", () => {
		const teach = [
			call("q1", "quiz", { type: "check", nodeId: "derivative", intent: "step", rung: 2, question: "Which limit defines the derivative?", options: ["a", "b"], correctAnswer: "a" }),
		];
		const messages = [...probeDone(summary), ...teach];
		const report = auditChat({ id: "c", title: "Derivatives", messages });
		assert.equal(report.kst?.questions, 5);
		assert.equal(report.kst?.unverified, 1);
		assert.deepEqual(report.kst?.l2, [{ title: "Slope of a line" }]);
		assert.ok(report.flags.some((f) => f.rule === "L2" && f.message.includes("Slope of a line")));
		const markdown = renderAuditMarkdown(report, { id: "c", title: "Derivatives", messages });
		assert.match(markdown, /## Sondagem KST \(L2-KST\)/);
		assert.match(markdown, /redução de entropia: 64%/);

		const checked = [...probeDone(summary), call("q2", "quiz", { type: "check", nodeId: "slope", intent: "step", rung: 1, question: "What is the slope of a line through (0,0) and (1,2)?", options: ["2", "1"], correctAnswer: "2" })];
		const ok = auditChat({ id: "c", title: "Derivatives", messages: checked });
		assert.equal(ok.kst?.l2[0]?.checkedAt !== undefined, true);
		assert.ok(!ok.flags.some((f) => f.rule === "L2"));

		const none = auditChat({ id: "c", title: "t", messages: probeDone(null) });
		assert.equal(none.kst, undefined, "no KST, no section");
	});
});
