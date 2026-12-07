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
 *
 * On a miss it also takes the miss's autopsy (bugs.ts): the recurring bug,
 * the rule the learner assumed, the idea they confused it with. They feed
 * the Personal Bug Library, the confusable pairs and the reconsolidation
 * queue; the grade is unchanged.
 */
import { Type, type Static } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { ChatStore } from "../../core/ports.ts";
import { CHECK_VERDICT_TOOL, parseCheckVerdictDetails, parseEntityKey, normalizeBugSlug, MASTERY_ASSUMED_RULE_MAX, type CheckVerdict } from "../../core/mastery/contract.ts";
import { isTeachQuestionTool, isVerdictGradedTool, normalizeQuizType } from "../../core/question-core.ts";
import type { MissClass } from "../../core/evidence.ts";
import { readPluginQuestionMessageAnnotation } from "../../core/plugin-questions.ts";
import { serverExecute } from "../tool-execute.ts";

export const checkVerdictInputSchema = Type.Object({
	toolCallId: Type.String({
		minLength: 1,
		description: "The tool call id of the teach `explain` or `error_hunt` (or free-response check) you just graded.",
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
			{
				description:
					"Optional miss category when verdict is partial or incorrect: " +
					"careless = isolated copying/transcription or trivial arithmetic slip when the concept & method are solid (e.g. forgetting to copy a term or writing 2^3=4); " +
					"execution = recurring multi-step execution slip (dropping signs/exponents/digits across steps while understanding the isolated rule); " +
					"structural = genuine conceptual gap or wrong mental model; " +
					"cue = missed which rule/method applies; discrimination = confused two similar concepts.",
			},
		),
	),
	note: Type.Optional(
		Type.String({
			maxLength: 300,
			description: "Optional brief internal note on what was solid or missing (never shown to the learner).",
		}),
	),
	bugSlug: Type.Optional(
		Type.String({
			maxLength: 80,
			description:
				"Misses only: a short kebab-case slug for the recurring bug behind the miss (e.g. `drop-domain-restriction`, `swap-necessary-sufficient`); reuse a slug from <learner_mastery> when it is the same bug.",
		}),
	),
	assumedRule: Type.Optional(
		Type.String({
			maxLength: MASTERY_ASSUMED_RULE_MAX,
			description: "Misses only: the wrong rule the learner said (or showed) they assumed, in one short line.",
		}),
	),
	confusedWithKey: Type.Optional(
		Type.String({
			description: "Misses only: the mastery key (`plan:<chatId>:<nodeId>`, `graph:<id>`, `topic:<id>`) of the idea the learner confused this one with.",
		}),
	),
});

export type CheckVerdictInput = Static<typeof checkVerdictInputSchema>;

export interface CheckVerdictToolContext {
	chatId: string;
	chatStore: Pick<ChatStore, "getChat">;
}

export const CHECK_VERDICT_DESCRIPTION =
	"Silently record your grading verdict for an answered free-response teach check (`explain` or `error_hunt`). " +
	"Shows nothing in the conversation. Call alongside your reply whenever you grade a learner's `explain` or `error_hunt` answer " +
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
				} else if (isTeachQuestionTool(block.name)) {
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

function findNewerUngradedExplain(
	messages: readonly import("../../core/native-messages.ts").LhMessage[],
	targetCallId: string,
): { targetAlreadyGraded: boolean; newerPendingId: string | null } {
	const gradedIds = new Set<string>();
	const explainOrder: string[] = [];
	const answeredExplains = new Set<string>();
	for (const message of messages) {
		if (message.role === "assistant" && Array.isArray(message.content)) {
			for (const block of message.content) {
				if (block.type !== "toolCall" || !isVerdictGradedTool(block.name)) continue;
				const args = block.arguments as { type?: unknown; nodeId?: unknown } | undefined;
				if (normalizeQuizType(args?.type) === "predict") continue;
				if (typeof args?.nodeId !== "string" || !args.nodeId.trim()) continue;
				explainOrder.push(block.id);
			}
		} else if (message.role === "toolResult" && !message.isError) {
			if (message.toolName === CHECK_VERDICT_TOOL) {
				const parsed = parseCheckVerdictDetails(message.details);
				if (parsed) gradedIds.add(parsed.toolCallId);
			} else if (isVerdictGradedTool(message.toolName)) {
				const details = message.details as { dismissed?: unknown; dontKnow?: unknown } | null;
				if (details?.dismissed !== true && details?.dontKnow !== true) {
					answeredExplains.add(message.toolCallId);
				}
			}
		}
	}
	const targetAlreadyGraded = gradedIds.has(targetCallId);
	if (!targetAlreadyGraded) return { targetAlreadyGraded: false, newerPendingId: null };
	const targetIdx = explainOrder.lastIndexOf(targetCallId);
	for (let i = explainOrder.length - 1; i > targetIdx; i--) {
		const id = explainOrder[i]!;
		if (answeredExplains.has(id) && !gradedIds.has(id)) {
			return { targetAlreadyGraded: true, newerPendingId: id };
		}
	}
	return { targetAlreadyGraded: true, newerPendingId: null };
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
			const stale = findNewerUngradedExplain(record.messages, toolCallId);
			if (stale.targetAlreadyGraded && stale.newerPendingId) {
				return {
					ok: false,
					error: `Teach check "${toolCallId}" already has a verdict, while the newer answered explain check "${stale.newerPendingId}" is still ungraded. Call record_check_verdict with toolCallId "${stale.newerPendingId}" instead.`,
				};
			}
			const verdict: CheckVerdict = input.verdict;
			const missClass: MissClass | undefined = verdict !== "correct" ? input.missClass : undefined;
			const note = typeof input.note === "string" && input.note.trim() ? input.note.trim().slice(0, 300) : undefined;
			const miss = verdict !== "correct";
			const bugSlug = miss ? normalizeBugSlug(input.bugSlug) : undefined;
			const assumedRule = miss && typeof input.assumedRule === "string" && input.assumedRule.trim() ? input.assumedRule.trim().slice(0, MASTERY_ASSUMED_RULE_MAX) : undefined;
			const confusedWithKey = miss && parseEntityKey(input.confusedWithKey) ? input.confusedWithKey!.trim() : undefined;
			return {
				text: `Recorded verdict "${verdict}" for check ${toolCallId}.`,
				details: {
					ok: true,
					toolCallId,
					verdict,
					...(missClass ? { missClass } : {}),
					...(note ? { note } : {}),
					...(bugSlug ? { bugSlug } : {}),
					...(assumedRule ? { assumedRule } : {}),
					...(confusedWithKey ? { confusedWithKey } : {}),
				},
			};
		}),
	};
}

export function checkVerdictTools(ctx: CheckVerdictToolContext): Record<string, AgentTool<any>> {
	return { [CHECK_VERDICT_TOOL]: checkVerdictTool(ctx) };
}
