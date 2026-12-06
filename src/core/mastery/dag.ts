/**
 * The prerequisite DAG over mastery entities (fork feature,
 * docs/questions-and-mastery.md): plan trees and the Atlas's `requires`
 * edges for plan nodes, reasoning chains for graph propositions.
 *
 * Two uses, both pure:
 *  - implicit refresh (FIRe, fire.ts): an independent success on an
 *    advanced entity credits its prerequisites up to four levels up, by
 *    the weights of the edges on the way, when they are already familiar
 *    or above and have no open gap and no regression (it never changes a
 *    stage or hides a miss); a knocked-out prerequisite alerts what builds
 *    on it;
 *  - root-cause radar: repeated or conceptual misses on an entity point at
 *    its weak, stale, unverified or slow (labored fundamental) prerequisites.
 *    The search crosses the links between universes (bridge.ts) at no
 *    distance: a missed bank topic reaches the lesson node and propositions
 *    it is linked to, and their prerequisites, in any course.
 *
 * Browser-safe. Cycles in the input (chains can loop) are tolerated.
 */

import type { CourseAtlas } from "../contracts/atlas.ts";
import type { GraphChain } from "../contracts/graph.ts";
import type { PlanTree } from "../contracts/plan.ts";
import {
	graphEntityKey,
	planEntityKey,
	stageRank,
	type MasteryEntityState,
	type MasteryStage,
} from "./contract.ts";
import type { MasteryBridgeIndex } from "./bridge.ts";
import { retrievabilityTargetsOf } from "./fire.ts";
import { computeFluency } from "./fluency.ts";
import { computeFreshness, DAY_MS, stabilityOf, type FreshnessCalibration } from "./freshness.ts";

/** Where an edge comes from: a plan's tree, an Atlas `requires` macro edge
 *  (between two plans), or a reasoning chain of the knowledge graph. Sets
 *  its FIRe weight (fire.ts). */
export const MASTERY_DAG_EDGE_KINDS = ["plan-tree", "atlas-requires", "graph-chain"] as const;
export type MasteryDagEdgeKind = (typeof MASTERY_DAG_EDGE_KINDS)[number];

/** `from` is a prerequisite of `to`. */
export interface MasteryDagEdge {
	from: string;
	to: string;
	/** Where it comes from (absent on edges stored before kinds existed). */
	kind?: MasteryDagEdgeKind;
	/** An explicit encompassing weight in (0, 1], over the kind's. */
	weight?: number;
}

export interface MasteryDag {
	/** Direct prerequisites of each entity. */
	prerequisites: ReadonlyMap<string, readonly string[]>;
	/** Direct dependents of each entity. */
	dependents: ReadonlyMap<string, readonly string[]>;
	/** Linked entities in other universes (bridge.ts): the same idea. */
	equivalents?: ReadonlyMap<string, readonly string[]>;
	/** Each kinded edge's kind, by `${from}\u0000${to}` (fire.ts). */
	edgeKinds?: ReadonlyMap<string, MasteryDagEdgeKind>;
	/** Each explicitly weighted edge's weight, by `${from}\u0000${to}`. */
	edgeWeights?: ReadonlyMap<string, number>;
}

export const EMPTY_MASTERY_DAG: MasteryDag = { prerequisites: new Map(), dependents: new Map() };

/** How many links a search crosses in a row: a topic reaches a lesson node
 *  and, through it, the node's propositions; never further. */
export const BRIDGE_HOPS_MAX = 2;

export function buildMasteryDag(edges: Iterable<MasteryDagEdge>, bridges?: Pick<MasteryBridgeIndex, "equivalents">): MasteryDag {
	const prerequisites = new Map<string, string[]>();
	const dependents = new Map<string, string[]>();
	const edgeKinds = new Map<string, MasteryDagEdgeKind>();
	const edgeWeights = new Map<string, number>();
	const seen = new Set<string>();
	for (const edge of edges) {
		if (!edge.from || !edge.to || edge.from === edge.to) continue;
		const id = `${edge.from}\u0000${edge.to}`;
		if (seen.has(id)) continue;
		seen.add(id);
		(prerequisites.get(edge.to) ?? prerequisites.set(edge.to, []).get(edge.to)!).push(edge.from);
		(dependents.get(edge.from) ?? dependents.set(edge.from, []).get(edge.from)!).push(edge.to);
		if (edge.kind && (MASTERY_DAG_EDGE_KINDS as readonly string[]).includes(edge.kind)) edgeKinds.set(id, edge.kind);
		if (typeof edge.weight === "number" && edge.weight > 0 && edge.weight <= 1) edgeWeights.set(id, edge.weight);
	}
	const dag: { -readonly [K in keyof MasteryDag]: MasteryDag[K] } = { prerequisites, dependents };
	if (edgeKinds.size > 0) dag.edgeKinds = edgeKinds;
	if (edgeWeights.size > 0) dag.edgeWeights = edgeWeights;
	if (!bridges || bridges.equivalents.size === 0) return dag;
	const equivalents = new Map<string, string[]>();
	for (const [key, list] of bridges.equivalents) equivalents.set(key, list.map((equivalent) => equivalent.key));
	dag.equivalents = equivalents;
	return dag;
}

/** The entities linked to `key` within `BRIDGE_HOPS_MAX` links, not
 *  counting `key` or anything in `seen` (which it extends). */
function linkedOf(dag: MasteryDag, key: string, seen: Set<string>): string[] {
	if (!dag.equivalents) return [];
	const out: string[] = [];
	let frontier = [key];
	for (let hop = 0; hop < BRIDGE_HOPS_MAX && frontier.length > 0; hop++) {
		const next: string[] = [];
		for (const current of frontier) {
			for (const linked of dag.equivalents.get(current) ?? []) {
				if (seen.has(linked)) continue;
				seen.add(linked);
				out.push(linked);
				next.push(linked);
			}
		}
		frontier = next;
	}
	return out;
}

function treeEdges(chatId: string, tree: PlanTree | undefined): MasteryDagEdge[] {
	if (!tree) return [];
	const ids = new Set(tree.nodes.map((node) => node.id));
	return tree.edges
		.filter((edge) => ids.has(edge.from) && ids.has(edge.to))
		.map((edge): MasteryDagEdge => ({ from: planEntityKey(chatId, edge.from), to: planEntityKey(chatId, edge.to), kind: "plan-tree" }));
}

/** Nodes with no prerequisite inside the tree, and nodes nothing inside it
 *  depends on. */
function treeEnds(tree: PlanTree): { sources: string[]; sinks: string[] } {
	const ids = tree.nodes.map((node) => node.id);
	const hasIncoming = new Set(tree.edges.map((edge) => edge.to));
	const hasOutgoing = new Set(tree.edges.map((edge) => edge.from));
	return { sources: ids.filter((id) => !hasIncoming.has(id)), sinks: ids.filter((id) => !hasOutgoing.has(id)) };
}

/**
 * A session's edges: its plan tree's, or, with an Atlas, every plan's tree
 * plus each `requires` macro edge mapped from the prerequisite plan's last
 * nodes to the dependent plan's first nodes.
 */
export function planDagEdges(chatId: string, record: { tree?: PlanTree; atlas?: CourseAtlas }): MasteryDagEdge[] {
	if (!record.atlas) return treeEdges(chatId, record.tree);
	const edges: MasteryDagEdge[] = [];
	const owner = new Map<string, string>();
	for (const plan of record.atlas.plans) {
		if (!plan.tree) continue;
		for (const node of plan.tree.nodes) if (!owner.has(node.id)) owner.set(node.id, plan.id);
		edges.push(...treeEdges(chatId, plan.tree));
	}
	const byId = new Map(record.atlas.plans.map((plan) => [plan.id, plan]));
	for (const macro of record.atlas.edges) {
		if (macro.relation !== "requires") continue;
		const from = byId.get(macro.from)?.tree;
		const to = byId.get(macro.to)?.tree;
		if (!from || !to) continue;
		const { sinks } = treeEnds(from);
		const { sources } = treeEnds(to);
		for (const sink of sinks) {
			if (owner.get(sink) !== macro.from) continue;
			for (const source of sources) {
				if (owner.get(source) !== macro.to) continue;
				edges.push({ from: planEntityKey(chatId, sink), to: planEntityKey(chatId, source), kind: "atlas-requires" });
			}
		}
	}
	return edges;
}

/** Each chain's premises are prerequisites of its conclusion. */
export function graphDagEdges(chains: ReadonlyArray<Pick<GraphChain, "premises" | "conclusion">>): MasteryDagEdge[] {
	const edges: MasteryDagEdge[] = [];
	for (const chain of chains) {
		for (const premise of chain.premises) {
			if (premise !== chain.conclusion) edges.push({ from: graphEntityKey(premise), to: graphEntityKey(chain.conclusion), kind: "graph-chain" });
		}
	}
	return edges;
}

/** Ancestors breadth-first, nearest first, up to `maxDepth` steps. A link
 *  (bridge.ts) costs no step: the entity's own linked entities are not
 *  ancestors, but their prerequisites are, and an ancestor's linked
 *  entities are ancestors at its distance (`bridged`). */
export function ancestorsOf(dag: MasteryDag, key: string, maxDepth = 3): Array<{ key: string; distance: number; bridged?: true }> {
	const out: Array<{ key: string; distance: number; bridged?: true }> = [];
	const seen = new Set<string>([key]);
	let frontier = [key, ...linkedOf(dag, key, seen)];
	for (let distance = 1; distance <= maxDepth && frontier.length > 0; distance++) {
		const next: string[] = [];
		for (const current of frontier) {
			for (const parent of dag.prerequisites.get(current) ?? []) {
				if (seen.has(parent)) continue;
				seen.add(parent);
				out.push({ key: parent, distance });
				next.push(parent);
				for (const linked of linkedOf(dag, parent, seen)) {
					out.push({ key: linked, distance, bridged: true });
					next.push(linked);
				}
			}
		}
		frontier = next;
	}
	return out;
}

/** How many entities build on `key`: direct dependents, and every
 *  dependent reachable through the DAG (cycles tolerated). */
export function outDegreeOf(dag: MasteryDag, key: string): { direct: number; transitive: number } {
	const direct = new Set(dag.dependents.get(key) ?? []);
	direct.delete(key);
	const seen = new Set<string>([key]);
	let frontier = [key];
	let transitive = 0;
	while (frontier.length > 0) {
		const next: string[] = [];
		for (const current of frontier) {
			for (const child of dag.dependents.get(current) ?? []) {
				if (seen.has(child)) continue;
				seen.add(child);
				transitive += 1;
				next.push(child);
			}
		}
		frontier = next;
	}
	return { direct: direct.size, transitive };
}

// ─── implicit refresh ───────────────────────────────────────────────────────

/** @deprecated The engine credits prerequisites by edge weights (fire.ts,
 *  `computeFireWeights`); kept for older imports. A dependent's success
 *  extended a prerequisite's freshness by this share of its stability, by
 *  distance: a direct prerequisite, then two and three levels up. */
export const IMPLICIT_REFRESH_SHARES = [0.4, 0.2, 0.1] as const;
/** The direct prerequisite's share. */
export const IMPLICIT_REFRESH_SHARE = IMPLICIT_REFRESH_SHARES[0];
/** How many levels up a success refreshes. */
export const IMPLICIT_REFRESH_MAX_DEPTH = IMPLICIT_REFRESH_SHARES.length;
/** The rung from which an independent success counts as advanced work. */
export const IMPLICIT_REFRESH_MIN_RUNG = 4;

/**
 * The anchor moved toward `atIso` by `share` of the half-life, never past
 * it; null when nothing changes (no anchor, or not after it). No other
 * check: see `applyImplicitRefresh`.
 */
export function extendFreshnessBy(state: MasteryEntityState, atIso: string, share: number): MasteryEntityState | null {
	const stability = stabilityOf(state);
	if (!state.freshnessAnchorAt || stability === null) return null;
	const anchor = Date.parse(state.freshnessAnchorAt);
	const at = Date.parse(atIso);
	if (!Number.isFinite(anchor) || !Number.isFinite(at) || at <= anchor) return null;
	const extended = Math.min(at, anchor + share * stability * DAY_MS);
	if (extended <= anchor) return null;
	return { ...state, freshnessAnchorAt: new Date(extended).toISOString(), implicitRefreshAt: atIso };
}

/**
 * @deprecated See `applyFireImplicitCredit` (fire.ts).
 * The prerequisite's state after a dependent's independent success at
 * `atIso`, `depth` levels below it, or null when nothing changes: only
 * entities familiar or above, with no open gap and no regression, are
 * refreshed (credit never hides a real gap), and the anchor never moves
 * past the success.
 */
export function applyImplicitRefresh(state: MasteryEntityState, atIso: string, depth = 1): MasteryEntityState | null {
	if (stageRank(state.stage) < stageRank("familiar")) return null;
	if (state.openGaps.length > 0 || state.regressedAt !== null) return null;
	const share = IMPLICIT_REFRESH_SHARES[depth - 1];
	if (share === undefined) return null;
	return extendFreshnessBy(state, atIso, share);
}

/** @deprecated See `computeFireWeights` (fire.ts). The ancestors a success
 *  on `keys` refreshes, each at its nearest distance (at most
 *  `IMPLICIT_REFRESH_MAX_DEPTH`), never one of `keys`. */
export function implicitRefreshTargets(keys: readonly string[], prerequisitesOf: (key: string) => readonly string[]): Map<string, number> {
	const out = new Map<string, number>();
	const own = new Set(keys);
	let frontier = [...keys];
	for (let depth = 1; depth <= IMPLICIT_REFRESH_MAX_DEPTH && frontier.length > 0; depth++) {
		const next: string[] = [];
		for (const key of frontier) {
			for (const parent of prerequisitesOf(key)) {
				if (own.has(parent) || out.has(parent)) continue;
				out.set(parent, depth);
				next.push(parent);
			}
		}
		frontier = next;
	}
	return out;
}

// ─── root-cause radar ───────────────────────────────────────────────────────

export type RootCauseReason = "fragile" | "familiar-only" | "due" | "open-gap" | "unverified" | "slow-fundamental";

export interface RootCauseSuspect {
	key: string;
	distance: number;
	stage: MasteryStage;
	reasons: RootCauseReason[];
}

export interface RootCauseReport {
	/** The entity that keeps failing. */
	entityKey: string;
	/** Misses inside the window. */
	misses: number;
	/** A cue or structural miss inside the window. */
	conceptualMiss: boolean;
	lastMissAt: string;
	suspects: RootCauseSuspect[];
}

export interface RootCauseOptions {
	/** Misses older than this do not count. */
	windowDays?: number;
	maxDepth?: number;
	/** Per report. */
	maxSuspects?: number;
	/** The learner's calibrated curve, for `due`. */
	calibration?: FreshnessCalibration | null;
}

/**
 * Entities with at least two recent misses, or one recent cue or
 * structural miss, and the prerequisites that may explain them: fragile,
 * only familiar, due for a recheck, with an open gap, never verified, or a
 * proficient fundamental answered accurately but laboriously (working
 * memory overload). Reports without suspects are left out. Newest miss first.
 */
export function findRootCauseSuspects(
	states: ReadonlyMap<string, MasteryEntityState>,
	dag: MasteryDag,
	nowMs: number,
	options: RootCauseOptions = {},
): RootCauseReport[] {
	const windowStart = nowMs - (options.windowDays ?? 30) * DAY_MS;
	const reports: RootCauseReport[] = [];
	for (const state of states.values()) {
		const misses = state.recentGraded.filter((item) => item.outcome === "incorrect" && Date.parse(item.at) >= windowStart);
		if (misses.length === 0) continue;
		const conceptualMiss = misses.some((item) => item.missClass === "cue" || item.missClass === "structural");
		if (misses.length < 2 && !conceptualMiss) continue;
		const suspects: RootCauseSuspect[] = [];
		for (const ancestor of ancestorsOf(dag, state.key, options.maxDepth ?? 3)) {
			const pre = states.get(ancestor.key);
			const stage: MasteryStage = pre?.stage ?? "not_started";
			// A linked entity never studied adds nothing its link does not say.
			if (ancestor.bridged && stage === "not_started") continue;
			const reasons: RootCauseReason[] = [];
			if (stage === "not_started") reasons.push("unverified");
			if (stage === "attempted") reasons.push("fragile");
			if (stage === "familiar") reasons.push("familiar-only");
			if (pre && computeFreshness(pre, nowMs, options.calibration, retrievabilityTargetsOf(dag, ancestor.key))?.state === "due") reasons.push("due");
			if (pre && pre.openGaps.length > 0) reasons.push("open-gap");
			if (pre && stageRank(stage) >= stageRank("proficient")) {
				const fluency = computeFluency(pre, dag);
				if (fluency?.isFundamental && fluency.state === "labored") reasons.push("slow-fundamental");
			}
			if (reasons.length > 0) suspects.push({ key: ancestor.key, distance: ancestor.distance, stage, reasons });
		}
		if (suspects.length === 0) continue;
		suspects.sort((a, b) => a.distance - b.distance || b.reasons.length - a.reasons.length || a.key.localeCompare(b.key));
		reports.push({
			entityKey: state.key,
			misses: misses.length,
			conceptualMiss,
			lastMissAt: misses.reduce((latest, item) => (item.at > latest ? item.at : latest), misses[0]!.at),
			suspects: suspects.slice(0, options.maxSuspects ?? 8),
		});
	}
	return reports.sort((a, b) => b.lastMissAt.localeCompare(a.lastMissAt) || a.entityKey.localeCompare(b.entityKey));
}
