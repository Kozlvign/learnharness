/**
 * Knowledge Space Theory probing (fork, Wave 2 — docs/deep-rigor.md, KST):
 * the prober's adaptive, maximum-information question picker.
 *
 * The prober declares a candidate prerequisite DAG of the goal's concepts
 * (`kst_init`). A knowledge state is a DOWN-SET of that DAG (closed under
 * prerequisites: holding a node implies holding everything it rests on).
 * The belief over states is product-form — each node v carries an
 * "in" weight a(v) and an "out" weight b(v), and
 *
 *   P(K) ∝ Π_{v∈K} a(v) · Π_{v∉K} b(v),   K a down-set.
 *
 * The prior is a(v) = p0(v), b(v) = 1 − p0(v) (p0 from the Mastery Ledger,
 * 0.50 without history — then every state is equally likely, the textbook
 * uniform KST prior). Each answer multiplies ONE node's pair by its
 * likelihood (P(answer | v ∈ K), P(answer | v ∉ K)), so the posterior stays
 * in the same family: the whole belief is a pure function of the graph,
 * the priors and the observation list — nothing to persist but those.
 *
 * Inference per weakly-connected component:
 *  - exact: enumerate the component's down-sets (≤ EXACT_STATE_CAP);
 *  - particle belief (larger, very parallel components): a deterministic
 *    heat-bath sampler (fixed mulberry32 seed) draws PARTICLE_COUNT states
 *    from the current product-form posterior. Because the posterior stays
 *    product-form, it is re-sampled from scratch on every fold — no weight
 *    degeneration, so no resampling step is needed.
 *
 * Pure and browser-safe: no Node, no LLM, no clock.
 */
import type { MasteryTagView } from "../mastery/tags.ts";

export const KST_NODES_MIN = 6;
export const KST_NODES_MAX = 60;
export const KST_MAX_QUESTIONS_MIN = 4;
export const KST_MAX_QUESTIONS_MAX = 14;
export const KST_MAX_QUESTIONS_DEFAULT = 8;
/** Above this many down-sets a component falls back to particle belief. */
export const EXACT_STATE_CAP = 4096;
export const PARTICLE_COUNT = 2048;
/** The fixed sampler seed ("KST") — the fold is reproducible. */
export const KST_SEED = 0x4b5354;
/** A node answered this many times is not recommended again. */
export const KST_MAX_ASKS_PER_NODE = 2;
/** Recommendations within this many bits of the best prefer central nodes. */
export const KST_TIE_BITS = 0.02;
const PRIOR_MIN = 0.05;
const PRIOR_MAX = 0.95;

export const KST_OUTCOMES = ["correct", "partial", "incorrect", "dontKnow"] as const;
export type KstOutcome = (typeof KST_OUTCOMES)[number];
export const KST_FORMATS = ["mcq", "recall"] as const;
export type KstFormat = (typeof KST_FORMATS)[number];
export const KST_STATUSES = ["held", "outer_fringe", "unverified", "not_held"] as const;
export type KstStatus = (typeof KST_STATUSES)[number];
export const KST_STOP_REASONS = ["frontier-confident", "low-info-gain", "max-questions", "all-resolved"] as const;
export type KstStopReason = (typeof KST_STOP_REASONS)[number];
export const KST_INFERENCE_MODES = ["exact", "component-exact", "particle-belief"] as const;
export type KstInferenceMode = (typeof KST_INFERENCE_MODES)[number];

export interface KstNode {
	id: string;
	title: string;
	/** The linked Mastery Ledger entity (e.g. "graph:n_12"), when any. */
	entityKey?: string;
	/** The prior p0(v) in [0.05, 0.95]; 0.50 when absent. */
	prior?: number;
}

export interface KstEdge {
	/** The prerequisite. */
	from: string;
	/** The dependent (requires `from`). */
	to: string;
}

export interface KstObservation {
	nodeId: string;
	outcome: KstOutcome;
	format: KstFormat;
	/** 0..100, the learner's stated confidence (multiple choice only). */
	confidence?: number;
	at?: string;
}

export interface KstConfig {
	slip: number;
	guessMcq: number;
	guessRecall: number;
	/** P(v ∈ K) ≥ this ⇒ held. */
	heldThreshold: number;
	/** P(v ∈ K) ≤ this ⇒ not held. */
	notHeldThreshold: number;
	/** Stop when the best recommendation would gain less than this. */
	minInfoGainBits: number;
	maxQuestions: number;
}

export const KST_DEFAULT_CONFIG: KstConfig = Object.freeze({
	slip: 0.1,
	guessMcq: 0.2,
	guessRecall: 0.05,
	heldThreshold: 0.85,
	notHeldThreshold: 0.2,
	minInfoGainBits: 0.12,
	maxQuestions: KST_MAX_QUESTIONS_DEFAULT,
});

export interface KstNodePosterior {
	nodeId: string;
	title: string;
	/** P(v ∈ K | evidence). */
	probability: number;
	status: KstStatus;
	/** Expected information I(Y_v; K) in bits if v were asked now. */
	expectedInfoGainBits: number;
	askedCount: number;
	/** Longest prerequisite path above v (roots are layer 0). */
	layer: number;
}

export interface KstRecommendation {
	nodeId: string;
	title: string;
	expectedInfoGainBits: number;
	probability: number;
}

export interface KstStateSnapshot {
	nodes: KstNode[];
	edges: KstEdge[];
	observations: KstObservation[];
	config: KstConfig;
	inferenceMode: KstInferenceMode;
	initialEntropyBits: number;
	currentEntropyBits: number;
	posteriors: KstNodePosterior[];
	held: string[];
	outerFringe: string[];
	unverified: string[];
	notHeld: string[];
	/** Best first (up to three). */
	recommendedNext: KstRecommendation[];
	shouldStop: boolean;
	stopReason?: KstStopReason;
}

// ─── graph validation ────────────────────────────────────────────────────────

export interface KstGraph {
	nodes: KstNode[];
	edges: KstEdge[];
	/** Node indices in topological order (declaration order breaks ties). */
	order: number[];
	/** Direct prerequisites / dependents by node index. */
	parents: number[][];
	children: number[][];
}

/** Model-actionable problems with a candidate DAG; empty when valid. */
export function kstGraphProblems(nodes: readonly KstNode[], edges: readonly KstEdge[]): string[] {
	const problems: string[] = [];
	if (nodes.length < KST_NODES_MIN || nodes.length > KST_NODES_MAX) {
		problems.push(`declare between ${KST_NODES_MIN} and ${KST_NODES_MAX} concepts (got ${nodes.length})`);
	}
	const ids = new Set<string>();
	for (const node of nodes) {
		const id = node.id.trim();
		if (!id) problems.push("every node needs a non-empty id");
		else if (ids.has(id)) problems.push(`duplicate node id "${id}"`);
		ids.add(id);
		if (!node.title.trim()) problems.push(`node "${id}" needs a title`);
	}
	for (const edge of edges) {
		const from = edge.from.trim();
		const to = edge.to.trim();
		if (!ids.has(from)) problems.push(`edge ${from} → ${to}: unknown prerequisite "${from}"`);
		if (!ids.has(to)) problems.push(`edge ${from} → ${to}: unknown dependent "${to}"`);
		if (from === to) problems.push(`edge ${from} → ${to}: a concept cannot require itself`);
	}
	if (problems.length > 0) return problems;
	const graph = buildGraph(nodes, edges);
	if (graph.order.length < nodes.length) {
		const placed = new Set(graph.order);
		const cyclic = nodes.filter((_, i) => !placed.has(i)).map((n) => n.id.trim());
		problems.push(`the prerequisites form a cycle through: ${cyclic.join(", ")} — a prerequisite map must be acyclic`);
	}
	return problems;
}

/** Index the graph and order it (Kahn). A cyclic graph yields a short
 *  `order` — callers validate with kstGraphProblems first. */
export function buildGraph(nodes: readonly KstNode[], edges: readonly KstEdge[]): KstGraph {
	const clean = nodes.map((n) => ({ ...n, id: n.id.trim(), title: n.title.trim() }));
	const index = new Map(clean.map((n, i) => [n.id, i]));
	const parents: number[][] = clean.map(() => []);
	const children: number[][] = clean.map(() => []);
	const seen = new Set<string>();
	const kept: KstEdge[] = [];
	for (const edge of edges) {
		const from = index.get(edge.from.trim());
		const to = index.get(edge.to.trim());
		if (from === undefined || to === undefined || from === to) continue;
		const key = `${from}>${to}`;
		if (seen.has(key)) continue;
		seen.add(key);
		parents[to]!.push(from);
		children[from]!.push(to);
		kept.push({ from: clean[from]!.id, to: clean[to]!.id });
	}
	const indegree = parents.map((p) => p.length);
	const order: number[] = [];
	const ready = clean.map((_, i) => i).filter((i) => indegree[i] === 0);
	while (ready.length > 0) {
		ready.sort((a, b) => a - b);
		const next = ready.shift()!;
		order.push(next);
		for (const child of children[next]!) {
			indegree[child]! -= 1;
			if (indegree[child] === 0) ready.push(child);
		}
	}
	return { nodes: clean, edges: kept, order, parents, children };
}

// ─── priors from the Mastery Ledger ──────────────────────────────────────────

/** The prior P(v ∈ K) a ledger view suggests (docs/deep-rigor.md). Fragile
 *  records outrank the stage; no record is an honest coin flip. */
export function kstPriorFromMastery(view: MasteryTagView | undefined | null): number {
	if (!view) return 0.5;
	if (view.stage === "attempted" || view.regressedAt !== null || view.openGaps.length > 0 || (view.leechCount ?? 0) > 0) return 0.25;
	const freshness = view.freshness?.state ?? null;
	if (view.stage === "mastered") return freshness === "fresh" ? 0.92 : freshness === "due" ? 0.6 : 0.75;
	if (view.stage === "proficient") return freshness === "fresh" ? 0.78 : freshness === "due" ? 0.55 : 0.66;
	return 0.5;
}

export function clampPrior(p: number | undefined): number {
	if (typeof p !== "number" || !Number.isFinite(p)) return 0.5;
	return Math.min(PRIOR_MAX, Math.max(PRIOR_MIN, p));
}

// ─── likelihood ──────────────────────────────────────────────────────────────

/** [P(answer | v ∈ K), P(answer | v ∉ K)] for one observation. */
export function kstLikelihood(obs: KstObservation, config: KstConfig = KST_DEFAULT_CONFIG): [number, number] {
	const guess = obs.format === "recall" ? config.guessRecall : config.guessMcq;
	const confidence = typeof obs.confidence === "number" ? obs.confidence : null;
	switch (obs.outcome) {
		// "I don't know" is clean evidence of not holding it: no guess noise.
		case "dontKnow":
			return [config.slip, 1];
		case "correct": {
			// A self-declared coin flip that happens to be right is weak evidence.
			const guessEff = confidence !== null && confidence < 40 ? 0.5 : guess;
			return [1 - config.slip, guessEff];
		}
		case "incorrect": {
			// A confident miss pulls hard against holding it.
			const slipEff = confidence !== null && confidence >= 80 ? 0.04 : config.slip;
			return [slipEff, 1 - guess];
		}
		case "partial":
			return [0.55, 0.45];
	}
}

// ─── information ─────────────────────────────────────────────────────────────

export function binaryEntropy(p: number): number {
	if (p <= 0 || p >= 1) return 0;
	return -(p * Math.log2(p) + (1 - p) * Math.log2(1 - p));
}

/** I(Y_v; K) for a node held with probability p, under slip s and guess g. */
export function expectedInfoGain(p: number, slip: number, guess: number): number {
	const hit = p * (1 - slip) + (1 - p) * guess;
	const gain = binaryEntropy(hit) - (p * binaryEntropy(1 - slip) + (1 - p) * binaryEntropy(guess));
	return Math.max(0, gain);
}

/** mulberry32 — a tiny deterministic PRNG. */
export function mulberry32(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

// ─── per-component inference ─────────────────────────────────────────────────

interface Component {
	/** Global node indices in topological order. */
	members: number[];
	/** Local parent / child indices, aligned with members. */
	parents: number[][];
	children: number[][];
	/** Exact down-sets (membership per local node) or null above the cap. */
	exactStates: Uint8Array[] | null;
}

function componentsOf(graph: KstGraph): Component[] {
	const n = graph.nodes.length;
	const root = graph.nodes.map((_, i) => i);
	const find = (i: number): number => {
		while (root[i] !== i) {
			root[i] = root[root[i]!]!;
			i = root[i]!;
		}
		return i;
	};
	for (let v = 0; v < n; v++) for (const p of graph.parents[v]!) root[find(v)] = find(p);
	const groups = new Map<number, number[]>();
	for (const v of graph.order) {
		const key = find(v);
		(groups.get(key) ?? groups.set(key, []).get(key)!).push(v);
	}
	const components: Component[] = [];
	for (const members of groups.values()) {
		const local = new Map(members.map((g, i) => [g, i]));
		const parents = members.map((g) => graph.parents[g]!.map((p) => local.get(p)!));
		const children = members.map((g) => graph.children[g]!.map((c) => local.get(c)!));
		components.push({ members, parents, children, exactStates: enumerateDownSets(parents, EXACT_STATE_CAP) });
	}
	return components;
}

/** Every down-set of a topologically ordered component, or null when there
 *  are more than `cap`. */
export function enumerateDownSets(parents: readonly (readonly number[])[], cap: number): Uint8Array[] | null {
	const n = parents.length;
	const states: Uint8Array[] = [];
	const current = new Uint8Array(n);
	let overflow = false;
	const visit = (i: number) => {
		if (overflow) return;
		if (i === n) {
			if (states.length >= cap) {
				overflow = true;
				return;
			}
			states.push(current.slice());
			return;
		}
		current[i] = 0;
		visit(i + 1);
		if (parents[i]!.every((p) => current[p] === 1)) {
			current[i] = 1;
			visit(i + 1);
			current[i] = 0;
		}
	};
	visit(0);
	return overflow ? null : states;
}

interface ComponentBelief {
	/** P(v ∈ K) per local node. */
	marginals: number[];
	entropyBits: number;
}

function exactBelief(states: readonly Uint8Array[], inW: readonly number[], outW: readonly number[]): ComponentBelief {
	const n = inW.length;
	const logIn = inW.map((w) => Math.log(w));
	const logOut = outW.map((w) => Math.log(w));
	const logs = states.map((s) => {
		let total = 0;
		for (let i = 0; i < n; i++) total += s[i] ? logIn[i]! : logOut[i]!;
		return total;
	});
	const max = Math.max(...logs);
	const weights = logs.map((l) => Math.exp(l - max));
	const z = weights.reduce((a, b) => a + b, 0);
	const marginals = new Array<number>(n).fill(0);
	let entropy = 0;
	states.forEach((s, k) => {
		const w = weights[k]! / z;
		if (w > 0) entropy -= w * Math.log2(w);
		for (let i = 0; i < n; i++) if (s[i]) marginals[i]! += w;
	});
	return { marginals, entropyBits: entropy };
}

/** Deterministic heat-bath sampling over down-sets from the product-form
 *  posterior: a node may flip only while the state stays a down-set. */
function particleBelief(component: Component, inW: readonly number[], outW: readonly number[], seed: number): ComponentBelief {
	const n = component.members.length;
	const rng = mulberry32(seed);
	const pIn = inW.map((a, i) => a / (a + outW[i]!));
	const state = new Uint8Array(n);
	const sweep = () => {
		for (let step = 0; step < n; step++) {
			const i = Math.floor(rng() * n);
			const canIn = component.parents[i]!.every((p) => state[p] === 1);
			const canOut = component.children[i]!.every((c) => state[c] === 0);
			if (canIn && canOut) state[i] = rng() < pIn[i]! ? 1 : 0;
		}
	};
	for (let burn = 0; burn < 20; burn++) sweep();
	const counts = new Array<number>(n).fill(0);
	const distinct = new Map<string, number>();
	for (let k = 0; k < PARTICLE_COUNT; k++) {
		sweep();
		let key = "";
		for (let i = 0; i < n; i++) {
			if (state[i]) counts[i]! += 1;
			key += state[i] ? "1" : "0";
		}
		distinct.set(key, (distinct.get(key) ?? 0) + 1);
	}
	let entropy = 0;
	for (const count of distinct.values()) {
		const w = count / PARTICLE_COUNT;
		entropy -= w * Math.log2(w);
	}
	return { marginals: counts.map((c) => c / PARTICLE_COUNT), entropyBits: entropy };
}

interface Belief {
	marginals: number[];
	entropyBits: number;
	mode: KstInferenceMode;
}

function beliefOf(graph: KstGraph, components: readonly Component[], inW: readonly number[], outW: readonly number[]): Belief {
	const marginals = new Array<number>(graph.nodes.length).fill(0);
	let entropy = 0;
	let particle = false;
	components.forEach((component, c) => {
		const localIn = component.members.map((g) => inW[g]!);
		const localOut = component.members.map((g) => outW[g]!);
		const belief = component.exactStates
			? exactBelief(component.exactStates, localIn, localOut)
			: particleBelief(component, localIn, localOut, (KST_SEED + c * 0x9e3779b1) >>> 0);
		if (!component.exactStates) particle = true;
		component.members.forEach((g, i) => (marginals[g] = belief.marginals[i]!));
		entropy += belief.entropyBits;
	});
	const mode: KstInferenceMode = particle ? "particle-belief" : components.length > 1 ? "component-exact" : "exact";
	return { marginals, entropyBits: entropy, mode };
}

// ─── the state ───────────────────────────────────────────────────────────────

export function kstConfigFor(maxQuestions?: number): KstConfig {
	const max = typeof maxQuestions === "number" && Number.isFinite(maxQuestions)
		? Math.min(KST_MAX_QUESTIONS_MAX, Math.max(KST_MAX_QUESTIONS_MIN, Math.round(maxQuestions)))
		: KST_MAX_QUESTIONS_DEFAULT;
	return { ...KST_DEFAULT_CONFIG, maxQuestions: max };
}

/** Longest prerequisite path above each node (roots are layer 0). */
function layersOf(graph: KstGraph): number[] {
	const layer = new Array<number>(graph.nodes.length).fill(0);
	for (const v of graph.order) for (const p of graph.parents[v]!) layer[v] = Math.max(layer[v]!, layer[p]! + 1);
	return layer;
}

/** Ancestors + descendants per node — the tie-break: a central node cuts more. */
function centralityOf(graph: KstGraph): number[] {
	const reach = (start: number, next: number[][]) => {
		const seen = new Set<number>();
		const stack = [...next[start]!];
		while (stack.length > 0) {
			const v = stack.pop()!;
			if (seen.has(v)) continue;
			seen.add(v);
			stack.push(...next[v]!);
		}
		return seen.size;
	};
	return graph.nodes.map((_, v) => reach(v, graph.parents) + reach(v, graph.children));
}

/**
 * The whole KST state from the declared graph and the observation list —
 * pure, deterministic. The graph must already be valid (kstGraphProblems);
 * observations on unknown nodes are ignored.
 */
export function computeKstState(
	nodes: readonly KstNode[],
	edges: readonly KstEdge[],
	observations: readonly KstObservation[],
	config: KstConfig = KST_DEFAULT_CONFIG,
): KstStateSnapshot {
	const graph = buildGraph(nodes, edges);
	const components = componentsOf(graph);
	const index = new Map(graph.nodes.map((n, i) => [n.id, i]));
	const priors = graph.nodes.map((n) => clampPrior(n.prior));
	const inW = [...priors];
	const outW = priors.map((p) => 1 - p);
	const initial = beliefOf(graph, components, inW, outW);
	const asked = new Array<number>(graph.nodes.length).fill(0);
	const applied: KstObservation[] = [];
	for (const obs of observations) {
		const v = index.get(obs.nodeId.trim());
		if (v === undefined) continue;
		const [likeIn, likeOut] = kstLikelihood(obs, config);
		inW[v]! *= likeIn;
		outW[v]! *= likeOut;
		// Renormalize the pair (only the ratio matters) — no underflow.
		const z = inW[v]! + outW[v]!;
		inW[v] = inW[v]! / z;
		outW[v] = outW[v]! / z;
		asked[v]! += 1;
		applied.push(obs);
	}
	const belief = applied.length === 0 ? initial : beliefOf(graph, components, inW, outW);
	const layers = layersOf(graph);
	const centrality = centralityOf(graph);

	const status: KstStatus[] = graph.nodes.map((_, v) => {
		const p = belief.marginals[v]!;
		if (p >= config.heldThreshold) return "held";
		if (p > config.notHeldThreshold) return "unverified";
		return "not_held";
	});
	// The outer fringe: not held, and every prerequisite held — where
	// teaching starts. (An uncertain node there stays "unverified".)
	graph.nodes.forEach((_, v) => {
		if (status[v] === "not_held" && graph.parents[v]!.every((p) => status[p] === "held")) status[v] = "outer_fringe";
	});

	const posteriors: KstNodePosterior[] = graph.nodes.map((node, v) => ({
		nodeId: node.id,
		title: node.title,
		probability: belief.marginals[v]!,
		status: status[v]!,
		expectedInfoGainBits: expectedInfoGain(belief.marginals[v]!, config.slip, config.guessMcq),
		askedCount: asked[v]!,
		layer: layers[v]!,
	}));
	const ids = (s: KstStatus) => graph.order.filter((v) => status[v] === s).map((v) => graph.nodes[v]!.id);

	// Recommend among the uncertain nodes not yet asked twice.
	const candidates = graph.order.filter((v) => status[v] === "unverified" && asked[v]! < KST_MAX_ASKS_PER_NODE);
	const gain = (v: number) => posteriors[v]!.expectedInfoGainBits;
	const best = candidates.reduce((m, v) => Math.max(m, gain(v)), 0);
	const near = candidates.filter((v) => gain(v) >= best - KST_TIE_BITS)
		.sort((a, b) => centrality[b]! - centrality[a]! || gain(b) - gain(a) || a - b);
	const rest = candidates.filter((v) => gain(v) < best - KST_TIE_BITS).sort((a, b) => gain(b) - gain(a) || a - b);
	const recommendedNext = [...near, ...rest].slice(0, 3).map((v) => ({
		nodeId: graph.nodes[v]!.id,
		title: graph.nodes[v]!.title,
		expectedInfoGainBits: gain(v),
		probability: belief.marginals[v]!,
	}));

	const held = ids("held");
	const outerFringe = ids("outer_fringe");
	const unverified = ids("unverified");
	const notHeld = ids("not_held");
	let stopReason: KstStopReason | undefined;
	if (unverified.length === 0) stopReason = outerFringe.length === 0 && notHeld.length === 0 ? "all-resolved" : "frontier-confident";
	else if (applied.length >= config.maxQuestions) stopReason = "max-questions";
	else if (recommendedNext.length === 0 || best < config.minInfoGainBits) stopReason = "low-info-gain";

	return {
		nodes: graph.nodes.map((n, v) => ({ ...n, prior: priors[v] })),
		edges: graph.edges,
		observations: applied,
		config,
		inferenceMode: belief.mode,
		initialEntropyBits: initial.entropyBits,
		currentEntropyBits: belief.entropyBits,
		posteriors,
		held,
		outerFringe,
		unverified,
		notHeld,
		recommendedNext: stopReason ? [] : recommendedNext,
		shouldStop: stopReason !== undefined,
		...(stopReason ? { stopReason } : {}),
	};
}

/** How much of the initial uncertainty the answers removed (0–100). */
export function entropyReductionPct(snapshot: Pick<KstStateSnapshot, "initialEntropyBits" | "currentEntropyBits">): number {
	if (snapshot.initialEntropyBits <= 1e-9) return 0;
	const pct = (100 * (snapshot.initialEntropyBits - snapshot.currentEntropyBits)) / snapshot.initialEntropyBits;
	return Math.max(0, Math.min(100, Math.round(pct)));
}
