/**
 * record_check_verdict: silent teacher tool for grading free-response teach
 * checks (`explain`) without surfacing an extra card to the learner (fork
 * feature, docs/questions-and-mastery.md — M5).
 *
 * The tutor still grades the learner's response honestly in prose; calling this
 * tool alongside the reply gives the Atlas progress derivation and the mastery
 * ledger a structured verdict (`correct | partial | incorrect`) and optional
 * `missClass` instead of treating every non-empty `explain` response as
 * ungraded or automatically correct.
 */
import { Type, type Static } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { ChatStore } from "../../core/ports.ts";
import { CHECK_VERDICT_TOOL, type CheckVerdict } from "../../core/mastery/contract.ts";
import type { MissClass } from "../../core/evidence.ts";
import { readPluginQuestionMessageAnnotation } from "../../core/plugin-questions.ts";
import { serverExecute } from "../tool-execute.ts";

export const checkVerdictInputSchema = Type.Object({
	toolCallId: Type.String({
		minLength: 1,
		description: "The tool call id of the teach `explain` (or free-response check) you just graded.",
	}),
	verdict: Type.Union(
		[Type.Literal("correct"), Type.Literal("partial"), Type.Literal("incorrect")],
		{ description: "Your honest grading verdict for the learner's answer." },
	),
	missClass: Type.Optional(
		Type.Union(
			[
				Type.Literal("cue"),
				Type.Literal("discrimination"),
				Type.Literal("execution"),
				Type.Literal("careless"),
				Type.Literal("structural"),
			],
			{ description: "Optional miss category when verdict is partial or incorrect." },
		),
	),
	note: Type.Optional(
		Type.String({
			maxLength: 300,
			description: "Optional brief internal note on what was solid or missing (never shown to the learner).",
		}),
	),
});

export type CheckVerdictInput = Static<typeof checkVerdictInputSchema>;

export interface CheckVerdictToolContext {
	chatId: string;
	chatStore: Pick<ChatStore, "getChat">;
}

export const CHECK_VERDICT_DESCRIPTION =
	"Silently record your grading verdict for an answered free-response teach check (`explain`). " +
	"Shows nothing in the conversation. Call alongside your reply whenever you grade a learner's `explain` answer " +
	"so the Atlas and mastery ledger record whether it was `correct`, `partial`, or `incorrect` (plus `missClass` when wrong or partial).";

function findTeachCheckCall(
	messages: readonly import("../../core/native-messages.ts").LhMessage[],
	targetCallId: string,
): { found: boolean; answered: boolean } {
	let found = false;
	for (const message of messages) {
		if (message.role === "assistant" && Array.isArray(message.content)) {
			for (const [contentIndex, block] of message.content.entries()) {
				if (block.type !== "toolCall" || block.id !== targetCallId) continue;
				const annotation = readPluginQuestionMessageAnnotation(message, contentIndex);
				if (annotation.status !== "absent") {
					if (annotation.status === "posed" && annotation.snapshot.variant === "teach") found = true;
				} else if (block.name === "explain" || block.name === "quiz") {
					found = true;
				}
			}
		} else if (message.role === "toolResult" && message.toolCallId === targetCallId && !message.isError) {
			const details = message.details as { dismissed?: unknown } | null;
			if (details?.dismissed !== true) {
				return { found, answered: true };
			}
		}
	}
	return { found, answered: false };
}

export function checkVerdictTool(ctx: CheckVerdictToolContext): AgentTool<typeof checkVerdictInputSchema> {
	return {
		name: CHECK_VERDICT_TOOL,
		label: CHECK_VERDICT_TOOL,
		description: CHECK_VERDICT_DESCRIPTION,
		parameters: checkVerdictInputSchema,
		executionMode: "sequential",
		execute: serverExecute(CHECK_VERDICT_TOOL, checkVerdictInputSchema, async (raw) => {
			const input = raw as CheckVerdictInput;
			const toolCallId = input.toolCallId.trim();
			const record = ctx.chatStore.getChat(ctx.chatId);
			if (!record) return { ok: false, error: `Chat not found: ${ctx.chatId}` };
			const check = findTeachCheckCall(record.messages, toolCallId);
			if (!check.found) {
				return {
					ok: false,
					error: `toolCallId "${toolCallId}" does not match a teach check in this session.`,
				};
			}
			if (!check.answered) {
				return {
					ok: false,
					error: `Teach check "${toolCallId}" has not been answered yet (or was dismissed).`,
				};
			}
			const verdict: CheckVerdict = input.verdict;
			const missClass: MissClass | undefined = verdict !== "correct" ? input.missClass : undefined;
			const note = typeof input.note === "string" && input.note.trim() ? input.note.trim().slice(0, 300) : undefined;
			return {
				text: `Recorded verdict "${verdict}" for check ${toolCallId}.`,
				details: {
					ok: true,
					toolCallId,
					verdict,
					...(missClass ? { missClass } : {}),
					...(note ? { note } : {}),
				},
			};
		}),
	};
}

export function checkVerdictTools(ctx: CheckVerdictToolContext): Record<string, AgentTool<any>> {
	return { [CHECK_VERDICT_TOOL]: checkVerdictTool(ctx) };
}
