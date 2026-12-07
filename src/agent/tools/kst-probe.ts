import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import type { ChatStore, GraphStore } from "../../core/ports.ts";
import type { MasteryTagView } from "../../core/mastery/tags.ts";
import {
	clampPrior,
	computeKstState,
	entropyReductionPct,
	kstConfigFor,
	kstGraphProblems,
	kstPriorFromMastery,
	KST_MAX_QUESTIONS_MAX,
	KST_MAX_QUESTIONS_MIN,
	KST_NODES_MAX,
	KST_NODES_MIN,
	type KstObservation,
	type KstStateSnapshot,
} from "../../core/prober/kst.ts";
import {
	foldKstEvents,
	kstEventsOf,
	kstFrontierFromEvents,
	kstSnapshotOf,
	KST_INIT_TOOL,
	KST_UPDATE_TOOL,
	type KstEvent,
	type KstFrontierSummary,
	type KstInitRecord,
} from "../../core/prober/kst-context.ts";

/**
 * The prober's KST pair (fork, Wave 2 — docs/deep-rigor.md, KST): kst_init
 * declares the goal's candidate prerequisite DAG, kst_update folds one
 * answer into the belief and names the most informative next node.
 *
 * SERVER-SIDE and stateless beyond the transcript: every call rebuilds the
 * belief from the persisted kst_init / kst_update results (record) plus the
 * calls already made in this turn (the record only lands at turn end — the
 * closure carries the turn's own events). The model sees a compact JSON
 * reply; details keep the declaration / observation for the fold.
 */

/** What the KST tools close over. */
export interface KstProbeContext {
	chatId: string;
	chatStore: ChatStore;
	/** Present when the graph tools are on: title matches seed priors. */
	graphStore?: GraphStore;
	/** Each proposition's ledger view, by proposition id. */
	graphMastery?: () => ReadonlyMap<string, MasteryTagView>;
}

const kstInitInput = Type.Object({
	nodes: Type.Array(
		Type.Object({
			id: Type.String({ description: "A short stable slug for the concept (a-z, 0-9, hyphens) — kst_update names it." }),
			title: Type.String({ description: "The concept as a short name. When it is a proposition from list_propositions, use its exact name: the learner's record then seeds the prior." }),
			entityKey: Type.Optional(Type.String({ description: "Optional: the ledger entity, as graph:<propositionId>, when known." })),
		}),
		{ minItems: KST_NODES_MIN, maxItems: KST_NODES_MAX, description: `The goal's candidate concepts (${KST_NODES_MIN}–${KST_NODES_MAX}).` },
	),
	edges: Type.Array(
		Type.Object({
			from: Type.String({ description: "The prerequisite's id." }),
			to: Type.String({ description: "The id of the concept that requires it." }),
		}),
		{ description: "Prerequisite edges: `from` must be understood before `to`. Acyclic; only direct prerequisites." },
	),
	maxQuestions: Type.Optional(Type.Integer({
		minimum: KST_MAX_QUESTIONS_MIN,
		maximum: KST_MAX_QUESTIONS_MAX,
		description: `Optional: the adaptive question budget (default 8, ${KST_MAX_QUESTIONS_MIN}–${KST_MAX_QUESTIONS_MAX}).`,
	})),
});

const kstUpdateInput = Type.Object({
	nodeId: Type.String({ description: "The concept the answered question bore on (a kst_init id)." }),
	outcome: Type.Union([Type.Literal("correct"), Type.Literal("partial"), Type.Literal("incorrect"), Type.Literal("dontKnow")], {
		description: "The verdict: correct, partial, incorrect, or dontKnow (the learner said \"I don't know\").",
	}),
	format: Type.Optional(Type.Union([Type.Literal("mcq"), Type.Literal("recall")], {
		description: "mcq for a probe (multiple choice, default), recall for a free-recall answer.",
	})),
	confidence: Type.Optional(Type.Number({ minimum: 0, maximum: 100, description: "The learner's stated confidence (0–100), when the answer carried one." })),
});

const normalizeTitle = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

/** Seed each node's prior from the Mastery Ledger: an explicit graph:<id>
 *  key, else a unique exact proposition-name match; 0.50 otherwise. */
function seedPriors(
	ctx: KstProbeContext,
	nodes: ReadonlyArray<{ id: string; title: string; entityKey?: string }>,
): KstInitRecord["nodes"] {
	let mastery: ReadonlyMap<string, MasteryTagView> | null = null;
	try {
		mastery = ctx.graphMastery ? ctx.graphMastery() : null;
	} catch {
		mastery = null;
	}
	let byName: Map<string, string | null> | null = null;
	const nameIndex = () => {
		if (byName) return byName;
		byName = new Map();
		try {
			for (const node of ctx.graphStore?.readNodes() ?? []) {
				const key = normalizeTitle(node.name);
				const prior = byName.get(key);
				// A name shared by two propositions is ambiguous: no match.
				byName.set(key, prior === undefined || prior === node.id ? node.id : null);
			}
		} catch {
			// An unreadable graph only costs the seeding.
		}
		return byName;
	};
	return nodes.map((node) => {
		const entityKey = node.entityKey?.trim() || undefined;
		let view: MasteryTagView | undefined;
		if (mastery && entityKey?.startsWith("graph:")) view = mastery.get(entityKey.slice("graph:".length));
		if (mastery && !view) {
			const id = nameIndex().get(normalizeTitle(node.title));
			if (id) view = mastery.get(id);
		}
		return {
			id: node.id.trim(),
			title: node.title.trim(),
			...(entityKey ? { entityKey } : {}),
			prior: clampPrior(kstPriorFromMastery(view)),
			priorSource: view ? "ledger" : "default",
		};
	});
}

const bits = (b: number) => Math.round(b * 100) / 100;

/** The model-facing reply: where the belief stands and what to ask next. */
function replyOf(snapshot: KstStateSnapshot) {
	return {
		ok: true,
		questions: snapshot.observations.length,
		maxQuestions: snapshot.config.maxQuestions,
		inferenceMode: snapshot.inferenceMode,
		entropyReductionPct: entropyReductionPct(snapshot),
		recommendedNext: snapshot.recommendedNext.map((r) => ({
			nodeId: r.nodeId,
			title: r.title,
			infoGainBits: bits(r.expectedInfoGainBits),
			p: bits(r.probability),
		})),
		held: snapshot.held,
		outerFringe: snapshot.outerFringe,
		unverified: snapshot.unverified,
		notHeld: snapshot.notHeld,
		shouldStop: snapshot.shouldStop,
		...(snapshot.stopReason ? { stopReason: snapshot.stopReason } : {}),
	};
}

export interface KstProbeTools {
	tools: Record<string, AgentTool<any>>;
	/** The current frontier (record + this turn), null without kst_init —
	 *  probe_done attaches it. */
	frontier: () => KstFrontierSummary | null;
}

export function kstProbeTools(ctx: KstProbeContext): KstProbeTools {
	// The turn's own successful events — the record lands at turn end.
	const turnEvents: KstEvent[] = [];
	const events = (): KstEvent[] => {
		const record = ctx.chatStore.getChat(ctx.chatId);
		return [...(record ? kstEventsOf(record.messages) : []), ...turnEvents];
	};

	const kstInit: AgentTool<typeof kstInitInput> = {
		name: KST_INIT_TOOL,
		label: KST_INIT_TOOL,
		description:
			"Start adaptive (knowledge-space) probing: declare the goal's candidate prerequisite map — " +
			`${KST_NODES_MIN}–${KST_NODES_MAX} concepts and the direct prerequisite edges between them. ` +
			"The learner's record seeds each concept's prior; the reply names the most informative concept to probe first. " +
			"Re-calling it restarts the map. Then, after each answered probe or recall, report the verdict with kst_update.",
		parameters: kstInitInput,
		executionMode: "sequential",
		execute: serverExecute(KST_INIT_TOOL, kstInitInput, async ({ nodes, edges, maxQuestions }) => {
			const problems = kstGraphProblems(nodes, edges);
			if (problems.length > 0) return { ok: false, error: problems.join("\n") };
			const init: KstInitRecord = {
				nodes: seedPriors(ctx, nodes),
				edges: edges.map((e) => ({ from: e.from.trim(), to: e.to.trim() })),
				maxQuestions: kstConfigFor(maxQuestions).maxQuestions,
			};
			const snapshot = computeKstState(init.nodes, init.edges, [], kstConfigFor(init.maxQuestions));
			turnEvents.push({ type: "init", init });
			const seeded = init.nodes.filter((n) => n.priorSource === "ledger").length;
			return {
				text: JSON.stringify({ ...replyOf(snapshot), priorsFromRecord: seeded, initialEntropyBits: bits(snapshot.initialEntropyBits) }),
				details: { ok: true, init },
			};
		}),
	};

	const kstUpdate: AgentTool<typeof kstUpdateInput> = {
		name: KST_UPDATE_TOOL,
		label: KST_UPDATE_TOOL,
		description:
			"Fold one answered probe/recall into the knowledge-space belief: the concept it bore on and the verdict " +
			"(with the learner's stated confidence when there was one). Replies with the next most informative concept, " +
			"the held / outer-fringe / unverified / not-held split and whether to stop. Requires kst_init.",
		parameters: kstUpdateInput,
		executionMode: "sequential",
		execute: serverExecute(KST_UPDATE_TOOL, kstUpdateInput, async ({ nodeId, outcome, format, confidence }) => {
			const session = foldKstEvents(events());
			if (!session) return { ok: false, error: "No knowledge-space map yet — call kst_init first." };
			const id = nodeId.trim();
			if (!session.init.nodes.some((n) => n.id === id)) {
				return { ok: false, error: `Unknown nodeId "${id}". Known ids: ${session.init.nodes.map((n) => n.id).join(", ")}.` };
			}
			const observation: KstObservation = {
				nodeId: id,
				outcome,
				format: format ?? "mcq",
				// "I don't know" carries no confidence (the dock never sends one).
				...(confidence !== undefined && outcome !== "dontKnow" ? { confidence: Math.max(0, Math.min(100, Math.round(confidence))) } : {}),
				at: new Date().toISOString(),
			};
			const snapshot = kstSnapshotOf({ init: session.init, observations: [...session.observations, observation] });
			turnEvents.push({ type: "update", observation });
			return { text: JSON.stringify(replyOf(snapshot)), details: { ok: true, observation } };
		}),
	};

	return {
		tools: { [KST_INIT_TOOL]: kstInit, [KST_UPDATE_TOOL]: kstUpdate },
		frontier: () => {
			try {
				return kstFrontierFromEvents(events());
			} catch (err) {
				console.error(`[chat ${ctx.chatId}] KST frontier snapshot failed:`, err);
				return null;
			}
		},
	};
}
