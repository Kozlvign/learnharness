/**
 * The reference a blank-canvas recall is graded against, and the challenge
 * built from it (fork, Wave 3 — Pillar 3.1). Deterministic and model-free:
 *
 *  - `graphClusterReference` / `atlasPlanReference` read the real structure
 *    (graph chains keep their JOINT premises; a plan's edges are direct
 *    prerequisites, grouped into a conjunction only where a graph chain
 *    behind the plan's nodes says so).
 *  - `sampleRecallSubgraph` keeps 5–8 nodes, joint arguments and central
 *    nodes first, the ones due for a cold recall boosted.
 *  - `buildRecallChallenge` hides every edge and, at level 2, 2–3
 *    intermediate nodes.
 *  - `coldRecallCheckpoint` says when a cold canvas is due (D+7, D+21).
 *
 * Pure; browser-safe.
 */

import type { Cluster, GraphChain, GraphNode } from "../contracts/graph.ts";
import type { PlanTree } from "../contracts/plan.ts";
import { graphEntityKey, planEntityKey } from "../mastery/contract.ts";
import {
	RECALL_COLD_CHECKPOINTS,
	RECALL_NODES_MAX,
	RECALL_NODES_MIN,
	RECALL_SLOTS_MAX,
	type RecallChallenge,
	type RecallChallengeNode,
	type RecallColdCheckpoint,
	type RecallLevel,
	type RecallRefArgument,
	type RecallReference,
	type RecallTargetSpec,
} from "./contract.ts";

const DAY_MS = 86_400_000;

// ─── references ─────────────────────────────────────────────────────────────

export interface RecallReferenceResult {
	title: string;
	reference: RecallReference;
}

/** A graph cluster's propositions and the chains wholly inside it. */
export function graphClusterReference(input: {
	clusterId: string;
	propositionIds?: readonly string[];
	propositions: readonly GraphNode[];
	chains: readonly GraphChain[];
	clusters: readonly Cluster[];
}): RecallReferenceResult | null {
	const cluster = input.clusters.find((candidate) => candidate.id === input.clusterId);
	if (!cluster) return null;
	const wanted = input.propositionIds && input.propositionIds.length > 0 ? new Set(input.propositionIds) : null;
	const members = new Set(cluster.members.filter((id) => !wanted || wanted.has(id)));
	const byId = new Map(input.propositions.map((node) => [node.id, node]));
	const nodes = [...members]
		.map((id) => byId.get(id))
		.filter((node): node is GraphNode => Boolean(node))
		.map((node) => ({
			id: node.id,
			label: node.name,
			statement: node.statement,
			aliases: node.aliases.filter((alias) => alias !== node.name && alias !== node.statement).slice(0, 8),
			entityKey: graphEntityKey(node.id),
		}));
	const present = new Set(nodes.map((node) => node.id));
	const args: RecallRefArgument[] = [];
	const seen = new Set<string>();
	for (const chain of input.chains) {
		if (!present.has(chain.conclusion) || chain.premises.length === 0 || !chain.premises.every((id) => present.has(id))) continue;
		const premises = [...new Set(chain.premises)].filter((id) => id !== chain.conclusion);
		if (premises.length === 0) continue;
		const key = `${[...premises].sort().join("+")}>${chain.conclusion}`;
		if (seen.has(key)) continue;
		seen.add(key);
		args.push({ id: chain.id, premiseIds: premises, conclusionId: chain.conclusion });
	}
	const title = cluster.label ?? nodes.slice(0, 2).map((node) => node.label).join(" · ") ?? "Knowledge graph cluster";
	return { title: title || "Knowledge graph cluster", reference: { nodes, arguments: args } };
}

/** The id of a plan edge as a reference argument. */
export function planEdgeArgumentId(from: string, to: string): string {
	return `edge:${from}>${to}`;
}

/**
 * A crystallized plan's nodes and prerequisite edges. `graphLinks` (plan
 * node id → proposition id, from the mastery bridges) and `chains` let a
 * graph chain group the plan edges into one JOINT argument: when every
 * premise and the conclusion of a multi-premise chain are distinct nodes of
 * this plan, and the plan has each premise → conclusion edge.
 */
export function atlasPlanReference(input: {
	chatId: string;
	planTitle: string;
	tree: PlanTree;
	graphLinks?: ReadonlyMap<string, string>;
	chains?: readonly GraphChain[];
}): RecallReferenceResult {
	const nodes = input.tree.nodes.map((node) => ({
		id: node.id,
		label: node.title,
		...(node.summary ? { statement: node.summary } : {}),
		aliases: [],
		entityKey: planEntityKey(input.chatId, node.id),
	}));
	const present = new Set(nodes.map((node) => node.id));
	const edges = input.tree.edges.filter((edge) => edge.from !== edge.to && present.has(edge.from) && present.has(edge.to));
	const edgeKey = (from: string, to: string) => `${from}>${to}`;
	const remaining = new Map(edges.map((edge) => [edgeKey(edge.from, edge.to), edge]));
	const args: RecallRefArgument[] = [];

	if (input.graphLinks && input.chains) {
		const planOf = new Map<string, string>();
		const ambiguous = new Set<string>();
		for (const [planId, propositionId] of input.graphLinks) {
			if (!present.has(planId)) continue;
			if (planOf.has(propositionId) && planOf.get(propositionId) !== planId) ambiguous.add(propositionId);
			planOf.set(propositionId, planId);
		}
		for (const chain of input.chains) {
			if (chain.premises.length < 2) continue;
			const ids = [...chain.premises, chain.conclusion];
			if (ids.some((id) => !planOf.has(id) || ambiguous.has(id))) continue;
			const premises = chain.premises.map((id) => planOf.get(id)!);
			const conclusion = planOf.get(chain.conclusion)!;
			if (new Set([...premises, conclusion]).size !== premises.length + 1) continue;
			if (!premises.every((premise) => remaining.has(edgeKey(premise, conclusion)))) continue;
			for (const premise of premises) remaining.delete(edgeKey(premise, conclusion));
			args.push({ id: `joint:${chain.id}`, premiseIds: premises, conclusionId: conclusion });
		}
	}
	for (const edge of remaining.values()) args.push({ id: planEdgeArgumentId(edge.from, edge.to), premiseIds: [edge.from], conclusionId: edge.to });
	return { title: input.planTitle, reference: { nodes, arguments: args } };
}

// ─── sampling ───────────────────────────────────────────────────────────────

function degreeOf(reference: RecallReference): Map<string, number> {
	const degree = new Map<string, number>();
	for (const arg of reference.arguments) {
		for (const id of [...arg.premiseIds, arg.conclusionId]) degree.set(id, (degree.get(id) ?? 0) + 1);
	}
	return degree;
}

function argNodes(arg: RecallRefArgument): string[] {
	return [...arg.premiseIds, arg.conclusionId];
}

/** The nodes with no incoming argument, with no outgoing one, and the rest. */
export function recallTopology(reference: RecallReference): { sources: string[]; sinks: string[]; intermediates: string[] } {
	const incoming = new Set<string>();
	const outgoing = new Set<string>();
	for (const arg of reference.arguments) {
		incoming.add(arg.conclusionId);
		for (const id of arg.premiseIds) outgoing.add(id);
	}
	const sources: string[] = [];
	const sinks: string[] = [];
	const intermediates: string[] = [];
	for (const node of reference.nodes) {
		const isIn = incoming.has(node.id);
		const isOut = outgoing.has(node.id);
		if (isIn && isOut) intermediates.push(node.id);
		else if (isOut) sources.push(node.id);
		else sinks.push(node.id); // a conclusion, or an isolated node
	}
	return { sources, sinks, intermediates };
}

/**
 * 5–8 connected nodes of the reference and every argument wholly inside
 * them. Joint arguments, central nodes and `priorityIds` (due for a cold
 * recall) come first; `seed` rotates the start among the best three so
 * repeated sessions vary. Null when the reference has no argument.
 */
export function sampleRecallSubgraph(
	reference: RecallReference,
	options: { level: RecallLevel; seed?: number; priorityIds?: ReadonlySet<string>; maxNodes?: number } ,
): RecallReference | null {
	if (reference.arguments.length === 0) return null;
	const maxNodes = Math.max(2, Math.min(RECALL_NODES_MAX, options.maxNodes ?? RECALL_NODES_MAX));
	const degree = degreeOf(reference);
	const priority = options.priorityIds ?? new Set<string>();
	const conclusions = new Set(reference.arguments.map((arg) => arg.conclusionId));
	const premisesOf = new Set(reference.arguments.flatMap((arg) => arg.premiseIds));
	const score = (arg: RecallRefArgument): number => {
		let value = arg.premiseIds.length >= 2 ? 10 : 0;
		for (const id of argNodes(arg)) {
			value += degree.get(id) ?? 0;
			if (priority.has(id)) value += 5;
		}
		// Level 2 needs depth: an argument whose premise is itself concluded,
		// or whose conclusion feeds another, builds a path.
		if (options.level === 2 && (arg.premiseIds.some((id) => conclusions.has(id)) || premisesOf.has(arg.conclusionId))) value += 6;
		return value;
	};
	const ordered = reference.arguments
		.filter((arg) => argNodes(arg).length <= maxNodes)
		.map((arg) => ({ arg, score: score(arg) }))
		.sort((a, b) => b.score - a.score || a.arg.id.localeCompare(b.arg.id));
	if (ordered.length === 0) return null;
	const startIndex = Math.abs(Math.floor(options.seed ?? 0)) % Math.min(3, ordered.length);
	const selected = new Set(argNodes(ordered[startIndex]!.arg));
	const included = new Set([ordered[startIndex]!.arg.id]);
	const grow = (connectedOnly: boolean) => {
		for (;;) {
			let best: { arg: RecallRefArgument; score: number; added: number } | null = null;
			for (const { arg, score: s } of ordered) {
				if (included.has(arg.id)) continue;
				const nodes = argNodes(arg);
				const touches = nodes.some((id) => selected.has(id));
				if (connectedOnly && !touches) continue;
				const added = nodes.filter((id) => !selected.has(id)).length;
				if (selected.size + added > maxNodes) continue;
				if (!best || s > best.score || (s === best.score && added < best.added)) best = { arg, score: s, added };
			}
			if (!best) return;
			included.add(best.arg.id);
			for (const id of argNodes(best.arg)) selected.add(id);
			if (selected.size >= maxNodes) return;
		}
	};
	grow(true);
	if (selected.size < RECALL_NODES_MIN) grow(false);
	const nodes = reference.nodes.filter((node) => selected.has(node.id));
	const args = reference.arguments.filter((arg) => argNodes(arg).every((id) => selected.has(id)));
	return { nodes, arguments: args };
}

// ─── the challenge ──────────────────────────────────────────────────────────

function shuffled<T>(items: readonly T[], random: () => number): T[] {
	const out = [...items];
	for (let i = out.length - 1; i > 0; i--) {
		const j = Math.floor(random() * (i + 1));
		[out[i], out[j]] = [out[j]!, out[i]!];
	}
	return out;
}

export type RecallChallengeResult =
	| { ok: true; challenge: RecallChallenge; slotAnswers?: Record<string, string> }
	| { ok: false; error: string };

/** The challenge for a sampled reference: never an edge, never a slot's
 *  content. */
export function buildRecallChallenge(input: {
	sessionId: string;
	level: RecallLevel;
	target: RecallTargetSpec;
	title: string;
	sample: RecallReference;
	createdAt: string;
	random?: () => number;
}): RecallChallengeResult {
	const random = input.random ?? Math.random;
	const base = { sessionId: input.sessionId, level: input.level, target: input.target, title: input.title, createdAt: input.createdAt };
	const given = (id: string, role: RecallChallengeNode["role"]): RecallChallengeNode => {
		const node = input.sample.nodes.find((candidate) => candidate.id === id)!;
		return { id: node.id, role, label: node.label, ...(node.statement ? { statement: node.statement } : {}) };
	};
	if (input.level === 1) {
		return { ok: true, challenge: { ...base, nodes: shuffled(input.sample.nodes.map((node) => given(node.id, "given")), random) } };
	}
	if (input.level === 3) {
		return { ok: true, challenge: { ...base, nodes: [], generatorCountHint: input.sample.nodes.length } };
	}
	const { sources, sinks, intermediates } = recallTopology(input.sample);
	if (intermediates.length === 0) {
		return { ok: false, error: "This piece has no intermediate step to rediscover. Try level 1 or level 3." };
	}
	const degree = degreeOf(input.sample);
	const masked = [...intermediates]
		.sort((a, b) => (degree.get(b) ?? 0) - (degree.get(a) ?? 0) || a.localeCompare(b))
		.slice(0, Math.min(RECALL_SLOTS_MAX, intermediates.length));
	const maskedSet = new Set(masked);
	const slotAnswers: Record<string, string> = {};
	const slots: RecallChallengeNode[] = shuffled(masked, random).map((id, index) => {
		const slotId = `slot_${index + 1}`;
		slotAnswers[slotId] = id;
		return { id: slotId, role: "slot", label: "" };
	});
	const anchors = [...sources, ...sinks].map((id) => given(id, "anchor"));
	const others = intermediates.filter((id) => !maskedSet.has(id)).map((id) => given(id, "given"));
	// Shuffled so the order never tells the foundations from the conclusions.
	return { ok: true, challenge: { ...base, nodes: [...shuffled([...anchors, ...others], random), ...slots] }, slotAnswers };
}

// ─── cold recall checkpoints ────────────────────────────────────────────────

/**
 * Whether a cold blank canvas is due for a target: D+7 and D+21 after the
 * anchor (its first reconstruction, else the last evidence on its nodes),
 * each satisfied by a level-3 reconstruction submitted after it. Null when
 * none is due.
 */
export function coldRecallCheckpoint(anchorAt: string | null, level3SubmittedAt: readonly string[], nowMs: number): RecallColdCheckpoint | null {
	if (!anchorAt) return null;
	const anchor = Date.parse(anchorAt);
	if (!Number.isFinite(anchor)) return null;
	let due: RecallColdCheckpoint | null = null;
	for (const days of RECALL_COLD_CHECKPOINTS) {
		const at = anchor + days * DAY_MS;
		if (nowMs < at) break;
		const done = level3SubmittedAt.some((iso) => Date.parse(iso) >= at);
		due = done ? null : (`D+${days}` as RecallColdCheckpoint);
	}
	return due;
}
