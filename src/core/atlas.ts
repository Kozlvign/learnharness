/**
 * Pure, validated multi-plan Atlas operations, honest progress derivation, and
 * learner consent folding.
 *
 * Browser-safe (no Node builtins, no fs, no network). Every mutator returns a
 * fresh immutable CourseAtlas and throws AtlasError with an agent-readable
 * diagnostic on invalid input.
 */
import { healEncodedArguments } from "./argument-heal.ts";
import {
	ATLAS_EDGE_RELATIONS,
	PLAN_DEPTHS,
	PLAN_KINDS,
	PLAN_LIFECYCLES,
	type AtlasBlockData,
	type AtlasEdge,
	type AtlasEdgeRelation,
	type AtlasPlan,
	type CourseAtlas,
	type CourseSymbol,
	type DerivedAtlasPlanProgress,
	type PlanDepth,
	type PlanHandover,
	type PlanKind,
	type PlanLifecycle,
} from "./contracts/atlas.ts";
import { derivePlanStatuses, derivePlanStatusesLh, type PlanTree } from "./contracts/plan.ts";
import type { LhMessage } from "./native-messages.ts";
import { posedPluginQuestionOfPart } from "./tool-parts.ts";
import { readPluginQuestionMessageAnnotation } from "./plugin-questions.ts";
import { isTeachQuestionTool } from "./question-core.ts";
import { createTree, PlanTreeError } from "./plan-tree.ts";
// Fork: mastery ledger silent verdict for free-response explain checks (docs/questions-and-mastery.md — M5).
import { CHECK_VERDICT_TOOL, parseCheckVerdictDetails, type CheckVerdict } from "./mastery/contract.ts";

export const ATLAS_INIT_TOOL = "atlas_init";
export const ATLAS_MUTATE_TOOL = "atlas_mutate";
export const ATLAS_SLUG_RE = /^[a-z0-9]+([_-][a-z0-9]+)*$/;

export class AtlasError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "AtlasError";
	}
}

export interface AtlasPlanSeedInput {
	id: string;
	title: string;
	kind: PlanKind;
	depth?: PlanDepth;
	status?: PlanLifecycle;
	goal: string;
	lens?: string;
	sources?: string[];
	prerequisites?: string[];
	unlocks?: string[];
	closingCriteria?: string;
	tree?: PlanTree;
}

export interface CreateAtlasInput {
	title: string;
	overview: string;
	activePlanId: string;
	plans: readonly AtlasPlanSeedInput[];
	edges?: readonly AtlasEdge[];
	symbols?: readonly CourseSymbol[];
	/** Existing single-plan tree adopted into a named plan when migrating. */
	adoptExistingTree?: { planId: string; tree: PlanTree };
	now?: string;
}

// ─── validation helpers ──────────────────────────────────────────────────────

function cleanList(items: readonly string[] | undefined): string[] | undefined {
	if (!items) return undefined;
	const out = items.map((item) => item.trim()).filter(Boolean);
	return out.length > 0 ? out : undefined;
}

function cleanOptionalText(value: string | undefined): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

export function isPlanKind(value: unknown): value is PlanKind {
	return typeof value === "string" && (PLAN_KINDS as readonly string[]).includes(value);
}

export function isPlanDepth(value: unknown): value is PlanDepth {
	return typeof value === "string" && (PLAN_DEPTHS as readonly string[]).includes(value);
}

export function isPlanLifecycle(value: unknown): value is PlanLifecycle {
	return typeof value === "string" && (PLAN_LIFECYCLES as readonly string[]).includes(value);
}

export function isAtlasEdgeRelation(value: unknown): value is AtlasEdgeRelation {
	return typeof value === "string" && (ATLAS_EDGE_RELATIONS as readonly string[]).includes(value);
}

function normalizePlanInput(input: AtlasPlanSeedInput, now: string, isActive: boolean): AtlasPlan {
	const id = typeof input.id === "string" ? input.id.trim() : "";
	if (!ATLAS_SLUG_RE.test(id)) {
		throw new AtlasError(`Plan id "${id}" must be a lowercase slug (a-z, 0-9, hyphens or underscores, e.g. "limits-continuity").`);
	}
	const title = typeof input.title === "string" ? input.title.trim() : "";
	if (!title) throw new AtlasError(`Plan "${id}" needs a non-empty title.`);
	const goal = typeof input.goal === "string" ? input.goal.trim() : "";
	if (!goal) throw new AtlasError(`Plan "${id}" needs a non-empty goal stating what will feel obviously true.`);
	if (!isPlanKind(input.kind)) {
		throw new AtlasError(`Plan "${id}" has invalid kind "${String(input.kind)}". Use one of: ${PLAN_KINDS.join(", ")}.`);
	}
	const depth: PlanDepth = input.depth ?? "standard";
	if (!isPlanDepth(depth)) {
		throw new AtlasError(`Plan "${id}" has invalid depth "${String(depth)}". Use one of: ${PLAN_DEPTHS.join(", ")}.`);
	}
	const defaultStatus: PlanLifecycle = input.tree ? (isActive ? "active" : "paused") : "seed";
	const status: PlanLifecycle = input.status ?? defaultStatus;
	if (!isPlanLifecycle(status)) {
		throw new AtlasError(`Plan "${id}" has invalid status "${String(status)}". Use one of: ${PLAN_LIFECYCLES.join(", ")}.`);
	}
	const lens = cleanOptionalText(input.lens);
	const sources = cleanList(input.sources);
	const prerequisites = cleanList(input.prerequisites);
	const unlocks = cleanList(input.unlocks);
	const closingCriteria = cleanOptionalText(input.closingCriteria);
	return {
		id,
		title,
		kind: input.kind,
		depth,
		status,
		goal,
		...(lens ? { lens } : {}),
		...(sources ? { sources } : {}),
		...(prerequisites ? { prerequisites } : {}),
		...(unlocks ? { unlocks } : {}),
		...(closingCriteria ? { closingCriteria } : {}),
		...(input.tree ? { tree: input.tree } : {}),
		createdAt: now,
		updatedAt: now,
	};
}

function createsCycle(edges: readonly AtlasEdge[], from: string, to: string): boolean {
	const adj = new Map<string, string[]>();
	for (const e of edges) {
		const list = adj.get(e.from);
		if (list) list.push(e.to);
		else adj.set(e.from, [e.to]);
	}
	const stack = [to];
	const seen = new Set<string>();
	while (stack.length > 0) {
		const current = stack.pop()!;
		if (current === from) return true;
		if (seen.has(current)) continue;
		seen.add(current);
		for (const next of adj.get(current) ?? []) stack.push(next);
	}
	return false;
}

export function validateAtlasEdges(plans: readonly AtlasPlan[], edges: readonly AtlasEdge[]): AtlasEdge[] {
	const ids = new Set(plans.map((p) => p.id));
	const accepted: AtlasEdge[] = [];
	for (const edge of edges) {
		const from = typeof edge.from === "string" ? edge.from.trim() : "";
		const to = typeof edge.to === "string" ? edge.to.trim() : "";
		const relation: AtlasEdgeRelation = edge.relation ?? "requires";
		if (!ids.has(from)) throw new AtlasError(`Atlas edge \`from\` references unknown plan id "${from}".`);
		if (!ids.has(to)) throw new AtlasError(`Atlas edge \`to\` references unknown plan id "${to}".`);
		if (!isAtlasEdgeRelation(relation)) {
			throw new AtlasError(`Atlas edge "${from}" -> "${to}" has invalid relation "${String(relation)}". Use one of: ${ATLAS_EDGE_RELATIONS.join(", ")}.`);
		}
		if (from === to) throw new AtlasError(`Atlas edge "${from}" -> "${to}" is a self-loop.`);
		if (accepted.some((e) => e.from === from && e.to === to)) {
			throw new AtlasError(`Duplicate Atlas edge "${from}" -> "${to}".`);
		}
		if (createsCycle(accepted, from, to)) {
			throw new AtlasError(`Atlas edge "${from}" -> "${to}" creates a cycle — the Atlas macro map must be a DAG.`);
		}
		accepted.push({ from, to, relation });
	}
	return accepted;
}

function normalizeSymbols(symbols: readonly CourseSymbol[] | undefined, validPlanIds: ReadonlySet<string>): CourseSymbol[] | undefined {
	if (!symbols || symbols.length === 0) return undefined;
	const bySymbol = new Map<string, CourseSymbol>();
	for (const entry of symbols) {
		const symbol = typeof entry.symbol === "string" ? entry.symbol.trim() : "";
		const meaning = typeof entry.meaning === "string" ? entry.meaning.trim() : "";
		if (!symbol || !meaning) {
			throw new AtlasError("Every symbol convention requires non-empty `symbol` and `meaning`.");
		}
		const introduced = entry.introducedInPlanId?.trim();
		if (introduced && !validPlanIds.has(introduced)) {
			throw new AtlasError(`Symbol "${symbol}" references unknown plan id "${introduced}".`);
		}
		bySymbol.set(symbol, {
			symbol,
			meaning,
			...(introduced ? { introducedInPlanId: introduced } : {}),
		});
	}
	return [...bySymbol.values()];
}

// ─── pure immutable Atlas operations ─────────────────────────────────────────

export function createAtlas(input: CreateAtlasInput): CourseAtlas {
	const now = input.now ?? new Date().toISOString();
	const title = typeof input.title === "string" ? input.title.trim() : "";
	if (!title) throw new AtlasError("Atlas requires a non-empty `title`.");
	const overview = typeof input.overview === "string" ? input.overview.trim() : "";
	if (!overview) throw new AtlasError("Atlas requires a non-empty `overview`.");
	if (!Array.isArray(input.plans) || input.plans.length < 2) {
		throw new AtlasError("An Atlas must contain at least 2 plans (use plan_init alone for a single-plan session).");
	}
	if (input.plans.length > 16) {
		throw new AtlasError("An Atlas can contain at most 16 plans — group smaller sections into coherent arcs.");
	}
	const seen = new Set<string>();
	const plans: AtlasPlan[] = [];
	for (const raw of input.plans) {
		const adoptedTree = input.adoptExistingTree && input.adoptExistingTree.planId === raw.id.trim()
			? input.adoptExistingTree.tree
			: raw.tree;
		const plan = normalizePlanInput(
			{ ...raw, ...(adoptedTree ? { tree: adoptedTree } : {}) },
			now,
			raw.id.trim() === input.activePlanId.trim(),
		);
		if (seen.has(plan.id)) throw new AtlasError(`Duplicate plan id "${plan.id}".`);
		seen.add(plan.id);
		plans.push(plan);
	}
	if (input.adoptExistingTree && !seen.has(input.adoptExistingTree.planId)) {
		throw new AtlasError(`adoptExistingTreeIntoPlanId "${input.adoptExistingTree.planId}" matches no plan in this Atlas.`);
	}
	const activePlanId = input.activePlanId.trim();
	if (!seen.has(activePlanId)) {
		throw new AtlasError(`activePlanId "${activePlanId}" matches no plan in this Atlas.`);
	}
	const edges = validateAtlasEdges(plans, input.edges ?? []);
	const symbols = normalizeSymbols(input.symbols, seen);
	return {
		title,
		overview,
		activePlanId,
		plans,
		edges,
		...(symbols ? { symbols } : {}),
		version: 1,
		updatedAt: now,
	};
}

export function activeAtlasPlan(atlas: CourseAtlas): AtlasPlan | undefined {
	return atlas.plans.find((p) => p.id === atlas.activePlanId);
}

export function getAtlasPlan(atlas: CourseAtlas, planId: string): AtlasPlan | undefined {
	return atlas.plans.find((p) => p.id === planId);
}

export function setAtlasPlanTree(atlas: CourseAtlas, planId: string, tree: PlanTree, now: string = new Date().toISOString()): CourseAtlas {
	const idx = atlas.plans.findIndex((p) => p.id === planId);
	if (idx < 0) throw new AtlasError(`Unknown plan id "${planId}".`);
	const current = atlas.plans[idx]!;
	const nextStatus: PlanLifecycle =
		current.status === "seed" || current.status === "optional"
			? (planId === atlas.activePlanId ? "active" : "paused")
			: current.status;
	const updated: AtlasPlan = {
		...current,
		tree,
		status: nextStatus,
		updatedAt: now,
	};
	const plans = atlas.plans.map((p, i) => (i === idx ? updated : p));
	return { ...atlas, plans, version: atlas.version + 1, updatedAt: now };
}

export function addPlanToAtlas(
	atlas: CourseAtlas,
	planInput: AtlasPlanSeedInput,
	extraEdges: readonly AtlasEdge[] = [],
	opts: { activate?: boolean; now?: string } = {},
): CourseAtlas {
	const now = opts.now ?? new Date().toISOString();
	if (atlas.plans.length >= 16) {
		throw new AtlasError("This Atlas already has the maximum of 16 plans.");
	}
	const plan = normalizePlanInput(planInput, now, opts.activate === true);
	if (atlas.plans.some((p) => p.id === plan.id)) {
		throw new AtlasError(`Plan id "${plan.id}" already exists in this Atlas.`);
	}
	const plans = [...atlas.plans, plan];
	const edges = validateAtlasEdges(plans, [...atlas.edges, ...extraEdges]);
	const nextActive = opts.activate ? plan.id : atlas.activePlanId;
	const adjustedPlans = opts.activate
		? plans.map((p) =>
			p.id === atlas.activePlanId && p.status === "active"
				? { ...p, status: "paused" as const, updatedAt: now }
				: p,
		)
		: plans;
	return {
		...atlas,
		activePlanId: nextActive,
		plans: adjustedPlans,
		edges,
		version: atlas.version + 1,
		updatedAt: now,
	};
}

export function splitAtlasPlan(
	atlas: CourseAtlas,
	targetPlanId: string,
	replacements: readonly AtlasPlanSeedInput[],
	newEdges: readonly AtlasEdge[] = [],
	opts: { activePlanId?: string; now?: string } = {},
): CourseAtlas {
	const now = opts.now ?? new Date().toISOString();
	const targetIdx = atlas.plans.findIndex((p) => p.id === targetPlanId);
	if (targetIdx < 0) throw new AtlasError(`Cannot split unknown plan "${targetPlanId}".`);
	const target = atlas.plans[targetIdx]!;
	if (replacements.length < 2) throw new AtlasError("split_plan requires at least 2 replacement plans.");
	const remaining = atlas.plans.filter((p) => p.id !== targetPlanId);
	if (remaining.length + replacements.length > 16) {
		throw new AtlasError("Splitting would exceed the 16-plan Atlas limit.");
	}
	const existingIds = new Set(remaining.map((p) => p.id));
	const nextActive = opts.activePlanId?.trim()
		|| (atlas.activePlanId === targetPlanId ? replacements[0]!.id.trim() : atlas.activePlanId);
	const created: AtlasPlan[] = [];
	const replacementIds = new Set<string>();
	for (const [index, raw] of replacements.entries()) {
		// Existing study history stays attached to the first replacement's
		// original node ids; later replacements start as fresh seeds.
		const tree = index === 0 ? target.tree : undefined;
		const status: PlanLifecycle = tree ? (raw.id.trim() === nextActive ? "active" : "paused") : "seed";
		const p = normalizePlanInput({ ...raw, tree, status }, now, raw.id.trim() === nextActive);
		if (index === 0 && target.handover) p.handover = target.handover;
		if (existingIds.has(p.id) || replacementIds.has(p.id)) {
			throw new AtlasError(`Replacement plan id "${p.id}" conflicts with an existing plan id.`);
		}
		replacementIds.add(p.id);
		created.push(p);
	}
	const plans = [
		...atlas.plans.slice(0, targetIdx),
		...created,
		...atlas.plans.slice(targetIdx + 1),
	];
	if (!plans.some((p) => p.id === nextActive)) {
		throw new AtlasError(`activePlanId "${nextActive}" matches no plan after split.`);
	}
	// Preserve unaffected edges; remap old incoming edges to the first new plan
	// and old outgoing edges from the last new plan unless newEdges already connects them.
	const firstId = created[0]!.id;
	const lastId = created[created.length - 1]!.id;
	const preserved: AtlasEdge[] = [];
	for (const e of atlas.edges) {
		if (e.from !== targetPlanId && e.to !== targetPlanId) {
			preserved.push(e);
			continue;
		}
		const mappedFrom = e.from === targetPlanId ? lastId : e.from;
		const mappedTo = e.to === targetPlanId ? firstId : e.to;
		if (mappedFrom !== mappedTo && !newEdges.some((ne) => ne.from === mappedFrom && ne.to === mappedTo) && !preserved.some((pe) => pe.from === mappedFrom && pe.to === mappedTo)) {
			preserved.push({ from: mappedFrom, to: mappedTo, relation: e.relation });
		}
	}
	const edges = validateAtlasEdges(plans, [...preserved, ...newEdges]);
	return {
		...atlas,
		activePlanId: nextActive,
		plans,
		edges,
		...(atlas.symbols ? { symbols: atlas.symbols.map((symbol) => symbol.introducedInPlanId === targetPlanId ? { ...symbol, introducedInPlanId: firstId } : symbol) } : {}),
		version: atlas.version + 1,
		updatedAt: now,
	};
}

export function mergeAtlasPlans(
	atlas: CourseAtlas,
	sourcePlanId: string,
	targetPlanId: string,
	updates: { title?: string; goal?: string; sources?: string[]; now?: string } = {},
): CourseAtlas {
	const now = updates.now ?? new Date().toISOString();
	if (sourcePlanId === targetPlanId) throw new AtlasError("Cannot merge a plan with itself.");
	const source = getAtlasPlan(atlas, sourcePlanId);
	const target = getAtlasPlan(atlas, targetPlanId);
	if (!source) throw new AtlasError(`Unknown sourcePlanId "${sourcePlanId}".`);
	if (!target) throw new AtlasError(`Unknown targetPlanId "${targetPlanId}".`);
	if (atlas.plans.length <= 2) {
		throw new AtlasError("Cannot merge when only 2 plans remain — an Atlas must keep at least 2 plans.");
	}
	const mergedSources = cleanList([...(target.sources ?? []), ...(source.sources ?? []), ...(updates.sources ?? [])]);
	const mergedPrereqs = cleanList([...(target.prerequisites ?? []), ...(source.prerequisites ?? [])]);
	const mergedUnlocks = cleanList([...(target.unlocks ?? []), ...(source.unlocks ?? [])]);
	let tree = target.tree ?? source.tree;
	if (target.tree && source.tree) {
		try {
			tree = createTree([...target.tree.nodes, ...source.tree.nodes], [...target.tree.edges, ...source.tree.edges]);
			tree.version = Math.max(target.tree.version, source.tree.version) + 1;
		} catch (err) {
			if (err instanceof PlanTreeError) throw new AtlasError(`Cannot merge plan maps: ${err.message}`);
			throw err;
		}
	}
	let handover = target.handover ?? source.handover;
	if (target.handover && source.handover) {
		const impactOnNext = [target.handover.impactOnNext, source.handover.impactOnNext].filter(Boolean).join("\n");
		handover = {
			solid: [...new Set([...target.handover.solid, ...source.handover.solid])],
			fragileGaps: [...new Set([...target.handover.fragileGaps, ...source.handover.fragileGaps])],
			clicks: [...new Set([...target.handover.clicks, ...source.handover.clicks])],
			...(impactOnNext ? { impactOnNext } : {}),
			updatedAt: now,
		};
	}
	const activePlanId = atlas.activePlanId === sourcePlanId ? targetPlanId : atlas.activePlanId;
	const nextTarget: AtlasPlan = {
		...target,
		title: updates.title?.trim() || target.title,
		goal: updates.goal?.trim() || target.goal,
		...(mergedSources ? { sources: [...new Set(mergedSources)] } : {}),
		...(mergedPrereqs ? { prerequisites: [...new Set(mergedPrereqs)] } : {}),
		...(mergedUnlocks ? { unlocks: [...new Set(mergedUnlocks)] } : {}),
		...(tree ? { tree } : {}),
		...(handover ? { handover } : {}),
		...(tree && (atlas.activePlanId === sourcePlanId || target.status === "seed" || target.status === "optional")
			? { status: activePlanId === targetPlanId ? "active" as const : "paused" as const }
			: {}),
		updatedAt: now,
	};
	const plans = atlas.plans
		.filter((p) => p.id !== sourcePlanId)
		.map((p) => (p.id === targetPlanId ? nextTarget : p));
	const remapped: AtlasEdge[] = [];
	for (const e of atlas.edges) {
		const from = e.from === sourcePlanId ? targetPlanId : e.from;
		const to = e.to === sourcePlanId ? targetPlanId : e.to;
		if (from === to) continue;
		if (remapped.some((r) => r.from === from && r.to === to)) continue;
		remapped.push({ from, to, relation: e.relation });
	}
	const edges = validateAtlasEdges(plans, remapped);
	return {
		...atlas,
		activePlanId,
		plans,
		edges,
		...(atlas.symbols ? { symbols: atlas.symbols.map((symbol) => symbol.introducedInPlanId === sourcePlanId ? { ...symbol, introducedInPlanId: targetPlanId } : symbol) } : {}),
		version: atlas.version + 1,
		updatedAt: now,
	};
}

export function activateAtlasPlan(atlas: CourseAtlas, planId: string, now: string = new Date().toISOString()): CourseAtlas {
	const target = getAtlasPlan(atlas, planId);
	if (!target) throw new AtlasError(`Unknown plan id "${planId}".`);
	if (atlas.activePlanId === planId && (target.status === "active" || target.status === "seed")) {
		return atlas;
	}
	const plans = atlas.plans.map((p) => {
		if (p.id === atlas.activePlanId && p.id !== planId && p.status === "active") {
			return { ...p, status: "paused" as const, updatedAt: now };
		}
		if (p.id === planId) {
			const nextStatus: PlanLifecycle = p.tree ? "active" : (p.status === "optional" ? "seed" : p.status);
			return { ...p, status: nextStatus, updatedAt: now };
		}
		return p;
	});
	return {
		...atlas,
		activePlanId: planId,
		plans,
		version: atlas.version + 1,
		updatedAt: now,
	};
}

export interface UpdateAtlasPlanPatch {
	title?: string;
	kind?: PlanKind;
	depth?: PlanDepth;
	status?: PlanLifecycle;
	goal?: string;
	lens?: string;
	sources?: string[];
	prerequisites?: string[];
	unlocks?: string[];
	closingCriteria?: string;
}

export function updateAtlasPlan(
	atlas: CourseAtlas,
	planId: string,
	patch: UpdateAtlasPlanPatch,
	edgesReplacement?: readonly AtlasEdge[],
	now: string = new Date().toISOString(),
): CourseAtlas {
	const idx = atlas.plans.findIndex((p) => p.id === planId);
	if (idx < 0) throw new AtlasError(`Unknown plan id "${planId}".`);
	const current = atlas.plans[idx]!;
	if (patch.kind !== undefined && !isPlanKind(patch.kind)) {
		throw new AtlasError(`Invalid kind "${String(patch.kind)}".`);
	}
	if (patch.depth !== undefined && !isPlanDepth(patch.depth)) {
		throw new AtlasError(`Invalid depth "${String(patch.depth)}".`);
	}
	if (patch.status !== undefined && !isPlanLifecycle(patch.status)) {
		throw new AtlasError(`Invalid status "${String(patch.status)}".`);
	}
	const nextTitle = patch.title !== undefined ? patch.title.trim() : current.title;
	const nextGoal = patch.goal !== undefined ? patch.goal.trim() : current.goal;
	if (!nextTitle) throw new AtlasError(`Plan "${planId}" title cannot be empty.`);
	if (!nextGoal) throw new AtlasError(`Plan "${planId}" goal cannot be empty.`);
	const nextPlan: AtlasPlan = {
		...current,
		title: nextTitle,
		kind: patch.kind ?? current.kind,
		depth: patch.depth ?? current.depth,
		status: patch.status ?? current.status,
		goal: nextGoal,
		...(patch.lens !== undefined ? (cleanOptionalText(patch.lens) ? { lens: cleanOptionalText(patch.lens) } : { lens: undefined }) : {}),
		...(patch.sources !== undefined ? { sources: cleanList(patch.sources) } : {}),
		...(patch.prerequisites !== undefined ? { prerequisites: cleanList(patch.prerequisites) } : {}),
		...(patch.unlocks !== undefined ? { unlocks: cleanList(patch.unlocks) } : {}),
		...(patch.closingCriteria !== undefined ? { closingCriteria: cleanOptionalText(patch.closingCriteria) } : {}),
		updatedAt: now,
	};
	const plans = atlas.plans.map((p, i) => (i === idx ? nextPlan : p));
	const edges = edgesReplacement !== undefined ? validateAtlasEdges(plans, edgesReplacement) : atlas.edges;
	return {
		...atlas,
		plans,
		edges,
		version: atlas.version + 1,
		updatedAt: now,
	};
}

export function recordAtlasHandover(
	atlas: CourseAtlas,
	planId: string,
	handover: Omit<PlanHandover, "updatedAt">,
	nextStatus?: "consolidated" | "paused",
	now: string = new Date().toISOString(),
): CourseAtlas {
	const idx = atlas.plans.findIndex((p) => p.id === planId);
	if (idx < 0) throw new AtlasError(`Unknown plan id "${planId}".`);
	const current = atlas.plans[idx]!;
	const cleanHandover: PlanHandover = {
		solid: cleanList(handover.solid) ?? [],
		fragileGaps: cleanList(handover.fragileGaps) ?? [],
		clicks: cleanList(handover.clicks) ?? [],
		...(cleanOptionalText(handover.impactOnNext) ? { impactOnNext: cleanOptionalText(handover.impactOnNext) } : {}),
		updatedAt: now,
	};
	const plans = atlas.plans.map((p, i) =>
		i === idx
			? {
				...p,
				handover: cleanHandover,
				...(nextStatus ? { status: nextStatus } : {}),
				updatedAt: now,
			}
			: p,
	);
	return {
		...atlas,
		plans,
		version: atlas.version + 1,
		updatedAt: now,
	};
}

export function upsertAtlasSymbols(
	atlas: CourseAtlas,
	entries: readonly CourseSymbol[],
	now: string = new Date().toISOString(),
): CourseAtlas {
	const validPlanIds = new Set(atlas.plans.map((p) => p.id));
	const merged = normalizeSymbols([...(atlas.symbols ?? []), ...entries], validPlanIds);
	return {
		...atlas,
		...(merged ? { symbols: merged } : {}),
		version: atlas.version + 1,
		updatedAt: now,
	};
}

// ─── lookups & prerequisite checks ───────────────────────────────────────────

/** Every nodeId across all crystallized plans in the Atlas, mapped to its owning planId. */
export function atlasNodeIndex(atlas: CourseAtlas): Map<string, string> {
	const map = new Map<string, string>();
	for (const plan of atlas.plans) {
		if (!plan.tree) continue;
		for (const node of plan.tree.nodes) {
			if (!map.has(node.id)) map.set(node.id, plan.id);
		}
	}
	return map;
}

/** Incoming `requires` prerequisites for `planId` that are NOT yet consolidated. */
export function unmetPrerequisitesOf(
	atlas: CourseAtlas,
	planId: string,
): Array<{ id: string; title: string; status: PlanLifecycle }> {
	const byId = new Map(atlas.plans.map((p) => [p.id, p]));
	const unmet: Array<{ id: string; title: string; status: PlanLifecycle }> = [];
	for (const edge of atlas.edges) {
		if (edge.to !== planId || edge.relation !== "requires") continue;
		const dep = byId.get(edge.from);
		if (dep && dep.status !== "consolidated") {
			unmet.push({ id: dep.id, title: dep.title, status: dep.status });
		}
	}
	return unmet;
}

// ─── honest transcript-derived progress per plan ─────────────────────────────

interface TeachQuestionSignal {
	nodeId: string;
	rung?: number;
	intent?: string;
	gap?: string;
	answeredCorrect?: boolean;
}

function collectTeachSignalsLh(messages: readonly LhMessage[]): TeachQuestionSignal[] {
	const byCallId = new Map<string, TeachQuestionSignal>();
	const order: string[] = [];
	const verdicts = new Map<string, CheckVerdict>();
	for (const m of messages) {
		if (m.role === "toolResult" && !m.isError && m.toolName === CHECK_VERDICT_TOOL) {
			const parsed = parseCheckVerdictDetails(m.details);
			if (parsed) verdicts.set(parsed.toolCallId, parsed.verdict);
		}
	}
	for (const m of messages) {
		if (m.role === "assistant" && Array.isArray(m.content)) {
			for (const [contentIndex, block] of m.content.entries()) {
				if (block.type !== "toolCall") continue;
				const annotation = readPluginQuestionMessageAnnotation(m, contentIndex);
				if (annotation.status !== "absent" ? annotation.status !== "posed" || annotation.snapshot.variant !== "teach" : !isTeachQuestionTool(block.name)) continue;
				const input = (annotation.status === "posed" ? annotation.snapshot.input : block.arguments) as Record<string, unknown> | undefined;
				const nodeId = typeof input?.nodeId === "string" ? input.nodeId : null;
				if (!nodeId) continue;
				const rung = typeof input?.rung === "number" ? input.rung : undefined;
				const intent = typeof input?.intent === "string" ? input.intent : undefined;
				const gap = typeof input?.gap === "string" && input.gap.trim() ? input.gap.trim() : undefined;
				byCallId.set(block.id, { nodeId, rung, intent, gap });
				order.push(block.id);
			}
		} else if (m.role === "toolResult" && !m.isError) {
			const sig = byCallId.get(m.toolCallId);
			if (!sig) continue;
			const details = m.details as { correct?: unknown; dismissed?: unknown; dontKnow?: unknown; text?: unknown } | null;
			if (!details || details.dismissed === true) continue;
			const verdict = verdicts.get(m.toolCallId);
			if (verdict !== undefined) {
				sig.answeredCorrect = verdict === "correct";
			} else if (typeof details.correct === "boolean") {
				sig.answeredCorrect = details.correct;
			} else if (errorHuntCorrectOf(details) !== undefined) {
				sig.answeredCorrect = errorHuntCorrectOf(details);
			} else if (details.dontKnow === true) {
				sig.answeredCorrect = false;
			} else if (typeof details.text === "string" && details.text.trim().length > 0) {
				// Legacy free-response explain without record_check_verdict: treat substantive response as attempted at that rung.
				sig.answeredCorrect = true;
			}
		}
	}
	return order.map((id) => byCallId.get(id)!);
}

/** Fork, Wave 2 (docs/deep-rigor.md): an error hunt's own pick grade when
 *  the tutor recorded no verdict — unless its prose still awaits grading. */
function errorHuntCorrectOf(details: unknown): boolean | undefined {
	const hunt = (details as { errorHunt?: { outcome?: unknown; needsOpenGrade?: unknown } } | null)?.errorHunt;
	if (!hunt || typeof hunt.outcome !== "string" || hunt.needsOpenGrade === true) return undefined;
	return hunt.outcome === "correct";
}

interface ViewPartsCarrier {
	parts: ReadonlyArray<{ type: string; toolCallId?: string; state?: string; input?: unknown; output?: unknown; pluginQuestion?: unknown }>;
}

function collectTeachSignalsView(messages: readonly ViewPartsCarrier[]): TeachQuestionSignal[] {
	const verdicts = new Map<string, CheckVerdict>();
	const verdictPartType = `tool-${CHECK_VERDICT_TOOL}`;
	for (const m of messages) {
		for (const part of m.parts) {
			if (part.type !== verdictPartType || part.state !== "output-available") continue;
			const parsed = parseCheckVerdictDetails(part.output);
			if (parsed) verdicts.set(parsed.toolCallId, parsed.verdict);
		}
	}
	const signals: TeachQuestionSignal[] = [];
	for (const m of messages) {
		for (const part of m.parts) {
			const snapshot = posedPluginQuestionOfPart(part);
			if (part.pluginQuestion !== undefined ? snapshot?.variant !== "teach" : !part.type.startsWith("tool-") || !isTeachQuestionTool(part.type.slice(5))) continue;
			const input = (snapshot?.input ?? part.input) as Record<string, unknown> | undefined;
			const nodeId = typeof input?.nodeId === "string" ? input.nodeId : null;
			if (!nodeId) continue;
			const rung = typeof input?.rung === "number" ? input.rung : undefined;
			const intent = typeof input?.intent === "string" ? input.intent : undefined;
			const gap = typeof input?.gap === "string" && input.gap.trim() ? input.gap.trim() : undefined;
			let answeredCorrect: boolean | undefined;
			if (part.state === "output-available" && part.output && typeof part.output === "object") {
				const out = part.output as { correct?: unknown; dismissed?: unknown; dontKnow?: unknown; text?: unknown };
				if (out.dismissed !== true) {
					const verdict = part.toolCallId ? verdicts.get(part.toolCallId) : undefined;
					if (verdict !== undefined) answeredCorrect = verdict === "correct";
					else if (typeof out.correct === "boolean") answeredCorrect = out.correct;
					else if (errorHuntCorrectOf(out) !== undefined) answeredCorrect = errorHuntCorrectOf(out);
					else if (out.dontKnow === true) answeredCorrect = false;
					else if (typeof out.text === "string" && out.text.trim().length > 0) answeredCorrect = true;
				}
			}
			signals.push({ nodeId, rung, intent, gap, answeredCorrect });
		}
	}
	return signals;
}

function summarizePlanProgress(
	plan: AtlasPlan,
	statuses: { current: string | null; visited: ReadonlySet<string> } | null,
	signals: readonly TeachQuestionSignal[],
	courseReverifiedGaps?: ReadonlySet<string>,
): DerivedAtlasPlanProgress {
	const nodeIds = new Set(plan.tree?.nodes.map((n) => n.id) ?? []);
	let highestRung: number | null = null;
	let questionCount = 0;
	const gapRepaired = new Set<string>();
	const gapReverified = new Set<string>();
	for (const sig of signals) {
		if (!nodeIds.has(sig.nodeId)) continue;
		questionCount++;
		if (sig.answeredCorrect === true && typeof sig.rung === "number") {
			if (highestRung === null || sig.rung > highestRung) highestRung = sig.rung;
		}
		if (sig.gap) {
			if (sig.intent === "repair" && sig.answeredCorrect !== true) gapRepaired.add(sig.gap);
			else if ((sig.intent === "review" || sig.intent === "exam") && sig.answeredCorrect === true) gapReverified.add(sig.gap);
		}
	}
	// Cross-node / cross-plan gap closure: a passing review or exam anywhere in
	// the same course closes that gap slug on the owning plan too.
	if (courseReverifiedGaps) {
		for (const g of gapRepaired) {
			if (courseReverifiedGaps.has(g)) gapReverified.add(g);
		}
	}
	for (const fragile of plan.handover?.fragileGaps ?? []) {
		if (courseReverifiedGaps?.has(fragile)) gapReverified.add(fragile);
		if (!gapReverified.has(fragile)) gapRepaired.add(fragile);
	}
	const openGaps = [...gapRepaired].filter((g) => !gapReverified.has(g));
	const repairedGaps = [...gapReverified];
	const touchedCount = statuses
		? new Set([...statuses.visited, ...(statuses.current ? [statuses.current] : [])]).size
		: 0;
	return {
		planId: plan.id,
		crystallized: Boolean(plan.tree && plan.tree.nodes.length > 0),
		totalNodes: plan.tree?.nodes.length ?? 0,
		visitedNodes: touchedCount,
		currentNodeId: statuses?.current ?? null,
		visitedNodeIds: statuses?.visited ?? new Set<string>(),
		highestRung,
		questionCount,
		openGaps,
		repairedGaps,
	};
}

function collectCourseReverifiedGaps(signals: readonly TeachQuestionSignal[]): Set<string> {
	const out = new Set<string>();
	for (const sig of signals) {
		if (sig.gap && (sig.intent === "review" || sig.intent === "exam") && sig.answeredCorrect === true) {
			out.add(sig.gap);
		}
	}
	return out;
}

/** Honest progress metrics per plan over native LhMessage[] history. */
export function deriveAtlasProgressLh(atlas: CourseAtlas, messages: readonly LhMessage[]): Map<string, DerivedAtlasPlanProgress> {
	const signals = collectTeachSignalsLh(messages);
	const courseReverified = collectCourseReverifiedGaps(signals);
	const out = new Map<string, DerivedAtlasPlanProgress>();
	for (const plan of atlas.plans) {
		const statuses = plan.tree ? derivePlanStatusesLh(plan.tree, messages) : null;
		out.set(plan.id, summarizePlanProgress(plan, statuses, signals, courseReverified));
	}
	return out;
}

/** Honest progress metrics per plan over projected UI view messages. */
export function deriveAtlasProgress(atlas: CourseAtlas, messages: readonly ViewPartsCarrier[]): Map<string, DerivedAtlasPlanProgress> {
	const signals = collectTeachSignalsView(messages);
	const courseReverified = collectCourseReverifiedGaps(signals);
	const out = new Map<string, DerivedAtlasPlanProgress>();
	for (const plan of atlas.plans) {
		const statuses = plan.tree ? derivePlanStatuses(plan.tree, messages as Parameters<typeof derivePlanStatuses>[1]) : null;
		out.set(plan.id, summarizePlanProgress(plan, statuses, signals, courseReverified));
	}
	return out;
}

// ─── inline snapshot builder ─────────────────────────────────────────────────

export function atlasBlockSnapshot(
	atlas: CourseAtlas,
	kind: "created" | "updated",
	changeSummary?: string,
	at: string = new Date().toISOString(),
): AtlasBlockData {
	return {
		kind,
		at,
		title: atlas.title,
		overview: atlas.overview,
		activePlanId: atlas.activePlanId,
		plans: atlas.plans.map((p) => ({
			id: p.id,
			title: p.title,
			kind: p.kind,
			depth: p.depth,
			status: p.status,
			goal: p.goal,
			nodeCount: p.tree?.nodes.length ?? 0,
			...(p.sources ? { sources: [...p.sources] } : {}),
		})),
		edges: atlas.edges.map((e) => ({ ...e })),
		...(changeSummary ? { changeSummary } : {}),
	};
}

// ─── consent folding (mirrors courseConsentOf in src/core/course.ts) ─────────

export type AtlasConsent =
	| { status: "none" }
	| { status: "pending"; askCallId: string }
	| { status: "declined"; askCallId: string }
	| { status: "customize"; askCallId: string }
	| { status: "granted"; askCallId: string }
	| { status: "used"; askCallId: string };

const ATLAS_PURPOSE_HEAL_SCHEMA = {
	properties: {
		purpose: { const: "atlas" },
	},
};

/** Whether a tool call after consent counts as consuming a structural Atlas consent. */
export function isConsentConsumingAtlasResult(
	messages: readonly LhMessage[],
	resultIndex: number,
): boolean {
	const m = messages[resultIndex];
	if (!m || m.role !== "toolResult" || m.isError) return false;
	if ((m.details as { ok?: unknown } | null)?.ok !== true) return false;
	if (m.toolName === ATLAS_INIT_TOOL) return true;
	if (m.toolName !== ATLAS_MUTATE_TOOL) return false;
	const details = m.details as { consumedConsent?: unknown; action?: unknown } | null;
	if (details?.consumedConsent === true) return true;
	if (details?.action === "add_plan" || details?.action === "split_plan") return true;
	// Fallback: inspect the paired assistant toolCall arguments.
	for (let i = resultIndex - 1; i >= 0; i--) {
		const prev = messages[i];
		if (!prev || prev.role !== "assistant" || !Array.isArray(prev.content)) continue;
		const call = prev.content.find((b) => b.type === "toolCall" && b.id === m.toolCallId);
		if (call && call.type === "toolCall") {
			const action = (call.arguments as { action?: unknown } | undefined)?.action;
			return action === "add_plan" || action === "split_plan";
		}
	}
	return false;
}

/**
 * Fold the record: the LAST `ask_user_question` with `purpose: "atlas"` decides.
 * Only `"accept"` grants consent; a single structural Atlas creation/expansion
 * (`atlas_init`, `add_plan`, or `split_plan`) consumes that grant.
 */
export function atlasConsentOf(messages: readonly LhMessage[]): AtlasConsent {
	let askCallId: string | null = null;
	let askIndex = -1;
	for (let i = messages.length - 1; i >= 0 && askCallId === null; i--) {
		const m = messages[i]!;
		if (m.role !== "assistant") continue;
		for (let b = m.content.length - 1; b >= 0; b--) {
			const block = m.content[b]!;
			if (block.type === "toolCall" && block.name === "ask_user_question") {
				const healed = healEncodedArguments(block.arguments, ATLAS_PURPOSE_HEAL_SCHEMA) as { purpose?: unknown } | undefined;
				if (healed?.purpose === "atlas") {
					askCallId = block.id;
					askIndex = i;
					break;
				}
			}
		}
	}
	if (askCallId === null) return { status: "none" };
	const resultIndex = messages.findIndex((m, i) => i > askIndex && m.role === "toolResult" && m.toolCallId === askCallId);
	if (resultIndex < 0) return { status: "pending", askCallId };
	const result = messages[resultIndex] as Extract<LhMessage, { role: "toolResult" }>;
	const details = result.details as { answers?: Array<{ value?: unknown }>; dismissed?: boolean; other?: unknown } | null;
	if (details?.dismissed) return { status: "declined", askCallId };
	const answerValue = details?.answers?.[0]?.value;
	if (answerValue === "customize" || (answerValue !== "accept" && typeof details?.other === "string" && details.other.trim().length > 0)) {
		return { status: "customize", askCallId };
	}
	if (answerValue !== "accept") {
		return { status: "declined", askCallId };
	}
	for (let i = resultIndex + 1; i < messages.length; i++) {
		if (isConsentConsumingAtlasResult(messages, i)) {
			return { status: "used", askCallId };
		}
	}
	return { status: "granted", askCallId };
}
