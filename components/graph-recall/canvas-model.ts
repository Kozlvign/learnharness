/**
 * The blank-canvas recall model (fork, Wave 3 — Pillar 3.1), free of React
 * and of xyflow's runtime so it tests in node:
 *
 *  - the editing flow: concept nodes (given, anchor, slot, free) and `∧`
 *    junction nodes; an arrow between two concepts is a direct argument,
 *    premises → `∧` → conclusion is a joint one (`A ∧ B ⇒ C`);
 *  - the submission the server grades;
 *  - the review flow: the learner's layout with the three-color overlay
 *    (green exact, amber inverted / split / partial, red dashed forgotten)
 *    and ghost nodes for the reference ideas the learner never placed.
 */
import type { Edge, Node, XYPosition } from "@xyflow/react";
import {
	RECALL_RELATIONS,
	recallVerdictColor,
	type RecallArgumentVerdict,
	type RecallCanvasSubmission,
	type RecallChallenge,
	type RecallRelationLabel,
	type RecallSessionView,
	type RecallStudentArgument,
	type RecallStudentNode,
} from "@/src/core";

export type RecallTone = "default" | "green" | "amber" | "red" | "neutral";

export type RecallConceptRole = "given" | "anchor" | "slot" | "free" | "ghost";

export type RecallConceptData = {
	kind: "concept";
	role: RecallConceptRole;
	label: string;
	statement?: string;
	/** Review: the reference idea this node was matched to (or hid, for a slot). */
	revealed?: string;
	/** Review: how the node was matched. */
	match?: "given" | "text" | "semantic" | "none";
	/** Review: the model's line on a free node. */
	feedback?: string;
	readOnly?: boolean;
};

export type RecallJunctionData = {
	kind: "joint";
	relation: RecallRelationLabel;
	tone?: RecallTone;
	readOnly?: boolean;
};

export type RecallConceptNode = Node<RecallConceptData, "concept">;
export type RecallJunctionNode = Node<RecallJunctionData, "joint">;
export type RecallFlowNode = RecallConceptNode | RecallJunctionNode;

export type RecallEdgeData = {
	/** `direct` concept → concept; `premise` concept → ∧; `conclusion` ∧ → concept. */
	role: "direct" | "premise" | "conclusion";
	/** Direct arrows carry their own relation; the others read the junction's. */
	relation?: RecallRelationLabel;
	tone?: RecallTone;
	/** Review: a short reason on an amber or red arrow. */
	badge?: string;
};

export type RecallFlowEdge = Edge<RecallEdgeData>;

export interface RecallFlow {
	nodes: RecallFlowNode[];
	edges: RecallFlowEdge[];
}

export const RECALL_RELATION_LABEL: Readonly<Record<RecallRelationLabel, string>> = {
	implies: "implies",
	requires: "requires",
	generalizes: "generalizes",
	breaks_if_violated: "breaks if violated",
};

export function isRecallRelation(value: unknown): value is RecallRelationLabel {
	return (RECALL_RELATIONS as readonly string[]).includes(value as string);
}

const NODE_WIDTH = 200;

// ─── layout ─────────────────────────────────────────────────────────────────

function ring(count: number, radius: number, center: XYPosition, offset = -Math.PI / 2): XYPosition[] {
	return Array.from({ length: count }, (_, index) => {
		const angle = offset + (2 * Math.PI * index) / Math.max(1, count);
		return { x: Math.round(center.x + radius * Math.cos(angle) - NODE_WIDTH / 2), y: Math.round(center.y + radius * Math.sin(angle) - 28) };
	});
}

/** The challenge's nodes, laid out: the given ideas on a ring, the blank
 *  slots inside it. A level-3 canvas starts empty. */
export function initialRecallFlow(challenge: Pick<RecallChallenge, "nodes">): RecallFlow {
	const shown = challenge.nodes.filter((node) => node.role !== "slot");
	const slots = challenge.nodes.filter((node) => node.role === "slot");
	const radius = Math.max(220, shown.length * 52);
	const center = { x: 0, y: 0 };
	const outer = ring(shown.length, radius, center);
	const inner = ring(slots.length, slots.length > 1 ? Math.min(140, radius * 0.45) : 0, center, Math.PI / 6);
	const nodes: RecallFlowNode[] = [
		...shown.map(
			(node, index): RecallConceptNode => ({
				id: node.id,
				type: "concept",
				position: outer[index]!,
				deletable: false,
				data: { kind: "concept", role: node.role === "anchor" ? "anchor" : "given", label: node.label, ...(node.statement ? { statement: node.statement } : {}) },
			}),
		),
		...slots.map(
			(node, index): RecallConceptNode => ({
				id: node.id,
				type: "concept",
				position: inner[index]!,
				deletable: false,
				data: { kind: "concept", role: "slot", label: "" },
			}),
		),
	];
	return { nodes, edges: [] };
}

// ─── editing ────────────────────────────────────────────────────────────────

let counter = 0;
function freshId(prefix: string, taken: ReadonlySet<string>): string {
	let id: string;
	do {
		counter += 1;
		id = `${prefix}${counter.toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
	} while (taken.has(id));
	return id;
}

export function newFreeNode(flow: RecallFlow, position: XYPosition): RecallConceptNode {
	const taken = new Set(flow.nodes.map((node) => node.id));
	return { id: freshId("n_", taken), type: "concept", position, data: { kind: "concept", role: "free", label: "" } };
}

export function newJunctionNode(flow: RecallFlow, position: XYPosition): RecallJunctionNode {
	const taken = new Set(flow.nodes.map((node) => node.id));
	return { id: freshId("j_", taken), type: "joint", position, data: { kind: "joint", relation: "implies" } };
}

export function newEdgeId(flow: RecallFlow): string {
	return freshId("e_", new Set(flow.edges.map((edge) => edge.id)));
}

function isJunction(node: RecallFlowNode | undefined): node is RecallJunctionNode {
	return node?.data.kind === "joint";
}

function isConceptNode(node: RecallFlowNode | undefined): node is RecallConceptNode {
	return node?.data.kind === "concept";
}

/** Whether an arrow from `source` to `target` may be drawn. */
export function canConnectRecall(flow: RecallFlow, source: string | null | undefined, target: string | null | undefined): boolean {
	if (!source || !target || source === target) return false;
	const byId = new Map(flow.nodes.map((node) => [node.id, node]));
	const from = byId.get(source);
	const to = byId.get(target);
	if (!from || !to) return false;
	if (isJunction(from) && isJunction(to)) return false;
	return !flow.edges.some((edge) => edge.source === source && edge.target === target);
}

/** The edge an accepted connection becomes. */
export function recallEdgeFor(flow: RecallFlow, source: string, target: string): RecallFlowEdge {
	const byId = new Map(flow.nodes.map((node) => [node.id, node]));
	const role: RecallEdgeData["role"] = isJunction(byId.get(target)) ? "premise" : isJunction(byId.get(source)) ? "conclusion" : "direct";
	return { id: newEdgeId(flow), source, target, data: { role, ...(role === "direct" ? { relation: "implies" as const } : {}) } };
}

/** Group concepts as joint premises: a new `∧` they all point into. */
export function groupAsJointPremises(flow: RecallFlow, premiseIds: readonly string[]): RecallFlow {
	const premises = flow.nodes.filter((node) => premiseIds.includes(node.id) && node.data.kind === "concept");
	if (premises.length < 2) return flow;
	const x = premises.reduce((sum, node) => sum + node.position.x, 0) / premises.length + NODE_WIDTH / 2 - 20;
	const y = Math.max(...premises.map((node) => node.position.y)) + 110;
	const junction = newJunctionNode(flow, { x: Math.round(x), y: Math.round(y) });
	let next: RecallFlow = { nodes: [...flow.nodes, junction], edges: flow.edges };
	for (const premise of premises) {
		const edge: RecallFlowEdge = { id: newEdgeId(next), source: premise.id, target: junction.id, data: { role: "premise" } };
		next = { nodes: next.nodes, edges: [...next.edges, edge] };
	}
	return next;
}

/** The relation of an edge (a junction's edges read the junction's). */
export function relationOfEdge(flow: RecallFlow, edge: RecallFlowEdge): RecallRelationLabel | null {
	if (edge.data?.role === "direct") return edge.data.relation ?? "implies";
	const junctionId = edge.data?.role === "premise" ? edge.target : edge.source;
	const junction = flow.nodes.find((node) => node.id === junctionId);
	return isJunction(junction) ? junction.data.relation : null;
}

/** Set the relation of a direct arrow or of the `∧` an edge belongs to. */
export function setRecallRelation(flow: RecallFlow, target: { edgeId?: string; junctionId?: string }, relation: RecallRelationLabel): RecallFlow {
	let junctionId = target.junctionId;
	if (target.edgeId) {
		const edge = flow.edges.find((candidate) => candidate.id === target.edgeId);
		if (!edge) return flow;
		if (edge.data?.role === "direct") {
			return { nodes: flow.nodes, edges: flow.edges.map((candidate) => (candidate.id === edge.id ? { ...candidate, data: { ...candidate.data!, relation } } : candidate)) };
		}
		junctionId = edge.data?.role === "premise" ? edge.target : edge.source;
	}
	if (!junctionId) return flow;
	return {
		nodes: flow.nodes.map((node) => (node.id === junctionId && isJunction(node) ? { ...node, data: { ...node.data, relation } } : node)),
		edges: flow.edges,
	};
}

export function setConceptLabel(flow: RecallFlow, nodeId: string, label: string): RecallFlow {
	return {
		nodes: flow.nodes.map((node): RecallFlowNode => (node.id === nodeId && isConceptNode(node) ? { ...node, data: { ...node.data, label } } : node)),
		edges: flow.edges,
	};
}

// ─── the submission ─────────────────────────────────────────────────────────

/** The canvas as the server grades it: direct arrows and `∧` groups become
 *  arguments; an `∧` with several conclusions is one argument per conclusion. */
export function flowToSubmission(flow: RecallFlow, elapsedMs: number): RecallCanvasSubmission {
	const byId = new Map(flow.nodes.map((node) => [node.id, node]));
	const isConcept = (id: string) => byId.get(id)?.data.kind === "concept";
	const nodes: RecallStudentNode[] = flow.nodes
		.filter((node): node is RecallConceptNode => node.data.kind === "concept" && node.data.role !== "ghost")
		.map((node) => ({
			id: node.id,
			...(node.data.role === "given" || node.data.role === "anchor" ? { canonicalId: node.id } : {}),
			label: node.data.label.trim(),
			...(node.data.statement ? { statement: node.data.statement } : {}),
			x: Math.round(node.position.x),
			y: Math.round(node.position.y),
		}));
	const args: RecallStudentArgument[] = [];
	for (const edge of flow.edges) {
		if (!isConcept(edge.source) || !isConcept(edge.target)) continue;
		args.push({ id: edge.id, premiseNodeIds: [edge.source], conclusionNodeId: edge.target, relation: edge.data?.relation ?? "implies" });
	}
	for (const junction of flow.nodes) {
		if (!isJunction(junction)) continue;
		const premises = [...new Set(flow.edges.filter((edge) => edge.target === junction.id && isConcept(edge.source)).map((edge) => edge.source))];
		const conclusions = [...new Set(flow.edges.filter((edge) => edge.source === junction.id && isConcept(edge.target)).map((edge) => edge.target))];
		for (const conclusion of conclusions) {
			const own = premises.filter((id) => id !== conclusion);
			if (own.length === 0) continue;
			args.push({ id: `${junction.id}-${conclusion}`, premiseNodeIds: own, conclusionNodeId: conclusion, relation: junction.data.relation });
		}
	}
	return { nodes, arguments: args, elapsedMs: Math.max(0, Math.round(elapsedMs)) };
}

/** What is missing before a submit makes sense (null when ready). */
export function recallSubmitBlocker(flow: RecallFlow): string | null {
	const submission = flowToSubmission(flow, 0);
	const emptySlots = flow.nodes.filter((node) => node.data.kind === "concept" && node.data.role === "slot" && !node.data.label.trim()).length;
	if (submission.arguments.length === 0) return "Draw at least one arrow first.";
	if (emptySlots > 0) return `Fill the ${emptySlots === 1 ? "blank slot" : `${emptySlots} blank slots`} first (a guess counts).`;
	return null;
}

// ─── the review overlay ─────────────────────────────────────────────────────

function badgeOf(verdict: RecallArgumentVerdict, labelOf: (id: string) => string): string | undefined {
	switch (verdict.kind) {
		case "inverted_direction":
			return "Inverted";
		case "split_joint_premise":
			return "Joint premise split";
		case "partial_premises":
			if (verdict.missingPremiseIds?.length) return `Missing co-premise: ${verdict.missingPremiseIds.map(labelOf).join(", ")}`;
			return "Extra premise";
		case "missing_link":
			return "Forgotten";
		default:
			return undefined;
	}
}

/** The submitted canvas with the three-color overlay. */
export function reviewRecallFlow(session: RecallSessionView): RecallFlow {
	const submission = session.submission;
	const reference = session.reference;
	const diff = session.diff;
	if (!submission || !reference || !diff) return { nodes: [], edges: [] };
	const refLabel = new Map(reference.nodes.map((node) => [node.id, node.label]));
	const labelOf = (id: string) => refLabel.get(id) ?? id;
	const roleOf = new Map(session.challenge.nodes.map((node) => [node.id, node.role]));
	const alignment = new Map(diff.alignment.map((entry) => [entry.studentNodeId, entry]));
	const feedback = new Map((session.semanticFeedback ?? []).map((entry) => [entry.studentNodeId, entry.feedback]));
	const canvasOf = new Map<string, string>(); // canonical id → canvas node id
	const nodes: RecallFlowNode[] = submission.nodes.map((node): RecallConceptNode => {
		const align = alignment.get(node.id);
		if (align?.canonicalId) canvasOf.set(align.canonicalId, node.id);
		const role = roleOf.get(node.id);
		const hidden = session.slotAnswers?.[node.id];
		const revealedId = align?.canonicalId ?? hidden;
		const conceptRole: RecallConceptRole = role === "slot" ? "slot" : role === "anchor" ? "anchor" : role === "given" ? "given" : "free";
		const showReveal = conceptRole === "slot" || conceptRole === "free";
		return {
			id: node.id,
			type: "concept",
			position: { x: node.x, y: node.y },
			deletable: false,
			data: {
				kind: "concept",
				role: conceptRole,
				label: node.label,
				...(node.statement ? { statement: node.statement } : {}),
				...(showReveal && revealedId ? { revealed: labelOf(revealedId) } : {}),
				...(align ? { match: align.method } : {}),
				...(feedback.get(node.id) ? { feedback: feedback.get(node.id)! } : {}),
				readOnly: true,
			},
		};
	});
	const edges: RecallFlowEdge[] = [];
	const toneOf = new Map<string, { tone: RecallTone; badge?: string }>();
	for (const verdict of diff.verdicts) {
		const color = recallVerdictColor(verdict.kind);
		if (color === "red") continue;
		for (const id of verdict.studentArgumentIds) toneOf.set(id, { tone: color, ...(badgeOf(verdict, labelOf) ? { badge: badgeOf(verdict, labelOf)! } : {}) });
	}
	// The learner's arguments, colored.
	for (const arg of submission.arguments) {
		const mark = toneOf.get(arg.id) ?? { tone: "neutral" as const };
		if (arg.premiseNodeIds.length === 1) {
			edges.push({ id: `a:${arg.id}`, source: arg.premiseNodeIds[0]!, target: arg.conclusionNodeId, data: { role: "direct", relation: arg.relation, tone: mark.tone, ...(mark.badge ? { badge: mark.badge } : {}) } });
			continue;
		}
		const junctionId = `aj:${arg.id}`;
		nodes.push({ id: junctionId, type: "joint", position: junctionPosition(nodes, arg.premiseNodeIds, arg.conclusionNodeId), deletable: false, data: { kind: "joint", relation: arg.relation, tone: mark.tone, readOnly: true } });
		arg.premiseNodeIds.forEach((premise, index) => edges.push({ id: `a:${arg.id}:p${index}`, source: premise, target: junctionId, data: { role: "premise", tone: mark.tone } }));
		edges.push({ id: `a:${arg.id}:c`, source: junctionId, target: arg.conclusionNodeId, data: { role: "conclusion", tone: mark.tone, ...(mark.badge ? { badge: mark.badge } : {}) } });
	}
	// Ghosts for the reference ideas the learner never placed.
	const right = nodes.length > 0 ? Math.max(...nodes.map((node) => node.position.x)) + NODE_WIDTH + 120 : 0;
	const top = nodes.length > 0 ? Math.min(...nodes.map((node) => node.position.y)) : 0;
	let ghosts = 0;
	const canvasNode = (canonicalId: string): string => {
		const existing = canvasOf.get(canonicalId);
		if (existing) return existing;
		const id = `g:${canonicalId}`;
		nodes.push({ id, type: "concept", position: { x: right, y: top + ghosts * 110 }, deletable: false, data: { kind: "concept", role: "ghost", label: labelOf(canonicalId), readOnly: true } });
		ghosts += 1;
		canvasOf.set(canonicalId, id);
		return id;
	};
	// The forgotten arguments, red dashed, and the co-premises left out.
	for (const verdict of diff.verdicts) {
		if (verdict.kind === "missing_link") {
			const conclusion = canvasNode(verdict.conclusionId);
			const premises = verdict.premiseIds.map(canvasNode);
			if (premises.length === 1) {
				edges.push({ id: `m:${verdict.refArgumentId}`, source: premises[0]!, target: conclusion, data: { role: "direct", tone: "red", badge: "Forgotten" } });
				continue;
			}
			const junctionId = `mj:${verdict.refArgumentId}`;
			nodes.push({ id: junctionId, type: "joint", position: junctionPosition(nodes, premises, conclusion), deletable: false, data: { kind: "joint", relation: "implies", tone: "red", readOnly: true } });
			premises.forEach((premise, index) => edges.push({ id: `m:${verdict.refArgumentId}:p${index}`, source: premise, target: junctionId, data: { role: "premise", tone: "red" } }));
			edges.push({ id: `m:${verdict.refArgumentId}:c`, source: junctionId, target: conclusion, data: { role: "conclusion", tone: "red", badge: "Forgotten" } });
		} else if (verdict.kind === "partial_premises" && verdict.missingPremiseIds?.length) {
			const conclusion = canvasNode(verdict.conclusionId);
			for (const missing of verdict.missingPremiseIds) {
				edges.push({ id: `mp:${verdict.refArgumentId}:${missing}`, source: canvasNode(missing), target: conclusion, data: { role: "direct", tone: "red", badge: "Co-premise left out" } });
			}
		}
	}
	return { nodes, edges };
}

function junctionPosition(nodes: readonly RecallFlowNode[], premiseIds: readonly string[], conclusionId: string): XYPosition {
	const byId = new Map(nodes.map((node) => [node.id, node.position]));
	const premises = premiseIds.map((id) => byId.get(id)).filter((position): position is XYPosition => Boolean(position));
	const conclusion = byId.get(conclusionId);
	if (premises.length === 0 || !conclusion) return { x: 0, y: 0 };
	const px = premises.reduce((sum, position) => sum + position.x, 0) / premises.length;
	const py = premises.reduce((sum, position) => sum + position.y, 0) / premises.length;
	return { x: Math.round((px + conclusion.x) / 2 + NODE_WIDTH / 2 - 20), y: Math.round((py + conclusion.y) / 2 + 10) };
}

// ─── the side panel's words ─────────────────────────────────────────────────

/** One line per verdict, in the reference's words. */
export function recallVerdictLine(verdict: RecallArgumentVerdict, labelOf: (id: string) => string): string {
	const premises = verdict.premiseIds.map(labelOf);
	const conclusion = labelOf(verdict.conclusionId);
	const claim = `${premises.join(" ∧ ")} ⇒ ${conclusion}`;
	switch (verdict.kind) {
		case "exact_match":
			return claim;
		case "inverted_direction":
			return `You drew it backwards. The real direction: ${claim}.`;
		case "split_joint_premise":
			return `You linked ${premises.join(" and ")} to ${conclusion} separately. They only work together: ${claim}.`;
		case "partial_premises": {
			const parts: string[] = [];
			if (verdict.missingPremiseIds?.length) parts.push(`it also needs ${verdict.missingPremiseIds.map(labelOf).join(", ")}`);
			if (verdict.extraPremiseIds?.length) parts.push(`${verdict.extraPremiseIds.map(labelOf).join(", ")} is not part of it`);
			return `Close, but ${parts.join("; ") || "the premises differ"}. The real argument: ${claim}.`;
		}
		case "missing_link":
			return `Forgotten: ${claim}.`;
	}
}
