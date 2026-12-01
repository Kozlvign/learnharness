/**
 * Multi-plan Atlas teacher tools: `atlas_init` and `atlas_mutate`.
 *
 * Consent law (owner-locked):
 * - Creating a multi-plan Atlas (`atlas_init`), adding a new plan (`add_plan`),
 *   or splitting a plan (`split_plan`) REQUIRE learner approval via
 *   `ask_user_question` with `purpose: "atlas"` and answer `"accept"`.
 * - Fluid operations (`activate_plan`, `update_plan`, `merge_plans`,
 *   `record_handover`, `set_symbols`, and `plan_init` on an existing plan)
 *   run without a consent gate, following C2 (explain the change in 1 sentence).
 */
import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import {
	ATLAS_EDGE_RELATIONS,
	PLAN_DEPTHS,
	PLAN_KINDS,
	PLAN_LIFECYCLES,
	type AtlasEdge,
	type CourseAtlas,
	type CourseSymbol,
} from "../../core/contracts/atlas.ts";
import type { ChatStore } from "../../core/ports.ts";
import {
	ATLAS_INIT_TOOL,
	ATLAS_MUTATE_TOOL,
	AtlasError,
	activateAtlasPlan,
	activeAtlasPlan,
	addPlanToAtlas,
	atlasConsentOf,
	createAtlas,
	mergeAtlasPlans,
	recordAtlasHandover,
	splitAtlasPlan,
	unmetPrerequisitesOf,
	updateAtlasPlan,
	upsertAtlasSymbols,
	type AtlasPlanSeedInput,
} from "../../core/atlas.ts";
import { needsSessionTitle, SESSION_TITLE_REQUIRED } from "../../core/session-title.ts";

export interface AtlasToolContext {
	chatId: string;
	chatStore: ChatStore;
}

// Process-global intra-turn consent reservation (mirrors src/server/courses.ts)
// so two structural calls in the same turn cannot consume one consent twice.
const CONSUMED_ATLAS_CONSENTS_KEY = Symbol.for("lh.atlas.consumedConsents");

function consumedAtlasConsents(): Set<string> {
	const g = globalThis as Record<symbol, Set<string> | undefined>;
	return (g[CONSUMED_ATLAS_CONSENTS_KEY] ??= new Set());
}

function checkAtlasConsent(chatId: string, messages: Parameters<typeof atlasConsentOf>[0], actionLabel: string): { ok: true; consentKey: string } | { ok: false; error: string } {
	const consent = atlasConsentOf(messages);
	if (consent.status !== "granted") {
		const why = {
			none: 'no multi-plan proposal was made: propose the architecture and ask with ask_user_question (purpose: "atlas") first',
			pending: "the learner has not answered your multi-plan proposal yet",
			customize: 'the learner asked to customize the proposal — adjust it and confirm with ask_user_question (purpose: "atlas") before executing',
			declined: "the learner did not accept the latest multi-plan proposal",
			used: "a structural Atlas change was already applied from the learner's latest approval; ask again with purpose \"atlas\" before adding or splitting another plan",
		}[consent.status];
		return { ok: false, error: `${actionLabel} refused: ${why}.` };
	}
	const consentKey = `${chatId}:${consent.askCallId}`;
	if (consumedAtlasConsents().has(consentKey)) {
		return {
			ok: false,
			error: `${actionLabel} refused: the learner's latest Atlas approval was already consumed in this turn; ask again before another structural expansion.`,
		};
	}
	return { ok: true, consentKey };
}

function persistAtlas(chatStore: ChatStore, chatId: string, atlas: CourseAtlas): void {
	if (typeof chatStore.saveAtlas === "function") {
		chatStore.saveAtlas(chatId, atlas);
	} else {
		const active = activeAtlasPlan(atlas);
		if (active?.tree) chatStore.saveTree(chatId, active.tree);
	}
}

// ─── TypeBox schemas ─────────────────────────────────────────────────────────

const planKindSchema = Type.Union(PLAN_KINDS.map((k) => Type.Literal(k)), {
	description:
		"Role of this plan: spine = main conceptual arc; bridge = prerequisite/foundation or recurring-gap bridge; " +
		"lens = distinct dimension over the same material (formal/proofs, applied/projects, intuitive); " +
		"satellite = rich optional detour attached to the course; synthesis = cross-plan spiral review and integration.",
});

const planDepthSchema = Type.Union(PLAN_DEPTHS.map((d) => Type.Literal(d)), {
	description:
		"Depth/rigor temperament: fast = compress held steps and jump to rung 4+; standard = full rigor; " +
		"rigorous = proofs, counterexamples, hard exercises, exam; applied = modeling/code/projects; exploratory = light intuition without heavy exams.",
});

const planLifecycleSchema = Type.Union(PLAN_LIFECYCLES.map((s) => Type.Literal(s)), {
	description: "seed = blueprint not yet crystallized; active = currently in focus; paused = started then paused; consolidated = finished; optional = saved satellite/lens.",
});

const edgeRelationSchema = Type.Union(ATLAS_EDGE_RELATIONS.map((r) => Type.Literal(r)), {
	description: "Macro relation: requires = prerequisite plan; bridges = repairs/prepares base; enriches = complementary lens/satellite; synthesizes = integrates earlier plans.",
});

const atlasPlanInputSchema = Type.Object({
	id: Type.String({ description: "Permanent lowercase slug (a-z, 0-9, hyphens/underscores), e.g. 'limits-continuity'." }),
	title: Type.String({ description: "Short clear title in the learner's language." }),
	kind: planKindSchema,
	depth: Type.Optional(planDepthSchema),
	status: Type.Optional(planLifecycleSchema),
	goal: Type.String({ description: "Self-evidence target: what will feel obviously true when this plan closes." }),
	lens: Type.Optional(Type.String({ description: "Optional lens focus description." })),
	sources: Type.Optional(Type.Array(Type.String(), { description: "Exact source slices (chapters, sections, pages, files)." })),
	prerequisites: Type.Optional(Type.Array(Type.String(), { description: "Entry boundaries assumed from earlier plans or background." })),
	unlocks: Type.Optional(Type.Array(Type.String(), { description: "Ideas or later plans unlocked by this plan." })),
	closingCriteria: Type.Optional(Type.String({ description: "What closes this plan (e.g., cumulative exam, rung 5 challenges, mini-project)." })),
});

const atlasEdgeSchema = Type.Object({
	from: Type.String({ description: "Source plan id." }),
	to: Type.String({ description: "Target plan id." }),
	relation: Type.Optional(edgeRelationSchema),
});

const courseSymbolSchema = Type.Object({
	symbol: Type.String({ description: "Symbol or notation, e.g. 'f'(x)' or 'ε'." }),
	meaning: Type.String({ description: "Fixed meaning throughout the whole course (rule E9)." }),
	introducedInPlanId: Type.Optional(Type.String({ description: "Optional plan id where the symbol is introduced." })),
});

const atlasInitInput = Type.Object({
	title: Type.String({ description: "Short title for this multi-plan course Atlas." }),
	overview: Type.String({ description: "1–3 sentences describing the overall multi-plan strategy." }),
	activePlanId: Type.String({ description: "Slug of the plan to start in focus right now." }),
	plans: Type.Array(atlasPlanInputSchema, {
		minItems: 2,
		maxItems: 16,
		description: "The 2–16 plans composing this Atlas. Leave upcoming plans as status 'seed' until reached.",
	}),
	edges: Type.Optional(Type.Array(atlasEdgeSchema, {
		description: "Directed macro dependencies between plans (must form an acyclic DAG).",
	})),
	symbols: Type.Optional(Type.Array(courseSymbolSchema, {
		description: "Initial course-wide symbol conventions (rule E9).",
	})),
	adoptExistingTreeIntoPlanId: Type.Optional(Type.String({
		description: "When converting a single-plan session into an Atlas, adopt the existing plan_init tree into this plan id.",
	})),
});

const atlasMutateInput = Type.Object({
	action: Type.Union([
		Type.Literal("add_plan"),
		Type.Literal("split_plan"),
		Type.Literal("merge_plans"),
		Type.Literal("activate_plan"),
		Type.Literal("update_plan"),
		Type.Literal("record_handover"),
		Type.Literal("set_symbols"),
	], {
		description:
			"add_plan (requires atlas consent) = add a new plan (e.g. bridge/satellite/lens); " +
			"split_plan (requires atlas consent) = split one plan into 2+ plans; " +
			"merge_plans = compress sourcePlanId into targetPlanId; " +
			"activate_plan = switch activePlanId to planId; " +
			"update_plan = update metadata/depth/status/sources/edges of planId; " +
			"record_handover = save closing/pausing boundary balance for planId; " +
			"set_symbols = upsert course-wide symbol conventions (E9).",
	}),
	planId: Type.Optional(Type.String({ description: "Target plan id (for split_plan, activate_plan, update_plan, record_handover)." })),
	plan: Type.Optional(atlasPlanInputSchema),
	replacements: Type.Optional(Type.Array(atlasPlanInputSchema, { minItems: 2, description: "Replacement plans for split_plan. The first keeps the existing micro map and handover; later plans start as seeds." })),
	edges: Type.Optional(Type.Array(atlasEdgeSchema, { description: "Additional edges (add_plan/split_plan) or full replacement edge list (update_plan)." })),
	activate: Type.Optional(Type.Boolean({ description: "For add_plan: switch activePlanId to the newly added plan immediately." })),
	activePlanId: Type.Optional(Type.String({ description: "For split_plan: which plan should be active after the split." })),
	sourcePlanId: Type.Optional(Type.String({ description: "For merge_plans: plan folded into targetPlanId." })),
	targetPlanId: Type.Optional(Type.String({ description: "For merge_plans: surviving plan id." })),
	patch: Type.Optional(Type.Object({
		title: Type.Optional(Type.String()),
		kind: Type.Optional(planKindSchema),
		depth: Type.Optional(planDepthSchema),
		status: Type.Optional(planLifecycleSchema),
		goal: Type.Optional(Type.String()),
		lens: Type.Optional(Type.String()),
		sources: Type.Optional(Type.Array(Type.String())),
		prerequisites: Type.Optional(Type.Array(Type.String())),
		unlocks: Type.Optional(Type.Array(Type.String())),
		closingCriteria: Type.Optional(Type.String()),
	}, { description: "Fields to update for update_plan (or title/goal/sources for merge_plans)." })),
	handover: Type.Optional(Type.Object({
		solid: Type.Array(Type.String(), { description: "Ideas now solidly held / self-evident." }),
		fragileGaps: Type.Array(Type.String(), { description: "Gap slugs or fragile points to re-check later." }),
		clicks: Type.Array(Type.String(), { description: "Unifying insights that clicked in this plan." }),
		impactOnNext: Type.Optional(Type.String({ description: "How this reshapes upcoming seed plans." })),
		nextStatus: Type.Optional(Type.Union([Type.Literal("consolidated"), Type.Literal("paused")])),
	}, { description: "Boundary balance for record_handover." })),
	symbols: Type.Optional(Type.Array(courseSymbolSchema, { description: "Symbol conventions for set_symbols." })),
	changeSummary: Type.Optional(Type.String({ description: "One-sentence summary of what changed (shown on inline Atlas update card)." })),
});

function toEdges(raw: Array<{ from: string; to: string; relation?: AtlasEdge["relation"] }> | undefined): AtlasEdge[] {
	return (raw ?? []).map((e) => ({ from: e.from, to: e.to, relation: e.relation ?? "requires" }));
}

export function atlasTools(ctx: AtlasToolContext): Record<string, AgentTool<any>> {
	return {
		[ATLAS_INIT_TOOL]: {
			name: ATLAS_INIT_TOOL,
			label: ATLAS_INIT_TOOL,
			description:
				"Create this course's multi-plan Atlas (macro DAG of 2–16 polymorphic plans) ONLY AFTER the learner accepts " +
				'your proposal via ask_user_question with purpose "atlas" (answer "accept"). Keep upcoming plans as seeds; ' +
				"then crystallize the active plan's micro DAG with plan_init. Refused while the session still has its automatic title.",
			parameters: atlasInitInput,
			executionMode: "sequential",
			execute: serverExecute(ATLAS_INIT_TOOL, atlasInitInput, async (input) => {
				const record = ctx.chatStore.getChat(ctx.chatId);
				if (!record) return { ok: false, error: `Chat not found: ${ctx.chatId}` };
				if (needsSessionTitle(record)) return { ok: false, error: SESSION_TITLE_REQUIRED };
				const consent = checkAtlasConsent(ctx.chatId, record.messages, ATLAS_INIT_TOOL);
				if (!consent.ok) return { ok: false, error: consent.error };

				try {
					const adopt = input.adoptExistingTreeIntoPlanId
						? (record.tree
							? { planId: input.adoptExistingTreeIntoPlanId, tree: record.tree }
							: (() => { throw new AtlasError("adoptExistingTreeIntoPlanId was set, but this session has no existing plan tree to adopt."); })())
						: undefined;
					const atlas = createAtlas({
						title: input.title,
						overview: input.overview,
						activePlanId: input.activePlanId,
						plans: input.plans as AtlasPlanSeedInput[],
						edges: toEdges(input.edges),
						symbols: input.symbols as CourseSymbol[] | undefined,
						adoptExistingTree: adopt,
					});
					persistAtlas(ctx.chatStore, ctx.chatId, atlas);
					consumedAtlasConsents().add(consent.consentKey);
					const active = activeAtlasPlan(atlas)!;
					const reminder = active.tree
						? `Active plan "${active.id}" already has ${active.tree.nodes.length} crystallized nodes.`
						: `Active plan "${active.id}" is a seed — call plan_init (planId: "${active.id}") to crystallize its micro DAG before posing teach quizzes.`;
					return {
						text: JSON.stringify({
							ok: true,
							activePlanId: atlas.activePlanId,
							planIds: atlas.plans.map((p) => p.id),
							reminder,
						}),
						details: {
							ok: true,
							atlas,
							consumedConsent: true,
							changeSummary: `Created ${atlas.plans.length}-plan Atlas`,
						},
					};
				} catch (err) {
					if (err instanceof AtlasError) return { ok: false, error: err.message };
					throw err;
				}
			}),
		},
		[ATLAS_MUTATE_TOOL]: {
			name: ATLAS_MUTATE_TOOL,
			label: ATLAS_MUTATE_TOOL,
			description:
				"Evolve this course's multi-plan Atlas: add_plan or split_plan (both require learner approval via ask_user_question " +
				'purpose "atlas"), or fluid updates without a consent gate: activate_plan, update_plan, merge_plans, record_handover, set_symbols.',
			parameters: atlasMutateInput,
			executionMode: "sequential",
			execute: serverExecute(ATLAS_MUTATE_TOOL, atlasMutateInput, async (input) => {
				const record = ctx.chatStore.getChat(ctx.chatId);
				if (!record) return { ok: false, error: `Chat not found: ${ctx.chatId}` };
				const current = record.atlas;
				if (!current) {
					return { ok: false, error: "This session has no Atlas yet — propose one with ask_user_question (purpose: \"atlas\") and call atlas_init first." };
				}

				const needsConsent = input.action === "add_plan" || input.action === "split_plan";
				let consentKey: string | null = null;
				if (needsConsent) {
					const consent = checkAtlasConsent(ctx.chatId, record.messages, `${ATLAS_MUTATE_TOOL}(${input.action})`);
					if (!consent.ok) return { ok: false, error: consent.error };
					consentKey = consent.consentKey;
				}

				try {
					let next: CourseAtlas;
					let summary = input.changeSummary?.trim();
					let note = "";

					switch (input.action) {
						case "add_plan": {
							if (!input.plan) throw new AtlasError("add_plan requires `plan`.");
							next = addPlanToAtlas(current, input.plan as AtlasPlanSeedInput, toEdges(input.edges), { activate: input.activate });
							summary ||= `Added plan "${input.plan.title}"`;
							note = input.activate
								? `Activated "${input.plan.id}" (seed — crystallize with plan_init before quizzing).`
								: `Added "${input.plan.id}" to the Atlas.`;
							break;
						}
						case "split_plan": {
							if (!input.planId) throw new AtlasError("split_plan requires `planId`.");
							if (!input.replacements || input.replacements.length < 2) {
								throw new AtlasError("split_plan requires `replacements` with at least 2 plans.");
							}
							next = splitAtlasPlan(current, input.planId, input.replacements as AtlasPlanSeedInput[], toEdges(input.edges), {
								activePlanId: input.activePlanId,
							});
							summary ||= `Split "${input.planId}" into ${input.replacements.length} plans`;
							note = `Split complete. Active plan: "${next.activePlanId}".`;
							break;
						}
						case "merge_plans": {
							if (!input.sourcePlanId || !input.targetPlanId) {
								throw new AtlasError("merge_plans requires `sourcePlanId` and `targetPlanId`.");
							}
							next = mergeAtlasPlans(current, input.sourcePlanId, input.targetPlanId, {
								title: input.patch?.title,
								goal: input.patch?.goal,
								sources: input.patch?.sources,
							});
							summary ||= `Merged "${input.sourcePlanId}" into "${input.targetPlanId}"`;
							note = `Merged "${input.sourcePlanId}" into "${input.targetPlanId}". Active plan: "${next.activePlanId}".`;
							break;
						}
						case "activate_plan": {
							if (!input.planId) throw new AtlasError("activate_plan requires `planId`.");
							next = activateAtlasPlan(current, input.planId);
							const active = activeAtlasPlan(next)!;
							const unmet = unmetPrerequisitesOf(next, active.id);
							const unmetMsg = unmet.length > 0
								? ` Non-linear jump: prerequisites not yet consolidated: ${unmet.map((u) => `${u.id} (${u.status})`).join(", ")} — run a brief boundary probe on needed premises before assuming them.`
								: "";
							note = active.tree && active.tree.nodes.length > 0
								? `Active plan is now "${active.id}" (depth=${active.depth}, ${active.tree.nodes.length} nodes: ${active.tree.nodes.map((n) => n.id).join(", ")}).${unmetMsg}`
								: `Active plan is now "${active.id}" (depth=${active.depth}, SEED — call plan_init with planId "${active.id}" to crystallize before quizzing).${unmetMsg}`;
							break;
						}
						case "update_plan": {
							if (!input.planId) throw new AtlasError("update_plan requires `planId`.");
							next = updateAtlasPlan(
								current,
								input.planId,
								input.patch ?? {},
								input.edges ? toEdges(input.edges) : undefined,
							);
							note = `Updated plan "${input.planId}".`;
							break;
						}
						case "record_handover": {
							const targetId = input.planId ?? current.activePlanId;
							if (!input.handover) throw new AtlasError("record_handover requires `handover`.");
							next = recordAtlasHandover(
								current,
								targetId,
								{
									solid: input.handover.solid,
									fragileGaps: input.handover.fragileGaps,
									clicks: input.handover.clicks,
									impactOnNext: input.handover.impactOnNext,
								},
								input.handover.nextStatus,
							);
							note = `Recorded handover for "${targetId}"${input.handover.nextStatus ? ` (status -> ${input.handover.nextStatus})` : ""}.`;
							break;
						}
						case "set_symbols": {
							if (!input.symbols || input.symbols.length === 0) {
								throw new AtlasError("set_symbols requires at least one symbol entry.");
							}
							next = upsertAtlasSymbols(current, input.symbols as CourseSymbol[]);
							note = `Saved ${next.symbols?.length ?? 0} course symbol convention(s).`;
							break;
						}
					}

					persistAtlas(ctx.chatStore, ctx.chatId, next);
					if (consentKey) consumedAtlasConsents().add(consentKey);
					return {
						text: JSON.stringify({
							ok: true,
							action: input.action,
							activePlanId: next.activePlanId,
							planIds: next.plans.map((p) => p.id),
							note,
						}),
						details: {
							ok: true,
							action: input.action,
							atlas: next,
							...(needsConsent ? { consumedConsent: true } : {}),
							...(summary ? { changeSummary: summary } : {}),
						},
					};
				} catch (err) {
					if (err instanceof AtlasError) return { ok: false, error: err.message };
					throw err;
				}
			}),
		},
	};
}
