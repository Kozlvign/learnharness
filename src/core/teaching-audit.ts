/**
 * The teaching audit (fork, docs/rigor.md): a pure fold over one chat
 * record that measures the session against the rigor doctrine's rules and
 * renders a Markdown report in Portuguese (the learner's language) for
 * review conversations. `scripts/audit-session.ts` is its command line.
 *
 * It reads only what the record holds: the question calls' audit tags
 * (intent, rung, gap, source, purpose), the learner's answers, the markers
 * (session-resume, course-seed) and the timestamps. Old chats without tags
 * still get every indicator that does not need them; classes are inferred
 * from 3-hour gaps when no marker exists.
 */
import { healEncodedArguments } from "./argument-heal.ts";
import {
	failedOutputCallIds,
	formatResumeGap,
	SEND_TO_USER_TOOL,
	sendToUserText,
	SESSION_RESUME_GAP_MS,
	userFacingTextOf,
	type LhMessage,
} from "./native-messages.ts";
import { ASK_PURPOSES, normalizeOptions, normalizeQuizType, questionHints, resolveCorrect, TEACH_INTENTS } from "./question-core.ts";
import { CREATE_COURSE_TOOL } from "./course.ts";
import { ATLAS_INIT_TOOL, ATLAS_MUTATE_TOOL, atlasNodeIndex, deriveAtlasProgressLh } from "./atlas.ts";
import type { CourseAtlas } from "./contracts/atlas.ts";
import { parseWorkedExample, WORKED_EXAMPLE_TOOL } from "./worked-example.ts";
import { effectiveFadingMode, fadedStepIndexes, groupWorkedExampleSubgoals, parseWorkedExamplePrescription, type WorkedExampleScaffold } from "./worked-example-fading.ts";
import { EXPLAINER_SIGNAL_CUSTOM_TYPE } from "./explainer/signals.ts";
import { EXPLAINER_TOOL, parseExplainer, type ExplainerKind } from "./explainer/contract.ts";
import { CHECK_VERDICT_TOOL, CONFIDENCE_CERTAIN_FROM, parseCheckVerdictDetails } from "./mastery/contract.ts";
import { kstFrontierOfMessages, kstNodesWith } from "./prober/kst-context.ts";
import { ERROR_HUNT_TOOL } from "./questions/error-hunt-core.ts";
import { PROTEGE_INVITE_TOOL, PROTEGE_SIGNAL_CUSTOM_TYPE, type ProtegeSignalDetails } from "./protege/contract.ts";
// Fork, Wave 3 (docs/wave3-synthesis-and-transfer.md): problem posing (PP1) & wild mode (W1).
import { PROBLEM_POSING_TOOL, type PosingVerdictKind } from "./problem-posing/contract.ts";
import { namesMissingPremise } from "./wild-mode/contract.ts";

type Assistant = Extract<LhMessage, { role: "assistant" }>;
type ToolResult = Extract<LhMessage, { role: "toolResult" }>;

/** The audited shape of a chat record (the JSON file's fields). */
export interface AuditRecord {
	id: string;
	title: string;
	createdAt?: string;
	updatedAt?: string;
	kind?: string;
	atlas?: CourseAtlas;
	messages: readonly LhMessage[];
	/** Fork, Wave 3 (PP1): each problem-posing card's latest verdict, by tool
	 *  call id (null = never tested), when the audit CLI reads the challenge
	 *  store; absent from a bare chat file. */
	posingOutcomes?: Readonly<Record<string, PosingVerdictKind | null>>;
	/** Fork, Wave 3 (W1): per-session settings (wildMode opt-in). */
	settings?: { wildMode?: boolean };
}

export interface AuditQuestion {
	/** Index of the posing assistant message in the record. */
	index: number;
	callId: string;
	at: number;
	tool: string;
	phase: "probe" | "teach" | "ask";
	format: "choice" | "free" | "ask";
	type?: "predict" | "check";
	nodeId?: string;
	intent?: string;
	rung?: number;
	gap?: string;
	source?: string;
	purpose?: string;
	text: string;
	classIndex: number;
	answered: boolean;
	answeredAt?: number;
	/** Multiple choice only; null for free recall (the tutor grades it in prose). */
	correct?: boolean | null;
	dontKnow?: boolean;
	confidence?: number;
	reasoning: boolean;
	answerValue?: string;
	answerText?: string;
	dismissed?: boolean;
	/** Progressive hints the call carried (fork, docs/rigor.md); absent when none. */
	hintsTotal?: number;
	/** How many of them the learner opened before answering; absent when none. */
	hintsRevealed?: number;
	/** Fork, Wave 2 (docs/deep-rigor.md): a productive-failure prediction. */
	productiveFailure?: boolean;
	/** Message index of the learner's answer, when answered. */
	answerIndex?: number;
}

export interface AuditClass {
	index: number;
	start: number;
	end: number;
	gapBeforeMs: number | null;
	/** A session-resume marker recorded this class's start. */
	marked: boolean;
	questions: number;
	/** The intents of the class's first teach questions (up to 4). */
	openingIntents: (string | undefined)[];
}

export interface AuditFlag {
	rule: string;
	/** Message index the flag points at. */
	index: number;
	message: string;
}

export interface AuditPlanChange {
	index: number;
	at: number;
	nodes: number;
	added: string[];
	removed: string[];
}

export type AuditVisualKind = "demo" | "visual" | "annotated-image" | "show-image" | "mermaid";

export interface AuditVisual {
	/** Message index where the visual was delivered or emitted. */
	index: number;
	kind: AuditVisualKind;
	/** Short title, path, or summary of the visual. */
	label: string;
	/** Whether accompanying user-facing prose anchored the visual.
	 *  "pending" = steer delivered at the tail with no assistant reply yet. */
	anchored: "yes" | "no" | "pending";
}

export interface AuditAtlasPlanRow {
	id: string;
	title: string;
	kind: string;
	depth: string;
	status: string;
	crystallized: boolean;
	visitedNodes: number;
	totalNodes: number;
	highestRung: number | null;
	openGaps: string[];
	hasHandover: boolean;
}

export interface AuditAtlasSummary {
	title: string;
	activePlanId: string;
	plans: AuditAtlasPlanRow[];
	symbolCount: number;
	crossPlanReviews: number;
	mutations: Array<{ index: number; tool: string; action: string; ok: boolean }>;
}

/** One worked_example card (fork, docs/worked-examples.md, "Fading and
 *  subgoals"): its fading, subgoals, the scaffold in force and what the
 *  learner did with its faded steps (the explainer-signal markers). */
export interface AuditWorkedExample {
	index: number;
	callId: string;
	title?: string;
	nodeId?: string;
	mode: "full" | "backward" | "targeted";
	steps: number;
	fadedSteps: number;
	/** Subgoal groups. */
	subgoals: number;
	/** The scaffold the learner's mastery prescribed for its node. */
	prescribed?: WorkedExampleScaffold;
	completed: number;
	partial: number;
	revealed: number;
	allRevealed: boolean;
}

/** Fork (docs/rigor.md, L6): a teach check missed at 80% confidence or
 *  more, with the autopsy its verdict recorded (mastery/bugs.ts). */
export interface AuditConfidentMiss {
	index: number;
	callId: string;
	nodeId?: string;
	confidence: number;
	bugSlug?: string;
	assumedRule?: string;
	confusedWithKey?: string;
}

export interface AuditReport {
	id: string;
	title: string;
	createdAt?: string;
	updatedAt?: string;
	models: string[];
	messageCount: number;
	questions: AuditQuestion[];
	classes: AuditClass[];
	flags: AuditFlag[];
	planChanges: AuditPlanChange[];
	nodeTitles: Record<string, string>;
	ankiCards: Record<string, number>;
	coursesCreated: { index: number; title: string; ok: boolean }[];
	visuals: AuditVisual[];
	/** Fork (docs/multimodal-explainers.md): count of valid explainer cards by kind. */
	explainers: Partial<Record<ExplainerKind, number>>;
	/** Fork (docs/worked-examples.md): the session's worked examples. */
	workedExamples?: AuditWorkedExample[];
	/** Fork (docs/rigor.md, L6): the confident misses and their autopsies. */
	confidentMisses?: AuditConfidentMiss[];
	atlas?: AuditAtlasSummary;
	/** Share of teach questions carrying an intent tag (0–1). */
	tagCoverage: number;
	/** Fork, Wave 2 (docs/deep-rigor.md, PF1): productive-failure attempts and
	 *  how many the next teaching turn consolidated with a contrast. Absent
	 *  when the session has none. */
	productiveFailure?: { attempts: number; consolidated: number; pending: number };
	/** Fork, Wave 2 (docs/deep-rigor.md, L2-KST): the adaptive probe's map and
	 *  whether teaching checked what it left unverified. Absent without KST. */
	kst?: AuditKst;
	/** EH1 (fork, Wave 2): the error hunts; absent when none was posed. */
	errorHunts?: AuditErrorHunts;
	/** VV1 (fork, Wave 2): Protégé / Viva Voce invites and completed defenses. */
	protege?: AuditProtege;
	/** PP1 (fork, Wave 3): the problem-posing cards; absent when none was shown. */
	posing?: AuditPosing;
	/** W1 (fork, Wave 3): Wild Mode checks (missing-premise rigor). */
	wildMode?: AuditWildMode;
}

/** W1 (fork, Wave 3 — docs/wave3-synthesis-and-transfer.md): Wild Mode checks
 *  and whether `missing_premise` checks actually required identifying the
 *  missing condition rather than silently assuming it. */
export interface AuditWildMode {
	enabled: boolean;
	missingPremiseChecks: number;
	missingPremiseViolations: number;
	items: Array<{
		index: number;
		tool: string;
		stem: string;
		demandedMissingPremise: boolean;
	}>;
}

/** PP1 (fork, Wave 3 — docs/wave3-synthesis-and-transfer.md): the session's
 *  problem-posing cards and whether the tutor's reply to the learner's next
 *  message tried to validate or refute. */
export interface AuditPosing {
	calls: number;
	/** With the challenge store's outcomes: the cards tested, and survived. */
	tested?: number;
	survived?: number;
	items: Array<{
		index: number;
		kind: string;
		title: string;
		/** The latest verdict (store), null when never tested, absent when unknown. */
		verdict?: PosingVerdictKind | null;
		/** The tutor's reply after the learner's next message: tried to
		 *  validate or refute it (yes), did not (no), not reached (pending). */
		refutation: "yes" | "no" | "pending";
	}>;
}

export interface AuditKst {
	/** Message index of the probe_done result carrying the map. */
	index: number;
	questions: number;
	entropyReductionPct: number;
	inferenceMode: string;
	stopReason?: string;
	held: number;
	outerFringe: number;
	unverified: number;
	notHeld: number;
	/** Each unverified node and the first teach question that checked it. */
	l2: Array<{ title: string; checkedAt?: number; correct?: boolean | null }>;
}

/** EH1 (fork, Wave 2 — docs/deep-rigor.md): the session's error hunts. */
export interface AuditErrorHunts {
	total: number;
	answered: number;
	solid: number;
	/** Answered flawed hunts whose first break the learner found. */
	located: number;
	flawedAnswered: number;
	/** Answered solid hunts the learner flagged as wrong. */
	falsePositives: number;
	solidAnswered: number;
	items: Array<{ index: number; nodeId?: string; rung?: number; isSolid: boolean; pick?: string; outcome?: string; exposed: boolean }>;
}

/** VV1 (fork, Wave 2): Protégé ("Skeptical Learner") & 3-min Oral Defense activity. */
export interface AuditProtege {
	invites: number;
	completed: number;
	passed: number;
	partial: number;
	needsRepair: number;
	totalTabooViolations: number;
	handoversApplied: number;
	entries: ProtegeSignalDetails["entries"];
}

const QUESTION_TOOL_NAMES = new Set(["quiz", "explain", "probe", "recall", "ask_user_question", ERROR_HUNT_TOOL]);
const CONFIDENT = 70;
const MERMAID_BLOCK_RE = /```mermaid\b[^\n]*\n[\s\S]*?```/gi;

function countMermaidBlocks(text: string): number {
	return text.match(MERMAID_BLOCK_RE)?.length ?? 0;
}

function proseOutsideMermaid(text: string): string {
	return text.replace(MERMAID_BLOCK_RE, " ").replace(/\s+/g, " ").trim();
}

/** A response followed by a question nudge (src/agent/question-nudge.ts)
 *  did not end its turn: the turn went on to ask for the question. */
function followedByNudge(messages: readonly LhMessage[], index: number): boolean {
	const next = messages[index + 1];
	return next?.role === "custom" && next.customType === "question-nudge";
}

/** Whether the assistant turn containing `index` carries user-facing prose outside Mermaid blocks. */
function turnHasProseOutsideMermaid(
	messages: readonly LhMessage[],
	index: number,
	failedOutputs: ReadonlySet<string>,
): boolean {
	const hasProse = (m: LhMessage) =>
		m.role === "assistant" && proseOutsideMermaid(userFacingTextOf((m as Assistant).content, failedOutputs).join(" ")).length > 0;
	if (hasProse(messages[index]!)) return true;
	for (let j = index - 1; j >= 0; j--) {
		const msg = messages[j]!;
		if (msg.role === "user") break;
		if (msg.role === "custom") {
			if (msg.customType === "plan-block" || msg.customType === "atlas-block" || msg.customType === "question-nudge") continue;
			break;
		}
		if (msg.role === "toolResult") {
			if (QUESTION_TOOL_NAMES.has(msg.toolName)) break;
			continue;
		}
		if (msg.role === "assistant") {
			if ((msg as Assistant).stopReason === "stop" && !followedByNudge(messages, j)) break;
			if (hasProse(msg)) return true;
		}
	}
	if ((messages[index] as Assistant).stopReason !== "stop") {
		for (let j = index + 1; j < messages.length; j++) {
			const msg = messages[j]!;
			if (msg.role === "user") break;
			if (msg.role === "custom") {
				if (msg.customType === "plan-block" || msg.customType === "question-nudge") continue;
				break;
			}
			if (msg.role === "toolResult") {
				if (QUESTION_TOOL_NAMES.has(msg.toolName)) break;
				continue;
			}
			if (msg.role === "assistant") {
				if (hasProse(msg)) return true;
				if ((msg as Assistant).stopReason === "stop" && !followedByNudge(messages, j)) break;
			}
		}
	}
	return false;
}

/** Whether a delivered visual/demo steer at `index` is followed by assistant prose before the next learner input. */
function steerAnchoringStatus(
	messages: readonly LhMessage[],
	index: number,
	failedOutputs: ReadonlySet<string>,
): "yes" | "no" | "pending" {
	let sawAssistant = false;
	for (let j = index + 1; j < messages.length; j++) {
		const msg = messages[j]!;
		if (msg.role === "user") return "no";
		if (msg.role === "toolResult" && QUESTION_TOOL_NAMES.has(msg.toolName)) return "no";
		if (msg.role === "custom") {
			if (msg.customType === "session-resume" || msg.customType === "practice-thinking") return "no";
			continue;
		}
		if (msg.role === "assistant") {
			sawAssistant = true;
			const prose = proseOutsideMermaid(userFacingTextOf((msg as Assistant).content, failedOutputs).join(" "));
			if (prose.length > 0) return "yes";
		}
	}
	return sawAssistant ? "no" : "pending";
}

const AUDIT_QUESTION_HEAL_SCHEMA = {
	properties: {
		type: { anyOf: [{ const: "predict" }, { const: "check" }] },
		intent: { anyOf: TEACH_INTENTS.map((intent) => ({ const: intent })) },
		rung: { type: "integer" },
		purpose: { anyOf: ASK_PURPOSES.map((purpose) => ({ const: purpose })) },
		options: { type: "array" },
		multiSelect: { type: "boolean" },
		correctAnswer: { type: "array" },
		productiveFailure: { type: "boolean" },
	},
};

function healedQuestionArgs(raw: unknown): Record<string, unknown> {
	const healed = healEncodedArguments(raw ?? {}, AUDIT_QUESTION_HEAL_SCHEMA);
	return typeof healed === "object" && healed !== null && !Array.isArray(healed) ? (healed as Record<string, unknown>) : {};
}

function str(v: unknown): string | undefined {
	return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function num(v: unknown): number | undefined {
	return typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() && Number.isFinite(Number(v)) ? Number(v) : undefined;
}

function isLearnerInput(m: LhMessage): boolean {
	if (m.role === "user") return true;
	if (m.role === "toolResult") return QUESTION_TOOL_NAMES.has(m.toolName);
	return m.role === "custom" && (m.customType === "session-resume" || m.customType === "practice-thinking");
}

/** Plan node ids and titles from a plan_init mermaid block (fallback when the
 *  result carries no parsed tree, e.g. synthetic fixtures or old records). */
function planNodesFromMermaid(mermaid: string): Map<string, string> {
	const nodes = new Map<string, string>();
	const record = (rawId: string, rawTitle?: string) => {
		const id = rawId.trim();
		if (!id || /^(graph|flowchart|td|tb|lr|rl|bt|subgraph|end|style|classdef|class|linkstyle)$/i.test(id)) return;
		const cleaned = (rawTitle ?? "").trim().replace(/^"(.*)"$/, "$1").trim();
		if (!nodes.has(id) || (cleaned && nodes.get(id) === id)) nodes.set(id, cleaned || nodes.get(id) || id);
	};
	for (const rawLine of mermaid.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith("%%")) continue;
		if (/^(?:graph|flowchart)\s+(?:TD|TB|LR|RL|BT)\b/i.test(line)) continue;
		if (/^(?:subgraph|end|style|classDef|class|linkStyle)\b/i.test(line)) continue;
		const parts = line.split(/\s*(?:--[^-\n]+-->|-->|==>|-\.->)(?:\|[^|]*\|)?\s*/);
		for (const part of parts) {
			const token = part.trim().replace(/;+$/, "").trim();
			const m = token.match(/^([a-z0-9]+(?:[_-][a-z0-9]+)*)(?:\s*(?:\[\s*"([^"]*)"\s*\]|\[([^\]]*)\]|\(\s*"([^"]*)"\s*\)|\(([^)]*)\)))?$/i);
			if (m) record(m[1]!, m[2] ?? m[3] ?? m[4] ?? m[5]);
		}
	}
	return nodes;
}

/** Plan node ids and titles from a plan_init tool result: prefer the canonical
 *  parsed tree stored in `details.tree.nodes`, falling back to Mermaid parsing. */
function planNodesFromResult(details: unknown, mermaid: string): Map<string, string> {
	const rawNodes = (details as { tree?: { nodes?: unknown } } | null)?.tree?.nodes;
	if (Array.isArray(rawNodes) && rawNodes.length > 0) {
		const nodes = new Map<string, string>();
		for (const entry of rawNodes) {
			if (!entry || typeof entry !== "object") continue;
			const id = str((entry as { id?: unknown }).id);
			if (!id) continue;
			const title = str((entry as { title?: unknown }).title) ?? id;
			nodes.set(id, title);
		}
		if (nodes.size > 0) return nodes;
	}
	return planNodesFromMermaid(mermaid);
}

export function auditChat(record: AuditRecord): AuditReport {
	const messages = record.messages;
	const flags: AuditFlag[] = [];
	const models = new Set<string>();
	const failedOutputs = failedOutputCallIds(messages);
	const results = new Map<string, { message: ToolResult; index: number }>();
	messages.forEach((m, index) => {
		if (m.role === "toolResult") results.set(m.toolCallId, { message: m, index });
	});

	// Classes: a session-resume marker, or a 3-hour gap before learner input.
	const classOf: number[] = [];
	const classes: AuditClass[] = [];
	let current = -1;
	messages.forEach((m, i) => {
		const prev = i > 0 ? messages[i - 1] : undefined;
		const gap = prev && typeof prev.timestamp === "number" && typeof m.timestamp === "number" ? m.timestamp - prev.timestamp : null;
		const isMarker = m.role === "custom" && m.customType === "session-resume";
		let boundary = i === 0;
		if (!boundary && isMarker) {
			// A marker after the last sibling answer joins the class opened
			// by the first answer, even when several results precede it.
			const start = classes[current]?.start;
			const followsOpeningAnswers = start !== undefined && start < i &&
				messages.slice(start, i).every((entry) => entry.role === "toolResult" && QUESTION_TOOL_NAMES.has(entry.toolName));
			boundary = !followsOpeningAnswers;
			if (!boundary) classes[current]!.marked = true;
		} else if (!boundary && gap !== null && gap >= SESSION_RESUME_GAP_MS && isLearnerInput(m)) {
			boundary = true;
		}
		if (boundary) {
			current++;
			const markerGap = isMarker ? num((m.details as { gapMs?: unknown } | null)?.gapMs) : undefined;
			classes.push({ index: current, start: i, end: i, gapBeforeMs: i === 0 ? null : markerGap ?? gap, marked: isMarker, questions: 0, openingIntents: [] });
		}
		classOf[i] = current;
		classes[current]!.end = i;
	});

	// Questions and the other audited calls.
	const questions: AuditQuestion[] = [];
	const planChanges: AuditPlanChange[] = [];
	const nodeTitles: Record<string, string> = {};
	const ankiCards: Record<string, number> = {};
	const coursesCreated: AuditReport["coursesCreated"] = [];
	const atlasMutations: Array<{ index: number; tool: string; action: string; ok: boolean }> = [];
	const visuals: AuditVisual[] = [];
	let previousPlan: Set<string> | null = null;
	let teachStart = Number.POSITIVE_INFINITY;
	let firstTeachQuestionIndex = Number.POSITIVE_INFINITY;
	messages.forEach((m, index) => {
		if (m.role === "custom" && m.customType === "probe-handoff" && teachStart === Number.POSITIVE_INFINITY) teachStart = index;
		if (m.role === "custom" && m.customType === "subagent-steer") {
			const details = (m.details ?? null) as { kind?: unknown; result?: Record<string, unknown> } | null;
			if (details?.kind === "demo" && typeof details.result?.html === "string" && details.result.html.length > 0) {
				visuals.push({
					index,
					kind: "demo",
					label: str(details.result.title) ?? "demo interativa",
					anchored: steerAnchoringStatus(messages, index, failedOutputs),
				});
			} else if (details?.kind === "visual" && typeof details.result?.svg === "string" && details.result.svg.length > 0) {
				const img = details.result.image && typeof details.result.image === "object" ? (details.result.image as { path?: unknown }) : null;
				visuals.push({
					index,
					kind: img ? "annotated-image" : "visual",
					label: img ? (str(img.path) ?? "imagem anotada") : clip(str(details.result.notes) ?? "figura SVG", 80),
					anchored: steerAnchoringStatus(messages, index, failedOutputs),
				});
			}
			return;
		}
		if (m.role !== "assistant") return;
		const a = m as Assistant;
		if (a.provider && a.model) models.add(`${a.provider}:${a.model}`);
		const spokenText = userFacingTextOf(a.content, failedOutputs).join("\n");
		const mermaidCount = countMermaidBlocks(spokenText);
		if (mermaidCount > 0) {
			visuals.push({
				index,
				kind: "mermaid",
				label: mermaidCount > 1 ? `${mermaidCount} diagramas Mermaid` : "diagrama Mermaid",
				anchored: turnHasProseOutsideMermaid(messages, index, failedOutputs) ? "yes" : "no",
			});
		}
		for (const block of a.content) {
			if (block.type !== "toolCall") continue;
			const rawArgs = (block.arguments ?? {}) as Record<string, unknown>;
			const result = results.get(block.id);
			if (block.name === "show_image" && result && !result.message.isError) {
				visuals.push({
					index,
					kind: "show-image",
					label: str(rawArgs.path) ?? "imagem",
					anchored: turnHasProseOutsideMermaid(messages, index, failedOutputs) ? "yes" : "no",
				});
			}
			if (block.name === "plan_init" && result && !result.message.isError) {
				const nodes = planNodesFromResult(result.message.details, String(rawArgs.mermaid ?? ""));
				for (const [id, title] of nodes) nodeTitles[id] = title;
				const ids = new Set(nodes.keys());
				planChanges.push({
					index,
					at: a.timestamp,
					nodes: ids.size,
					added: previousPlan ? [...ids].filter((id) => !previousPlan!.has(id)) : [...ids],
					removed: previousPlan ? [...previousPlan].filter((id) => !ids.has(id)) : [],
				});
				previousPlan = ids;
			}
			if (block.name === "anki_card" && result && !result.message.isError && (result.message.details as { ok?: boolean } | null)?.ok !== false) {
				const reason = str(rawArgs.reason) ?? "?";
				ankiCards[reason] = (ankiCards[reason] ?? 0) + 1;
			}
			if (block.name === CREATE_COURSE_TOOL && result) {
				coursesCreated.push({ index, title: str(rawArgs.title) ?? "?", ok: !result.message.isError });
			}
			if ((block.name === ATLAS_INIT_TOOL || block.name === ATLAS_MUTATE_TOOL) && result) {
				const action = block.name === ATLAS_INIT_TOOL ? "init" : (str(rawArgs.action) ?? "?");
				const ok = !result.message.isError && (result.message.details as { ok?: unknown } | null)?.ok === true;
				atlasMutations.push({ index, tool: block.name, action, ok });
				if (!ok && (action === "init" || action === "add_plan" || action === "split_plan")) {
					flags.push({
						rule: "A2",
						index,
						message: `Chamada ${block.name} (${action}) recusada — conferir consentimento com purpose="atlas" na transcrição.`,
					});
				}
			}
			if (!QUESTION_TOOL_NAMES.has(block.name)) continue;
			// A rejected tool invocation never posed a question to the learner.
			if (result?.message.isError) continue;
			const args = healedQuestionArgs(block.arguments);
			const phase = block.name === "quiz" || block.name === "explain" || block.name === ERROR_HUNT_TOOL ? "teach" : block.name === "ask_user_question" ? "ask" : "probe";
			if (phase === "teach" && index < firstTeachQuestionIndex) firstTeachQuestionIndex = index;
			const format = block.name === "quiz" || block.name === "probe" ? "choice" : block.name === "ask_user_question" ? "ask" : "free";
			const details = (result?.message.details ?? null) as Record<string, unknown> | null;
			const answers = Array.isArray(details?.answers) ? (details!.answers as Array<{ value?: unknown; label?: unknown }>) : [];
			const text = str(details?.text) ?? str(details?.other);
			const thinking = str(details?.thinking) ?? str(details?.note);
			const q: AuditQuestion = {
				index,
				callId: block.id,
				at: a.timestamp,
				tool: block.name,
				phase,
				format,
				type: phase === "teach" ? (normalizeQuizType(args.type) ?? "check") : undefined,
				nodeId: str(args.nodeId),
				intent: str(args.intent),
				rung: num(args.rung),
				gap: str(args.gap),
				source: str(args.source),
				purpose: str(args.purpose),
				text: str(args.question) ?? str(args.claim) ?? "",
				classIndex: classOf[index] ?? 0,
				answered: !!result && !result.message.isError,
				answeredAt: result?.message.timestamp,
				correct: format === "choice" && typeof details?.correct === "boolean" ? (details.correct as boolean) : format === "free" ? null : undefined,
				dontKnow: details?.dontKnow === true,
				confidence: num(details?.confidence),
				reasoning: !!thinking || (format === "free" && !!text),
				answerValue: str(answers[0]?.value),
				answerText: text ?? (answers.length ? answers.map((x) => String(x.label ?? "")).join(" | ") : undefined),
				dismissed: details?.dismissed === true,
			};
			const hintsTotal = questionHints(args).length;
			if (hintsTotal > 0) q.hintsTotal = hintsTotal;
			const hintsRevealed = num(details?.hintsRevealed);
			if (hintsRevealed) q.hintsRevealed = hintsRevealed;
			// Fork, Wave 2 (docs/deep-rigor.md): productive failure (PF1).
			if (phase === "teach" && args.productiveFailure === true && q.type === "predict") {
				q.productiveFailure = true;
				if (result && !result.message.isError) q.answerIndex = result.index;
			}
			questions.push(q);
			const cls = classes[q.classIndex];
			if (cls) {
				cls.questions++;
				if (q.phase === "teach" && cls.openingIntents.length < 4) cls.openingIntents.push(q.intent);
			}
		}
	});

	const teach = questions.filter((q) => q.phase === "teach" && q.answered && !q.dismissed);
	const tagged = questions.filter((q) => q.phase === "teach" && q.intent);
	const tagCoverage = questions.some((q) => q.phase === "teach") ? tagged.length / questions.filter((q) => q.phase === "teach").length : 0;

	// C3 — every class after the first opens with retrieval.
	for (const cls of classes.slice(1)) {
		if (cls.openingIntents.length === 0) continue;
		if (!cls.openingIntents.some((intent) => intent !== undefined)) continue; // untagged: no data
		if (cls.openingIntents[0] !== "review") {
			flags.push({ rule: "C3", index: cls.start, message: `A aula ${cls.index + 1} não abriu com revisão (primeiras intenções: ${cls.openingIntents.map((x) => x ?? "?").join(", ")}).` });
		}
	}

	// E3 — climb after a confident correct check; no same rung twice on a node
	// within the same class. Skip predictions, same-message parallel siblings,
	// cross-class checks, and repair/review/exercise/exam follow-ups.
	teach.forEach((q, i) => {
		if (!q.nodeId || q.type !== "check" || q.correct !== true || (q.confidence ?? 0) < CONFIDENT || q.rung === 6) return;
		const next = teach.slice(i + 1).find((n) => n.nodeId === q.nodeId && n.type === "check" && n.index > q.index);
		if (!next || next.classIndex !== q.classIndex) return;
		if (
			q.rung !== undefined &&
			next.rung !== undefined &&
			next.rung <= q.rung &&
			next.intent !== "repair" &&
			next.intent !== "review" &&
			next.intent !== "exercise" &&
			next.intent !== "exam"
		) {
			flags.push({ rule: "E3", index: next.index, message: `Depois de um acerto confiante no degrau ${q.rung} (nó ${q.nodeId}), a pergunta seguinte ficou no degrau ${next.rung}.` });
		}
	});

	// E7 — a challenge before leaving each node.
	const runs: { nodeId: string; from: number; to: number }[] = [];
	for (const q of questions.filter((x) => x.phase === "teach" && x.nodeId)) {
		const last = runs[runs.length - 1];
		if (last && last.nodeId === q.nodeId) last.to = q.index;
		else runs.push({ nodeId: q.nodeId!, from: q.index, to: q.index });
	}
	const challenged = new Set<string>();
	runs.forEach((run, i) => {
		for (const q of questions) if (q.phase === "teach" && q.nodeId === run.nodeId && q.intent === "challenge" && q.index <= run.to) challenged.add(run.nodeId);
		if (i < runs.length - 1 && tagCoverage > 0 && !challenged.has(run.nodeId) && !runs.slice(i + 1).some((r) => r.nodeId === run.nodeId)) {
			flags.push({ rule: "E7", index: run.to, message: `O nó ${run.nodeId} foi deixado sem um desafio de saída.` });
		}
	});

	// E8/L1 — a missed check is followed by repair (skip same-message parallel
	// siblings, and allow a C3 review opening when a new class begins next).
	teach.forEach((q, i) => {
		if (q.type !== "check" || !(q.correct === false || q.dontKnow)) return;
		const next = teach.slice(i + 1).find((n) => n.index > q.index);
		if (!next) return;
		if (next.classIndex !== q.classIndex && next.intent === "review") return;
		if (next.intent !== undefined && next.intent !== "repair") {
			flags.push({ rule: "E8", index: next.index, message: `Depois do erro na checagem do nó ${q.nodeId ?? "?"}, a pergunta seguinte não foi de reparo (intenção: ${next.intent}).` });
		}
	});

	// L4 — every repaired gap is re-checked in a later class (only flag once
	// at least one later class has happened).
	const lastClassIndex = Math.max(0, classes.length - 1);
	const gaps = gapLedger(questions);
	for (const gap of gaps) {
		if (gap.repairs > 0 && gap.firstClass < lastClassIndex && !gap.verifiedLater) {
			const detail = gap.freeChecksLater > 0
				? `A lacuna ${gap.slug} foi reparada e teve ${gap.freeChecksLater} resposta(s) livre(s) em aula posterior (correção em prosa: conferir na transcrição), mas sem reverificação automática confirmada.`
				: `A lacuna ${gap.slug} foi reparada mas nunca reverificada numa aula posterior.`;
			flags.push({ rule: "L4", index: gap.firstIndex, message: detail });
		}
	}

	// C7 — a teaching turn ends with a question (except pre-teaching plan
	// presentation/revision, 10-planning.md:43, where plan_init runs and the
	// tutor pauses for the learner to accept or revise the plan).
	// A response followed by a question nudge is not the turn's end: the
	// turn's last response is the one judged, with this one's text.
	messages.forEach((m, index) => {
		if (index <= teachStart || m.role !== "assistant") return;
		const a = m as Assistant;
		if (a.stopReason !== "stop" || followedByNudge(messages, index)) return;
		const turnChunks: string[] = [];
		let calledPlanInit = false;
		for (let j = index; j > teachStart; j--) {
			const msg = messages[j]!;
			if (msg.role === "user") break;
			if (msg.role === "custom") {
				if (msg.customType === "plan-block" || msg.customType === "question-nudge") continue;
				break;
			}
			if (msg.role === "toolResult") {
				if (QUESTION_TOOL_NAMES.has(msg.toolName)) break;
				continue;
			}
			if (msg.role === "assistant") {
				const am = msg as Assistant;
				if (j < index && am.stopReason === "stop" && !followedByNudge(messages, j)) break;
				const spoken = userFacingTextOf(am.content, failedOutputs).join(" ").replace(/\s+/g, " ").trim();
				if (spoken) turnChunks.unshift(spoken);
				for (const block of am.content) {
					if (block.type === "toolCall" && (block.name === "plan_init" || block.name === ATLAS_INIT_TOOL)) {
						const res = results.get(block.id);
						if (res && !res.message.isError) calledPlanInit = true;
					}
				}
			}
		}
		if (calledPlanInit && index < firstTeachQuestionIndex) return;
		const text = turnChunks.join(" ").trim();
		flags.push({ rule: "C7", index, message: `Turno de ensino terminou sem pergunta: “${clip(text, 140)}”. Conferir na transcrição: um balanço após o aluno pedir para parar é uma exceção legítima.` });
	});

	// P1/P2/P3 & M1/M2/M3 — delivery & multimodality (fork, docs/reading-flow.md,
	// docs/multimodal-explainers.md; teacher/19-delivery.md):
	const explainers: Partial<Record<ExplainerKind, number>> = {};
	let previousModality: string | null = null;
	const turns = teachingTurns(messages, teachStart, failedOutputs, results);
	for (const turn of turns) {
		for (const kind of turn.explainers) explainers[kind] = (explainers[kind] ?? 0) + 1;
		const hasExplainer = turn.explainers.length > 0;
		const visible = visibleProseLength(turn.text);
		if (teachesNewCore(turn) && !hasExplainer && !hasImportantCallout(turn.text)) {
			flags.push({ rule: "P1", index: turn.index, message: `Turno que ensina um passo novo ou um reparo sem o núcleo num callout > [!IMPORTANT]: “${clip(turn.text.replace(/\s+/g, " "), 100)}”.` });
		}
		if (!turn.workedExample) {
			const steps = longestMathList(turn.text);
			if (steps >= 3) flags.push({ rule: "P2", index: turn.index, message: `Lista numerada de ${steps} passos com matemática escrita em prosa, sem worked_example; conferir na transcrição se era um exemplo ou uma prova resolvidos.` });
		}
		if (visible > DELIVERY_PROSE_BUDGET) flags.push({ rule: "P3", index: turn.index, message: `Turno de ensino com ${visible} caracteres de prosa visível (orçamento: ${DELIVERY_PROSE_BUDGET}) fora de [!DETAILS], código e diagramas: “${clip(turn.text.replace(/\s+/g, " "), 100)}”.` });
		if (hasExplainer && visible > EXPLAINER_PROSE_BUDGET) {
			flags.push({ rule: "M1", index: turn.index, message: `Turno com explicador multimodal (${turn.explainers.join(", ")}) acompanhado de ${visible} caracteres de prosa (orçamento: ${EXPLAINER_PROSE_BUDGET}); evite duplicar o card em texto.` });
		}
		const modality = turn.explainers[0] ?? (turn.workedExample ? "worked_example" : "prose");
		const isRepair = turn.questions.some((q) => q.intent === "repair");
		if (isRepair && previousModality && modality === previousModality) {
			flags.push({ rule: "M2", index: turn.index, message: `Reparo repetiu a mesma modalidade (${modality}) do turno anterior que falhou; troque de formato para reconstruir a intuição.` });
		}
		if (teachesNewCore(turn) || hasExplainer) previousModality = modality;
	}

	// WE1 — worked examples, their fading and what the learner did with it
	// (fork, docs/worked-examples.md, "Fading and subgoals"): a full example
	// on a node the learner's mastery said to skip (proficient and automatic,
	// or mastered and fresh) is a review lead (expertise reversal).
	const workedExamples = auditWorkedExamples(messages, results);
	const confidentMisses = auditConfidentMisses(messages, questions);
	for (const example of workedExamples) {
		if (example.mode === "full" && example.prescribed === "skip") {
			flags.push({
				rule: "WE1",
				index: example.index,
				message: `worked_example completo${example.title ? ` (“${clip(example.title, 60)}”)` : ""} no nó ${example.nodeId ?? "?"}, que o domínio mandava pular (proficient com fluência automática, ou mastered recente): possível expertise reversal; conferir na transcrição.`,
			});
		}
	}
	// PF1 (fork, Wave 2 — docs/deep-rigor.md): the teaching turn right after a
	// productive-failure attempt consolidates it with an explainer contrast
	// (the learner's attempt beside the canonical model).
	const productiveFailure = productiveFailureConsolidation(questions, turns, flags);
	// L2-KST (fork, Wave 2): what the adaptive probe left unverified is
	// checked by teaching before the nodes that depend on it.
	const kst = kstProbeAudit(messages, questions, nodeTitles, flags);
	// EH1 (fork, Wave 2): error hunts only after the node was taught, and
	// balanced with solid solutions.
	const errorHunts = errorHuntAudit(messages, results, questions, workedExamples, flags);
	// VV1 (fork, Wave 2): Protégé / 3-min Oral Defense invitations and outcomes.
	const protege = protegeAudit(messages, results);
	// PP1 (fork, Wave 3): problem posing, refuted honestly before any praise.
	const posing = posingAudit(messages, results, record.posingOutcomes, flags);
	// W1 (fork, Wave 3): Wild Mode missing-premise checks must demand naming the missing premise.
	const wildMode = wildModeAudit(record, messages, results, flags);

	// V1 — every delivered visual/demo/shown image/inline Mermaid diagram is
	// accompanied by verbal-anchoring prose (review lead; quality of V1–V4 is
	// checked in the transcript).
	for (const v of visuals) {
		if (v.anchored === "no") {
			flags.push({
				rule: "V1",
				index: v.index,
				message: `${VISUAL_LABELS[v.kind]} (${clip(v.label, 80)}) sem prosa de ancoragem acompanhando; conferir na transcrição.`,
			});
		}
	}

	// A6 / A7 — multi-plan Atlas summary and boundary handover audit.
	let atlasSummary: AuditAtlasSummary | undefined;
	if (record.atlas) {
		const progress = deriveAtlasProgressLh(record.atlas, messages);
		const nodeOwner = atlasNodeIndex(record.atlas);
		const reviewedPlanIds = new Set<string>();
		let crossPlanReviews = 0;
		for (const q of questions) {
			if (q.phase !== "teach" || !q.nodeId) continue;
			if (q.intent !== "review" && q.intent !== "exam") continue;
			const owner = nodeOwner.get(q.nodeId);
			if (owner) {
				if (reviewedPlanIds.size > 0 && !reviewedPlanIds.has(owner)) crossPlanReviews++;
				reviewedPlanIds.add(owner);
			}
		}
		const lastIdx = Math.max(0, messages.length - 1);
		const plans: AuditAtlasPlanRow[] = record.atlas.plans.map((p) => {
			const pr = progress.get(p.id);
			const hasHandover = Boolean(p.handover);
			if (p.status === "consolidated" && !hasHandover) {
				flags.push({
					rule: "A6",
					index: lastIdx,
					message: `Plano "${p.title}" (${p.id}) marcado como consolidado sem balanço de fronteira (record_handover).`,
				});
			}
			return {
				id: p.id,
				title: p.title,
				kind: p.kind,
				depth: p.depth,
				status: p.status,
				crystallized: pr?.crystallized ?? false,
				visitedNodes: pr?.visitedNodes ?? 0,
				totalNodes: pr?.totalNodes ?? 0,
				highestRung: pr?.highestRung ?? null,
				openGaps: pr?.openGaps ?? [],
				hasHandover,
			};
		});
		atlasSummary = {
			title: record.atlas.title,
			activePlanId: record.atlas.activePlanId,
			plans,
			symbolCount: record.atlas.symbols?.length ?? 0,
			crossPlanReviews,
			mutations: atlasMutations,
		};
	}

	return {
		id: record.id,
		title: record.title,
		createdAt: record.createdAt,
		updatedAt: record.updatedAt,
		models: [...models],
		messageCount: messages.length,
		questions,
		classes,
		flags: flags.sort((x, y) => x.index - y.index),
		planChanges,
		nodeTitles,
		ankiCards,
		coursesCreated,
		visuals,
		explainers,
		...(workedExamples.length > 0 ? { workedExamples } : {}),
		...(confidentMisses.length > 0 ? { confidentMisses } : {}),
		...(atlasSummary ? { atlas: atlasSummary } : {}),
		tagCoverage,
		...(productiveFailure ? { productiveFailure } : {}),
		...(kst ? { kst } : {}),
		...(errorHunts ? { errorHunts } : {}),
		...(protege ? { protege } : {}),
		...(posing ? { posing } : {}),
		...(wildMode ? { wildMode } : {}),
	};
}

/** PP1's reading of a reply: does it try to validate or refute? */
const POSING_REFUTATION_RE =
	/(contra-?exemplo|counter-?example|refut|quebr|\bbreak|falh|\bfails?\b|\bviol|verific|confer|\bcheck|\btest|suponh|suppose|caso[- ]limite|edge case|hip[óo]tese|hypothes|condi[çc][ãa]o|\bcondition|n[ãa]o vale|doesn'?t hold|does not hold)/i;

function assistantText(message: LhMessage): string {
	if (message.role !== "assistant" || !Array.isArray(message.content)) return "";
	return message.content.map((block) => (block.type === "text" ? block.text : "")).join("\n").trim();
}

/** PP1: every accepted problem_posing_challenge call, its outcome when the
 *  store supplied it, and whether the tutor's reply to the learner's next
 *  message tried to validate or refute (a review lead: the learner may
 *  have answered only in the card). */
function posingAudit(
	messages: readonly LhMessage[],
	results: ReadonlyMap<string, { message: ToolResult; index: number }>,
	outcomes: AuditRecord["posingOutcomes"],
	flags: AuditFlag[],
): AuditPosing | undefined {
	const items: AuditPosing["items"] = [];
	messages.forEach((message, index) => {
		if (message.role !== "assistant" || !Array.isArray(message.content)) return;
		for (const block of message.content) {
			if (block.type !== "toolCall" || block.name !== PROBLEM_POSING_TOOL) continue;
			const result = results.get(block.id);
			if (!result || result.message.isError || (result.message.details as { ok?: unknown } | undefined)?.ok === false) continue;
			const args = (block.arguments ?? {}) as { kind?: unknown; title?: unknown };
			const kind = typeof args.kind === "string" ? args.kind : "?";
			const title = typeof args.title === "string" ? args.title : "";
			let refutation: "yes" | "no" | "pending" = "pending";
			const learner = messages.findIndex((entry, at) => at > result.index && isLearnerInput(entry));
			const reply = learner < 0 ? -1 : messages.findIndex((entry, at) => at > learner && assistantText(entry) !== "");
			if (reply >= 0) {
				refutation = POSING_REFUTATION_RE.test(assistantText(messages[reply]!)) ? "yes" : "no";
				if (refutation === "no") {
					flags.push({
						rule: "PP1",
						index: reply,
						message: `Depois do desafio de problem posing «${clip(title, 60)}» (msg ${index}), a resposta do tutor à mensagem seguinte do aluno não tentou validar nem refutar a criação; conferir na transcrição (o aluno pode ter respondido só no card).`,
					});
				}
			}
			const verdict = outcomes ? (outcomes[block.id] ?? null) : undefined;
			items.push({ index, kind, title, ...(verdict !== undefined ? { verdict } : {}), refutation });
		}
	});
	if (items.length === 0) return undefined;
	const known = items.filter((item) => item.verdict !== undefined);
	return {
		calls: items.length,
		...(outcomes ? { tested: known.filter((item) => item.verdict !== null).length, survived: known.filter((item) => item.verdict === "survived").length } : {}),
		items,
	};
}

const WILD_CHECK_TOOLS = new Set(["explain", "multiple_choice", "true_false", "problem"]);

/** W1: when Wild Mode is active on the session, inspect checks framed around
 *  missing premises/insufficient data and flag any committed answer/reply that
 *  silently solves without demanding identification of the missing premise. */
function wildModeAudit(
	record: AuditRecord,
	messages: readonly LhMessage[],
	results: ReadonlyMap<string, { message: ToolResult; index: number }>,
	flags: AuditFlag[],
): AuditWildMode | undefined {
	if (record.settings?.wildMode !== true) return undefined;
	const items: AuditWildMode["items"] = [];
	messages.forEach((message, index) => {
		if (message.role !== "assistant" || !Array.isArray(message.content)) return;
		for (const block of message.content) {
			if (block.type !== "toolCall" || !WILD_CHECK_TOOLS.has(block.name)) continue;
			const args = healedQuestionArgs(block.arguments);
			const stem = str(args.question) || str(args.statement) || str(args.prompt) || "";
			const explicitMissing = args.wildKind === "missing_premise" || namesMissingPremise(stem);
			if (!explicitMissing) continue;

			const result = results.get(block.id);
			const replyIdx = result
				? messages.findIndex((entry, at) => at > result.index && assistantText(entry) !== "")
				: -1;
			const optionTexts = Array.isArray(args.options)
				? args.options.map((o) => (typeof o === "string" ? o : typeof o === "object" && o ? str((o as Record<string, unknown>).text) : "")).join("\n")
				: "";
			const replyText = replyIdx >= 0 ? assistantText(messages[replyIdx]!) : "";
			const evaluationSpace = [optionTexts, replyText].filter(Boolean).join("\n");
			if (!evaluationSpace) continue;

			const demandedMissingPremise = namesMissingPremise(evaluationSpace);
			if (!demandedMissingPremise) {
				flags.push({
					rule: "W1",
					index: replyIdx >= 0 ? replyIdx : index,
					message: `Verificação em Wild Mode (missing_premise) «${clip(stem, 60)}» (msg ${index}) não exigiu identificar a premissa faltante nas opções ou na correção do tutor.`,
				});
			}
			items.push({ index, tool: block.name, stem: clip(stem, 80), demandedMissingPremise });
		}
	});
	return {
		enabled: true,
		missingPremiseChecks: items.length,
		missingPremiseViolations: items.filter((item) => !item.demandedMissingPremise).length,
		items,
	};
}

/** VV1: count protege_invite calls and completed Protégé / Viva Voce sessions
 *  reported via quiet `protege-signal` markers. */
function protegeAudit(
	messages: readonly LhMessage[],
	results: ReadonlyMap<string, { message: ToolResult; index: number }>,
): AuditProtege | undefined {
	let invites = 0;
	const seen = new Set<string>();
	const entries: ProtegeSignalDetails["entries"] = [];
	for (const message of messages) {
		if (message.role === "assistant" && Array.isArray(message.content)) {
			for (const block of message.content) {
				if (block.type !== "toolCall" || block.name !== PROTEGE_INVITE_TOOL) continue;
				if (!results.get(block.id)?.message.isError) invites++;
			}
		} else if (message.role === "custom" && message.customType === PROTEGE_SIGNAL_CUSTOM_TYPE) {
			const details = message.details as Partial<ProtegeSignalDetails> | undefined;
			if (!Array.isArray(details?.entries)) continue;
			for (const entry of details.entries) {
				if (!entry || typeof entry.sessionId !== "string" || seen.has(entry.sessionId)) continue;
				seen.add(entry.sessionId);
				entries.push(entry);
			}
		}
	}
	if (invites === 0 && entries.length === 0) return undefined;
	return {
		invites,
		completed: entries.length,
		passed: entries.filter((e) => e.verdict === "passed").length,
		partial: entries.filter((e) => e.verdict === "partial").length,
		needsRepair: entries.filter((e) => e.verdict === "needs-repair").length,
		totalTabooViolations: entries.reduce((sum, e) => sum + (e.tabooViolations || 0), 0),
		handoversApplied: entries.filter((e) => e.handoverApplied).length,
		entries,
	};
}

/** EH1: every error hunt, whether its node had teaching before it (an
 *  earlier teach check or worked example on it in this session), and the
 *  hunts' balance: first breaks found, solid share, false positives. */
function errorHuntAudit(
	messages: readonly LhMessage[],
	results: ReadonlyMap<string, { message: ToolResult; index: number }>,
	questions: readonly AuditQuestion[],
	workedExamples: readonly AuditWorkedExample[],
	flags: AuditFlag[],
): AuditErrorHunts | undefined {
	const items: AuditErrorHunts["items"] = [];
	const report: AuditErrorHunts = { total: 0, answered: 0, solid: 0, located: 0, flawedAnswered: 0, falsePositives: 0, solidAnswered: 0, items };
	messages.forEach((message, index) => {
		if (message.role !== "assistant" || !Array.isArray(message.content)) return;
		for (const block of message.content) {
			if (block.type !== "toolCall" || block.name !== ERROR_HUNT_TOOL) continue;
			const result = results.get(block.id);
			if (result?.message.isError) continue;
			const args = healedQuestionArgs(block.arguments);
			const nodeId = str(args.nodeId);
			const isSolid = args.isSolid === true;
			const exposed = !nodeId
				|| questions.some((q) => q.phase === "teach" && q.nodeId === nodeId && q.index < index)
				|| workedExamples.some((example) => example.nodeId === nodeId && example.index < index);
			const details = (result?.message.details ?? null) as Record<string, unknown> | null;
			const hunt = details && typeof details.errorHunt === "object" && details.errorHunt ? (details.errorHunt as Record<string, unknown>) : null;
			report.total++;
			if (isSolid) report.solid++;
			if (hunt) {
				report.answered++;
				if (isSolid) {
					report.solidAnswered++;
					if (hunt.falsePositive === true) report.falsePositives++;
				} else {
					report.flawedAnswered++;
					if (hunt.located === true) report.located++;
				}
			}
			items.push({
				index,
				...(nodeId ? { nodeId } : {}),
				...(num(args.rung) !== undefined ? { rung: num(args.rung) } : {}),
				isSolid,
				...(hunt && typeof hunt.pickLabel === "string" ? { pick: hunt.pickLabel } : {}),
				...(hunt && typeof hunt.outcome === "string" ? { outcome: hunt.outcome } : {}),
				exposed,
			});
			if (!exposed) {
				flags.push({ rule: "EH1", index, message: `Caça ao erro no nó ${nodeId} antes de qualquer passo ou explicação nele nesta sessão (risco de sugestão negativa).` });
			}
		}
	});
	if (report.total === 0) return undefined;
	if (report.total >= 4 && report.solid === 0) {
		flags.push({ rule: "EH1", index: items[items.length - 1]!.index, message: `${report.total} caças ao erro sem nenhuma solução sólida: o aluno aprende que sempre há um erro.` });
	}
	return report;
}

/** L6 — the teach checks missed at 80% confidence or more (graded wrong,
 *  or a recorded miss verdict), each with its verdict's autopsy. */
function auditConfidentMisses(messages: readonly LhMessage[], questions: readonly AuditQuestion[]): AuditConfidentMiss[] {
	const verdicts = new Map<string, ReturnType<typeof parseCheckVerdictDetails>>();
	for (const message of messages) {
		if (message.role !== "toolResult" || message.isError || message.toolName !== CHECK_VERDICT_TOOL) continue;
		const parsed = parseCheckVerdictDetails(message.details);
		if (parsed) verdicts.set(parsed.toolCallId, parsed);
	}
	const out: AuditConfidentMiss[] = [];
	for (const q of questions) {
		if (q.phase !== "teach" || q.type !== "check" || !q.answered || q.dismissed || q.dontKnow) continue;
		if (q.confidence === undefined || q.confidence < CONFIDENCE_CERTAIN_FROM) continue;
		const verdict = verdicts.get(q.callId);
		const missed = verdict ? verdict.verdict !== "correct" : q.correct === false;
		if (!missed) continue;
		out.push({
			index: q.index,
			callId: q.callId,
			...(q.nodeId ? { nodeId: q.nodeId } : {}),
			confidence: q.confidence,
			...(verdict?.bugSlug ? { bugSlug: verdict.bugSlug } : {}),
			...(verdict?.assumedRule ? { assumedRule: verdict.assumedRule } : {}),
			...(verdict?.confusedWithKey ? { confusedWithKey: verdict.confusedWithKey } : {}),
		});
	}
	return out;
}

// ─── Worked examples (WE1) ───────────────────────────────────────────────────

/** The session's accepted worked_example cards, with the learner's faded
 *  steps summed from the explainer-signal markers. */
function auditWorkedExamples(messages: readonly LhMessage[], results: ReadonlyMap<string, { message: ToolResult; index: number }>): AuditWorkedExample[] {
	const telemetry = new Map<string, { completed: number; partial: number; revealed: number; allRevealed: boolean }>();
	for (const m of messages) {
		if (m.role !== "custom" || m.customType !== EXPLAINER_SIGNAL_CUSTOM_TYPE) continue;
		const list = (m.details as { workedExamples?: unknown } | null)?.workedExamples;
		if (!Array.isArray(list)) continue;
		for (const item of list) {
			if (!item || typeof item !== "object" || typeof (item as { sourceId?: unknown }).sourceId !== "string") continue;
			const entry = item as { sourceId: string; completed?: unknown; partial?: unknown; revealed?: unknown; allRevealed?: unknown };
			const sum = telemetry.get(entry.sourceId) ?? { completed: 0, partial: 0, revealed: 0, allRevealed: false };
			sum.completed += num(entry.completed) ?? 0;
			sum.partial += num(entry.partial) ?? 0;
			sum.revealed += num(entry.revealed) ?? 0;
			sum.allRevealed ||= entry.allRevealed === true;
			telemetry.set(entry.sourceId, sum);
		}
	}
	const out: AuditWorkedExample[] = [];
	messages.forEach((m, index) => {
		if (m.role !== "assistant") return;
		for (const block of (m as Assistant).content) {
			if (block.type !== "toolCall" || block.name !== WORKED_EXAMPLE_TOOL) continue;
			const result = results.get(block.id);
			if (!result || result.message.isError) continue;
			const example = parseWorkedExample(result.message.details) ?? parseWorkedExample(block.arguments);
			if (!example) continue;
			const prescription = parseWorkedExamplePrescription((result.message.details as { prescribed?: unknown } | null)?.prescribed);
			const done = telemetry.get(block.id) ?? { completed: 0, partial: 0, revealed: 0, allRevealed: false };
			out.push({
				index,
				callId: block.id,
				...(example.title ? { title: example.title } : {}),
				...(example.nodeId ?? prescription?.nodeId ? { nodeId: example.nodeId ?? prescription?.nodeId } : {}),
				mode: effectiveFadingMode(example),
				steps: example.steps.length,
				fadedSteps: fadedStepIndexes(example).length,
				subgoals: groupWorkedExampleSubgoals(example.steps).filter((group) => group.subgoal !== null).length,
				...(prescription ? { prescribed: prescription.scaffold } : {}),
				...done,
			});
		}
	});
	return out;
}

const foldTitle =(s: string) => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

/** L2-KST: the probe_done map (when the probe ran KST) and, for each node
 *  it left unverified, the first teach question whose text or plan node
 *  names it. A node no teach question names is flagged once teaching has
 *  begun. Title matching is a lead for the reviewer, not a verdict. */
function kstProbeAudit(
	messages: readonly LhMessage[],
	questions: readonly AuditQuestion[],
	nodeTitles: Readonly<Record<string, string>>,
	flags: AuditFlag[],
): AuditKst | null {
	const summary = kstFrontierOfMessages(messages);
	if (!summary) return null;
	const index = messages.findIndex((m) => m.role === "toolResult" && m.toolName === "probe_done" && !m.isError && (m.details as { ok?: unknown } | null)?.ok === true);
	const teach = questions.filter((q) => q.phase === "teach");
	const unverified = kstNodesWith(summary, "unverified");
	const l2 = unverified.map((node) => {
		const title = foldTitle(node.title);
		const hit = teach.find((q) => {
			const planTitle = q.nodeId ? foldTitle(nodeTitles[q.nodeId] ?? "") : "";
			return foldTitle(q.text).includes(title) || (planTitle.length > 0 && (planTitle.includes(title) || title.includes(planTitle)));
		});
		return { title: node.title, ...(hit ? { checkedAt: hit.index, correct: hit.correct ?? null } : {}) };
	});
	if (teach.length > 0) {
		for (const row of l2) {
			if (row.checkedAt !== undefined) continue;
			flags.push({ rule: "L2", index: Math.max(0, index), message: `A sondagem KST deixou «${clip(row.title, 80)}» a verificar e nenhuma checagem do ensino o menciona; conferir se foi testado antes dos nós que dependem dele.` });
		}
	}
	return {
		index: Math.max(0, index),
		questions: summary.questions,
		entropyReductionPct: summary.entropyReductionPct,
		inferenceMode: summary.inferenceMode,
		...(summary.stopReason ? { stopReason: summary.stopReason } : {}),
		held: kstNodesWith(summary, "held").length,
		outerFringe: kstNodesWith(summary, "outer_fringe").length,
		unverified: unverified.length,
		notHeld: kstNodesWith(summary, "not_held").length,
		l2,
	};
}

/** PF1: each answered productive-failure prediction's next teaching turn
 *  shows a `contrast` explainer. Flags the misses; null when the session has
 *  no attempt. An attempt with no teaching turn after it yet is pending. */
function productiveFailureConsolidation(
	questions: readonly AuditQuestion[],
	turns: readonly TeachingTurn[],
	flags: AuditFlag[],
): AuditReport["productiveFailure"] | null {
	const attempts = questions.filter((q) => q.productiveFailure && q.answered && !q.dismissed && q.answerIndex !== undefined);
	if (attempts.length === 0) return null;
	let consolidated = 0;
	let pending = 0;
	for (const q of attempts) {
		const next = turns.find((turn) => turn.index > q.answerIndex!);
		if (!next) {
			pending++;
			continue;
		}
		if (next.explainers.includes("contrast")) consolidated++;
		else {
			flags.push({
				rule: "PF1",
				index: next.index,
				message: `Depois da falha produtiva no nó ${q.nodeId ?? "?"} (msg ${q.index}), o turno de ensino seguinte não consolidou com um explainer contrast (tentativa do aluno × modelo canônico).`,
			});
		}
	}
	return { attempts: attempts.length, consolidated, pending };
}

// ─── Delivery (P1, P2, P3) ───────────────────────────────────────────────────

/** P3: visible prose per teaching turn, in characters, before it reads as a wall. */
export const DELIVERY_PROSE_BUDGET = 1800;
/** M1: visible prose budget when the turn already presents an `explainer` card. */
export const EXPLAINER_PROSE_BUDGET = 700;

const FENCE_RE = /^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n[ \t]*\1[ \t]*(?=\n|$)|(?![\s\S]))/gm;

/** One teaching turn: its prose, whether a worked_example card was shown in
 *  it, any multimodal explainer kinds shown, and the role tags of its teach questions. */
interface TeachingTurn {
	index: number;
	text: string;
	workedExample: boolean;
	explainers: ExplainerKind[];
	questions: { intent?: string; type: "predict" | "check" }[];
}

/** The tutor's teaching turns after the probe: the prose between two learner
 *  inputs, whether a worked_example card was shown in it, and its questions. */
function teachingTurns(
	messages: readonly LhMessage[],
	teachStart: number,
	failedOutputs: ReadonlySet<string>,
	results: ReadonlyMap<string, { message: ToolResult; index: number }>,
): TeachingTurn[] {
	const turns: TeachingTurn[] = [];
	let current: { index: number; chunks: string[]; workedExample: boolean; explainers: ExplainerKind[]; questions: TeachingTurn["questions"] } | null = null;
	const close = () => {
		if (current && (current.chunks.length || current.explainers.length || current.workedExample)) {
			turns.push({
				index: current.index,
				text: current.chunks.join("\n\n"),
				workedExample: current.workedExample,
				explainers: current.explainers,
				questions: current.questions,
			});
		}
		current = null;
	};
	messages.forEach((m, index) => {
		if (index <= teachStart) return;
		if (isLearnerInput(m)) { close(); return; }
		if (m.role !== "assistant") return;
		const a = m as Assistant;
		current ??= { index, chunks: [], workedExample: false, explainers: [], questions: [] };
		const text = userFacingTextOf(a.content, failedOutputs).join("\n");
		if (text.trim()) current.chunks.push(text);
		for (const block of a.content) {
			if (block.type !== "toolCall") continue;
			const result = results.get(block.id);
			if (block.name === WORKED_EXAMPLE_TOOL && result?.message.isError === false) current.workedExample = true;
			if (block.name === EXPLAINER_TOOL && result?.message.isError === false) {
				const parsed = parseExplainer(result.message.details ?? block.arguments);
				if (parsed) current.explainers.push(parsed.kind);
			}
			// A rejected call never posed its question (an unanswered one did).
			if ((block.name === "quiz" || block.name === "explain" || block.name === ERROR_HUNT_TOOL) && result?.message.isError !== true) {
				const args = healedQuestionArgs(block.arguments);
				current.questions.push({ intent: str(args.intent), type: normalizeQuizType(args.type) ?? "check" });
			}
		}
	});
	close();
	return turns;
}

/** P1: the turn teaches a new step's core or repairs one — it shows a
 *  worked example, or poses a new step's check or a repair. Predictions,
 *  climbs, reviews, challenges, exams and exercises test what was already
 *  taught and carry no new core. */
function teachesNewCore(turn: TeachingTurn): boolean {
	return turn.workedExample || turn.questions.some((q) => (q.intent === "step" && q.type === "check") || q.intent === "repair");
}

/** P1: a `> [!IMPORTANT]` callout anywhere in the turn's prose. */
export function hasImportantCallout(text: string): boolean {
	return /^\s{0,3}>\s?\[!important\]/im.test(text);
}

/** P2: the longest numbered list (outside code) with math in at least two of
 *  its items — the shape of a worked solution written in prose. Lines
 *  between numbered items belong to the item above. */
export function longestMathList(text: string): number {
	const lines = text.replace(FENCE_RE, "\n").split("\n").map((line) => line.replace(/^\s{0,3}(?:>\s?)+/, ""));
	let best = 0;
	let items = 0;
	let withMath = 0;
	let itemHasMath = false;
	let blank = false;
	const hasMath = (line: string) => /\$[^$]+\$|\\\(|\\\[|[=<>≤≥≠]/.test(line);
	const end = () => {
		if (itemHasMath) withMath++;
		if (items >= 3 && withMath >= 2) best = Math.max(best, items);
		items = 0;
		withMath = 0;
		itemHasMath = false;
	};
	for (const line of lines) {
		if (/^\s*\d+[.)]\s+\S/.test(line)) {
			if (items) { if (itemHasMath) withMath++; itemHasMath = false; }
			items++;
			itemHasMath = hasMath(line);
			blank = false;
			continue;
		}
		if (!line.trim()) { blank = true; continue; }
		// After a blank line, only an indented line still continues the item.
		if (items && (!blank || /^\s{2,}\S/.test(line))) { if (hasMath(line)) itemHasMath = true; blank = false; continue; }
		end();
		blank = false;
	}
	end();
	return best;
}

/** P3: the characters a learner sees as prose — without code and diagrams and
 *  without the collapsed `[!DETAILS]` blocks; whitespace runs count once. */
export function visibleProseLength(text: string): number {
	const kept: string[] = [];
	let skipping = false;
	for (const line of text.replace(FENCE_RE, "\n").split("\n")) {
		if (/^\s{0,3}>\s?\[!details\]/i.test(line)) { skipping = true; continue; }
		if (skipping && /^\s{0,3}>/.test(line)) continue;
		skipping = false;
		kept.push(line);
	}
	return kept.join(" ").replace(/\s+/g, " ").trim().length;
}

export interface GapEntry {
	slug: string;
	firstIndex: number;
	firstClass: number;
	misses: number;
	repairs: number;
	/** A correct multiple-choice answer tagged with the gap in a class after its first. */
	verifiedLater: boolean;
	/** Answered free-response checks tagged with the gap in a class after its first (graded in prose). */
	freeChecksLater: number;
	questions: number;
}

export function gapLedger(questions: readonly AuditQuestion[]): GapEntry[] {
	const bySlug = new Map<string, GapEntry>();
	for (const q of questions) {
		if (!q.gap || q.phase !== "teach") continue;
		const entry = bySlug.get(q.gap) ?? {
			slug: q.gap,
			firstIndex: q.index,
			firstClass: q.classIndex,
			misses: 0,
			repairs: 0,
			verifiedLater: false,
			freeChecksLater: 0,
			questions: 0,
		};
		entry.questions++;
		if (q.intent === "repair") entry.repairs++;
		if (q.correct === false || q.dontKnow) entry.misses++;
		if (q.classIndex > entry.firstClass && q.answered && !q.dismissed && !q.dontKnow) {
			if (q.correct === true) entry.verifiedLater = true;
			else if (q.format === "free") entry.freeChecksLater++;
		}
		bySlug.set(q.gap, entry);
	}
	return [...bySlug.values()];
}

function clip(text: string, max: number): string {
	return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

function pct(part: number, whole: number): string {
	return whole === 0 ? "—" : `${Math.round((100 * part) / whole)}% (${part}/${whole})`;
}

function when(ms: number | undefined): string {
	if (ms === undefined || !Number.isFinite(ms)) return "?";
	const d = new Date(ms);
	const p = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const INTENT_LABELS: Record<string, string> = {
	step: "passo",
	climb: "subida",
	challenge: "desafio",
	repair: "reparo",
	review: "revisão",
	exam: "prova",
	exercise: "exercício",
	detour: "desvio",
};

const VISUAL_LABELS: Record<AuditVisualKind, string> = {
	demo: "Demo interativa",
	visual: "Figura SVG",
	"annotated-image": "Imagem anotada",
	"show-image": "Imagem exibida",
	mermaid: "Diagrama Mermaid",
};

function row(cells: (string | number)[]): string {
	return `| ${cells.map((c) => String(c).replace(/\|/g, "\\|").replace(/\n/g, " ")).join(" | ")} |`;
}

/** The report in Markdown (Portuguese). `transcript` appends the readable
 *  transcript of the whole chat. */
export function renderAuditMarkdown(report: AuditReport, record: AuditRecord, options: { transcript?: boolean } = {}): string {
	const L: string[] = [];
	const teach = report.questions.filter((q) => q.phase === "teach");
	const answeredTeach = teach.filter((q) => q.answered && !q.dismissed);
	const noTags = report.tagCoverage === 0 && teach.length > 0;
	const nodeName = (id?: string) => (id ? (report.nodeTitles[id] && report.nodeTitles[id] !== id ? `${id} (${report.nodeTitles[id]})` : id) : "—");

	L.push(`# Auditoria de ensino: ${report.title}`, "");
	L.push(`- Chat: \`${report.id}\``);
	L.push(`- Criado: ${report.createdAt ?? "?"} · atualizado: ${report.updatedAt ?? "?"}`);
	L.push(`- Modelos: ${report.models.join(", ") || "?"}`);
	L.push(`- Mensagens: ${report.messageCount} · aulas: ${report.classes.length} · perguntas de ensino: ${teach.length} · sondagem: ${report.questions.filter((q) => q.phase === "probe").length}`);
	L.push(`- Etiquetas de auditoria nas perguntas de ensino: ${Math.round(report.tagCoverage * 100)}%${noTags ? " (chat anterior às etiquetas: os indicadores que dependem delas aparecem como \"sem dado\")" : ""}`);
	L.push("");

	L.push("## Alertas por regra", "");
	if (report.flags.length === 0) L.push("Nenhum alerta.");
	const byRule = new Map<string, AuditFlag[]>();
	for (const f of report.flags) byRule.set(f.rule, [...(byRule.get(f.rule) ?? []), f]);
	for (const [rule, list] of [...byRule.entries()].sort()) {
		L.push(`**${rule}** (${list.length})`);
		for (const f of list) L.push(`- [msg ${f.index}] ${f.message}`);
		L.push("");
	}

	L.push("## Aulas (C3)", "");
	L.push(row(["Aula", "Início", "Intervalo antes", "Marcador", "Perguntas", "Abertura (intenções)"]));
	L.push(row(["---", "---", "---", "---", "---", "---"]));
	for (const c of report.classes) {
		const opening = c.openingIntents.length === 0 ? "—" : c.openingIntents.every((x) => x === undefined) ? "sem dado" : c.openingIntents.map((x) => (x ? INTENT_LABELS[x] ?? x : "?")).join(", ");
		L.push(row([c.index + 1, when(record.messages[c.start]?.timestamp), c.gapBeforeMs === null ? "—" : formatResumeGap(c.gapBeforeMs), c.marked ? "sim" : "não", c.questions, opening]));
	}
	L.push("");

	L.push("## Acerto por degrau (E1, meta 70–80% nas checagens)", "");
	const choiceChecks = answeredTeach.filter((q) => q.type === "check" && q.format === "choice");
	const ok = (list: AuditQuestion[]) => list.filter((q) => q.correct === true).length;
	L.push(`- Checagens de múltipla escolha, primeira tentativa: ${pct(ok(choiceChecks), choiceChecks.length)}`);
	const predictions = answeredTeach.filter((q) => q.type === "predict" && q.format === "choice");
	L.push(`- Previsões de múltipla escolha: ${pct(ok(predictions), predictions.length)}`);
	if (noTags) L.push("- Por degrau: sem dado.");
	else {
		L.push("", row(["Degrau", "Checagens", "Acerto (múltipla escolha)", "Respostas livres"]), row(["---", "---", "---", "---"]));
		for (let rung = 1; rung <= 6; rung++) {
			const at = answeredTeach.filter((q) => q.type === "check" && q.rung === rung);
			if (at.length === 0) continue;
			const mc = at.filter((q) => q.format === "choice");
			L.push(row([rung, at.length, pct(ok(mc), mc.length), at.filter((q) => q.format === "free").length]));
		}
	}
	L.push("", "Por aula:", "");
	for (const c of report.classes) {
		const list = choiceChecks.filter((q) => q.classIndex === c.index);
		if (list.length) L.push(`- Aula ${c.index + 1}: ${pct(ok(list), list.length)}`);
	}
	L.push("");

	L.push("## Formato e raciocínio (E10)", "");
	L.push(`- Perguntas de ensino em múltipla escolha: ${teach.filter((q) => q.format === "choice").length} · resposta livre: ${teach.filter((q) => q.format === "free").length}`);
	const highMc = answeredTeach.filter((q) => q.format === "choice" && q.type === "check" && (q.rung ?? 0) >= 3);
	L.push(`- Raciocínio escrito nas checagens de múltipla escolha: ${pct(answeredTeach.filter((q) => q.format === "choice" && q.type === "check" && q.reasoning).length, choiceChecks.length)}`);
	L.push(`- …nas de degrau 3 ou mais: ${noTags ? "sem dado" : pct(highMc.filter((q) => q.reasoning).length, highMc.length)}`);
	const confident = choiceChecks.filter((q) => q.correct && (q.confidence ?? 0) >= CONFIDENT).length;
	L.push(`- Acertos com confiança ≥ ${CONFIDENT}%: ${pct(confident, choiceChecks.length)}`);
	// Fork: progressive hints (docs/rigor.md, E6).
	const hinted = teach.filter((q) => q.hintsTotal);
	const helped = answeredTeach.filter((q) => q.hintsRevealed);
	L.push(`- Perguntas com dicas progressivas: ${hinted.length} · respondidas depois de abrir dica: ${helped.length}${helped.length ? ` (${helped.map((q) => `msg ${q.index}: ${q.hintsRevealed}/${q.hintsTotal ?? "?"}${q.correct === true ? ", certa" : q.correct === false ? ", errada" : ""}`).join("; ")})` : ""}`);
	L.push("");

	L.push("## Intenções (E2–E8)", "");
	if (noTags) L.push("Sem dado.");
	else {
		const counts = new Map<string, number>();
		for (const q of teach) counts.set(q.intent ?? "(sem etiqueta)", (counts.get(q.intent ?? "(sem etiqueta)") ?? 0) + 1);
		for (const [intent, n] of counts) L.push(`- ${INTENT_LABELS[intent] ?? intent}: ${n}`);
	}
	L.push("");

	L.push("## Lacunas (L1, L3, L4)", "");
	L.push("Respostas livres têm correção em prosa: confira-a na transcrição; responder, por si só, não comprova a reverificação da lacuna.", "");
	const lastClassIndex = Math.max(0, report.classes.length - 1);
	const gaps = gapLedger(report.questions);
	if (gaps.length === 0) L.push(noTags ? "Sem dado." : "Nenhuma lacuna etiquetada.");
	else {
		L.push(row(["Lacuna", "Aula em que surgiu", "Erros", "Reparos", "Perguntas", "Reverificada depois?"]), row(["---", "---", "---", "---", "---", "---"]));
		for (const g of gaps) {
			const status = g.verifiedLater
				? "sim"
				: g.firstClass >= lastClassIndex
					? "aguardando aula posterior"
					: g.freeChecksLater > 0
						? "resposta livre (conferir)"
						: "**não**";
			L.push(row([g.slug, g.firstClass + 1, g.misses, g.repairs, g.questions, status]));
		}
		const repeated = gaps.filter((g) => g.misses >= 2);
		if (repeated.length) L.push("", `Lacunas com erro repetido (L3: mudar a representação e procurar mais fundo): ${repeated.map((g) => g.slug).join(", ")}`);
	}
	L.push("");

	L.push("## Erros confiantes e autópsias (L6)", "");
	const confidentMisses = report.confidentMisses ?? [];
	if (confidentMisses.length === 0) L.push("Nenhuma checagem errada com confiança ≥ 80%.");
	else {
		const withAutopsy = confidentMisses.filter((miss) => miss.bugSlug || miss.assumedRule);
		L.push(`- Checagens erradas com confiança ≥ 80%: ${confidentMisses.length}`);
		L.push(`- Com autópsia (bug ou regra assumida): ${pct(withAutopsy.length, confidentMisses.length)}`);
		const confusions = confidentMisses.filter((miss) => miss.confusedWithKey).length;
		if (confusions > 0) L.push(`- Com confusão registrada: ${confusions}`);
		const slugs = [...new Set(confidentMisses.map((miss) => miss.bugSlug).filter((slug): slug is string => Boolean(slug)))];
		if (slugs.length > 0) L.push(`- Bugs: ${slugs.join(", ")}`);
		const missing = confidentMisses.filter((miss) => !miss.bugSlug && !miss.assumedRule);
		if (missing.length > 0) L.push(`- Sem autópsia (perguntar a regra assumida antes de corrigir): ${missing.map((miss) => `#${miss.index}${miss.nodeId ? ` (${miss.nodeId})` : ""}`).join(", ")}`);
	}
	L.push("");

	L.push("## Partes do plano (E7, L5)", "");
	const nodesSeen = [...new Set(teach.map((q) => q.nodeId).filter((x): x is string => !!x))];
	if (nodesSeen.length === 0) L.push("Nenhuma pergunta de ensino.");
	else {
		L.push(row(["Nó", "Perguntas", "Degrau máximo com acerto", "Desafio", "Exercícios", "Provas"]), row(["---", "---", "---", "---", "---", "---"]));
		for (const id of nodesSeen) {
			const qs = teach.filter((q) => q.nodeId === id);
			const best = qs.filter((q) => q.correct === true && q.rung !== undefined).reduce((m, q) => Math.max(m, q.rung!), 0);
			L.push(row([nodeName(id), qs.length, noTags ? "sem dado" : best || "—", noTags ? "sem dado" : qs.some((q) => q.intent === "challenge") ? "sim" : "não", qs.filter((q) => q.intent === "exercise").length, qs.filter((q) => q.intent === "exam").length]));
		}
	}
	L.push("");

	L.push("## Fontes (S2, S3)", "");
	const sourced = teach.filter((q) => q.source);
	if (sourced.length === 0) L.push("Nenhuma pergunta com referência a material do aluno.");
	else for (const q of sourced) L.push(`- [msg ${q.index}] ${q.source} (${INTENT_LABELS[q.intent ?? ""] ?? q.intent ?? "?"})`);
	const readings = report.questions.filter((q) => q.purpose === "reading");
	if (readings.length) L.push(`- Leituras oferecidas: ${readings.length} · respostas: ${readings.map((q) => q.answerValue ?? (q.answered ? "outra" : "sem resposta")).join(", ")}`);
	L.push("");

	L.push("## Desvios e novas cadeiras (R3, R4, R7)", "");
	const detours = report.questions.filter((q) => q.purpose === "detour");
	L.push(`- Desvios oferecidos: ${detours.length}${detours.length ? ` · respostas: ${detours.map((q) => q.answerValue ?? (q.answered ? "outra" : "sem resposta")).join(", ")}` : ""}`);
	const optional = Object.entries(report.nodeTitles).filter(([, title]) => /^(opcional|optional)\s*:/i.test(title));
	L.push(`- Nós opcionais no mapa: ${optional.length ? optional.map(([id, t]) => `${id} (${t})`).join(", ") : "nenhum"}`);
	const proposals = report.questions.filter((q) => q.purpose === "course");
	L.push(`- Propostas de cadeira: ${proposals.length}${proposals.length ? ` · respostas: ${proposals.map((q) => q.answerValue ?? (q.answered ? "outra" : "sem resposta")).join(", ")}` : ""}`);
	L.push(`- Cadeiras criadas: ${report.coursesCreated.filter((c) => c.ok).map((c) => c.title).join(", ") || "nenhuma"}`);
	L.push("");

	L.push("## Anki (K1)", "");
	const cards = Object.entries(report.ankiCards);
	L.push(cards.length ? cards.map(([reason, n]) => `- ${reason}: ${n}`).join("\n") : "Nenhum card criado pelo tutor.");
	L.push("");

	L.push("## Explicadores multimodais (M1–M3)", "");
	const explainerEntries = Object.entries(report.explainers);
	L.push(explainerEntries.length
		? explainerEntries.map(([kind, n]) => `- ${kind}: ${n}`).join("\n")
		: "Nenhum explicador multimodal emitido na sessão.");
	L.push("");

	L.push("## Exemplos resolvidos: fading e subgoals (WE1)", "");
	const worked = report.workedExamples ?? [];
	if (worked.length === 0) L.push("Nenhum worked_example na sessão.");
	else {
		const byMode = (mode: AuditWorkedExample["mode"]) => worked.filter((example) => example.mode === mode).length;
		const faded = worked.reduce((sum, example) => sum + example.fadedSteps, 0);
		const done = worked.reduce((sum, example) => ({ completed: sum.completed + example.completed, partial: sum.partial + example.partial, revealed: sum.revealed + example.revealed }), { completed: 0, partial: 0, revealed: 0 });
		const SCAFFOLD_LABELS: Record<WorkedExampleScaffold, string> = { full: "completo", backward: "backward", targeted: "targeted", skip: "pular" };
		L.push(`- Por modo: completo ${byMode("full")} · backward ${byMode("backward")} · targeted ${byMode("targeted")}`);
		L.push(`- Com subgoals: ${worked.filter((example) => example.subgoals > 0).length} de ${worked.length} (${worked.filter((example) => example.steps >= 3).length} com 3 passos ou mais)`);
		L.push(`- Passos esmaecidos: ${faded} · feitos sozinho: ${done.completed} · parcialmente ou escolha errada: ${done.partial} · revelados sem tentar: ${done.revealed}${worked.some((example) => example.allRevealed) ? ` · “Show all” com passos pendentes: ${worked.filter((example) => example.allRevealed).length}` : ""}`);
		if (faded > 0 && done.completed + done.partial + done.revealed === 0) L.push("- Sem telemetria dos passos esmaecidos (o aluno ainda não interagiu, ou os sinais não foram entregues).");
		L.push("", row(["Msg", "Título", "Nó", "Modo", "Passos", "Esmaecidos", "Subgoals", "Prescrito", "Sozinho / parcial / revelado"]), row(["---", "---", "---", "---", "---", "---", "---", "---", "---"]));
		for (const example of worked) {
			L.push(row([example.index, clip(example.title ?? "—", 50), nodeName(example.nodeId), example.mode, example.steps, example.fadedSteps, example.subgoals, example.prescribed ? SCAFFOLD_LABELS[example.prescribed] : "—", `${example.completed} / ${example.partial} / ${example.revealed}`]));
		}
	}
	L.push("");
	// Fork, Wave 2 (docs/deep-rigor.md): the KST probe (L2-KST) and
	// productive failure (PF1).
	if (report.kst) {
		const k = report.kst;
		L.push("## Sondagem KST (L2-KST)", "");
		L.push(`- Perguntas adaptativas: ${k.questions} · redução de entropia: ${k.entropyReductionPct}% · inferência: ${k.inferenceMode}${k.stopReason ? ` · parada: ${k.stopReason}` : ""}`);
		L.push(`- Dominados: ${k.held} · fronteira de entrada: ${k.outerFringe} · a verificar: ${k.unverified} · além da fronteira: ${k.notHeld}`);
		for (const item of k.l2) {
			const verdict = item.checkedAt === undefined ? "nenhuma checagem do ensino o menciona"
				: `checado na msg ${item.checkedAt}${item.correct === true ? " (acertou)" : item.correct === false ? " (errou)" : ""}`;
			L.push(`- A verificar «${item.title}»: ${verdict}`);
		}
		L.push("");
	}
	if (report.errorHunts) {
		const eh = report.errorHunts;
		L.push("## Caça ao erro (EH1)", "");
		L.push(`- Caças: ${eh.total} (respondidas: ${eh.answered}) · soluções sólidas: ${pct(eh.solid, eh.total)} · primeira quebra encontrada: ${pct(eh.located, eh.flawedAnswered)} · falsos positivos em provas sólidas: ${pct(eh.falsePositives, eh.solidAnswered)}`);
		for (const item of eh.items) {
			L.push(`- msg ${item.index}${item.nodeId ? ` · nó ${item.nodeId}` : ""}${item.rung !== undefined ? ` · degrau ${item.rung}` : ""} · ${item.isSolid ? "sólida" : "com erro"}${item.pick ? ` · escolha ${item.pick}` : " · sem resposta"}${item.outcome ? ` (${item.outcome})` : ""}${item.exposed ? "" : " · **sem ensino prévio no nó**"}`);
		}
		L.push("");
	}
	if (report.protege) {
		const pr = report.protege;
		L.push("## Protégé & Defesa Oral (VV1)", "");
		L.push(`- Convites: ${pr.invites} · sessões concluídas: ${pr.completed} (aprovado: ${pr.passed}, parcial: ${pr.partial}, reparar: ${pr.needsRepair}) · violações de Tabu: ${pr.totalTabooViolations} · aplicadas ao handover: ${pr.handoversApplied}`);
		for (const e of pr.entries) {
			L.push(`- ${e.mode === "viva-voce" ? "Defesa Oral 3m" : "Aprendiz Cético"} — ${clip(e.title, 80)}: **${e.verdict}** (degrau ${e.creditedRung}${e.tabooViolations > 0 ? `, ${e.tabooViolations} tabu` : ""}${e.handoverApplied ? ", handover atualizado" : ""})`);
		}
		L.push("");
	}
	if (report.posing || report.wildMode) {
		L.push("## Consolidação Rung 6+ (Onda 3)", "");
		if (report.posing) {
			const pp = report.posing;
			L.push(
				`- Desafios de problem posing: ${pp.calls}${pp.tested !== undefined ? ` · testados no refutador: ${pp.tested} · sobreviveram: ${pct(pp.survived ?? 0, pp.tested)}` : " · resultados do refutador indisponíveis (rode a auditoria pelo id da sessão)"}`,
			);
			const VERDICT_PT: Record<PosingVerdictKind, string> = { survived: "sobreviveu", partial: "parcial", refuted: "refutada" };
			for (const item of pp.items) {
				const verdict = item.verdict === undefined ? "" : item.verdict === null ? " · não testada" : ` · ${VERDICT_PT[item.verdict]}`;
				const reply = item.refutation === "yes" ? "tutor tentou validar/refutar" : item.refutation === "no" ? "**tutor não tentou validar/refutar**" : "sem resposta do aluno no chat";
				L.push(`- msg ${item.index} · ${item.kind} — ${clip(item.title, 80)}${verdict} · ${reply}`);
			}
		}
		if (report.wildMode) {
			const wm = report.wildMode;
			L.push(
				`- Wild Mode ativo: ${wm.missingPremiseChecks} verificações de premissa faltante · violações W1: ${wm.missingPremiseViolations}`,
			);
		}
		L.push("");
	}
	if (report.productiveFailure) {
		const pf = report.productiveFailure;
		L.push("## Falha produtiva (PF1)", "");
		L.push(`- Tentativas de falha produtiva respondidas: ${pf.attempts} · consolidadas com contraste no turno seguinte: ${pct(pf.consolidated, pf.attempts - pf.pending)}${pf.pending ? ` · aguardando turno de ensino: ${pf.pending}` : ""}`);
		L.push("");
	}

	L.push("## Ancoragem visual (V1–V4)", "");
	if (report.visuals.length === 0) L.push("Nenhum visual, demo, imagem exibida ou diagrama Mermaid na sessão.");
	else {
		const counts = new Map<AuditVisualKind, number>();
		for (const v of report.visuals) counts.set(v.kind, (counts.get(v.kind) ?? 0) + 1);
		L.push(`- Total: ${report.visuals.length} (${[...counts.entries()].map(([k, n]) => `${VISUAL_LABELS[k]}: ${n}`).join(" · ")})`);
		L.push("", row(["Msg", "Tipo", "Referência", "Prosa acompanhando?"]), row(["---", "---", "---", "---"]));
		for (const v of report.visuals) {
			const status = v.anchored === "yes" ? "sim" : v.anchored === "pending" ? "pendente" : "**não**";
			L.push(row([v.index, VISUAL_LABELS[v.kind], clip(v.label, 80), status]));
		}
		L.push("", "A checagem automática detecta apenas ausência de prosa acompanhando (V1); a qualidade da orientação passo a passo e da decomposição verbal (V1–V4) é verificada na transcrição.");
	}
	L.push("");

	L.push("## Mudanças do plano (C2)", "");
	for (const p of report.planChanges) {
		L.push(`- [msg ${p.index}] ${when(p.at)}: ${p.nodes} nós${p.added.length ? ` · +${p.added.join(", +")}` : ""}${p.removed.length ? ` · -${p.removed.join(", -")}` : ""}`);
	}
	if (report.planChanges.length === 0) L.push("Nenhum plano.");
	L.push("");

	const atlasProposals = report.questions.filter((q) => q.purpose === "atlas");
	if (report.atlas || atlasProposals.length > 0) {
		L.push("## Atlas e múltiplos planos (A1–A7)", "");
		L.push(`- Propostas de Atlas (\`purpose="atlas"\`): ${atlasProposals.length}${atlasProposals.length ? ` · respostas: ${atlasProposals.map((q) => q.answerValue ?? (q.answered ? "outra" : "sem resposta")).join(", ")}` : ""}`);
		if (report.atlas) {
			L.push(`- Atlas: **${report.atlas.title}** · plano ativo: \`${report.atlas.activePlanId}\` · símbolos (E9): ${report.atlas.symbolCount} · revisões/exames cruzando planos (A7): ${report.atlas.crossPlanReviews}`);
			L.push("", row(["Plano", "Tipo", "Profundidade", "Estado", "Nós", "Degrau máx.", "Lacunas abertas", "Handover"]), row(["---", "---", "---", "---", "---", "---", "---", "---"]));
			for (const p of report.atlas.plans) {
				L.push(row([
					`${p.title} (\`${p.id}\`)`,
					p.kind,
					p.depth,
					p.status,
					p.crystallized ? `${p.visitedNodes}/${p.totalNodes}` : "semente",
					p.highestRung ?? "—",
					p.openGaps.join(", ") || "—",
					p.hasHandover ? "sim" : "não",
				]));
			}
		}
		L.push("");
	}

	if (options.transcript) L.push("## Transcrição", "", renderTranscript(record));
	return L.join("\n");
}

/** A readable transcript: the tutor's prose, every question with its tags,
 *  options and committed answer, the learner's answers, and the markers. */
export function renderTranscript(record: AuditRecord): string {
	const L: string[] = [];
	const results = new Map<string, ToolResult>();
	for (const m of record.messages) if (m.role === "toolResult") results.set(m.toolCallId, m);
	const failedOutputs = failedOutputCallIds(record.messages);
	record.messages.forEach((m, i) => {
		if (m.role === "user") {
			const content = typeof m.content === "string" ? m.content : m.content.map((c) => (c.type === "text" ? c.text : `[${c.type}]`)).join(" ");
			L.push(`### [${i}] Aluno · ${when(m.timestamp)}`, "", content, "");
		} else if (m.role === "custom") {
			if (m.customType === "plan-block" || m.customType === "atlas-block") return;
			L.push(`> [${i}] ${m.customType} · ${when(m.timestamp)}: ${clip(m.content.replace(/\s+/g, " "), 600)}`, "");
		} else if (m.role === "assistant") {
			const a = m as Assistant;
			const body: string[] = [];
			for (const block of a.content) {
				if (block.type === "text" && block.text.trim()) body.push(block.text.trim(), "");
				if (block.type !== "toolCall") continue;
				if (block.name === SEND_TO_USER_TOOL) {
					if (failedOutputs.has(block.id)) {
						body.push("*(send_to_user recusado)*", "");
					} else {
						const spoken = sendToUserText(block);
						if (spoken) body.push(spoken, "");
					}
					continue;
				}
				if (QUESTION_TOOL_NAMES.has(block.name)) {
					const args = healedQuestionArgs(block.arguments);
					const tags = ["type", "nodeId", "intent", "rung", "gap", "source", "purpose", "productiveFailure", "timeboxSec"].filter((k) => args[k] !== undefined).map((k) => `${k}=${String(args[k])}`).join(" ");
					body.push(`**→ ${block.name}**${tags ? ` \`${tags}\`` : ""}`, "", String(args.question ?? args.claim ?? ""), "");
					// Fork, Wave 2: an error hunt's lines and its key.
					if (block.name === ERROR_HUNT_TOOL && Array.isArray(args.lines)) {
						for (const [n, line] of args.lines.entries()) body.push(`- L${n + 1}${args.isSolid !== true && args.firstBreakIndex === n ? " **(primeira quebra)**" : ""}: ${String(line)}`);
						body.push(`- Gabarito: ${args.isSolid === true ? "sólida" : `quebra em L${Number(args.firstBreakIndex) + 1} (${String(args.faultCategory ?? "?")})`}`, "");
					}
					if (str(args.details)) body.push(String(args.details), "");
					const rawOptions = Array.isArray(args.options) ? args.options : [];
					const options = rawOptions.map((o): { label?: unknown; value?: unknown; explanation?: unknown } => (o && typeof o === "object" ? o : { label: String(o ?? "") }));
					const graded = block.name === "quiz" || block.name === "probe";
					let correct: number[] = [];
					if (graded && options.length > 0) {
						try {
							const normalized = normalizeOptions(options.map((o) => ({ label: String(o.label ?? ""), value: typeof o.value === "string" ? o.value : undefined })));
							const commitment = typeof args.correctAnswer === "string" || (Array.isArray(args.correctAnswer) && args.correctAnswer.every((value) => typeof value === "string")) ? args.correctAnswer : undefined;
							correct = resolveCorrect(commitment, normalized).indices;
						} catch {
							// Malformed or duplicate-option rejected call — render raw options without crashing.
							correct = [];
						}
					}
					for (const [index, o] of options.entries()) {
						body.push(`- ${correct.includes(index + 1) ? "**(certa)** " : ""}${String(o.label ?? "")}`);
						// Each quiz option's own explanation (owner, 2026-11-27); older calls carry none.
						const why = graded ? str(o.explanation) : undefined;
						if (why) body.push(`  - Explicação da opção: ${why.replace(/\n/g, "\n    ")}`);
					}
					if (block.name === "explain" || block.name === "recall") body.push(`- Resposta comprometida: ${String(args.correctAnswer ?? "")}`);
					if (str(args.explanation)) body.push("", `Explicação comprometida: ${String(args.explanation)}`);
					// Fork: progressive hints (docs/rigor.md).
					for (const [n, hint] of questionHints(args).entries()) body.push(`- Dica ${n + 1}: ${hint.replace(/\n/g, "\n  ")}`);
					const r = results.get(block.id);
					const d = (r?.details ?? null) as Record<string, unknown> | null;
					if (r?.isError) {
						body.push("", "Chamada recusada; a pergunta não foi apresentada ao aluno.", ...r.content.filter((c) => c.type === "text").map((c) => (c as { text: string }).text));
					} else if (d?.dismissed) {
						body.push("", "← **Aluno**: pergunta dispensada.");
					} else if (d) {
						const answers = Array.isArray(d.answers) ? (d.answers as Array<{ label?: unknown }>).map((x) => String(x.label ?? "")).join(" | ") : "";
						const verdict = d.dontKnow ? "" : typeof d.correct === "boolean" ? (d.correct ? "certo" : "errado") : "";
						body.push("", `← **Aluno** · ${when(r!.timestamp)}: ${d.dontKnow ? "NÃO SEI" : answers || String(d.text ?? d.other ?? "")}${verdict ? ` · ${verdict}` : ""}${typeof d.confidence === "number" ? ` · confiança ${d.confidence}%` : ""}${typeof d.hintsRevealed === "number" && d.hintsRevealed > 0 ? ` · dicas abertas ${d.hintsRevealed}/${typeof d.hintsTotal === "number" ? d.hintsTotal : "?"}` : ""}`);
						const thinking = str(d.thinking) ?? str(d.note);
						if (thinking) body.push(`  - Raciocínio: ${thinking}`);
						const hunt = d.errorHunt && typeof d.errorHunt === "object" ? (d.errorHunt as Record<string, unknown>) : null;
						if (hunt && typeof hunt.pickLabel === "string") body.push(`  - Caça: escolha ${hunt.pickLabel} · ${String(hunt.outcome ?? "?")}`);
						if (typeof d.readingThinking === "string" && d.readingThinking.trim()) body.push(`  - Lendo: ${d.readingThinking.trim()}`);
					}
					body.push("");
				} else if (block.name === ATLAS_INIT_TOOL || block.name === ATLAS_MUTATE_TOOL) {
					const args = block.arguments && typeof block.arguments === "object" ? (block.arguments as Record<string, unknown>) : {};
					const action = block.name === ATLAS_INIT_TOOL ? "init" : String(args.action ?? "mutate");
					body.push(`*(${block.name}: ${action})*`, "");
				} else if (block.name !== "plan_init") {
					const args = (block.arguments ?? {}) as Record<string, unknown>;
					body.push(`*(${block.name}: ${clip(JSON.stringify(args), 300)})*`, "");
				} else {
					body.push(`*(plan_init)*`, "");
				}
			}
			if (body.length === 0 && a.stopReason === "stop") {
				body.push("*(turno encerrado sem texto adicional)*", "");
			}
			L.push(`### [${i}] Tutor · ${when(a.timestamp)}`, "", ...body);
		}
	});
	return L.join("\n");
}
