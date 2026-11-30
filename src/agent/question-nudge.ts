import type { AgentMessage, AgentTurnContext } from "@earendil-works/pi-agent-core";
import { QUESTION_TOOLS } from "../core/pending.ts";
import { failedOutputCallIds, newQuestionNudgeMessage, SEND_TO_USER_TOOL, sendToUserText, type LhMessage } from "../core/native-messages.ts";

/**
 * Fork: the forgotten question card. A teaching turn ends with a question
 * (prompts/teacher/06-course.md, rule C7), but a model sometimes writes the
 * lead-in ("Responda:") and stops without calling the question tool. When
 * the last thing a turn showed the learner is text ending in a colon, the
 * run continues once with a hidden note asking for the card. The C7
 * exceptions end in a full stop or a question mark, and the plan
 * presentation is exempt, so they never trigger it.
 */

export const QUESTION_NUDGE_MAX = 1;

export const QUESTION_NUDGE_TEXT =
	"[System note] Your previous message ended with a colon introducing a question, but no question tool call was emitted. Call the appropriate question tool now without repeating the explanation you already wrote.";

/** The question tools that teach (the plan's own presentation precedes them). */
const TEACHING_QUESTIONS: ReadonlySet<string> = new Set(["quiz", "explain"]);

/** Teaching agents with their builtin registry and at least one question tool. */
export function questionNudgeApplies(kind: string, toolsOverridden: boolean, toolNames: readonly string[]): boolean {
	return (kind === "teacher" || kind === "prober") && !toolsOverridden &&
		toolNames.some((name) => (QUESTION_TOOLS as readonly string[]).includes(name));
}

/** Text ending in a colon, ignoring trailing whitespace and emphasis marks. */
export function endsWithQuestionLeadIn(text: string): boolean {
	return /:[\s*_]*$/.test(text);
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

function succeeded(message: AgentMessage, toolName: string): boolean {
	return message.role === "toolResult" && message.toolName === toolName && !message.isError;
}

/** The teacher's plan presentation: plan_init ran in this run and no teaching
 * question has been asked since the probe ended. */
function presentsPlan(turn: AgentTurnContext): boolean {
	if (!turn.newMessages.some((message) => succeeded(message, "plan_init"))) return false;
	const messages = turn.context.messages;
	let start = 0;
	for (let i = messages.length - 1; i >= 0; i--) {
		if (succeeded(messages[i]!, "probe_done")) { start = i; break; }
	}
	return !messages.slice(start).some((message) => message.role === "assistant" &&
		message.content.some((block) => block.type === "toolCall" && TEACHING_QUESTIONS.has(block.name)));
}

/** Whether a finished turn introduced a question it never asked. */
export function shouldNudgeMissingQuestion(turn: AgentTurnContext, kind: "teacher" | "prober"): boolean {
	if (turn.message.stopReason !== "stop" || turn.message.content.some((block) => block.type === "toolCall")) return false;
	if (kind === "teacher" && presentsPlan(turn)) return false;
	// The prober is done once its assessment is in: the teacher asks next.
	if (kind === "prober" && turn.context.messages.some((message) => succeeded(message, "probe_done"))) return false;
	const text = lastShownText(turn.context.messages);
	return text !== undefined && endsWithQuestionLeadIn(text);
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
