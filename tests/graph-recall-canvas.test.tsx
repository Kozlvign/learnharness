/**
 * Blank-canvas recall, the browser side (fork, Wave 3 — Pillar 3.1): the
 * canvas model (arrows and `∧` groups become the submission the server
 * grades), the review overlay's three colors and ghosts, and the diff
 * panel's render.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { computeRecallDiff } from "../src/core/graph-recall/diff.ts";
import type { RecallReference, RecallSessionView } from "../src/core/graph-recall/contract.ts";
import {
	canConnectRecall,
	flowToSubmission,
	groupAsJointPremises,
	initialRecallFlow,
	recallEdgeFor,
	recallSubmitBlocker,
	reviewRecallFlow,
	setConceptLabel,
	setRecallRelation,
	type RecallFlow,
} from "../components/graph-recall/canvas-model.ts";
import { RecallDiffPanel } from "../components/graph-recall/recall-diff-panel.tsx";

const REF: RecallReference = {
	nodes: [
		{ id: "A", label: "Alpha", aliases: [], entityKey: "graph:A" },
		{ id: "B", label: "Beta", aliases: [], entityKey: "graph:B" },
		{ id: "C", label: "Gamma", aliases: [], entityKey: "graph:C" },
		{ id: "D", label: "Delta", aliases: [], entityKey: "graph:D" },
	],
	arguments: [
		{ id: "arg_joint", premiseIds: ["A", "B"], conclusionId: "C" },
		{ id: "arg_cd", premiseIds: ["C"], conclusionId: "D" },
	],
};

function level1(): RecallFlow {
	return initialRecallFlow({ nodes: REF.nodes.map((node) => ({ id: node.id, role: "given" as const, label: node.label })) });
}

function connect(flow: RecallFlow, source: string, target: string): RecallFlow {
	assert.ok(canConnectRecall(flow, source, target), `${source} → ${target} is allowed`);
	return { nodes: flow.nodes, edges: [...flow.edges, recallEdgeFor(flow, source, target)] };
}

describe("graph-recall canvas model", () => {
	it("lays the given ideas out, undeletable, and an empty level 3 canvas", () => {
		const flow = level1();
		assert.equal(flow.nodes.length, 4);
		assert.ok(flow.nodes.every((node) => node.deletable === false && node.type === "concept"));
		assert.equal(new Set(flow.nodes.map((node) => `${node.position.x},${node.position.y}`)).size, 4, "no two nodes overlap");
		assert.deepEqual(initialRecallFlow({ nodes: [] }), { nodes: [], edges: [] });
	});

	it("an ∧ group is one joint argument; a direct arrow is a single premise", () => {
		let flow = groupAsJointPremises(level1(), ["A", "B"]);
		const junction = flow.nodes.find((node) => node.type === "joint")!;
		assert.deepEqual(flow.edges.filter((edge) => edge.target === junction.id).map((edge) => edge.source).sort(), ["A", "B"]);
		flow = connect(flow, junction.id, "C");
		flow = connect(flow, "C", "D");
		assert.equal(canConnectRecall(flow, "C", "D"), false, "no duplicate arrow");
		assert.equal(canConnectRecall(flow, "C", "C"), false, "no self-loop");
		flow = setRecallRelation(flow, { junctionId: junction.id }, "requires");
		const submission = flowToSubmission(flow, 1234);
		assert.equal(submission.elapsedMs, 1234);
		assert.deepEqual(submission.nodes.map((node) => node.canonicalId).sort(), ["A", "B", "C", "D"]);
		const joint = submission.arguments.find((arg) => arg.premiseNodeIds.length === 2)!;
		assert.deepEqual(joint.premiseNodeIds.sort(), ["A", "B"]);
		assert.equal(joint.conclusionNodeId, "C");
		assert.equal(joint.relation, "requires");
		assert.ok(submission.arguments.some((arg) => arg.premiseNodeIds[0] === "C" && arg.conclusionNodeId === "D" && arg.relation === "implies"));
		const diff = computeRecallDiff(REF, submission);
		assert.equal(diff.metrics.score, 100);
	});

	it("two junctions cannot be wired together, and a slot must be filled first", () => {
		const flow = groupAsJointPremises(groupAsJointPremises(level1(), ["A", "B"]), ["C", "D"]);
		const [j1, j2] = flow.nodes.filter((node) => node.type === "joint");
		assert.equal(canConnectRecall(flow, j1!.id, j2!.id), false);
		const level2 = initialRecallFlow({ nodes: [{ id: "A", role: "anchor", label: "Alpha" }, { id: "slot_1", role: "slot", label: "" }] });
		const wired = connect(level2, "A", "slot_1");
		assert.match(recallSubmitBlocker(wired)!, /blank slot/);
		const filled = setConceptLabel(wired, "slot_1", "my guess");
		assert.equal(recallSubmitBlocker(filled), null);
		const slot = flowToSubmission(filled, 0).nodes.find((node) => node.id === "slot_1")!;
		assert.equal(slot.canonicalId, undefined, "a slot claims no canonical id");
		assert.match(recallSubmitBlocker(level2)!, /at least one arrow/);
	});

	it("the review overlay: green exact, amber split, red dashed forgotten with ghosts", () => {
		const nodes = ["A", "B", "C"].map((id, index) => ({ id, canonicalId: id, label: REF.nodes.find((node) => node.id === id)!.label, x: index * 100, y: 0 }));
		const submission = {
			nodes,
			arguments: [
				{ id: "s1", premiseNodeIds: ["A"], conclusionNodeId: "C", relation: "implies" as const },
				{ id: "s2", premiseNodeIds: ["B"], conclusionNodeId: "C", relation: "implies" as const },
			],
			elapsedMs: 1,
		};
		const session = {
			id: "rcl_abcdef12",
			level: 1,
			title: "T",
			target: { kind: "graph_cluster", sourceId: "x" },
			challenge: { nodes: REF.nodes.map((node) => ({ id: node.id, role: "given", label: node.label })) },
			reference: REF,
			submission,
			diff: computeRecallDiff(REF, submission),
			createdAt: "x",
			submittedAt: "y",
		} as unknown as RecallSessionView;
		const flow = reviewRecallFlow(session);
		const tone = (id: string) => flow.edges.find((edge) => edge.id === id)?.data?.tone;
		assert.equal(tone("a:s1"), "amber");
		assert.equal(tone("a:s2"), "amber");
		assert.equal(flow.edges.find((edge) => edge.id === "a:s1")!.data!.badge, "Joint premise split");
		const ghost = flow.nodes.find((node) => node.id === "g:D")!;
		assert.equal(ghost.data.kind === "concept" && ghost.data.role, "ghost");
		assert.equal(tone("m:arg_cd"), "red");
		assert.ok(flow.nodes.every((node) => node.deletable === false));
	});

	it("the diff panel renders the score and the verdicts in their colors", () => {
		const submission = {
			nodes: REF.nodes.map((node, index) => ({ id: node.id, canonicalId: node.id, label: node.label, x: index, y: 0 })),
			arguments: [{ id: "s1", premiseNodeIds: ["A", "B"], conclusionNodeId: "C", relation: "implies" as const }],
			elapsedMs: 65_000,
		};
		const session = {
			id: "rcl_abcdef12",
			level: 1,
			title: "T",
			target: { kind: "graph_cluster", sourceId: "x" },
			challenge: { nodes: [] },
			reference: REF,
			submission,
			diff: computeRecallDiff(REF, submission),
			masteryEventIds: ["ev_1"],
			elapsedMs: 65_000,
			createdAt: "x",
			submittedAt: "y",
		} as unknown as RecallSessionView;
		const html = renderToStaticMarkup(<RecallDiffPanel session={session} onSession={() => {}} onRetry={() => {}} onPickAnother={() => {}} />);
		assert.match(html, /data-testid="recall-score">50/);
		assert.match(html, /data-testid="recall-verdicts-green"/);
		assert.match(html, /data-testid="recall-verdicts-red"/);
		assert.match(html, /Forgotten: Gamma ⇒ Delta\./);
		assert.match(html, /1 min 5s/);
		assert.match(html, /Recorded in your mastery ledger/);
		assert.doesNotMatch(html, /semantic grade/, "level 1 has no free words to grade");
	});
});
