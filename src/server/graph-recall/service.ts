/**
 * Blank-canvas recall, server side (fork, Wave 3 — Pillar 3.1,
 * docs/wave3-synthesis-and-transfer.md):
 *
 *  - targets: the graph clusters and crystallized plans worth rebuilding,
 *    each with its cold-recall checkpoint (D+7 / D+21) and history;
 *  - prepare: a challenge built from a sampled reference, which stays on
 *    the server until the submit (no edge, no slot content leaks);
 *  - submit: the deterministic causal diff, the ledger's evidence
 *    (`source: "graph_recall"`), the reference revealed for the overlay;
 *  - semantic preflight / grade: the optional model alignment of free
 *    nodes, re-recording the evidence under the same dedupe keys.
 */
import type { PiEngine } from "../../agent/models.ts";
import type { ChatRecord } from "../../core/contracts/chat.ts";
import type { GraphSnapshot } from "../../core/contracts/graph.ts";
import { emit } from "../../core/events.ts";
import {
	isRecallLevel,
	isRecallSessionId,
	newRecallSessionId,
	parseRecallSubmission,
	parseRecallTarget,
	recallSessionSummary,
	recallSessionView,
	recallTargetKey,
	type RecallCanvasSubmission,
	type RecallLevel,
	type RecallReference,
	type RecallSessionRecord,
	type RecallSessionSummary,
	type RecallSessionView,
	type RecallTargetSpec,
} from "../../core/graph-recall/contract.ts";
import { computeRecallDiff, recallMasteryDrafts } from "../../core/graph-recall/diff.ts";
import {
	atlasPlanReference,
	buildRecallChallenge,
	coldRecallCheckpoint,
	graphClusterReference,
	sampleRecallSubgraph,
	type RecallReferenceResult,
} from "../../core/graph-recall/sampler.ts";
import { equivalentKeysOf, type MasteryBridgeIndex } from "../../core/mastery/bridge.ts";
import { parseEntityKey, planEntityKey, type MasteryEvent, type MasteryEventDraft } from "../../core/mastery/contract.ts";
import { graphView } from "../graph.ts";
import { masterySnapshot, readMasterySettings, recordMasteryEvents } from "../mastery/store.ts";
import { stores } from "../stores.ts";
import { resolveWave3Engine } from "../wave3/engine.ts";
import { Wave3Error } from "../wave3/http-kit.ts";
import { wave3StepRecorder } from "../wave3/usage.ts";
import { alignRecallSemantically, recallSemanticTokens } from "./semantic-eval.ts";
import { listRecallSessions, readRecallSession, saveRecallSession } from "./store.ts";

const DAY_MS = 86_400_000;

export interface GraphRecallDeps {
	graph(): Pick<GraphSnapshot, "propositions" | "chains" | "clusters">;
	listChats(): Array<{ id: string; title: string; kind: string }>;
	getChat(id: string): ChatRecord | null;
	mastery(): { states: ReadonlyMap<string, { lastEventAt: string | null }>; bridges?: MasteryBridgeIndex };
	masteryEnabled(): boolean;
	recordEvents(drafts: readonly MasteryEventDraft[]): MasteryEvent[];
	engine(): Promise<PiEngine>;
	align: typeof alignRecallSemantically;
	now(): number;
	random(): number;
	dataDir?: string;
}

export const DEFAULT_GRAPH_RECALL_DEPS: GraphRecallDeps = {
	graph: () => graphView(),
	listChats: () => stores.chatStore.listChats(),
	getChat: (id) => stores.chatStore.getChat(id),
	mastery: () => masterySnapshot(),
	masteryEnabled: () => readMasterySettings().enabled,
	recordEvents: (drafts) => recordMasteryEvents(drafts),
	engine: resolveWave3Engine,
	align: alignRecallSemantically,
	now: () => Date.now(),
	random: Math.random,
};

// ─── references ─────────────────────────────────────────────────────────────

interface PlanSource {
	chatId: string;
	planId: string;
	courseTitle: string;
	planTitle: string;
	record: ChatRecord;
}

function planSources(deps: GraphRecallDeps): PlanSource[] {
	const out: PlanSource[] = [];
	for (const meta of deps.listChats()) {
		if (meta.kind === "practice") continue;
		const record = deps.getChat(meta.id);
		if (!record) continue;
		const courseTitle = record.atlas?.title || record.title || "Untitled course";
		if (record.atlas && record.atlas.plans.length > 0) {
			for (const plan of record.atlas.plans) {
				if (plan.tree && plan.tree.nodes.length > 0) out.push({ chatId: record.id, planId: plan.id, courseTitle, planTitle: plan.title, record });
			}
		} else if (record.tree && record.tree.nodes.length > 0) {
			out.push({ chatId: record.id, planId: "main", courseTitle, planTitle: record.title || "Main plan", record });
		}
	}
	return out;
}

function planTreeOf(record: ChatRecord, planId: string) {
	if (planId === "main" && !record.atlas?.plans.some((plan) => plan.id === "main")) return record.tree ?? null;
	return record.atlas?.plans.find((plan) => plan.id === planId)?.tree ?? null;
}

/** Plan node id → the proposition it is linked to (one, when unambiguous). */
function planGraphLinks(chatId: string, nodeIds: readonly string[], bridges: MasteryBridgeIndex | undefined): Map<string, string> {
	const links = new Map<string, string>();
	if (!bridges) return links;
	for (const nodeId of nodeIds) {
		const graphKeys = equivalentKeysOf(bridges, planEntityKey(chatId, nodeId)).filter((key) => key.startsWith("graph:"));
		if (graphKeys.length !== 1) continue;
		const parsed = parseEntityKey(graphKeys[0]);
		if (parsed?.kind === "graph") links.set(nodeId, parsed.propositionId);
	}
	return links;
}

function referenceFor(target: RecallTargetSpec, deps: GraphRecallDeps, graph = deps.graph(), bridges?: MasteryBridgeIndex): (RecallReferenceResult & { courseTitle?: string }) | null {
	if (target.kind === "graph_cluster") {
		return graphClusterReference({
			clusterId: target.sourceId,
			...(target.propositionIds ? { propositionIds: target.propositionIds } : {}),
			propositions: graph.propositions,
			chains: graph.chains,
			clusters: graph.clusters,
		});
	}
	const record = deps.getChat(target.chatId);
	if (!record) return null;
	const tree = planTreeOf(record, target.planId);
	if (!tree || tree.nodes.length === 0) return null;
	const planTitle = record.atlas?.plans.find((plan) => plan.id === target.planId)?.title ?? record.title ?? "Plan";
	const result = atlasPlanReference({
		chatId: record.id,
		planTitle,
		tree,
		graphLinks: planGraphLinks(record.id, tree.nodes.map((node) => node.id), bridges),
		chains: graph.chains,
	});
	return { ...result, courseTitle: record.atlas?.title || record.title || undefined };
}

// ─── targets ────────────────────────────────────────────────────────────────

export interface RecallTargetOption {
	target: RecallTargetSpec;
	targetKey: string;
	title: string;
	/** The course a plan belongs to. */
	subtitle?: string;
	nodeCount: number;
	argumentCount: number;
	jointCount: number;
	/** A cold blank canvas is due. */
	coldCheckpoint: "D+7" | "D+21" | null;
	sessions: number;
	lastScore?: number;
	lastLevel?: RecallLevel;
}

export interface RecallTargetsView {
	clusters: RecallTargetOption[];
	plans: RecallTargetOption[];
	recent: RecallSessionSummary[];
}

/** The latest evidence on any node of a reference. */
function lastEvidenceAt(reference: RecallReference, states: ReadonlyMap<string, { lastEventAt: string | null }>): string | null {
	let latest: string | null = null;
	for (const node of reference.nodes) {
		const at = states.get(node.entityKey)?.lastEventAt ?? null;
		if (at && (!latest || at > latest)) latest = at;
	}
	return latest;
}

function optionFor(
	target: RecallTargetSpec,
	result: RecallReferenceResult,
	history: readonly RecallSessionRecord[],
	states: ReadonlyMap<string, { lastEventAt: string | null }>,
	nowMs: number,
	subtitle?: string,
): RecallTargetOption {
	const key = recallTargetKey(target);
	const own = history.filter((session) => recallTargetKey(session.target) === key);
	const submitted = own.filter((session) => session.submittedAt);
	const first = submitted.length > 0 ? submitted.reduce((a, b) => (a.submittedAt! < b.submittedAt! ? a : b)).submittedAt! : null;
	const anchor = first ?? lastEvidenceAt(result.reference, states);
	const level3 = submitted.filter((session) => session.level === 3).map((session) => session.submittedAt!);
	const last = submitted[0];
	return {
		target,
		targetKey: key,
		title: result.title,
		...(subtitle ? { subtitle } : {}),
		nodeCount: result.reference.nodes.length,
		argumentCount: result.reference.arguments.length,
		jointCount: result.reference.arguments.filter((arg) => arg.premiseIds.length >= 2).length,
		coldCheckpoint: coldRecallCheckpoint(anchor, level3, nowMs),
		sessions: own.length,
		...(last?.diff ? { lastScore: last.diff.metrics.score, lastLevel: last.level } : {}),
	};
}

export function listRecallTargets(deps: GraphRecallDeps = DEFAULT_GRAPH_RECALL_DEPS): RecallTargetsView {
	const graph = deps.graph();
	const mastery = deps.mastery();
	const history = listRecallSessions(deps.dataDir);
	const nowMs = deps.now();
	const clusters: RecallTargetOption[] = [];
	for (const cluster of graph.clusters) {
		if (cluster.members.length < 3) continue;
		const target: RecallTargetSpec = { kind: "graph_cluster", sourceId: cluster.id };
		const result = referenceFor(target, deps, graph);
		if (!result || result.reference.arguments.length === 0) continue;
		clusters.push(optionFor(target, result, history, mastery.states, nowMs));
	}
	const plans: RecallTargetOption[] = [];
	for (const source of planSources(deps)) {
		const target: RecallTargetSpec = { kind: "atlas_plan", chatId: source.chatId, planId: source.planId };
		const result = referenceFor(target, deps, graph, mastery.bridges);
		if (!result || result.reference.nodes.length < 3 || result.reference.arguments.length === 0) continue;
		plans.push(optionFor(target, result, history, mastery.states, nowMs, source.courseTitle));
	}
	const byDue = (a: RecallTargetOption, b: RecallTargetOption) =>
		Number(Boolean(b.coldCheckpoint)) - Number(Boolean(a.coldCheckpoint)) || b.jointCount - a.jointCount || a.title.localeCompare(b.title);
	return {
		clusters: clusters.sort(byDue),
		plans: plans.sort(byDue),
		recent: history.slice(0, 20).map(recallSessionSummary),
	};
}

// ─── prepare / submit ───────────────────────────────────────────────────────

export function prepareRecall(raw: Record<string, unknown>, deps: GraphRecallDeps = DEFAULT_GRAPH_RECALL_DEPS): { session: RecallSessionView } {
	const target = parseRecallTarget(raw.target);
	if (!target) throw new Wave3Error("Choose a graph cluster or a plan to rebuild.", 400);
	if (!isRecallLevel(raw.level)) throw new Wave3Error("Choose a level (1, 2 or 3).", 400);
	const level = raw.level;
	const graph = deps.graph();
	const mastery = deps.mastery();
	const result = referenceFor(target, deps, graph, mastery.bridges);
	if (!result) throw new Wave3Error("That cluster or plan no longer exists.", 404);
	const nowMs = deps.now();
	const priorityIds = new Set(
		result.reference.nodes
			.filter((node) => {
				const at = mastery.states.get(node.entityKey)?.lastEventAt;
				return at ? nowMs - Date.parse(at) >= 7 * DAY_MS : false;
			})
			.map((node) => node.id),
	);
	const key = recallTargetKey(target);
	const seed = listRecallSessions(deps.dataDir).filter((session) => recallTargetKey(session.target) === key).length;
	const sample = sampleRecallSubgraph(result.reference, { level, seed, priorityIds });
	if (!sample) throw new Wave3Error("Nothing to rebuild yet: this piece has no reasoning chain between its ideas.", 409);
	const id = newRecallSessionId(deps.random);
	const createdAt = new Date(nowMs).toISOString();
	const built = buildRecallChallenge({ sessionId: id, level, target, title: result.title, sample, createdAt, random: deps.random });
	if (!built.ok) throw new Wave3Error(built.error, 409);
	const record: RecallSessionRecord = {
		id,
		target,
		level,
		title: result.title,
		challenge: built.challenge,
		reference: sample,
		...(built.slotAnswers ? { slotAnswers: built.slotAnswers } : {}),
		createdAt,
	};
	saveRecallSession(record, deps.dataDir);
	emit("synthesis-changed", { scope: "recall" });
	return { session: recallSessionView(record) };
}

function sessionOrThrow(id: string, deps: GraphRecallDeps): RecallSessionRecord {
	if (!isRecallSessionId(id)) throw new Wave3Error("Not found.", 404);
	const record = readRecallSession(id, deps.dataDir);
	if (!record) throw new Wave3Error("No such recall session.", 404);
	return record;
}

export function getRecallSession(id: string, deps: GraphRecallDeps = DEFAULT_GRAPH_RECALL_DEPS): { session: RecallSessionView } {
	return { session: recallSessionView(sessionOrThrow(id, deps)) };
}

/** Only the nodes the challenge gave may claim a canonical id. */
function sanitizeSubmission(record: RecallSessionRecord, submission: RecallCanvasSubmission): RecallCanvasSubmission {
	const given = new Set(record.challenge.nodes.filter((node) => node.role !== "slot").map((node) => node.id));
	return {
		...submission,
		nodes: submission.nodes.map((node) => {
			if (!node.canonicalId || given.has(node.canonicalId)) return node;
			const { canonicalId: _drop, ...rest } = node;
			return rest;
		}),
	};
}

function recordEvidence(record: RecallSessionRecord, deps: GraphRecallDeps, at: string): string[] {
	if (!record.diff) return [];
	try {
		if (!deps.masteryEnabled()) return [];
		const drafts = recallMasteryDrafts({ sessionId: record.id, level: record.level, at, reference: record.reference, verdicts: record.diff.verdicts, title: record.title });
		return deps.recordEvents(drafts).map((event) => event.id);
	} catch (err) {
		console.error(`[graph-recall ${record.id}] could not record mastery evidence:`, err);
		return record.masteryEventIds ?? [];
	}
}

export function submitRecall(id: string, raw: Record<string, unknown>, deps: GraphRecallDeps = DEFAULT_GRAPH_RECALL_DEPS): { session: RecallSessionView } {
	const record = sessionOrThrow(id, deps);
	if (record.submittedAt) throw new Wave3Error("This reconstruction was already submitted. Start a new one to try again.", 409);
	const parsed = parseRecallSubmission(raw.submission ?? raw);
	if (!parsed.ok) throw new Wave3Error(parsed.error, 400);
	const submission = sanitizeSubmission(record, parsed.value);
	const submittedAt = new Date(deps.now()).toISOString();
	const diff = computeRecallDiff(record.reference, submission, { ...(record.slotAnswers ? { slotAnswers: record.slotAnswers } : {}) });
	const next: RecallSessionRecord = { ...record, submission, diff, submittedAt, elapsedMs: submission.elapsedMs };
	const eventIds = recordEvidence(next, deps, submittedAt);
	if (eventIds.length > 0) next.masteryEventIds = eventIds;
	saveRecallSession(next, deps.dataDir);
	emit("synthesis-changed", { scope: "recall" });
	return { session: recallSessionView(next) };
}

// ─── the optional semantic alignment ────────────────────────────────────────

function freeNodesOf(record: RecallSessionRecord) {
	return (record.submission?.nodes ?? []).filter((node) => !node.canonicalId);
}

export function recallSemanticPreflight(id: string, deps: GraphRecallDeps = DEFAULT_GRAPH_RECALL_DEPS): { freeNodes: number; inputTokensEst: number } {
	const record = sessionOrThrow(id, deps);
	if (!record.submittedAt) throw new Wave3Error("Submit the reconstruction first.", 409);
	const free = freeNodesOf(record);
	if (free.length === 0) throw new Wave3Error("Every node was given: there is nothing for a model to align.", 409);
	return { freeNodes: free.length, inputTokensEst: recallSemanticTokens(record.reference, free) };
}

export async function recallSemanticGrade(id: string, deps: GraphRecallDeps = DEFAULT_GRAPH_RECALL_DEPS): Promise<{ session: RecallSessionView }> {
	const record = sessionOrThrow(id, deps);
	if (!record.submittedAt || !record.submission) throw new Wave3Error("Submit the reconstruction first.", 409);
	const free = freeNodesOf(record);
	if (free.length === 0) throw new Wave3Error("Every node was given: there is nothing for a model to align.", 409);
	const engine = await deps.engine();
	const mappings = await deps.align({ engine, reference: record.reference, free, onStep: wave3StepRecorder("graph-recall-semantic", deps.dataDir) });
	const semantic = new Map(mappings.map((mapping) => [mapping.studentNodeId, { canonicalId: mapping.canonicalId, confidence: mapping.confidence }]));
	const diff = computeRecallDiff(record.reference, record.submission, { ...(record.slotAnswers ? { slotAnswers: record.slotAnswers } : {}), semantic });
	const next: RecallSessionRecord = {
		...record,
		diff,
		semanticEvalUsed: true,
		semanticFeedback: mappings.filter((mapping) => mapping.feedback.trim()).map((mapping) => ({ studentNodeId: mapping.studentNodeId, feedback: mapping.feedback.trim().slice(0, 300) })),
	};
	const eventIds = recordEvidence(next, deps, record.submittedAt);
	if (eventIds.length > 0) next.masteryEventIds = eventIds;
	saveRecallSession(next, deps.dataDir);
	emit("synthesis-changed", { scope: "recall" });
	return { session: recallSessionView(next) };
}
