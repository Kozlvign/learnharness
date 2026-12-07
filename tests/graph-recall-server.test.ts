/**
 * Blank-canvas recall, server side (fork, Wave 3 — Pillar 3.1,
 * docs/wave3-synthesis-and-transfer.md): prepare never leaks the reference
 * or a slot's content, submit records `graph_recall` evidence with
 * `missClass` cue / structural, a semantic regrade replaces it under the
 * same dedupe keys and meters its usage, and the HTTP guard.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { ChatRecord } from "../src/core/contracts/chat.ts";
import type { Cluster, GraphChain, GraphNode } from "../src/core/contracts/graph.ts";
import type { MasteryEvent, MasteryEventDraft } from "../src/core/mastery/contract.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-recall-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const service = await import("../src/server/graph-recall/service.ts");
const http = await import("../src/server/graph-recall/http.ts");
const store = await import("../src/server/graph-recall/store.ts");
const { readWave3Usage } = await import("../src/server/wave3/usage.ts");
const { GRAPH_RECALL_HEADER } = await import("../src/core/graph-recall/contract.ts");

const DATA = process.env.LH_DATA_DIR!;

function gnode(id: string, name: string): GraphNode {
	return { id, name, statement: `${name} holds.`, aliases: [], createdAt: "2026-11-01T00:00:00.000Z", provenance: [] };
}

function chain(id: string, premises: string[], conclusion: string): GraphChain {
	return { id, premises, conclusion, provenance: [], createdAt: "2026-11-01T00:00:00.000Z" };
}

const PROPOSITIONS = [
	gnode("p1", "Closed interval continuity"),
	gnode("p2", "Open interval differentiability"),
	gnode("p3", "Mean value theorem"),
	gnode("p4", "Zero derivative constancy"),
	gnode("p5", "Antiderivative uniqueness"),
	gnode("p6", "Fundamental theorem calculus"),
];
const CHAINS = [chain("arg_1", ["p1", "p2"], "p3"), chain("arg_2", ["p3"], "p4"), chain("arg_3", ["p4"], "p5"), chain("arg_4", ["p5"], "p6")];
const CLUSTERS: Cluster[] = [{ id: "cl_calc", label: "Calculus core", members: ["p1", "p2", "p3", "p4", "p5", "p6"] }];

const PLAN_CHAT = {
	id: "chat_plan1",
	title: "Calculus course",
	kind: "teach",
	tree: {
		version: 1,
		nodes: [
			{ id: "lim", title: "Limits" },
			{ id: "cont", title: "Continuity" },
			{ id: "deriv", title: "Derivative" },
		],
		edges: [
			{ from: "lim", to: "cont" },
			{ from: "cont", to: "deriv" },
		],
	},
} as unknown as ChatRecord;

let recorded: MasteryEventDraft[][] = [];
let enabled = true;

function deps(overrides: Partial<import("../src/server/graph-recall/service.ts").GraphRecallDeps> = {}) {
	let seq = 0;
	return {
		graph: () => ({ propositions: PROPOSITIONS, chains: CHAINS, clusters: CLUSTERS }),
		listChats: () => [{ id: PLAN_CHAT.id, title: PLAN_CHAT.title, kind: "teach" }],
		getChat: (id: string) => (id === PLAN_CHAT.id ? PLAN_CHAT : null),
		mastery: () => ({ states: new Map<string, { lastEventAt: string | null }>() }),
		masteryEnabled: () => enabled,
		recordEvents: (drafts: readonly MasteryEventDraft[]) => {
			recorded.push([...drafts]);
			return drafts.map((draft) => ({ ...draft, id: `ev_${++seq}`, recordedAt: draft.at }) as MasteryEvent);
		},
		engine: async () => ({}) as never,
		align: async () => [],
		now: () => Date.parse("2026-12-07T12:00:00.000Z"),
		random: (() => {
			let x = 7;
			return () => ((x = (x * 9301 + 49297) % 233280) / 233280);
		})(),
		dataDir: DATA,
		...overrides,
	} satisfies import("../src/server/graph-recall/service.ts").GraphRecallDeps;
}

beforeEach(() => {
	store.clearGraphRecallCacheForTests();
	fs.rmSync(DATA, { recursive: true, force: true });
	recorded = [];
	enabled = true;
});

const CLUSTER_TARGET = { kind: "graph_cluster", sourceId: "cl_calc" } as const;

describe("graph-recall service", () => {
	it("lists the cluster and the plan as targets", () => {
		const view = service.listRecallTargets(deps());
		assert.deepEqual(view.clusters.map((option) => option.targetKey), ["graph:cl_calc"]);
		assert.equal(view.clusters[0]!.jointCount, 1);
		assert.deepEqual(view.plans.map((option) => option.targetKey), ["plan:chat_plan1:main"]);
		assert.equal(view.plans[0]!.subtitle, "Calculus course");
		assert.deepEqual(view.recent, []);
	});

	it("prepare never sends the reference, an edge or a slot's content", () => {
		const { session } = service.prepareRecall({ target: CLUSTER_TARGET, level: 2 }, deps());
		const wire = JSON.stringify(session);
		assert.equal(session.reference, undefined);
		assert.equal(session.slotAnswers, undefined);
		assert.ok(!wire.includes("arg_"), "no argument id leaks");
		const stored = store.readRecallSession(session.id, DATA)!;
		for (const hidden of Object.values(stored.slotAnswers ?? {})) {
			const name = PROPOSITIONS.find((node) => node.id === hidden)!.name;
			assert.ok(!wire.includes(name), `the hidden "${name}" does not leak`);
		}
		assert.ok(stored.reference.arguments.length > 0, "the reference stays on the server");
	});

	it("submit diffs, records graph_recall evidence and reveals the reference", () => {
		const { session } = service.prepareRecall({ target: CLUSTER_TARGET, level: 1 }, deps());
		const stored = store.readRecallSession(session.id, DATA)!;
		const nodes = session.challenge.nodes.map((node, index) => ({ id: node.id, canonicalId: node.id, label: node.label, x: index * 50, y: 0 }));
		// The joint argument split in two, the rest forgotten.
		const joint = stored.reference.arguments.find((arg) => arg.premiseIds.length === 2)!;
		const submission = {
			nodes,
			arguments: joint.premiseIds.map((premise, index) => ({ id: `s${index}`, premiseNodeIds: [premise], conclusionNodeId: joint.conclusionId, relation: "implies" })),
			elapsedMs: 42_000,
		};
		const res = service.submitRecall(session.id, { submission }, deps());
		assert.ok(res.session.reference, "revealed after the submit");
		assert.equal(res.session.diff!.verdicts.find((verdict) => verdict.refArgumentId === joint.id)!.kind, "split_joint_premise");
		assert.equal(recorded.length, 1);
		const drafts = recorded[0]!;
		assert.equal(drafts.length, stored.reference.arguments.length);
		assert.ok(drafts.every((draft) => draft.source === "graph_recall" && draft.dedupeKey.startsWith(`graph_recall:${session.id}:`)));
		assert.equal(drafts.find((draft) => draft.dedupeKey.endsWith(joint.id))!.missClass, "structural");
		assert.ok(drafts.filter((draft) => !draft.dedupeKey.endsWith(joint.id)).every((draft) => draft.missClass === "cue"));
		assert.deepEqual(res.session.masteryEventIds, drafts.map((_, index) => `ev_${index + 1}`));
		assert.throws(() => service.submitRecall(session.id, { submission }, deps()), /already submitted/);
	});

	it("with mastery recording off, nothing is recorded", () => {
		enabled = false;
		const { session } = service.prepareRecall({ target: CLUSTER_TARGET, level: 1 }, deps());
		const nodes = session.challenge.nodes.map((node) => ({ id: node.id, canonicalId: node.id, label: node.label, x: 0, y: 0 }));
		const res = service.submitRecall(session.id, { submission: { nodes, arguments: [{ id: "s", premiseNodeIds: [nodes[0]!.id], conclusionNodeId: nodes[1]!.id }], elapsedMs: 1 } }, deps());
		assert.equal(recorded.length, 0);
		assert.equal(res.session.masteryEventIds, undefined);
	});

	it("a free node cannot claim a hidden node's canonical id", () => {
		const { session } = service.prepareRecall({ target: CLUSTER_TARGET, level: 2 }, deps());
		const stored = store.readRecallSession(session.id, DATA)!;
		const hidden = Object.values(stored.slotAnswers!)[0]!;
		const nodes = [
			...session.challenge.nodes.filter((node) => node.role !== "slot").map((node) => ({ id: node.id, canonicalId: node.id, label: node.label, x: 0, y: 0 })),
			...session.challenge.nodes.filter((node) => node.role === "slot").map((node) => ({ id: node.id, label: "zzz", x: 0, y: 0 })),
			{ id: "n_cheat", canonicalId: hidden, label: "qqq", x: 0, y: 0 },
		];
		const res = service.submitRecall(session.id, { submission: { nodes, arguments: [{ id: "s", premiseNodeIds: ["n_cheat"], conclusionNodeId: nodes[0]!.id }], elapsedMs: 1 } }, deps());
		assert.equal(res.session.submission!.nodes.find((node) => node.id === "n_cheat")!.canonicalId, undefined);
		assert.equal(res.session.diff!.alignment.find((entry) => entry.studentNodeId === "n_cheat")!.canonicalId, null);
	});

	it("the semantic regrade re-records under the same dedupe keys and meters its usage", async () => {
		const { session } = service.prepareRecall({ target: CLUSTER_TARGET, level: 3 }, deps());
		const stored = store.readRecallSession(session.id, DATA)!;
		const target = stored.reference.arguments.find((arg) => arg.premiseIds.length === 1)!;
		// Free nodes in another language: the text alignment misses them.
		const nodes = [
			{ id: "n_a", label: "ideia alfa", x: 0, y: 0 },
			{ id: "n_b", label: "ideia beta", x: 0, y: 100 },
		];
		service.submitRecall(session.id, { submission: { nodes, arguments: [{ id: "s", premiseNodeIds: ["n_a"], conclusionNodeId: "n_b" }], elapsedMs: 1 } }, deps());
		const first = recorded[0]!;
		assert.ok(first.every((draft) => draft.outcome !== "correct"));
		const preflight = service.recallSemanticPreflight(session.id, deps());
		assert.equal(preflight.freeNodes, 2);
		assert.ok(preflight.inputTokensEst > 0);
		const graded = await service.recallSemanticGrade(
			session.id,
			deps({
				align: async (opts) => {
					opts.onStep?.({ input: 900, output: 80, cacheRead: 0, cacheWrite: 0, totalTokens: 980, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } as never, "test:model");
					return [
						{ studentNodeId: "n_a", canonicalId: target.premiseIds[0]!, confidence: 0.95, feedback: "Same idea." },
						{ studentNodeId: "n_b", canonicalId: target.conclusionId, confidence: 0.9, feedback: "" },
					];
				},
			}),
		);
		assert.equal(graded.session.semanticEvalUsed, true);
		assert.deepEqual(graded.session.semanticFeedback, [{ studentNodeId: "n_a", feedback: "Same idea." }]);
		assert.equal(graded.session.diff!.verdicts.find((verdict) => verdict.refArgumentId === target.id)!.kind, "exact_match");
		const second = recorded[1]!;
		assert.deepEqual(second.map((draft) => draft.dedupeKey).sort(), first.map((draft) => draft.dedupeKey).sort(), "the regrade replaces, never adds");
		assert.equal(second.find((draft) => draft.dedupeKey.endsWith(target.id))!.outcome, "correct");
		const usage = readWave3Usage(DATA);
		assert.equal(usage.length, 1);
		assert.equal(usage[0]!.feature, "graph-recall-semantic");
		assert.equal(usage[0]!.usage.inputTokens, 900);
	});

	it("refuses a level 2 challenge on a piece with no bridge to hide", () => {
		const flat = deps({
			graph: () => ({ propositions: PROPOSITIONS.slice(0, 3), chains: [CHAINS[0]!], clusters: [{ id: "cl_flat", label: "Flat", members: ["p1", "p2", "p3"] }] }),
		});
		assert.throws(() => service.prepareRecall({ target: { kind: "graph_cluster", sourceId: "cl_flat" }, level: 2 }, flat), /no intermediate step/);
	});
});

describe("graph-recall HTTP", () => {
	const ORIGIN = "http://localhost:3000";
	const post = (url: string, body: unknown, headers: Record<string, string> = { origin: ORIGIN, [GRAPH_RECALL_HEADER]: "1" }) =>
		new Request(`${ORIGIN}${url}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

	it("writes need the same origin and the recall header", async () => {
		assert.equal((await http.graphRecallPrepareResponse(post("/api/graph-recall/prepare", { target: CLUSTER_TARGET, level: 1 }, { origin: ORIGIN }), deps())).status, 403);
		assert.equal((await http.graphRecallPrepareResponse(post("/api/graph-recall/prepare", { target: CLUSTER_TARGET, level: 1 }, { origin: "http://evil.test", [GRAPH_RECALL_HEADER]: "1" }), deps())).status, 403);
		const ok = await http.graphRecallPrepareResponse(post("/api/graph-recall/prepare", { target: CLUSTER_TARGET, level: 1 }), deps());
		assert.equal(ok.status, 201);
		const body = (await ok.json()) as { session: { id: string; reference?: unknown } };
		assert.equal(body.session.reference, undefined);
		const read = await http.graphRecallSessionResponse(new Request(`${ORIGIN}/api/graph-recall/sessions/${body.session.id}`), body.session.id, deps());
		assert.equal(read.status, 200);
		assert.equal((await http.graphRecallSessionResponse(new Request(`${ORIGIN}/api/graph-recall/sessions/x`), "nope", deps())).status, 404);
	});

	it("maps refusals to their status", async () => {
		assert.equal((await http.graphRecallPrepareResponse(post("/api/graph-recall/prepare", { target: CLUSTER_TARGET, level: 9 }), deps())).status, 400);
		assert.equal((await http.graphRecallPrepareResponse(post("/api/graph-recall/prepare", { target: { kind: "graph_cluster", sourceId: "gone" }, level: 1 }), deps())).status, 404);
		assert.equal((await http.graphRecallSubmitResponse(post("/api/graph-recall/submit", { sessionId: "rcl_missing00", submission: { nodes: [], arguments: [] } }), deps())).status, 404);
		assert.equal((await http.graphRecallTargetsResponse(new Request(`${ORIGIN}/api/graph-recall/targets`), deps())).status, 200);
	});
});
