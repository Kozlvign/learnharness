/**
 * The pedagogical supervisor (fork, docs/rigor.md, "The supervisor"): a
 * pure read of the current class at the start of a teaching turn, against
 * the rigor rules the tutor most often drifts from. Deterministic, no
 * model.
 *
 *  - C3 (review gate): a class that opened after a break (a session-resume
 *    marker) starts with 2 review checks, aimed at what the ledger flags
 *    (slipped back, open gaps, confident misses, ready to master, due,
 *    leeches), else at the nodes taught last.
 *  - E7 (exit gate): the node being taught got step or climb checks but no
 *    exit challenge yet (exploratory and fast plans are exempt).
 *  - E1 (calibration): the first-try success of the class's last 8 graded
 *    checks (predictions and careless slips left out): 88%+ on 5 or more,
 *    or 3 confident successes in a row at one rung up to 3, is too easy;
 *    50% or less on 4 or more is too hard.
 *  - E3 (climb): the last check on the current node was a confident
 *    success (80+) below rung 6: the next one climbs.
 *  - Delivery (P1, P2, P3, V1): what the last teaching turn missed, with
 *    the audit's own measures (teaching-audit.ts).
 *  - The learner's explicit wish to skip the review or move to another
 *    node (their last message, or an Atlas focus change) turns the gates
 *    off: the tutor never fights the learner.
 *
 * It reads only the current class (from its session-resume marker, else
 * from the probe handoff), so its cost follows the class, not the course.
 * `src/agent/pedagogical-guard.ts` enforces the gates and composes the
 * `<pedagogical_supervisor>` note from this report.
 */

import { healEncodedArguments } from "./argument-heal.ts";
import type { PlanDepth } from "./contracts/atlas.ts";
import type { MissClass } from "./evidence.ts";
import { CHECK_VERDICT_TOOL, parseCheckVerdictDetails, stageRank } from "./mastery/contract.ts";
import type { MasteryEntityView } from "./mastery/views.ts";
import { failedOutputCallIds, probeDoneResultIds, userFacingTextOf, type LhMessage } from "./native-messages.ts";
import { isTeachQuestionTool, normalizeQuizType, TEACH_INTENTS } from "./question-core.ts";
import { DELIVERY_PROSE_BUDGET, hasImportantCallout, longestMathList, visibleProseLength } from "./teaching-audit.ts";
import { WORKED_EXAMPLE_TOOL } from "./worked-example.ts";
import { EXPLAINER_TOOL } from "./explainer/contract.ts";

type Assistant = Extract<LhMessage, { role: "assistant" }>;

/** Review checks a class opens with (C3: 2–4). */
export const C3_REVIEW_CHECKS = 2;
/** At most this many review targets are named. */
export const C3_TARGETS_MAX = 4;
/** E1's window: the class's last graded checks. */
export const E1_WINDOW = 8;
export const E1_TOO_EASY_RATE = 0.88;
export const E1_TOO_EASY_MIN = 5;
export const E1_TOO_HARD_RATE = 0.5;
export const E1_TOO_HARD_MIN = 4;
/** Confident successes in a row, at one rung up to 3, that read as too easy. */
export const E1_CONFIDENT_STREAK = 3;
/** A stated confidence this high is confident (the audit's E1 measure). */
export const SUPERVISOR_CONFIDENT = 70;
/** E3's confident success. */
export const E3_CONFIDENT = 80;
/** Plans whose depth exempts a node from its exit challenge. */
export const E7_EXEMPT_DEPTHS: readonly PlanDepth[] = ["exploratory", "fast"];

/** What the ledger says about one of this session's plan nodes. */
export interface SupervisorNodeMastery {
	title?: string;
	/** Below its peak after a regression. */
	regressed: boolean;
	openGaps: readonly string[];
	/** A confident miss not yet cleared. */
	overconfident: boolean;
	/** Proficient, spaced, no open gap: one strong success from mastered. */
	readyToMaster: boolean;
	/** Freshness due. */
	due: boolean;
	/** A flashcard leech. */
	leech: boolean;
	/** The node's challenge passed (a plan entity's gate). */
	challengePassed: boolean;
}

export interface PedagogicalSupervisorInput {
	messages: readonly LhMessage[];
	/** This session's plan nodes in the ledger, by node id. */
	mastery?: ReadonlyMap<string, SupervisorNodeMastery>;
	/** The depth of the Atlas plan a node belongs to, when known. */
	depthOf?: (nodeId: string) => PlanDepth | undefined;
	/** Plan node titles, by node id. */
	nodeTitles?: ReadonlyMap<string, string>;
}

/** What the supervisor reads from a plan node's mastery view: the same
 *  sections as the `<learner_mastery>` note (context.ts). */
export function supervisorNodeMasteryOf(view: MasteryEntityView): SupervisorNodeMastery {
	return {
		...(view.title && view.title !== view.nodeId ? { title: view.title } : {}),
		regressed: view.regressedAt !== null && stageRank(view.stage) < stageRank(view.peakStage),
		openGaps: view.openGaps,
		overconfident: view.overconfidentMissAt !== null,
		readyToMaster: view.nextGate.readyToMaster,
		due: view.freshness?.state === "due",
		leech: (view.leechCount ?? 0) > 0,
		challengePassed: view.challengePassed,
	};
}

export type C3TargetReason = "slipped" | "open-gap" | "confident-miss" | "ready" | "due" | "leech" | "recent";

export interface C3Target {
	nodeId: string;
	title?: string;
	reason: C3TargetReason;
	/** The open gap, for `open-gap`. */
	gap?: string;
}

export type E1Signal = "ok" | "too-easy" | "too-hard";

/** A rule the last teaching turn missed. */
export type DeliveryRule = "P1" | "P2" | "P3" | "V1";

export interface PedagogicalSupervisorReport {
	/** The class's start index in the messages, or -1 before teaching. */
	classStart: number;
	c3ReviewGate: {
		active: boolean;
		/** The class opened after a break (a session-resume marker). */
		resumed: boolean;
		gapMs?: number;
		reviewsPosed: number;
		targets: C3Target[];
	};
	e7ExitGate: { active: boolean; nodeId: string | null; title?: string };
	e1Calibration: { signal: E1Signal; graded: number; correct: number };
	e3NoClimbAlert: { nodeId: string; rung: number; title?: string } | null;
	deliveryDrift: DeliveryRule[];
	learnerRequestedBypass: { review: boolean; node: boolean };
	/** Fork, Wave 2 (docs/deep-rigor.md, PF1): the learner just answered a
	 *  productive-failure prediction and no contrast consolidated it yet. */
	pf1Consolidation?: { nodeId?: string; title?: string } | null;
}

const NEW_TEACHING_INTENTS = new Set(["step", "climb", "challenge", "exercise", "repair"]);
const MERMAID_BLOCK_RE = /```mermaid\b[^\n]*\n[\s\S]*?```/gi;

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function num(value: unknown): number | undefined {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	return typeof value === "string" && value.trim() && Number.isFinite(Number(value)) ? Number(value) : undefined;
}

/** The fields the supervisor reads, healed like the audit's (a model's
 *  encoded wobble: `"\"check\""`, `"3"`). */
const QUESTION_HEAL_SCHEMA = {
	properties: {
		type: { anyOf: [{ const: "predict" }, { const: "check" }] },
		intent: { anyOf: TEACH_INTENTS.map((intent) => ({ const: intent })) },
		rung: { type: "integer" },
	},
};

/** A teach question's arguments, healed. */
function argsOf(raw: unknown): Record<string, unknown> {
	const healed = healEncodedArguments(raw ?? {}, QUESTION_HEAL_SCHEMA);
	return isRecord(healed) ? healed : {};
}

/** A learner's turn-starting input: their text, an answer, a thinking
 *  note, an Atlas focus change. */
function isLearnerInput(message: LhMessage): boolean {
	if (message.role === "user") return true;
	if (message.role === "toolResult") return ["quiz", "explain", "ask_user_question", "probe", "recall", "error_hunt"].includes(message.toolName);
	return message.role === "custom" && (message.customType === "practice-thinking" || message.customType === "atlas-focus");
}

interface TeachQuestion {
	index: number;
	callId: string;
	nodeId?: string;
	intent?: string;
	type: "predict" | "check";
	rung?: number;
	/** Answered and graded: right on the first try or not. */
	correct?: boolean;
	confidence?: number;
	missClass?: MissClass;
}

/** The class's teach questions, with their outcomes. */
function teachQuestionsOf(messages: readonly LhMessage[], start: number): TeachQuestion[] {
	const results = new Map<string, Extract<LhMessage, { role: "toolResult" }>>();
	const verdicts = new Map<string, { verdict: string; missClass?: MissClass }>();
	for (let i = start; i < messages.length; i++) {
		const message = messages[i]!;
		if (message.role !== "toolResult") continue;
		results.set(message.toolCallId, message);
		if (message.toolName === CHECK_VERDICT_TOOL && !message.isError) {
			const parsed = parseCheckVerdictDetails(message.details);
			if (parsed) verdicts.set(parsed.toolCallId, { verdict: parsed.verdict, ...(parsed.missClass ? { missClass: parsed.missClass } : {}) });
		}
	}
	const out: TeachQuestion[] = [];
	for (let i = start; i < messages.length; i++) {
		const message = messages[i]!;
		if (message.role !== "assistant") continue;
		for (const block of (message as Assistant).content) {
			if (block.type !== "toolCall" || !isTeachQuestionTool(block.name)) continue;
			const result = results.get(block.id);
			// A rejected call never posed its question.
			if (result?.isError) continue;
			const args = argsOf(block.arguments);
			const question: TeachQuestion = {
				index: i,
				callId: block.id,
				type: normalizeQuizType(args.type) ?? "check",
				...(str(args.nodeId) ? { nodeId: str(args.nodeId) } : {}),
				...(str(args.intent) ? { intent: str(args.intent) } : {}),
				...(num(args.rung) !== undefined ? { rung: num(args.rung) } : {}),
			};
			const details = result && isRecord(result.details) ? result.details : null;
			if (details && details.dismissed !== true) {
				if (block.name === "quiz") {
					if (details.dontKnow === true) question.correct = false;
					else if (typeof details.correct === "boolean") question.correct = details.correct;
					const confidence = num(details.confidence);
					if (confidence !== undefined) question.confidence = confidence;
				} else {
					const verdict = verdicts.get(block.id);
					if (details.dontKnow === true) question.correct = false;
					else if (verdict) {
						question.correct = verdict.verdict === "correct";
						if (verdict.missClass) question.missClass = verdict.missClass;
					}
				}
			}
			out.push(question);
		}
	}
	return out;
}

/** Where the current class starts: its session-resume marker, else the
 *  probe handoff (the first class; a record without the handoff wake: its
 *  probe_done result); -1 before teaching. */
function classStartOf(messages: readonly LhMessage[]): { start: number; resumed: boolean; gapMs?: number } {
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i]!;
		if (message.role !== "custom") continue;
		if (message.customType === "session-resume") {
			const gapMs = isRecord(message.details) ? num(message.details.gapMs) : undefined;
			return { start: i, resumed: true, ...(gapMs !== undefined ? { gapMs } : {}) };
		}
		if (message.customType === "probe-handoff") return { start: i, resumed: false };
	}
	const done = probeDoneResultIds(messages);
	return { start: done.size > 0 ? messages.findIndex((message) => done.has(message.id)) : -1, resumed: false };
}

// ─── the learner's explicit wishes ───────────────────────────────────────────

function fold(text: string): string {
	return text.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();
}

const SKIP_REVIEW_PATTERNS = [
	/\b(skip|no|without|don'?t need( a)?|not now,?)\b.{0,24}\breview/,
	/\bpul(ar|a|e|amos)\b.{0,24}\brevis/,
	/\bsem\b.{0,12}\brevis/,
	/\bnao\b.{0,24}\b(quero|precis[oa]|vamos|fazer)\b.{0,24}\brevis/,
	/\bdispens\w*\b.{0,24}\brevis/,
];

const CHANGE_NODE_PATTERNS = [
	/\b(next|another|different|new)\s+(topic|node|subject|section|part|step)\b/,
	/\bmove on\b/,
	/\bskip (this|it|ahead|that)\b/,
	/\bchange (the )?(topic|subject)\b/,
	/\bproxim[oa]\s+(topico|no|assunto|parte|secao|conteudo|tema|passo)\b/,
	/\bmud(ar|e|a|amos)\s+de\s+(assunto|topico|no|tema)\b/,
	/\bpul(ar|a|e|amos)\s+(esse|este|isso|essa|esta|para|pro|pra)\b/,
	/\bseguir em frente\b/,
	/\b(vamos|podemos|quero)\s+avancar\b/,
	/\boutro (assunto|topico|tema)\b/,
];

/** The learner's last words: their text, or the text, choice note and
 *  thinking of their last answer. */
function learnerTextOf(message: LhMessage): string {
	if (message.role === "user") {
		const content = message.content as unknown;
		if (typeof content === "string") return content;
		if (Array.isArray(content)) return content.map((block) => (isRecord(block) && block.type === "text" && typeof block.text === "string" ? block.text : "")).join(" ");
		return "";
	}
	if (message.role === "toolResult" && isRecord(message.details)) {
		const d = message.details;
		return [d.text, d.other, d.thinking, d.note].filter((part): part is string => typeof part === "string").join(" ");
	}
	return "";
}

/** Whether the learner's input that starts this turn asks to skip the
 *  review or to leave the current node. */
export function learnerBypassOf(messages: readonly LhMessage[]): { review: boolean; node: boolean } {
	let review = false;
	let node = false;
	// The inputs since the tutor last spoke.
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i]!;
		if (message.role === "assistant") break;
		if (message.role === "custom" && message.customType === "atlas-focus") node = true;
		if (!isLearnerInput(message)) continue;
		const text = fold(learnerTextOf(message));
		if (!text) continue;
		if (SKIP_REVIEW_PATTERNS.some((pattern) => pattern.test(text))) review = true;
		if (CHANGE_NODE_PATTERNS.some((pattern) => pattern.test(text))) node = true;
	}
	return { review, node };
}

// ─── delivery ────────────────────────────────────────────────────────────────

/** The rules the tutor's last teaching turn missed: the assistant
 *  messages between the two latest learner inputs. */
export function deliveryDriftOf(messages: readonly LhMessage[], classStart: number): DeliveryRule[] {
	let last = -1;
	let previous = -1;
	for (let i = messages.length - 1; i > classStart; i--) {
		if (!isLearnerInput(messages[i]!)) continue;
		if (last < 0) last = i;
		else {
			previous = i;
			break;
		}
	}
	if (last < 0) return [];
	const from = Math.max(previous, classStart) + 1;
	const turn = messages.slice(from, last);
	const assistants = turn.filter((message): message is Assistant & { id: string } => message.role === "assistant");
	if (assistants.length === 0) return [];
	const failed = failedOutputCallIds(turn);
	const results = new Map(turn.filter((message) => message.role === "toolResult").map((message) => [(message as Extract<LhMessage, { role: "toolResult" }>).toolCallId, !message.isError] as const));
	const ok = (id: string) => results.get(id) === true;
	const text = assistants.map((message) => userFacingTextOf(message.content, failed).join("\n")).filter((part) => part.trim()).join("\n\n");
	let workedExample = false;
	let newCore = false;
	let showImage = false;
	for (const message of assistants) {
		for (const block of message.content) {
			if (block.type !== "toolCall") continue;
			if (block.name === WORKED_EXAMPLE_TOOL && ok(block.id)) workedExample = true;
			if (block.name === "show_image" && ok(block.id)) showImage = true;
			// A rejected call never posed its question (an unanswered one did).
			if (isTeachQuestionTool(block.name) && results.get(block.id) !== false) {
				const args = argsOf(block.arguments);
				const intent = str(args.intent);
				if ((intent === "step" && (normalizeQuizType(args.type) ?? "check") === "check") || intent === "repair") newCore = true;
			}
		}
	}
	if (workedExample) newCore = true;
	const drift: DeliveryRule[] = [];
	if (newCore && !hasImportantCallout(text)) drift.push("P1");
	if (!workedExample && longestMathList(text) >= 3) drift.push("P2");
	if (visibleProseLength(text) > DELIVERY_PROSE_BUDGET) drift.push("P3");
	const mermaid = (text.match(MERMAID_BLOCK_RE)?.length ?? 0) > 0;
	const prose = text.replace(MERMAID_BLOCK_RE, " ").replace(/\s+/g, " ").trim();
	if ((mermaid || showImage) && !prose) drift.push("V1");
	return drift;
}

// ─── the report ──────────────────────────────────────────────────────────────

const C3_ORDER: Array<{ reason: C3TargetReason; test: (m: SupervisorNodeMastery) => boolean }> = [
	{ reason: "slipped", test: (m) => m.regressed },
	{ reason: "open-gap", test: (m) => m.openGaps.length > 0 },
	{ reason: "confident-miss", test: (m) => m.overconfident },
	{ reason: "ready", test: (m) => m.readyToMaster },
	{ reason: "due", test: (m) => m.due },
	{ reason: "leech", test: (m) => m.leech },
];

/** The nodes taught last before the class, newest first. */
function nodesTaughtBefore(messages: readonly LhMessage[], classStart: number, limit: number): string[] {
	const out: string[] = [];
	for (let i = classStart - 1; i >= 0 && out.length < limit; i--) {
		const message = messages[i]!;
		if (message.role === "custom" && message.customType === "probe-handoff") break;
		if (message.role === "toolResult" && message.toolName === "probe_done") break;
		if (message.role !== "assistant") continue;
		for (const block of [...(message as Assistant).content].reverse()) {
			if (block.type !== "toolCall" || !isTeachQuestionTool(block.name)) continue;
			const nodeId = str(argsOf(block.arguments).nodeId);
			if (nodeId && !out.includes(nodeId)) out.push(nodeId);
		}
	}
	return out.slice(0, limit);
}

function reviewTargets(input: PedagogicalSupervisorInput, classStart: number, reviewed: ReadonlySet<string>): C3Target[] {
	const titleOf = (nodeId: string) => input.mastery?.get(nodeId)?.title ?? input.nodeTitles?.get(nodeId);
	const targets: C3Target[] = [];
	const taken = new Set<string>(reviewed);
	for (const { reason, test } of C3_ORDER) {
		for (const [nodeId, mastery] of input.mastery ?? []) {
			if (targets.length >= C3_TARGETS_MAX) break;
			if (taken.has(nodeId) || !test(mastery)) continue;
			taken.add(nodeId);
			const title = titleOf(nodeId);
			targets.push({ nodeId, reason, ...(title ? { title } : {}), ...(reason === "open-gap" ? { gap: mastery.openGaps[0] } : {}) });
		}
	}
	// Fewer than the class's reviews: the nodes taught last.
	if (targets.length < C3_REVIEW_CHECKS) {
		for (const nodeId of nodesTaughtBefore(input.messages, classStart, C3_TARGETS_MAX)) {
			if (targets.length >= C3_REVIEW_CHECKS) break;
			if (taken.has(nodeId)) continue;
			taken.add(nodeId);
			const title = titleOf(nodeId);
			targets.push({ nodeId, reason: "recent", ...(title ? { title } : {}) });
		}
	}
	return targets;
}

function calibrationOf(questions: readonly TeachQuestion[]): PedagogicalSupervisorReport["e1Calibration"] {
	const graded = questions.filter((q) => q.type === "check" && q.correct !== undefined && !(q.correct === false && q.missClass === "careless")).slice(-E1_WINDOW);
	const correct = graded.filter((q) => q.correct).length;
	const rate = graded.length > 0 ? correct / graded.length : 0;
	let signal: E1Signal = "ok";
	const streak = graded.slice(-E1_CONFIDENT_STREAK);
	const confidentStreak =
		streak.length === E1_CONFIDENT_STREAK &&
		streak.every((q) => q.correct && (q.confidence ?? 0) >= SUPERVISOR_CONFIDENT && q.rung !== undefined && q.rung <= 3 && q.rung === streak[0]!.rung);
	if ((graded.length >= E1_TOO_EASY_MIN && rate >= E1_TOO_EASY_RATE) || confidentStreak) signal = "too-easy";
	else if (graded.length >= E1_TOO_HARD_MIN && rate <= E1_TOO_HARD_RATE) signal = "too-hard";
	return { signal, graded: graded.length, correct };
}

/** The supervisor's read of the current class. */
export function superviseClass(input: PedagogicalSupervisorInput): PedagogicalSupervisorReport {
	const { messages } = input;
	const { start, resumed, gapMs } = classStartOf(messages);
	const bypass = learnerBypassOf(messages);
	const empty: PedagogicalSupervisorReport = {
		classStart: start,
		c3ReviewGate: { active: false, resumed, reviewsPosed: 0, targets: [] },
		e7ExitGate: { active: false, nodeId: null },
		e1Calibration: { signal: "ok", graded: 0, correct: 0 },
		e3NoClimbAlert: null,
		deliveryDrift: [],
		learnerRequestedBypass: bypass,
	};
	if (start < 0) return empty;
	const titleOf = (nodeId: string) => input.mastery?.get(nodeId)?.title ?? input.nodeTitles?.get(nodeId);
	const questions = teachQuestionsOf(messages, start);

	// C3: the class's opening reviews.
	const reviews = questions.filter((q) => q.intent === "review");
	const reviewed = new Set(reviews.map((q) => q.nodeId).filter((id): id is string => Boolean(id)));
	const c3Active = resumed && reviews.length < C3_REVIEW_CHECKS && !bypass.review;
	const targets = c3Active ? reviewTargets(input, start, reviewed) : [];

	// The node being taught: the last new-teaching question's.
	const teaching = questions.filter((q) => q.nodeId && NEW_TEACHING_INTENTS.has(q.intent ?? ""));
	const currentNode = teaching.at(-1)?.nodeId ?? null;

	// E7: a node taught with step or climb checks leaves with a challenge.
	let e7: PedagogicalSupervisorReport["e7ExitGate"] = { active: false, nodeId: currentNode };
	if (currentNode) {
		const onNode = questions.filter((q) => q.nodeId === currentNode);
		const taught = onNode.some((q) => q.type === "check" && (q.intent === "step" || q.intent === "climb"));
		const challenged = onNode.some((q) => q.intent === "challenge") || input.mastery?.get(currentNode)?.challengePassed === true;
		const depth = input.depthOf?.(currentNode);
		const exempt = depth !== undefined && E7_EXEMPT_DEPTHS.includes(depth);
		const title = titleOf(currentNode);
		e7 = { active: taught && !challenged && !exempt && !bypass.node, nodeId: currentNode, ...(title ? { title } : {}) };
	}

	// E3: a confident success on the current node climbs next.
	let e3: PedagogicalSupervisorReport["e3NoClimbAlert"] = null;
	const lastOnNode = currentNode ? [...questions].reverse().find((q) => q.nodeId === currentNode && q.type === "check" && q.correct !== undefined) : undefined;
	if (
		lastOnNode &&
		lastOnNode.correct &&
		(lastOnNode.confidence ?? 0) >= E3_CONFIDENT &&
		lastOnNode.rung !== undefined &&
		lastOnNode.rung < 6 &&
		NEW_TEACHING_INTENTS.has(lastOnNode.intent ?? "step") &&
		lastOnNode.intent !== "repair"
	) {
		const title = titleOf(lastOnNode.nodeId!);
		e3 = { nodeId: lastOnNode.nodeId!, rung: lastOnNode.rung, ...(title ? { title } : {}) };
	}

	const pf1 = pf1ConsolidationOf(messages, start);
	return {
		classStart: start,
		c3ReviewGate: { active: c3Active, resumed, ...(gapMs !== undefined ? { gapMs } : {}), reviewsPosed: reviews.length, targets },
		e7ExitGate: e7,
		e1Calibration: calibrationOf(questions),
		e3NoClimbAlert: e3,
		deliveryDrift: deliveryDriftOf(messages, start),
		learnerRequestedBypass: bypass,
		...(pf1 ? { pf1Consolidation: { ...pf1, ...(pf1.nodeId && titleOf(pf1.nodeId) ? { title: titleOf(pf1.nodeId) } : {}) } } : {}),
	};
}

// ─── productive failure (fork, Wave 2 — docs/deep-rigor.md, PF1) ─────────────

/** The latest answered productive-failure prediction of the class, when it
 *  is still the learner's latest teach answer and no `contrast` explainer
 *  has consolidated it since. */
export function pf1ConsolidationOf(messages: readonly LhMessage[], classStart: number): { nodeId?: string } | null {
	if (classStart < 0) return null;
	const answered = new Map<string, number>();
	for (let i = classStart; i < messages.length; i++) {
		const message = messages[i]!;
		if (message.role === "toolResult" && isTeachQuestionTool(message.toolName) && !message.isError) {
			const details = isRecord(message.details) ? message.details : null;
			if (details?.dismissed !== true) answered.set(message.toolCallId, i);
		}
	}
	// The learner's latest teach answer.
	let latest: { callId: string; answerIndex: number } | null = null;
	for (const [callId, answerIndex] of answered) if (!latest || answerIndex > latest.answerIndex) latest = { callId, answerIndex };
	if (!latest) return null;
	let attempt: { nodeId?: string } | null = null;
	for (let i = classStart; i < latest.answerIndex && !attempt; i++) {
		const message = messages[i]!;
		if (message.role !== "assistant") continue;
		for (const block of (message as Assistant).content) {
			if (block.type !== "toolCall" || block.id !== latest.callId) continue;
			const raw = isRecord(block.arguments) ? block.arguments : {};
			const args = argsOf(block.arguments);
			if ((raw.productiveFailure === true || raw.productiveFailure === "true") && normalizeQuizType(args.type) === "predict") {
				attempt = str(args.nodeId) ? { nodeId: str(args.nodeId) } : {};
			}
		}
	}
	if (!attempt) return null;
	// A contrast shown since the answer consolidated it.
	const ok = new Set<string>();
	for (let i = latest.answerIndex + 1; i < messages.length; i++) {
		const message = messages[i]!;
		if (message.role === "toolResult" && message.toolName === EXPLAINER_TOOL && !message.isError) ok.add(message.toolCallId);
	}
	for (let i = latest.answerIndex + 1; i < messages.length; i++) {
		const message = messages[i]!;
		if (message.role !== "assistant") continue;
		for (const block of (message as Assistant).content) {
			if (block.type !== "toolCall" || block.name !== EXPLAINER_TOOL || !ok.has(block.id)) continue;
			if (isRecord(block.arguments) && block.arguments.kind === "contrast") return null;
		}
	}
	return attempt;
}
