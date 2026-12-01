/**
 * Multi-plan Atlas contracts — a living two-level curriculum map inside a course.
 *
 * Pure types + constants safe everywhere (server, browser, tests).
 * When an Atlas exists on a ChatRecord, `record.tree` always mirrors the active
 * plan's crystallized `PlanTree` (or is omitted while the active plan is a seed),
 * preserving full backwards compatibility with single-plan sessions and consumers.
 */
import type { PlanTree } from "./plan.ts";

/** Polymorphic role of a plan inside a course Atlas. */
export const PLAN_KINDS = ["spine", "bridge", "lens", "satellite", "synthesis"] as const;
export type PlanKind = (typeof PLAN_KINDS)[number];

/** Depth / rigor temperament chosen per plan. */
export const PLAN_DEPTHS = ["fast", "standard", "rigorous", "applied", "exploratory"] as const;
export type PlanDepth = (typeof PLAN_DEPTHS)[number];

/** Honest lifecycle state of a plan inside the Atlas. */
export const PLAN_LIFECYCLES = ["seed", "active", "paused", "consolidated", "optional"] as const;
export type PlanLifecycle = (typeof PLAN_LIFECYCLES)[number];

/** Directed macro relationship between two plans in the Atlas DAG. */
export const ATLAS_EDGE_RELATIONS = ["requires", "enriches", "bridges", "synthesizes"] as const;
export type AtlasEdgeRelation = (typeof ATLAS_EDGE_RELATIONS)[number];

/** Boundary balance written when closing or pausing a plan (macro C4 / A6). */
export interface PlanHandover {
	/** Ideas that now feel self-evident / solidly held. */
	solid: string[];
	/** Gap slugs or fragile points still needing delayed re-checks (L4 / C3). */
	fragileGaps: string[];
	/** Key unifying insights ("clicks") that collapsed loose facts into structure. */
	clicks: string[];
	/** How what happened in this plan reshapes or compresses upcoming seed plans. */
	impactOnNext?: string;
	updatedAt: string;
}

/** One plan inside a CourseAtlas — carries its manifesto and optional crystallized micro DAG. */
export interface AtlasPlan {
	/** Permanent lowercase slug (a-z, 0-9, hyphens/underscores). */
	id: string;
	/** Short human-readable title. */
	title: string;
	/** Structural role of this plan inside the course. */
	kind: PlanKind;
	/** Pedagogical depth / rigor level for this plan. */
	depth: PlanDepth;
	/** Lifecycle status (seed = blueprint not yet crystallized with plan_init). */
	status: PlanLifecycle;
	/** Self-evidence goal: what will feel obviously true when this plan closes. */
	goal: string;
	/** Optional perspective / lens description (e.g., "ε-δ proofs and counterexamples"). */
	lens?: string;
	/** Exact source slices covered by this plan (e.g., "Stewart §§2.1–2.8, pp. 82–165"). */
	sources?: string[];
	/** Boundary assumptions expected from earlier plans or background. */
	prerequisites?: string[];
	/** Capabilities or later plans unlocked when this plan lands. */
	unlocks?: string[];
	/** What closes this plan (e.g., cumulative exam, rung 5 challenges, mini-project). */
	closingCriteria?: string;
	/** Crystallized micro dependency DAG; absent while the plan is still a seed. */
	tree?: PlanTree;
	/** Latest boundary balance recorded when closing or pausing this plan. */
	handover?: PlanHandover;
	createdAt: string;
	updatedAt: string;
}

/** Directed edge in the macro Atlas DAG (`from` precedes/feeds `to`). */
export interface AtlasEdge {
	from: string;
	to: string;
	relation: AtlasEdgeRelation;
}

/** Course-wide symbol convention (rule E9 — compaction-proof). */
export interface CourseSymbol {
	symbol: string;
	meaning: string;
	introducedInPlanId?: string;
}

/** The session's living multi-plan curriculum Atlas. */
export interface CourseAtlas {
	title: string;
	overview: string;
	activePlanId: string;
	plans: AtlasPlan[];
	edges: AtlasEdge[];
	symbols?: CourseSymbol[];
	/** Monotonic mutation counter for UI reactivity. */
	version: number;
	updatedAt: string;
}

/** Frozen snapshot emitted inline in the chat transcript when the Atlas is created or restructured. */
export interface AtlasBlockPlanSummary {
	id: string;
	title: string;
	kind: PlanKind;
	depth: PlanDepth;
	status: PlanLifecycle;
	goal: string;
	nodeCount: number;
	sources?: string[];
}

export interface AtlasBlockData {
	kind: "created" | "updated";
	at: string;
	title: string;
	overview: string;
	activePlanId: string;
	plans: AtlasBlockPlanSummary[];
	edges: AtlasEdge[];
	changeSummary?: string;
}

/** Details payload carried by an `atlas-focus` transition marker. */
export interface AtlasFocusDetails {
	planId: string;
	planTitle: string;
	previousPlanId?: string;
	previousPlanTitle?: string;
	isSeed: boolean;
	depth: PlanDepth;
	unmetPrerequisites: Array<{ id: string; title: string; status: PlanLifecycle }>;
}

/** Derived, transcript-backed honest metrics for a single plan in the Atlas. */
export interface DerivedAtlasPlanProgress {
	planId: string;
	crystallized: boolean;
	totalNodes: number;
	visitedNodes: number;
	currentNodeId: string | null;
	visitedNodeIds: ReadonlySet<string>;
	highestRung: number | null;
	questionCount: number;
	openGaps: string[];
	repairedGaps: string[];
}
