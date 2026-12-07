/**
 * Blank-canvas recall (fork, Wave 3 — Pillar 3.1,
 * docs/wave3-synthesis-and-transfer.md): the references, the sampler, the
 * challenge (no leak), the causal diff (joint premises split, inverted
 * direction, forgotten links, level 2 slots, level 3 free text), the
 * cold-recall checkpoints and the ledger's evidence.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Cluster, GraphChain, GraphNode } from "../src/core/contracts/graph.ts";
import {
	atlasPlanReference,
	buildRecallChallenge,
	coldRecallCheckpoint,
	graphClusterReference,
	recallTopology,
	sampleRecallSubgraph,
} from "../src/core/graph-recall/sampler.ts";
import { alignRecallNodes, computeRecallDiff, recallMasteryDrafts, recallTextSimilarity } from "../src/core/graph-recall/diff.ts";
import { parseRecallSubmission, recallSessionView, type RecallCanvasSubmission, type RecallReference, type RecallSessionRecord } from "../src/core/graph-recall/contract.ts";

const DAY = 86_400_000;

/** A ∧ B ⇒ C, C ⇒ D, D ⇒ E. */
const REF: RecallReference = {
	nodes: [
		{ id: "A", label: "Continuity on a closed interval", aliases: [], entityKey: "graph:A" },
		{ id: "B", label: "Differentiability on the open interval", aliases: [], entityKey: "graph:B" },
		{ id: "C", label: "Mean value theorem", aliases: ["MVT"], entityKey: "graph:C" },
		{ id: "D", label: "Zero derivative means constant function", aliases: [], entityKey: "graph:D" },
		{ id: "E", label: "Antiderivatives differ by a constant", aliases: [], entityKey: "graph:E" },
	],
	arguments: [
		{ id: "arg_joint", premiseIds: ["A", "B"], conclusionId: "C" },
		{ id: "arg_cd", premiseIds: ["C"], conclusionId: "D" },
		{ id: "arg_de", premiseIds: ["D"], conclusionId: "E" },
	],
};

function given(ids: readonly string[]) {
	return ids.map((id, index) => ({ id, canonicalId: id, label: REF.nodes.find((node) => node.id === id)!.label, x: index * 10, y: 0 }));
}

function canvas(args: Array<[string[], string]>, nodes: RecallCanvasSubmission["nodes"] = given(["A", "B", "C", "D", "E"])): RecallCanvasSubmission {
	return {
		nodes,
		arguments: args.map(([premises, conclusion], index) => ({ id: `s${index}`, premiseNodeIds: premises, conclusionNodeId: conclusion, relation: "implies" as const })),
		elapsedMs: 1000,
	};
}

function verdictOf(diff: ReturnType<typeof computeRecallDiff>, id: string) {
	return diff.verdicts.find((verdict) => verdict.refArgumentId === id)!;
}

describe("graph-recall diff", () => {
	it("an exact reconstruction is all green", () => {
		const diff = computeRecallDiff(REF, canvas([[["A", "B"], "C"], [["C"], "D"], [["D"], "E"]]));
		assert.deepEqual(diff.verdicts.map((verdict) => verdict.kind), ["exact_match", "exact_match", "exact_match"]);
		assert.equal(diff.metrics.score, 100);
		assert.equal(diff.metrics.precision, 1);
		assert.equal(diff.metrics.jointPremiseAccuracy, 1);
		assert.equal(diff.extras.length, 0);
		assert.equal(diff.suggestions.length, 0);
	});

	it("A ⇒ C and B ⇒ C drawn separately is an amber split, not a match", () => {
		const diff = computeRecallDiff(REF, canvas([[["A"], "C"], [["B"], "C"], [["C"], "D"], [["D"], "E"]]));
		const joint = verdictOf(diff, "arg_joint");
		assert.equal(joint.kind, "split_joint_premise");
		assert.deepEqual(joint.studentArgumentIds.sort(), ["s0", "s1"]);
		assert.equal(diff.metrics.jointPremiseAccuracy, 0);
		assert.equal(diff.metrics.score, Math.round((0.5 + 1 + 1) / 3 * 100));
	});

	it("a conjunction missing a co-premise is partial, naming it", () => {
		const diff = computeRecallDiff(REF, canvas([[["A"], "C"]]));
		const joint = verdictOf(diff, "arg_joint");
		assert.equal(joint.kind, "partial_premises");
		assert.deepEqual(joint.missingPremiseIds, ["B"]);
	});

	it("C ⇒ D drawn as D ⇒ C is an amber inversion", () => {
		const diff = computeRecallDiff(REF, canvas([[["A", "B"], "C"], [["D"], "C"], [["D"], "E"]]));
		assert.equal(verdictOf(diff, "arg_cd").kind, "inverted_direction");
	});

	it("a link never drawn is red, and an extra arrow is neutral", () => {
		const diff = computeRecallDiff(REF, canvas([[["A", "B"], "C"], [["C"], "D"], [["A"], "E"]]));
		assert.equal(verdictOf(diff, "arg_de").kind, "missing_link");
		assert.deepEqual(diff.extras, [{ studentArgumentId: "s2", unmatchedNode: false }]);
		assert.ok(diff.suggestions.some((suggestion) => suggestion.kind === "bank-question" && suggestion.entityKey === "graph:E"));
	});

	it("level 2: a slot aligns to the node it hides at the lower threshold", () => {
		const nodes = [...given(["A", "B", "D", "E"]), { id: "slot_1", label: "mean value", x: 0, y: 0 }];
		const alignment = alignRecallNodes(nodes, REF, { slotAnswers: { slot_1: "C" } });
		assert.deepEqual(alignment.find((entry) => entry.studentNodeId === "slot_1"), { studentNodeId: "slot_1", canonicalId: "C", confidence: recallTextSimilarity({ label: "mean value" }, REF.nodes[2]!), method: "text" });
		const diff = computeRecallDiff(REF, canvas([[["A", "B"], "slot_1"], [["slot_1"], "D"]], nodes), { slotAnswers: { slot_1: "C" } });
		assert.equal(verdictOf(diff, "arg_joint").kind, "exact_match");
		assert.equal(verdictOf(diff, "arg_cd").kind, "exact_match");
	});

	it("level 3: free text aligns deterministically, one-to-one, across languages only via the model", () => {
		const nodes = [
			{ id: "n1", label: "continuity closed interval", x: 0, y: 0 },
			{ id: "n2", label: "differentiable on open interval", x: 0, y: 0 },
			{ id: "n3", label: "Mean value theorem", x: 0, y: 0 },
			{ id: "n4", label: "Teorema do valor médio", x: 0, y: 0 },
		];
		const alignment = alignRecallNodes(nodes, REF);
		const byId = new Map(alignment.map((entry) => [entry.studentNodeId, entry.canonicalId]));
		assert.equal(byId.get("n1"), "A");
		assert.equal(byId.get("n2"), "B");
		assert.equal(byId.get("n3"), "C");
		assert.equal(byId.get("n4"), null, "another language is not matched by text");
		const semantic = alignRecallNodes(nodes.filter((node) => node.id !== "n3"), REF, { semantic: new Map([["n4", { canonicalId: "C", confidence: 0.92 }]]) });
		assert.equal(semantic.find((entry) => entry.studentNodeId === "n4")?.method, "semantic");
		const doubtful = alignRecallNodes(nodes.filter((node) => node.id !== "n3"), REF, { semantic: new Map([["n4", { canonicalId: "C", confidence: 0.4 }]]) });
		assert.equal(doubtful.find((entry) => entry.studentNodeId === "n4")?.canonicalId, null);
	});

	it("records one event per reference argument: cue for forgotten, structural for amber", () => {
		const diff = computeRecallDiff(REF, canvas([[["A"], "C"], [["B"], "C"], [["C"], "D"]]));
		const drafts = recallMasteryDrafts({ sessionId: "rcl_test123", level: 1, at: "2026-12-07T10:00:00.000Z", reference: REF, verdicts: diff.verdicts, title: "MVT" });
		assert.equal(drafts.length, 3);
		const byKey = new Map(drafts.map((draft) => [draft.dedupeKey, draft]));
		const split = byKey.get("graph_recall:rcl_test123:arg_joint")!;
		assert.equal(split.source, "graph_recall");
		assert.equal(split.outcome, "incorrect");
		assert.equal(split.missClass, "structural");
		assert.deepEqual(split.entityKeys, ["graph:C"]);
		assert.equal(split.rung, 4);
		const exact = byKey.get("graph_recall:rcl_test123:arg_cd")!;
		assert.equal(exact.outcome, "correct");
		assert.deepEqual(exact.entityKeys.sort(), ["graph:C", "graph:D"]);
		assert.equal(exact.missClass, undefined);
		const forgotten = byKey.get("graph_recall:rcl_test123:arg_de")!;
		assert.equal(forgotten.missClass, "cue");
		assert.equal(forgotten.gap, "missing-link:arg_de");
		assert.deepEqual(forgotten.ref, { recallSessionId: "rcl_test123" });
		const level3 = recallMasteryDrafts({ sessionId: "rcl_test123", level: 3, at: "2026-12-07T10:00:00.000Z", reference: REF, verdicts: diff.verdicts, title: "MVT" });
		assert.ok(level3.every((draft) => draft.rung === 6));
	});

	it("parses a submission: empty free nodes drop with their arrows, self-loops are refused", () => {
		const parsed = parseRecallSubmission({
			nodes: [
				{ id: "A", canonicalId: "A", label: "", x: 1, y: 2 },
				{ id: "n1", label: "   ", x: 0, y: 0 },
				{ id: "n2", label: "an idea", x: 0, y: 0 },
			],
			arguments: [
				{ id: "s1", premiseNodeIds: ["n1"], conclusionNodeId: "A", relation: "implies" },
				{ id: "s2", premiseNodeIds: ["n2"], conclusionNodeId: "A", relation: "nonsense" },
			],
			elapsedMs: 5,
		});
		assert.ok(parsed.ok);
		assert.deepEqual(parsed.value.nodes.map((node) => node.id), ["A", "n2"]);
		assert.deepEqual(parsed.value.arguments, [{ id: "s2", premiseNodeIds: ["n2"], conclusionNodeId: "A", relation: "implies" }]);
		const loop = parseRecallSubmission({ nodes: [{ id: "A", canonicalId: "A", label: "x" }], arguments: [{ id: "s", premiseNodeIds: ["A"], conclusionNodeId: "A" }] });
		assert.equal(loop.ok, false);
	});
});

// ─── references, sampling, challenges ───────────────────────────────────────

function gnode(id: string, name: string): GraphNode {
	return { id, name, statement: `${name}.`, aliases: [name], createdAt: "2026-11-01T00:00:00.000Z", provenance: [] };
}

function chain(id: string, premises: string[], conclusion: string): GraphChain {
	return { id, premises, conclusion, provenance: [], createdAt: "2026-11-01T00:00:00.000Z" };
}

describe("graph-recall references and challenges", () => {
	const propositions = ["p1", "p2", "p3", "p4", "p5", "p6", "x1"].map((id) => gnode(id, `Idea ${id}`));
	const chains = [chain("arg_1", ["p1", "p2"], "p3"), chain("arg_2", ["p3"], "p4"), chain("arg_3", ["p4"], "p5"), chain("arg_4", ["p5"], "p6"), chain("arg_out", ["p6"], "x1")];
	const clusters: Cluster[] = [{ id: "cl_1", label: "Calculus", members: ["p1", "p2", "p3", "p4", "p5", "p6"] }];

	it("a cluster's reference keeps only the chains wholly inside it", () => {
		const result = graphClusterReference({ clusterId: "cl_1", propositions, chains, clusters })!;
		assert.equal(result.title, "Calculus");
		assert.deepEqual(result.reference.arguments.map((arg) => arg.id), ["arg_1", "arg_2", "arg_3", "arg_4"]);
		assert.equal(result.reference.nodes[0]!.entityKey, "graph:p1");
		assert.deepEqual(result.reference.nodes[0]!.aliases, [], "the name itself is not an alias");
	});

	it("samples a connected piece that keeps the joint argument", () => {
		const reference = graphClusterReference({ clusterId: "cl_1", propositions, chains, clusters })!.reference;
		const sample = sampleRecallSubgraph(reference, { level: 1, maxNodes: 5 })!;
		assert.ok(sample.nodes.length <= 5);
		assert.ok(sample.arguments.some((arg) => arg.id === "arg_1"));
		for (const arg of sample.arguments) for (const id of [...arg.premiseIds, arg.conclusionId]) assert.ok(sample.nodes.some((node) => node.id === id));
	});

	it("level 1 never sends an edge; level 2 hides the bridges; level 3 only the title", () => {
		const reference = graphClusterReference({ clusterId: "cl_1", propositions, chains, clusters })!.reference;
		const base = { sessionId: "rcl_abcdef12", target: { kind: "graph_cluster" as const, sourceId: "cl_1" }, title: "Calculus", sample: reference, createdAt: "2026-12-07T00:00:00.000Z" };
		const one = buildRecallChallenge({ ...base, level: 1 });
		assert.ok(one.ok);
		assert.equal(one.challenge.nodes.length, 6);
		assert.ok(!JSON.stringify(one.challenge).includes("arg_"), "no argument id in the challenge");
		const two = buildRecallChallenge({ ...base, level: 2 });
		assert.ok(two.ok);
		const slots = two.challenge.nodes.filter((node) => node.role === "slot");
		assert.ok(slots.length >= 2 && slots.length <= 3);
		assert.ok(slots.every((slot) => slot.label === "" && slot.statement === undefined));
		const hidden = Object.values(two.slotAnswers!);
		const { intermediates } = recallTopology(reference);
		assert.ok(hidden.every((id) => intermediates.includes(id)));
		for (const id of hidden) assert.ok(!two.challenge.nodes.some((node) => node.id === id), "a hidden node is not shown");
		const three = buildRecallChallenge({ ...base, level: 3 });
		assert.ok(three.ok);
		assert.deepEqual(three.challenge.nodes, []);
		assert.equal(three.challenge.generatorCountHint, 6);
		const flat = buildRecallChallenge({ ...base, level: 2, sample: { nodes: reference.nodes.slice(0, 3), arguments: [{ id: "arg_1", premiseIds: ["p1", "p2"], conclusionId: "p3" }] } });
		assert.equal(flat.ok, false);
	});

	it("a plan's edges are arguments, grouped into one joint argument by a linked chain", () => {
		const tree = {
			version: 1,
			nodes: [
				{ id: "lim", title: "Limits" },
				{ id: "cont", title: "Continuity" },
				{ id: "deriv", title: "Derivative", summary: "Rate of change" },
			],
			edges: [
				{ from: "lim", to: "deriv" },
				{ from: "cont", to: "deriv" },
				{ from: "lim", to: "cont" },
			],
		};
		const plain = atlasPlanReference({ chatId: "chat_1", planTitle: "Plan", tree });
		assert.deepEqual(plain.reference.arguments.map((arg) => arg.id).sort(), ["edge:cont>deriv", "edge:lim>cont", "edge:lim>deriv"]);
		const linked = atlasPlanReference({
			chatId: "chat_1",
			planTitle: "Plan",
			tree,
			graphLinks: new Map([["lim", "p1"], ["cont", "p2"], ["deriv", "p3"]]),
			chains: [chain("arg_1", ["p1", "p2"], "p3")],
		});
		assert.deepEqual(linked.reference.arguments.map((arg) => arg.id).sort(), ["edge:lim>cont", "joint:arg_1"]);
		assert.deepEqual(linked.reference.arguments.find((arg) => arg.id === "joint:arg_1")!.premiseIds, ["lim", "cont"]);
		assert.equal(linked.reference.nodes[2]!.entityKey, "plan:chat_1:deriv");
	});

	it("cold recall checkpoints: D+7, then D+21, each satisfied by a later level 3", () => {
		const anchor = "2026-11-01T00:00:00.000Z";
		const t = Date.parse(anchor);
		assert.equal(coldRecallCheckpoint(anchor, [], t + 6 * DAY), null);
		assert.equal(coldRecallCheckpoint(anchor, [], t + 8 * DAY), "D+7");
		assert.equal(coldRecallCheckpoint(anchor, [new Date(t + 8 * DAY).toISOString()], t + 9 * DAY), null);
		assert.equal(coldRecallCheckpoint(anchor, [new Date(t + 8 * DAY).toISOString()], t + 22 * DAY), "D+21");
		assert.equal(coldRecallCheckpoint(null, [], t), null);
	});

	it("the session view hides the reference and the slot answers until submitted", () => {
		const record = { id: "rcl_abcdef12", target: { kind: "graph_cluster", sourceId: "cl_1" }, level: 2, title: "T", challenge: {}, reference: REF, slotAnswers: { slot_1: "C" }, createdAt: "x" } as unknown as RecallSessionRecord;
		const open = recallSessionView(record);
		assert.equal("reference" in open, false);
		assert.equal("slotAnswers" in open, false);
		const done = recallSessionView({ ...record, submittedAt: "y" });
		assert.deepEqual(done.slotAnswers, { slot_1: "C" });
		assert.equal(done.reference, REF);
	});
});
