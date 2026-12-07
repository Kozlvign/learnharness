import type { AgentMessage, AgentTurnContext, ToolCallHooks } from "@earendil-works/pi-agent-core";
import { CHECK_VERDICT_TOOL, parseCheckVerdictDetails } from "../core/mastery/contract.ts";
import { isSessionResumeMarker, isSideQuestionMarker, newQuestionNudgeMessage, type LhMessage } from "../core/native-messages.ts";
import { QUESTION_TOOLS } from "../core/pending.ts";
import { isVerdictGradedTool, normalizeQuizType } from "../core/question-core.ts";

/**
 * Fork (ADHD & mastery reliability): ensures a teacher turn responding to an
 * answered free-response `explain` check records its verdict via
 * `record_check_verdict` instead of silently leaving the check `ungraded`.
 *
 * Two complementary guards (run-local, at most 1 intervention each):
 *  1. `beforeToolCall`: if the model poses the next question (`quiz`, `explain`,
 *     `ask_user_question`) without having called `record_check_verdict` (nor
 *     including it in the same assistant batch), blocks the question once with
 *     the exact pending `toolCallId` so the model grades first and retries.
 *  2. `checkFinish` / `takeNudge`: if the model stops on plain text without
 *     calling `record_check_verdict`, continues once with a hidden system note.
 */

export const VERDICT_GUARD_MAX_BLOCKS = 1;
export const VERDICT_NUDGE_MAX = 1;

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * Returns the `toolCallId` of the most recently answered teach `explain` check
 * when it is the check that triggered the current turn and has not yet been
 * graded by `record_check_verdict`. Returns `null` otherwise.
 */
export function findPendingUngradedExplain(messages: readonly AgentMessage[]): string | null {
	const lhMessages = messages as readonly LhMessage[];
	const gradedIds = new Set<string>();
	const explainCalls = new Map<string, Record<string, unknown>>();

	for (const msg of lhMessages) {
		if (msg.role === "assistant" && Array.isArray(msg.content)) {
			for (const block of msg.content) {
				// Fork, Wave 2: an error hunt's prose is graded the same way.
				if (block.type === "toolCall" && isVerdictGradedTool(block.name) && isRecord(block.arguments)) {
					explainCalls.set(block.id, block.arguments);
				}
			}
		} else if (msg.role === "toolResult" && !msg.isError && msg.toolName === CHECK_VERDICT_TOOL) {
			const parsed = parseCheckVerdictDetails(msg.details);
			if (parsed) gradedIds.add(parsed.toolCallId);
		}
	}

	// Walk back from the tail over transparent markers / background steers to
	// find the learner input that initiated this turn.
	for (let i = lhMessages.length - 1; i >= 0; i--) {
		const msg = lhMessages[i]!;
		if (isSideQuestionMarker(msg) || isSessionResumeMarker(msg)) continue;
		if (msg.role === "custom" && msg.customType === "subagent-steer") continue;
		if (msg.role === "toolResult") {
			if (msg.isError) return null;
			if (!isVerdictGradedTool(msg.toolName)) return null;
			const args = explainCalls.get(msg.toolCallId);
			if (!args) return null;
			if (normalizeQuizType(args.type) === "predict") return null;
			const nodeId = typeof args.nodeId === "string" ? args.nodeId.trim() : "";
			if (!nodeId) return null;
			const details = isRecord(msg.details) ? msg.details : null;
			if (!details || details.dismissed === true || details.dontKnow === true) return null;
			return gradedIds.has(msg.toolCallId) ? null : msg.toolCallId;
		}
		// Any user text or prior assistant message means this turn did not start
		// from an ungraded explain answer.
		return null;
	}
	return null;
}

/** True when the teacher carries `record_check_verdict` and uses the builtin registry. */
export function verdictGuardApplies(kind: string, toolsOverridden: boolean, toolNames: readonly string[]): boolean {
	return kind === "teacher" && !toolsOverridden && toolNames.includes(CHECK_VERDICT_TOOL);
}

export interface VerdictGuard extends ToolCallHooks {
	readonly pendingCallId: string | null;
	checkFinish(turn: AgentTurnContext, queued: boolean): boolean;
	takeNudge(): AgentMessage[];
}

export function makeVerdictGuard(initialMessages: readonly AgentMessage[]): VerdictGuard {
	const pendingCallId = findPendingUngradedExplain(initialMessages);
	let graded = pendingCallId === null;
	let blocked = 0;
	let nudged = 0;
	let pendingNudge = false;

	return {
		get pendingCallId() {
			return graded ? null : pendingCallId;
		},
		beforeToolCall: async ({ assistantMessage, toolCall }) => {
			if (!pendingCallId || graded || blocked >= VERDICT_GUARD_MAX_BLOCKS) return undefined;
			if (!(QUESTION_TOOLS as readonly string[]).includes(toolCall.name)) return undefined;
			const verdictInSameBatch = assistantMessage.content.some(
				(block) =>
					block.type === "toolCall" &&
					block.name === CHECK_VERDICT_TOOL &&
					isRecord(block.arguments) &&
					typeof block.arguments.toolCallId === "string" &&
					block.arguments.toolCallId.trim() === pendingCallId,
			);
			if (verdictInSameBatch) return undefined;
			blocked++;
			return {
				block: true,
				reason:
					`Before posing the next question, record your grading verdict for the just-answered explain check "${pendingCallId}" by calling record_check_verdict (with toolCallId: "${pendingCallId}"), then retry this question.`,
			};
		},
		afterToolCall: async ({ toolCall, result, isError }) => {
			if (pendingCallId && toolCall.name === CHECK_VERDICT_TOOL && !isError && !result.isError) {
				const parsed = parseCheckVerdictDetails(result.details);
				if (parsed?.toolCallId === pendingCallId) graded = true;
			}
			return undefined;
		},
		checkFinish(turn: AgentTurnContext, queued: boolean): boolean {
			if (queued || !pendingCallId || graded || pendingNudge || nudged >= VERDICT_NUDGE_MAX) return false;
			if (turn.message.stopReason !== "stop" || turn.message.content.some((block) => block.type === "toolCall")) return false;
			nudged++;
			pendingNudge = true;
			return true;
		},
		takeNudge(): AgentMessage[] {
			if (!pendingNudge || !pendingCallId) return [];
			pendingNudge = false;
			return [
				newQuestionNudgeMessage(
					`[System note] You replied to the learner's explain check "${pendingCallId}" without calling record_check_verdict. Call record_check_verdict(toolCallId: "${pendingCallId}", verdict, missClass?) silently now without repeating your explanation.`,
				),
			];
		},
	};
}
