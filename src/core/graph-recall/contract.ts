/**
 * Blank-canvas concept mapping (fork, Wave 3 — Pillar 3.1,
 * docs/wave3-synthesis-and-transfer.md).
 *
 * Retrieval-based concept mapping (Karpicke & Blunt, 2011): the learner
 * rebuilds a piece of the knowledge graph (or of an Atlas plan) from closed
 * memory, then sees a causal diff against the real structure. Three levels
 * of structural fading:
 *
 *  1. Skeleton wiring: 5–8 nodes are given loose; the learner wires the
 *     arguments, grouping JOINT premises (`A ∧ B ⇒ C` is not `A ⇒ C`).
 *  2. Bridge discovery: only the foundations and the final conclusions are
 *     given; 2–3 intermediate nodes are blank slots to recall.
 *  3. Cold blank canvas (D+7 / D+21): only the title; the learner rebuilds
 *     the generators and their relations.
 *
 * Pure types, constants and parsers; browser-safe.
 */

/** Writes carry this header (the fork controls' same-origin pattern). */
export const GRAPH_RECALL_HEADER = "x-learnharness-recall";

export const RECALL_LEVELS = [1, 2, 3] as const;
export type RecallLevel = (typeof RECALL_LEVELS)[number];

/** The learner's annotation of an argument. The diff grades structure and
 *  direction; the label is the learner's reading of the link. */
export const RECALL_RELATIONS = ["implies", "requires", "generalizes", "breaks_if_violated"] as const;
export type RecallRelationLabel = (typeof RECALL_RELATIONS)[number];

/** The rung each level is evidence for (docs/rigor.md). */
export const RECALL_LEVEL_RUNG: Readonly<Record<RecallLevel, number>> = { 1: 4, 2: 5, 3: 6 };

/** Nodes in one reconstruction (keeps the canvas readable). */
export const RECALL_NODES_MIN = 5;
export const RECALL_NODES_MAX = 8;
/** Blank slots in a bridge-discovery challenge. */
export const RECALL_SLOTS_MIN = 2;
export const RECALL_SLOTS_MAX = 3;

/** The cold-canvas checkpoints, in days after the anchor. */
export const RECALL_COLD_CHECKPOINTS = [7, 21] as const;
export type RecallColdCheckpoint = "D+7" | "D+21";

/** Limits on what the learner can send. */
export const RECALL_STUDENT_NODES_MAX = 24;
export const RECALL_STUDENT_ARGUMENTS_MAX = 48;
export const RECALL_LABEL_MAX = 200;
export const RECALL_STATEMENT_MAX = 600;

/** What to rebuild. */
export type RecallTargetSpec =
	/** A knowledge-graph cluster (its id), optionally narrowed to some of its
	 *  propositions. */
	| { kind: "graph_cluster"; sourceId: string; propositionIds?: string[] }
	/** A crystallized Atlas plan (or a session's single plan: `main`). */
	| { kind: "atlas_plan"; chatId: string; planId: string };

/** One node of the reference structure (never sent before the submit). */
export interface RecallRefNode {
	/** The proposition id or the plan node id. */
	id: string;
	label: string;
	statement?: string;
	/** Other phrasings (graph aliases); text alignment reads them. */
	aliases: string[];
	/** The mastery entity the node is (`graph:<id>` / `plan:<chat>:<node>`). */
	entityKey: string;
}

/** One argument of the reference: its premises JOINTLY imply the conclusion. */
export interface RecallRefArgument {
	/** The chain id (`arg_…`) or a plan-edge id (`edge:<from>><to>`). */
	id: string;
	premiseIds: string[];
	conclusionId: string;
}

export interface RecallReference {
	nodes: RecallRefNode[];
	arguments: RecallRefArgument[];
}

/** A node shown in the challenge. */
export interface RecallChallengeNode {
	/** A canonical id (given/anchor) or a slot id (`slot_1`). */
	id: string;
	role: "given" | "anchor" | "slot";
	/** Empty for slots. */
	label: string;
	statement?: string;
}

/** What the learner gets: no edge of the reference, no slot's content. */
export interface RecallChallenge {
	sessionId: string;
	level: RecallLevel;
	target: RecallTargetSpec;
	title: string;
	nodes: RecallChallengeNode[];
	/** Level 3: how many generators the reference holds (a hideable hint). */
	generatorCountHint?: number;
	createdAt: string;
}

/** A node the learner placed. */
export interface RecallStudentNode {
	id: string;
	/** Present when the node was given (level 1, level 2 anchors). */
	canonicalId?: string;
	label: string;
	statement?: string;
	x: number;
	y: number;
}

/** An argument the learner drew: 1 premise is direct, 2+ is a conjunction. */
export interface RecallStudentArgument {
	id: string;
	premiseNodeIds: string[];
	conclusionNodeId: string;
	relation: RecallRelationLabel;
}

export interface RecallCanvasSubmission {
	nodes: RecallStudentNode[];
	arguments: RecallStudentArgument[];
	/** Time on the canvas, in milliseconds. */
	elapsedMs: number;
}

// ─── the diff ───────────────────────────────────────────────────────────────

/** Green, amber or red-dashed, by reference argument. */
export const RECALL_VERDICT_KINDS = ["exact_match", "inverted_direction", "split_joint_premise", "partial_premises", "missing_link"] as const;
export type RecallVerdictKind = (typeof RECALL_VERDICT_KINDS)[number];

export type RecallVerdictColor = "green" | "amber" | "red";

export function recallVerdictColor(kind: RecallVerdictKind): RecallVerdictColor {
	if (kind === "exact_match") return "green";
	if (kind === "missing_link") return "red";
	return "amber";
}

export interface RecallArgumentVerdict {
	refArgumentId: string;
	premiseIds: string[];
	conclusionId: string;
	kind: RecallVerdictKind;
	/** Partial premises: the co-premises the learner left out… */
	missingPremiseIds?: string[];
	/** …or added (a premise set that differs). */
	extraPremiseIds?: string[];
	/** The learner's arguments that matched (or inverted) it. */
	studentArgumentIds: string[];
}

/** A learner argument that is not in the reference: shown neutral, for
 *  reflection, never penalized. */
export interface RecallExtraArgument {
	studentArgumentId: string;
	/** Some node of it could not be matched to the reference. */
	unmatchedNode: boolean;
}

export interface RecallNodeAlignment {
	studentNodeId: string;
	canonicalId: string | null;
	/** 1 for a given node; the text overlap (or the model's confidence). */
	confidence: number;
	method: "given" | "text" | "semantic" | "none";
}

export interface RecallDiffMetrics {
	referenceArguments: number;
	studentArguments: number;
	exact: number;
	inverted: number;
	split: number;
	partial: number;
	missing: number;
	extra: number;
	/** Exact matches over the learner's arguments (null without any). */
	precision: number | null;
	/** Exact matches over the reference arguments. */
	recall: number;
	/** Exact joint arguments over the reference's joint ones (null without any). */
	jointPremiseAccuracy: number | null;
	matchedNodes: number;
	referenceNodes: number;
	/** 0–100: green 1, amber ½, red 0, averaged over the reference. */
	score: number;
}

export interface RecallSuggestion {
	kind: "review-node" | "flashcard-cue" | "bank-question";
	entityKey: string;
	label: string;
}

export interface RecallDiff {
	verdicts: RecallArgumentVerdict[];
	extras: RecallExtraArgument[];
	alignment: RecallNodeAlignment[];
	metrics: RecallDiffMetrics;
	suggestions: RecallSuggestion[];
}

// ─── the session ────────────────────────────────────────────────────────────

export interface RecallSessionRecord {
	id: string;
	target: RecallTargetSpec;
	level: RecallLevel;
	title: string;
	challenge: RecallChallenge;
	/** Server-side until the submit. */
	reference: RecallReference;
	/** Level 2: the canonical node each slot hides. */
	slotAnswers?: Record<string, string>;
	createdAt: string;
	submittedAt?: string;
	elapsedMs?: number;
	submission?: RecallCanvasSubmission;
	diff?: RecallDiff;
	/** The optional AI alignment of free nodes was applied. */
	semanticEvalUsed?: boolean;
	semanticFeedback?: Array<{ studentNodeId: string; feedback: string }>;
	masteryEventIds?: string[];
}

/** What the browser sees of a session: the reference only once submitted. */
export type RecallSessionView = Omit<RecallSessionRecord, "reference" | "slotAnswers"> & {
	reference?: RecallReference;
	slotAnswers?: Record<string, string>;
};

export function recallSessionView(record: RecallSessionRecord): RecallSessionView {
	const { reference, slotAnswers, ...rest } = record;
	return record.submittedAt ? { ...rest, reference, ...(slotAnswers ? { slotAnswers } : {}) } : rest;
}

/** A history row. */
export interface RecallSessionSummary {
	id: string;
	target: RecallTargetSpec;
	targetKey: string;
	level: RecallLevel;
	title: string;
	createdAt: string;
	submittedAt?: string;
	score?: number;
	semanticEvalUsed?: boolean;
}

export function recallSessionSummary(record: RecallSessionRecord): RecallSessionSummary {
	return {
		id: record.id,
		target: record.target,
		targetKey: recallTargetKey(record.target),
		level: record.level,
		title: record.title,
		createdAt: record.createdAt,
		...(record.submittedAt ? { submittedAt: record.submittedAt } : {}),
		...(record.diff ? { score: record.diff.metrics.score } : {}),
		...(record.semanticEvalUsed ? { semanticEvalUsed: true } : {}),
	};
}

/** A target's identity across sessions. */
export function recallTargetKey(target: RecallTargetSpec): string {
	return target.kind === "graph_cluster" ? `graph:${target.sourceId}` : `plan:${target.chatId}:${target.planId}`;
}

// ─── parsers ────────────────────────────────────────────────────────────────

const ID_RE = /^[A-Za-z0-9_.:>-]{1,200}$/;
const SESSION_ID_RE = /^rcl_[A-Za-z0-9]{6,40}$/;

function isObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function cleanText(value: unknown, max: number): string {
	if (typeof value !== "string") return "";
	const clean = value.replace(/\s+/g, " ").trim();
	return clean.length > max ? clean.slice(0, max) : clean;
}

export function isRecallSessionId(value: unknown): value is string {
	return typeof value === "string" && SESSION_ID_RE.test(value);
}

export function newRecallSessionId(random: () => number = Math.random): string {
	let tail = "";
	for (let i = 0; i < 8; i++) tail += Math.floor(random() * 36).toString(36);
	return `rcl_${Date.now().toString(36)}${tail}`;
}

export function isRecallLevel(value: unknown): value is RecallLevel {
	return value === 1 || value === 2 || value === 3;
}

export function parseRecallTarget(raw: unknown): RecallTargetSpec | null {
	if (!isObject(raw)) return null;
	if (raw.kind === "graph_cluster") {
		const sourceId = typeof raw.sourceId === "string" && ID_RE.test(raw.sourceId) ? raw.sourceId : null;
		if (!sourceId) return null;
		const ids = Array.isArray(raw.propositionIds)
			? [...new Set(raw.propositionIds.filter((id): id is string => typeof id === "string" && ID_RE.test(id)))].slice(0, 64)
			: [];
		return { kind: "graph_cluster", sourceId, ...(ids.length > 0 ? { propositionIds: ids } : {}) };
	}
	if (raw.kind === "atlas_plan") {
		const chatId = typeof raw.chatId === "string" && ID_RE.test(raw.chatId) ? raw.chatId : null;
		const planId = typeof raw.planId === "string" && ID_RE.test(raw.planId) ? raw.planId : null;
		if (!chatId || !planId) return null;
		return { kind: "atlas_plan", chatId, planId };
	}
	return null;
}

export type ParsedSubmission = { ok: true; value: RecallCanvasSubmission } | { ok: false; error: string };

/** Validate a canvas as the browser sends it. Unknown references between
 *  nodes and arguments are refusals; positions are clamped. */
export function parseRecallSubmission(raw: unknown): ParsedSubmission {
	if (!isObject(raw)) return { ok: false, error: "Expected a canvas." };
	if (!Array.isArray(raw.nodes) || !Array.isArray(raw.arguments)) return { ok: false, error: "The canvas needs nodes and arguments." };
	if (raw.nodes.length > RECALL_STUDENT_NODES_MAX) return { ok: false, error: `Up to ${RECALL_STUDENT_NODES_MAX} nodes.` };
	if (raw.arguments.length > RECALL_STUDENT_ARGUMENTS_MAX) return { ok: false, error: `Up to ${RECALL_STUDENT_ARGUMENTS_MAX} arrows.` };
	const nodes: RecallStudentNode[] = [];
	const ids = new Set<string>();
	for (const item of raw.nodes) {
		if (!isObject(item) || typeof item.id !== "string" || !ID_RE.test(item.id) || ids.has(item.id)) return { ok: false, error: "Every node needs a unique id." };
		const label = cleanText(item.label, RECALL_LABEL_MAX);
		const canonicalId = typeof item.canonicalId === "string" && ID_RE.test(item.canonicalId) ? item.canonicalId : undefined;
		if (!label && !canonicalId) continue; // an empty free node is dropped, not refused
		const statement = cleanText(item.statement, RECALL_STATEMENT_MAX);
		const x = typeof item.x === "number" && Number.isFinite(item.x) ? Math.max(-1e5, Math.min(1e5, item.x)) : 0;
		const y = typeof item.y === "number" && Number.isFinite(item.y) ? Math.max(-1e5, Math.min(1e5, item.y)) : 0;
		ids.add(item.id);
		nodes.push({ id: item.id, ...(canonicalId ? { canonicalId } : {}), label, ...(statement ? { statement } : {}), x, y });
	}
	const args: RecallStudentArgument[] = [];
	const argIds = new Set<string>();
	for (const item of raw.arguments) {
		if (!isObject(item) || typeof item.id !== "string" || !ID_RE.test(item.id) || argIds.has(item.id)) return { ok: false, error: "Every arrow needs a unique id." };
		const premises = Array.isArray(item.premiseNodeIds) ? [...new Set(item.premiseNodeIds.filter((id): id is string => typeof id === "string"))] : [];
		const conclusion = typeof item.conclusionNodeId === "string" ? item.conclusionNodeId : "";
		// An arrow whose node was dropped (empty) goes with it.
		if (!ids.has(conclusion) || premises.length === 0 || premises.some((id) => !ids.has(id))) continue;
		if (premises.includes(conclusion)) return { ok: false, error: "An arrow cannot point a node at itself." };
		const relation = (RECALL_RELATIONS as readonly string[]).includes(item.relation as string) ? (item.relation as RecallRelationLabel) : "implies";
		argIds.add(item.id);
		args.push({ id: item.id, premiseNodeIds: premises, conclusionNodeId: conclusion, relation });
	}
	const elapsedMs = typeof raw.elapsedMs === "number" && Number.isFinite(raw.elapsedMs) ? Math.max(0, Math.min(6 * 3_600_000, Math.round(raw.elapsedMs))) : 0;
	return { ok: true, value: { nodes, arguments: args, elapsedMs } };
}

/** A stored session line, or null when malformed. */
export function parseRecallSessionRecord(raw: unknown): RecallSessionRecord | null {
	if (!isObject(raw) || !isRecallSessionId(raw.id) || !isRecallLevel(raw.level)) return null;
	const target = parseRecallTarget(raw.target);
	if (!target || typeof raw.createdAt !== "string" || !isObject(raw.challenge) || !isObject(raw.reference)) return null;
	const reference = raw.reference as unknown as RecallReference;
	if (!Array.isArray(reference.nodes) || !Array.isArray(reference.arguments)) return null;
	return raw as unknown as RecallSessionRecord;
}
