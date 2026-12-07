/**
 * KST probing — the transcript seam (fork, Wave 2 — docs/deep-rigor.md).
 *
 * The KST state is never stored anywhere but the transcript: `kst_init`'s
 * result details carry the declared graph with its priors, each
 * `kst_update`'s details carry one observation. Folding them in order
 * rebuilds the belief (kst.ts is pure and deterministic). `probe_done`
 * snapshots the final map as `kstFrontier` in its details; the teacher's
 * `<kst_frontier>` note, the probe-done card and the audit read that.
 *
 * Browser-safe and pure.
 */
import type { LhMessage } from "../native-messages.ts";
import {
	computeKstState,
	entropyReductionPct,
	kstConfigFor,
	KST_INFERENCE_MODES,
	KST_STATUSES,
	KST_STOP_REASONS,
	type KstEdge,
	type KstInferenceMode,
	type KstNode,
	type KstObservation,
	type KstStateSnapshot,
	type KstStatus,
	type KstStopReason,
} from "./kst.ts";

export const KST_INIT_TOOL = "kst_init";
export const KST_UPDATE_TOOL = "kst_update";

/** Where a node's prior came from. */
export type KstPriorSource = "ledger" | "default";

/** kst_init's persisted declaration (its result details' `init`). */
export interface KstInitRecord {
	nodes: Array<KstNode & { prior: number; priorSource: KstPriorSource }>;
	edges: KstEdge[];
	maxQuestions: number;
}

export type KstEvent = { type: "init"; init: KstInitRecord } | { type: "update"; observation: KstObservation };

export interface KstSession {
	init: KstInitRecord;
	observations: KstObservation[];
}

// ─── defensive readers (details are records written by our own tools, but
//     transcripts outlive code: parse, don't cast) ────────────────────────────

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

function readInit(raw: unknown): KstInitRecord | null {
	if (!isObj(raw) || !Array.isArray(raw.nodes) || !Array.isArray(raw.edges)) return null;
	const nodes: KstInitRecord["nodes"] = [];
	for (const n of raw.nodes) {
		if (!isObj(n)) return null;
		const id = str(n.id);
		const title = str(n.title);
		if (!id || !title) return null;
		const entityKey = str(n.entityKey);
		nodes.push({
			id,
			title,
			...(entityKey ? { entityKey } : {}),
			prior: num(n.prior) ?? 0.5,
			priorSource: n.priorSource === "ledger" ? "ledger" : "default",
		});
	}
	const edges: KstEdge[] = [];
	for (const e of raw.edges) {
		if (!isObj(e) || !str(e.from) || !str(e.to)) return null;
		edges.push({ from: e.from as string, to: e.to as string });
	}
	return { nodes, edges, maxQuestions: num(raw.maxQuestions) ?? kstConfigFor().maxQuestions };
}

function readObservation(raw: unknown): KstObservation | null {
	if (!isObj(raw)) return null;
	const nodeId = str(raw.nodeId);
	const outcome = raw.outcome;
	if (!nodeId || (outcome !== "correct" && outcome !== "partial" && outcome !== "incorrect" && outcome !== "dontKnow")) return null;
	const confidence = num(raw.confidence);
	const at = str(raw.at);
	return {
		nodeId,
		outcome,
		format: raw.format === "recall" ? "recall" : "mcq",
		...(confidence !== undefined ? { confidence } : {}),
		...(at ? { at } : {}),
	};
}

/** The successful kst_init / kst_update results, in transcript order. A
 *  result counts when its call came from a completed assistant message and
 *  the tool reported ok. */
export function kstEventsOf(messages: readonly LhMessage[]): KstEvent[] {
	const calls = new Set<string>();
	const events: KstEvent[] = [];
	for (const m of messages) {
		if (m.role === "assistant") {
			if (m.stopReason === "error" || m.stopReason === "aborted") continue;
			for (const block of m.content) {
				if (block.type === "toolCall" && (block.name === KST_INIT_TOOL || block.name === KST_UPDATE_TOOL)) calls.add(block.id);
			}
			continue;
		}
		if (m.role !== "toolResult" || m.isError || !calls.has(m.toolCallId)) continue;
		const details = m.details as Record<string, unknown> | null | undefined;
		if (!isObj(details) || details.ok !== true) continue;
		if (m.toolName === KST_INIT_TOOL) {
			const init = readInit(details.init);
			if (init) events.push({ type: "init", init });
		} else if (m.toolName === KST_UPDATE_TOOL) {
			const observation = readObservation(details.observation);
			if (observation) events.push({ type: "update", observation });
		}
	}
	return events;
}

/** The live session: the latest init and the observations after it. */
export function foldKstEvents(events: readonly KstEvent[]): KstSession | null {
	let session: KstSession | null = null;
	for (const event of events) {
		if (event.type === "init") session = { init: event.init, observations: [] };
		else if (session) session.observations.push(event.observation);
	}
	return session;
}

export function kstSnapshotOf(session: KstSession): KstStateSnapshot {
	return computeKstState(session.init.nodes, session.init.edges, session.observations, kstConfigFor(session.init.maxQuestions));
}

// ─── the frontier summary (probe_done details → card, teacher, audit) ───────

export interface KstFrontierNode {
	id: string;
	title: string;
	status: KstStatus;
	/** P(v ∈ K), two decimals. */
	probability: number;
	/** Longest prerequisite path above the node (roots are 0). */
	layer: number;
	/** How many answers bore on it directly. */
	asked: number;
}

export interface KstFrontierSummary {
	questions: number;
	entropyReductionPct: number;
	inferenceMode: KstInferenceMode;
	stopReason?: KstStopReason;
	/** Topological order. */
	nodes: KstFrontierNode[];
	edges: KstEdge[];
}

const round2 = (p: number) => Math.round(p * 100) / 100;

export function kstFrontierSummaryOf(snapshot: KstStateSnapshot): KstFrontierSummary {
	const byId = new Map(snapshot.posteriors.map((p) => [p.nodeId, p]));
	const order = [...snapshot.held, ...snapshot.outerFringe, ...snapshot.unverified, ...snapshot.notHeld];
	const rank = new Map(snapshot.posteriors.map((p, i) => [p.nodeId, i]));
	// Topological by layer, then declaration order — stable for rendering.
	order.sort((a, b) => byId.get(a)!.layer - byId.get(b)!.layer || rank.get(a)! - rank.get(b)!);
	return {
		questions: snapshot.observations.length,
		entropyReductionPct: entropyReductionPct(snapshot),
		inferenceMode: snapshot.inferenceMode,
		...(snapshot.stopReason ? { stopReason: snapshot.stopReason } : {}),
		nodes: order.map((id) => {
			const p = byId.get(id)!;
			return { id, title: p.title, status: p.status, probability: round2(p.probability), layer: p.layer, asked: p.askedCount };
		}),
		edges: snapshot.edges,
	};
}

/** The probe's frontier from a live session (null without kst_init). */
export function kstFrontierFromEvents(events: readonly KstEvent[]): KstFrontierSummary | null {
	const session = foldKstEvents(events);
	return session ? kstFrontierSummaryOf(kstSnapshotOf(session)) : null;
}

/** Defensive parse of a persisted summary (probe_done details). */
export function parseKstFrontier(raw: unknown): KstFrontierSummary | null {
	if (!isObj(raw) || !Array.isArray(raw.nodes) || raw.nodes.length === 0) return null;
	const nodes: KstFrontierNode[] = [];
	for (const n of raw.nodes) {
		if (!isObj(n)) return null;
		const id = str(n.id);
		const title = str(n.title);
		const status = n.status as KstStatus;
		if (!id || !title || !KST_STATUSES.includes(status)) return null;
		nodes.push({ id, title, status, probability: num(n.probability) ?? 0, layer: Math.max(0, Math.round(num(n.layer) ?? 0)), asked: num(n.asked) ?? 0 });
	}
	const edges: KstEdge[] = Array.isArray(raw.edges)
		? raw.edges.filter((e): e is KstEdge => isObj(e) && !!str(e.from) && !!str(e.to)).map((e) => ({ from: e.from, to: e.to }))
		: [];
	const mode = KST_INFERENCE_MODES.includes(raw.inferenceMode as KstInferenceMode) ? (raw.inferenceMode as KstInferenceMode) : "exact";
	const stop = KST_STOP_REASONS.includes(raw.stopReason as KstStopReason) ? (raw.stopReason as KstStopReason) : undefined;
	return {
		questions: Math.max(0, Math.round(num(raw.questions) ?? 0)),
		entropyReductionPct: Math.max(0, Math.min(100, Math.round(num(raw.entropyReductionPct) ?? 0))),
		inferenceMode: mode,
		...(stop ? { stopReason: stop } : {}),
		nodes,
		edges,
	};
}

/** The concluded probe's frontier: the first successful probe_done's
 *  details.kstFrontier, when it carried one. */
export function kstFrontierOfMessages(messages: readonly LhMessage[] | null | undefined): KstFrontierSummary | null {
	if (!Array.isArray(messages)) return null;
	for (const m of messages) {
		if (m.role !== "toolResult" || m.toolName !== "probe_done" || m.isError) continue;
		const details = m.details as Record<string, unknown> | null | undefined;
		if (!isObj(details) || details.ok !== true) continue;
		return parseKstFrontier(details.kstFrontier);
	}
	return null;
}

export const kstNodesWith = (summary: KstFrontierSummary, status: KstStatus) => summary.nodes.filter((n) => n.status === status);

const TITLE_CLIP = 80;
const clip = (s: string) => (s.length > TITLE_CLIP ? `${s.slice(0, TITLE_CLIP - 1)}…` : s);
const titles = (nodes: readonly KstFrontierNode[], withP = false) =>
	nodes.map((n) => (withP ? `${clip(n.title)} (p≈${n.probability.toFixed(2)})` : clip(n.title))).join("; ");

/**
 * The teacher's `<kst_frontier>` note (tutor state, never the system
 * prompt). Before the plan exists it carries the whole map to plan from;
 * once planned, only the nodes the probe left unverified (rule L2) — and
 * nothing when there are none.
 */
export function kstFrontierNote(summary: KstFrontierSummary | null, planned: boolean): string | undefined {
	if (!summary) return undefined;
	const unverified = kstNodesWith(summary, "unverified");
	if (planned) {
		if (unverified.length === 0) return undefined;
		return [
			"<kst_frontier>",
			`Left unverified by the probe — test each before the node that depends on it (L2): ${titles(unverified, true)}.`,
			"</kst_frontier>",
		].join("\n");
	}
	const lines = [
		"<kst_frontier>",
		`The probe's knowledge-space map (${summary.questions} adaptive question${summary.questions === 1 ? "" : "s"}, uncertainty down ${summary.entropyReductionPct}%). Plan from it:`,
	];
	const held = kstNodesWith(summary, "held");
	const fringe = kstNodesWith(summary, "outer_fringe");
	const beyond = kstNodesWith(summary, "not_held");
	if (held.length > 0) lines.push(`- Held (build on it, don't re-teach): ${titles(held)}.`);
	if (fringe.length > 0) lines.push(`- Outer fringe (ready to learn — start the main path here): ${titles(fringe)}.`);
	if (unverified.length > 0) lines.push(`- Unverified (test before the nodes that depend on them — L2): ${titles(unverified, true)}.`);
	if (beyond.length > 0) lines.push(`- Beyond the fringe (not yet held or untested): ${titles(beyond)}.`);
	lines.push("</kst_frontier>");
	return lines.join("\n");
}
