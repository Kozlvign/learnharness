/**
 * FIRe, knockout and centrality (fork feature, docs/questions-and-mastery.md,
 * "Implicit repetition and centrality"). Pure, deterministic, browser-safe.
 *
 *  - Fractional implicit repetition (FIRe): an advanced independent success
 *    credits the prerequisites it rests on, up to four levels up. Each edge
 *    carries an encompassing weight by where it comes from (a plan tree, a
 *    reasoning chain, an Atlas `requires` edge); a path's weight is the
 *    product of its edges', paths under 5% are dropped, and the paths that
 *    reach one prerequisite combine as a noisy-OR capped at 65% (implicit
 *    credit never stands in for direct evidence). The credit moves the
 *    freshness anchor by that share of the stability and, on a proficient
 *    prerequisite reviewed after real spacing, grows the stability by at
 *    most 20%. It never changes a stage, and never reaches an entity with an
 *    open gap or a regression.
 *  - Knockout (the other hand): a structural miss, a regression from
 *    proficient or mastered, or a newly opened gap on a prerequisite raises
 *    `prereqAlertAt` on what builds on it (two levels down) and caps their
 *    stability (5 days one level down, 10 two levels down), so they come
 *    back for a check soon. No stage moves. An independent calibrated
 *    success on the dependent, or the prerequisite's own recovery, clears it.
 *  - Centrality: how many entities build on one sets the retrievability it
 *    is kept at (dynamic R target): fundamentals fresh from 94% and due
 *    below 86%, intermediate ones 90%/78%, leaves 85%/72%. An entity outside
 *    the DAG keeps the default 90%/78%.
 *
 * Soft hooks for other features: `computeFireWeights`, `centralityProfileOf`
 * and `retrievabilityTargetsOf` take any DAG and touch no state.
 */

import { stageRank, type MasteryEntityState, type MasteryEvent } from "./contract.ts";
import { outDegreeOf, type MasteryDag, type MasteryDagEdgeKind } from "./dag.ts";
import { DAY_MS, isSpaced, RETRIEVABILITY_AGING_MIN, RETRIEVABILITY_FRESH_MIN, stabilityOf } from "./freshness.ts";
import { FSRS_STABILITY_MAX_DAYS } from "./fsrs.ts";

// ─── FIRe ───────────────────────────────────────────────────────────────────

/** The encompassing weight of an edge, by where it comes from. */
export const FIRE_EDGE_WEIGHT_BY_KIND: Readonly<Record<MasteryDagEdgeKind, number>> = {
	/** A direct dependency inside one plan. */
	"plan-tree": 0.55,
	/** A premise of a reasoning chain's conclusion (the knowledge graph). */
	"graph-chain": 0.5,
	/** The macro boundary between two plans of an Atlas. */
	"atlas-requires": 0.35,
};
/** The weight of an edge with no kind (stored before kinds existed). */
export const FIRE_DEFAULT_EDGE_WEIGHT = 0.5;
/** How many levels up a success credits. */
export const FIRE_MAX_DEPTH = 4;
/** Paths lighter than this are dropped. */
export const FIRE_MIN_PROPAGATED_WEIGHT = 0.05;
/** The combined credit never exceeds this share. */
export const FIRE_MAX_COMBINED_WEIGHT = 0.65;
/** At full weight and maturity, a spaced credit grows the stability by this share. */
export const FIRE_STABILITY_BONUS_MAX_SHARE = 0.2;
/** The maturity (elapsed / stability) a spaced credit counts with, at least… */
export const FIRE_STABILITY_MATURITY_MIN = 0.15;
/** …and at most. */
export const FIRE_STABILITY_MATURITY_MAX = 1;
/** Path expansions per call: bounds the replay on very dense DAGs. */
export const FIRE_PATH_BUDGET = 20_000;

function edgeId(from: string, to: string): string {
	return `${from}\u0000${to}`;
}

/** The weight of the edge `from` (a prerequisite) → `to` in `dag`. */
export function fireEdgeWeight(dag: Pick<MasteryDag, "edgeWeights" | "edgeKinds">, from: string, to: string): number {
	const id = edgeId(from, to);
	const weight = dag.edgeWeights?.get(id);
	if (typeof weight === "number" && weight > 0 && weight <= 1) return weight;
	const kind = dag.edgeKinds?.get(id);
	return kind ? FIRE_EDGE_WEIGHT_BY_KIND[kind] : FIRE_DEFAULT_EDGE_WEIGHT;
}

/** What the propagation reads: prerequisites, and the weight of each edge. */
export interface FireGraph {
	prerequisitesOf(key: string): readonly string[];
	/** Defaults to `FIRE_DEFAULT_EDGE_WEIGHT`. */
	edgeWeightOf?(from: string, to: string): number;
}

export function fireGraphOf(dag: MasteryDag): FireGraph {
	return {
		prerequisitesOf: (key) => dag.prerequisites.get(key) ?? [],
		edgeWeightOf: (from, to) => fireEdgeWeight(dag, from, to),
	};
}

export interface FireCredit {
	/** The combined share, in (0, FIRE_MAX_COMBINED_WEIGHT]. */
	weight: number;
	/** The shortest distance it was reached at. */
	depth: number;
	/** How many paths reached it. */
	paths: number;
}

export interface FireOptions {
	maxDepth?: number;
	minWeight?: number;
	cap?: number;
}

/**
 * The prerequisites a success on `starts` credits, with their combined
 * weight: every simple path up to `maxDepth` levels (no entity twice on a
 * path), the product of its edges' weights, paths under `minWeight`
 * dropped, the paths to one entity combined as 1 − Π(1 − w), capped. Never
 * one of `starts`. Deterministic (the input order).
 */
export function computeFireWeights(starts: readonly string[], graph: FireGraph, options: FireOptions = {}): Map<string, FireCredit> {
	const maxDepth = options.maxDepth ?? FIRE_MAX_DEPTH;
	const minWeight = options.minWeight ?? FIRE_MIN_PROPAGATED_WEIGHT;
	const cap = options.cap ?? FIRE_MAX_COMBINED_WEIGHT;
	const own = new Set(starts);
	const misses = new Map<string, { miss: number; depth: number; paths: number }>();
	let budget = FIRE_PATH_BUDGET;
	const weightOf = (from: string, to: string): number => {
		const weight = graph.edgeWeightOf ? graph.edgeWeightOf(from, to) : FIRE_DEFAULT_EDGE_WEIGHT;
		return Number.isFinite(weight) && weight > 0 ? Math.min(1, weight) : 0;
	};
	const walk = (key: string, weight: number, depth: number, onPath: Set<string>) => {
		if (depth >= maxDepth) return;
		for (const parent of graph.prerequisitesOf(key)) {
			if (budget <= 0) return;
			if (onPath.has(parent)) continue;
			budget -= 1;
			const next = weight * weightOf(parent, key);
			if (next < minWeight) continue;
			if (!own.has(parent)) {
				const entry = misses.get(parent);
				if (entry) {
					entry.miss *= 1 - next;
					entry.depth = Math.min(entry.depth, depth + 1);
					entry.paths += 1;
				} else {
					misses.set(parent, { miss: 1 - next, depth: depth + 1, paths: 1 });
				}
			}
			onPath.add(parent);
			walk(parent, next, depth + 1, onPath);
			onPath.delete(parent);
		}
	};
	for (const start of own) walk(start, 1, 0, new Set([start]));
	const out = new Map<string, FireCredit>();
	for (const [key, entry] of misses) {
		const weight = Math.min(cap, 1 - entry.miss);
		if (weight > 0) out.set(key, { weight: Math.round(weight * 10_000) / 10_000, depth: entry.depth, paths: entry.paths });
	}
	return out;
}

/** Alias kept for readers of the plan's vocabulary. */
export const computeFirePaths = computeFireWeights;

/**
 * A prerequisite's state after an implicit credit of `weight` at `atIso`,
 * or null when nothing changes. Only entities familiar or above, with no
 * open gap and no regression, are credited. The anchor moves by
 * `weight × stability` (never past the success); a proficient or mastered
 * prerequisite credited after real spacing (`isSpaced` from its anchor)
 * also grows its stability by up to `FIRE_STABILITY_BONUS_MAX_SHARE ×
 * weight`, scaled by how mature the memory was. The stage never changes.
 */
export function applyFireImplicitCredit(
	state: MasteryEntityState,
	atIso: string,
	weight: number,
	options: { dayKeyOf?: (ms: number) => string } = {},
): MasteryEntityState | null {
	if (!(weight > 0)) return null;
	if (stageRank(state.stage) < stageRank("familiar")) return null;
	if (state.openGaps.length > 0 || state.regressedAt !== null) return null;
	const stability = stabilityOf(state);
	if (!state.freshnessAnchorAt || stability === null) return null;
	const anchor = Date.parse(state.freshnessAnchorAt);
	const at = Date.parse(atIso);
	if (!Number.isFinite(anchor) || !Number.isFinite(at) || at <= anchor) return null;
	const extended = Math.min(at, anchor + weight * stability * DAY_MS);
	if (extended <= anchor) return null;
	const next: MasteryEntityState = { ...state, freshnessAnchorAt: new Date(extended).toISOString(), implicitRefreshAt: atIso };
	if (stageRank(state.stage) >= stageRank("proficient") && isSpaced(state.freshnessAnchorAt, atIso, options.dayKeyOf)) {
		const elapsedDays = (at - anchor) / DAY_MS;
		const maturity = Math.min(FIRE_STABILITY_MATURITY_MAX, Math.max(FIRE_STABILITY_MATURITY_MIN, elapsedDays / stability));
		const grown = Math.min(FSRS_STABILITY_MAX_DAYS, stability * (1 + FIRE_STABILITY_BONUS_MAX_SHARE * weight * maturity));
		const rounded = Math.round(grown * 100) / 100;
		if (rounded > stability) {
			next.stabilityDays = rounded;
			next.halfLifeDays = rounded;
		}
	}
	return next;
}

// ─── knockout ───────────────────────────────────────────────────────────────

/** How many levels down a knocked-out prerequisite alerts. */
export const KNOCKOUT_MAX_DEPTH = 2;
/** The stability cap on an alerted dependent, by distance (1, 2). */
export const KNOCKOUT_STABILITY_CAP_DAYS: readonly number[] = [5, 10];

/** Whether an event knocks out a prerequisite: a structural miss, a
 *  regression from proficient or mastered, or a newly opened gap. */
export function knockoutTriggered(
	event: Pick<MasteryEvent, "outcome" | "missClass">,
	before: Pick<MasteryEntityState, "stage" | "openGaps">,
	after: Pick<MasteryEntityState, "stage" | "openGaps">,
): boolean {
	if (event.outcome === "incorrect" && event.missClass === "structural") return true;
	if (stageRank(before.stage) >= stageRank("proficient") && stageRank(after.stage) < stageRank(before.stage)) return true;
	return after.openGaps.some((gap) => !before.openGaps.includes(gap));
}

/** Whether a knocked-out prerequisite recovered: back at its peak stage
 *  (no regression) with no open gap, after a regression or a gap. */
export function knockoutRecovered(
	before: Pick<MasteryEntityState, "regressedAt" | "openGaps">,
	after: Pick<MasteryEntityState, "regressedAt" | "openGaps">,
): boolean {
	if (after.regressedAt !== null || after.openGaps.length > 0) return false;
	return before.regressedAt !== null || before.openGaps.length > 0;
}

/** The dependents a knockout of `key` reaches, each at its nearest distance
 *  (at most `maxDepth`), never `key`. */
export function knockoutTargets(key: string, dependentsOf: (key: string) => readonly string[], maxDepth = KNOCKOUT_MAX_DEPTH): Map<string, number> {
	const out = new Map<string, number>();
	const seen = new Set<string>([key]);
	let frontier = [key];
	for (let depth = 1; depth <= maxDepth && frontier.length > 0; depth++) {
		const next: string[] = [];
		for (const current of frontier) {
			for (const child of dependentsOf(current)) {
				if (seen.has(child)) continue;
				seen.add(child);
				out.set(child, depth);
				next.push(child);
			}
		}
		frontier = next;
	}
	return out;
}

/** A dependent's state after its prerequisite `sourceKey` was knocked out
 *  `depth` levels up, or null for an entity not started (nothing to warn). */
export function applyKnockout(state: MasteryEntityState, atIso: string, sourceKey: string, depth: number): MasteryEntityState | null {
	if (state.stage === "not_started") return null;
	const next: MasteryEntityState = { ...state, prereqAlertAt: atIso, prereqAlertSource: sourceKey, prereqAlertDepth: depth };
	const cap = KNOCKOUT_STABILITY_CAP_DAYS[depth - 1] ?? KNOCKOUT_STABILITY_CAP_DAYS.at(-1)!;
	if (stageRank(state.stage) >= stageRank("familiar")) {
		if (typeof next.stabilityDays === "number") next.stabilityDays = Math.min(next.stabilityDays, cap);
		if (typeof next.halfLifeDays === "number") next.halfLifeDays = Math.min(next.halfLifeDays, cap);
	}
	return next;
}

/** The state with its prerequisite alert cleared (when it has one, and,
 *  with `sourceKey`, only when that prerequisite raised it). */
export function clearPrereqAlert(state: MasteryEntityState, sourceKey?: string): MasteryEntityState | null {
	if (!state.prereqAlertAt) return null;
	if (sourceKey !== undefined && state.prereqAlertSource !== sourceKey) return null;
	return { ...state, prereqAlertAt: null, prereqAlertSource: null, prereqAlertDepth: null };
}

// ─── centrality and dynamic R targets ───────────────────────────────────────

export const CENTRALITY_TIERS = ["fundamental", "intermediate", "leaf"] as const;
export type CentralityTier = (typeof CENTRALITY_TIERS)[number];

/** The retrievability an entity is kept at: fresh from `freshMin`, due
 *  below `dueBelow`. */
export const CENTRALITY_R_TARGETS: Readonly<Record<CentralityTier, { freshMin: number; dueBelow: number }>> = {
	fundamental: { freshMin: 0.94, dueBelow: 0.86 },
	intermediate: { freshMin: 0.9, dueBelow: 0.78 },
	leaf: { freshMin: 0.85, dueBelow: 0.72 },
};
/** Outside the DAG: the default bands. */
export const DEFAULT_R_TARGETS = { freshMin: RETRIEVABILITY_FRESH_MIN, dueBelow: RETRIEVABILITY_AGING_MIN } as const;

/** A fundamental: at least this many direct dependents… */
export const CENTRALITY_FUNDAMENTAL_MIN_DIRECT = 2;
/** …or this many transitive ones. */
export const CENTRALITY_FUNDAMENTAL_MIN_TRANSITIVE = 3;

export interface RetrievabilityTargets {
	/** Null outside the DAG (no prerequisite, no dependent). */
	tier: CentralityTier | null;
	freshMin: number;
	dueBelow: number;
}

export interface CentralityProfile extends RetrievabilityTargets {
	directDependents: number;
	transitiveDependents: number;
}

const PROFILE_CACHE = new WeakMap<MasteryDag, Map<string, CentralityProfile>>();

/** Where `key` sits in the DAG and the retrievability it is kept at. Cached
 *  per DAG (DAGs are immutable once built). */
export function centralityProfileOf(dag: MasteryDag | null | undefined, key: string): CentralityProfile {
	if (!dag) return { tier: null, ...DEFAULT_R_TARGETS, directDependents: 0, transitiveDependents: 0 };
	let cache = PROFILE_CACHE.get(dag);
	if (!cache) {
		cache = new Map();
		PROFILE_CACHE.set(dag, cache);
	}
	const cached = cache.get(key);
	if (cached) return cached;
	const degree = outDegreeOf(dag, key);
	const hasPrerequisites = (dag.prerequisites.get(key) ?? []).some((other) => other !== key);
	let tier: CentralityTier | null;
	if (degree.direct >= CENTRALITY_FUNDAMENTAL_MIN_DIRECT || degree.transitive >= CENTRALITY_FUNDAMENTAL_MIN_TRANSITIVE) tier = "fundamental";
	else if (degree.direct >= 1 || degree.transitive >= 1) tier = "intermediate";
	else if (hasPrerequisites) tier = "leaf";
	else tier = null;
	const targets = tier ? CENTRALITY_R_TARGETS[tier] : DEFAULT_R_TARGETS;
	const profile: CentralityProfile = {
		tier,
		freshMin: targets.freshMin,
		dueBelow: targets.dueBelow,
		directDependents: degree.direct,
		transitiveDependents: degree.transitive,
	};
	cache.set(key, profile);
	return profile;
}

/** The retrievability targets of `key` (the default bands without a DAG). */
export function retrievabilityTargetsOf(dag: MasteryDag | null | undefined, key: string): RetrievabilityTargets {
	const { tier, freshMin, dueBelow } = centralityProfileOf(dag, key);
	return { tier, freshMin, dueBelow };
}
