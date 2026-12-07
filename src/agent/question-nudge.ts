import type { AgentMessage, AgentTurnContext } from "@earendil-works/pi-agent-core";
import { ATLAS_INIT_TOOL } from "../core/atlas.ts";
import { QUESTION_TOOLS } from "../core/pending.ts";
import { failedOutputCallIds, isSideQuestionMarker, newQuestionNudgeMessage, SEND_TO_USER_TOOL, sendToUserText, type LhMessage } from "../core/native-messages.ts";
import { PROBLEM_POSING_TOOL } from "../core/problem-posing/contract.ts";
import { PROTEGE_INVITE_TOOL } from "../core/protege/contract.ts";
import { isTeachQuestionTool } from "../core/question-core.ts";
import { TUTOR_STATE_TYPE } from "../core/tutor-state.ts";

/**
 * Fork: the forgotten question card. A teaching turn ends with a question
 * (prompts/teacher/06-course.md, rule C7), but a model sometimes writes the
 * question's lead-in and stops without calling the question tool. When the
 * turn ended on text shown to the learner, the run continues once with a
 * hidden note asking for the card if either:
 *  - the turn answers a posed question (a quiz, probe or ask_user_question
 *    answer) or resumes the lesson (the probe handoff, a new class, a
 *    finished job's steer). None of C7's exceptions follows such an input,
 *    so the card is owed however the text ended; or
 *  - the text points at a card: it ends in a colon, or its last paragraph
 *    says the question is below ("na expressão abaixo", "use o campo de
 *    raciocínio").
 * Free-text input and free-response answers (explain, recall, error_hunt) take only
 * the second path: their turn may legitimately end without a card (the
 * closing balance, C4; a brief clarification before grading). The plan or
 * atlas presentation, and a turn that opened a problem-posing or Protégé
 * card, are exempt.
 */

export const QUESTION_NUDGE_MAX = 1;

export const QUESTION_NUDGE_TEXT =
	"[System note] Your previous message ended the turn without a question tool call, but every teaching turn ends with a question card (rule C7). Call the appropriate question tool now without repeating the explanation you already wrote.";

/** Teaching agents with their builtin registry and at least one question tool. */
export function questionNudgeApplies(kind: string, toolsOverridden: boolean, toolNames: readonly string[]): boolean {
	return (kind === "teacher" || kind === "prober") && !toolsOverridden &&
		toolNames.some((name) => (QUESTION_TOOLS as readonly string[]).includes(name));
}

/** Words that point at a card under the text. */
const CARD_POINTER = /(?<![\p{L}\p{N}])(?:abaixo|a seguir|campo de racioc[ií]nio|no card|below|reasoning field)(?![\p{L}\p{N}])/iu;

/** Text that introduces a card: it ends in a colon (ignoring trailing
 * whitespace and emphasis marks), or its last paragraph points at a card. */
export function endsWithQuestionLeadIn(text: string): boolean {
	if (/:[\s*_]*$/.test(text)) return true;
	return CARD_POINTER.test(text.trim().split(/\n\s*\n/).at(-1) ?? "");
}

/** The learner-facing text the turn ended on: ordinary text or a delivered
 * `send_to_user`, searched back to the turn's input. Undefined when another
 * tool's output came after it (a plan, a visual) or the turn showed no text. */
export function lastShownText(messages: readonly AgentMessage[]): string | undefined {
	const failed = failedOutputCallIds(messages as readonly LhMessage[]);
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i]!;
		if (message.role === "toolResult") continue;
		if (message.role !== "assistant") return undefined;
		for (let b = message.content.length - 1; b >= 0; b--) {
			const block = message.content[b]!;
			if (block.type === "text") {
				if (block.text.trim()) return block.text;
			} else if (block.type === "toolCall") {
				if (block.name !== SEND_TO_USER_TOOL) return undefined;
				const text = failed.has(block.id) ? undefined : sendToUserText(block);
				if (text !== undefined) return text;
			}
		}
	}
	return undefined;
}

/** Markers that never change what the turn answers. */
function isTransparent(message: AgentMessage): boolean {
	if (message.role !== "custom") return false;
	return message.customType === TUTOR_STATE_TYPE || message.customType === "plan-block" || message.customType === "atlas-block" || isSideQuestionMarker(message);
}

/** The input the turn answers, searched back from its end over this run's
 * responses and tool results and the transparent markers. Undefined when an
 * earlier run's response comes first. */
export function turnInput(turn: AgentTurnContext): AgentMessage | undefined {
	const run = new Set<AgentMessage>(turn.newMessages);
	const messages = turn.context.messages;
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i]!;
		if (run.has(message) && (message.role === "assistant" || message.role === "toolResult")) continue;
		if (isTransparent(message)) continue;
		return message.role === "assistant" ? undefined : message;
	}
	return undefined;
}

/** Markers that hand the turn a lesson to carry on. */
const RESUMING_MARKERS: ReadonlySet<string> = new Set(["probe-handoff", "session-resume", "subagent-steer"]);

/** The questions whose answer leaves no C7 exception open. Free-response
 * answers (explain, recall, error_hunt) may first need a brief clarification. */
const CARD_OWING_ANSWERS: ReadonlySet<string> = new Set(["quiz", "probe", "ask_user_question"]);

/** An input after which the turn owes a card whatever its text says: an
 * answer to one of those questions (not dismissed), or a lesson resuming. */
function owesQuestion(input: AgentMessage | undefined): boolean {
	if (!input) return false;
	if (input.role === "custom") return RESUMING_MARKERS.has(input.customType);
	if (input.role !== "toolResult" || input.isError || !CARD_OWING_ANSWERS.has(input.toolName)) return false;
	return (input.details as { dismissed?: unknown } | null | undefined)?.dismissed !== true;
}

function succeeded(message: AgentMessage, toolName: string): boolean {
	return message.role === "toolResult" && message.toolName === toolName && !message.isError;
}

/** The teacher's plan or atlas presentation: plan_init or atlas_init ran in
 * this run and no teaching question has been asked since the probe ended. */
function presentsPlan(turn: AgentTurnContext): boolean {
	if (!turn.newMessages.some((message) => succeeded(message, "plan_init") || succeeded(message, ATLAS_INIT_TOOL))) return false;
	const messages = turn.context.messages;
	let start = 0;
	for (let i = messages.length - 1; i >= 0; i--) {
		if (succeeded(messages[i]!, "probe_done")) { start = i; break; }
	}
	return !messages.slice(start).some((message) => message.role === "assistant" &&
		message.content.some((block) => block.type === "toolCall" && isTeachQuestionTool(block.name)));
}

/** A problem-posing or Protégé card this run opened: the learner's reply to
 * it is the next input, as with a question card. */
function opensInteractiveCard(turn: AgentTurnContext): boolean {
	return turn.newMessages.some((message) => succeeded(message, PROBLEM_POSING_TOOL) || succeeded(message, PROTEGE_INVITE_TOOL));
}

/** Whether a finished turn owed a question card it never asked. */
export function shouldNudgeMissingQuestion(turn: AgentTurnContext, kind: "teacher" | "prober"): boolean {
	if (turn.message.stopReason !== "stop" || turn.message.content.some((block) => block.type === "toolCall")) return false;
	if (kind === "teacher" && presentsPlan(turn)) return false;
	if (opensInteractiveCard(turn)) return false;
	// The prober is done once its assessment is in: the teacher asks next.
	if (kind === "prober" && turn.context.messages.some((message) => succeeded(message, "probe_done"))) return false;
	const text = lastShownText(turn.context.messages);
	return text !== undefined && (owesQuestion(turnInput(turn)) || endsWithQuestionLeadIn(text));
}

/** Run-local state: `check` decides at the turn's end (asking the loop to
 * continue), `take` hands the note to the request that continuation makes. */
export function makeQuestionNudge(kind: "teacher" | "prober") {
	let nudged = 0;
	let pending = false;
	return {
		check(turn: AgentTurnContext, queued: boolean): boolean {
			if (queued || pending || nudged >= QUESTION_NUDGE_MAX || !shouldNudgeMissingQuestion(turn, kind)) return false;
			nudged++;
			pending = true;
			return true;
		},
		take(): AgentMessage[] {
			if (!pending) return [];
			pending = false;
			return [newQuestionNudgeMessage(QUESTION_NUDGE_TEXT)];
		},
	};
}
