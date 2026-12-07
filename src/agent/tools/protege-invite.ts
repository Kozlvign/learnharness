/**
 * protege_invite: lightweight server-side Teacher tool inviting the learner to
 * launch the Protégé ("Skeptical Learner") or 3-minute Viva Voce Oral Defense
 * Studio on the active plan or a central node (fork, Wave 2 — Pillar 2.2, VV1).
 *
 * Non-blocking: renders a clickable card in the chat (`ProtegeInviteCard`) that
 * opens `<ProtegeStudioDialog />` pre-configured for the target concept/plan.
 */
import { Type, type Static } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { activeAtlasPlan } from "../../core/atlas.ts";
import type { ChatStore } from "../../core/ports.ts";
import { PROTEGE_INVITE_TOOL, PROTEGE_MODES } from "../../core/protege/contract.ts";
import { serverExecute } from "../tool-execute.ts";

export const protegeInviteInputSchema = Type.Object({
	mode: Type.Union(PROTEGE_MODES.map((m) => Type.Literal(m)), {
		description: "skeptical-learner = teach a sharp skeptical student who tests your rule literally on concrete edge cases; viva-voce = timed 3-minute oral defense (1 min free explanation + 2–3 cross-exam rounds) for closing a central node or plan.",
	}),
	title: Type.String({ minLength: 2, maxLength: 200, description: "Short concept or plan title to defend." }),
	nodeId: Type.Optional(Type.String({ description: "Optional plan node id this defense covers." })),
	planId: Type.Optional(Type.String({ description: "Optional Atlas plan id when closing a plan." })),
	reason: Type.String({ minLength: 4, maxLength: 400, description: "One crisp sentence explaining what this defense will test." }),
	suggestedTaboo: Type.Optional(Type.Array(Type.String(), { maxItems: 5, description: "Optional 3–5 jargon terms to block (merged with Living Glossary terms)." })),
});

export type ProtegeInviteToolInput = Static<typeof protegeInviteInputSchema>;

export interface ProtegeInviteToolContext {
	chatId: string;
	chatStore: Pick<ChatStore, "getChat">;
}

export function protegeInviteTool(ctx: ProtegeInviteToolContext): Record<string, AgentTool<any>> {
	return {
		[PROTEGE_INVITE_TOOL]: {
			name: PROTEGE_INVITE_TOOL,
			label: PROTEGE_INVITE_TOOL,
			description:
				"Show a non-blocking invitation card for the learner to launch the Protégé ('Skeptical Learner') or 3-minute Oral Defense (Viva Voce) Studio with automatic Living Glossary Taboo Mode and local voice. Use at the close of a central node or a standard/rigorous Atlas plan (VV1). Never blocks the conversation.",
			parameters: protegeInviteInputSchema,
			executionMode: "sequential",
			execute: serverExecute(PROTEGE_INVITE_TOOL, protegeInviteInputSchema, (input) => {
				const record = ctx.chatStore.getChat(ctx.chatId);
				const atlas = record?.atlas;
				const activePlan = atlas ? activeAtlasPlan(atlas) : undefined;
				const planId = input.planId?.trim() || activePlan?.id;
				const suggestedTaboo = Array.isArray(input.suggestedTaboo)
					? input.suggestedTaboo.map((s) => s.trim()).filter(Boolean).slice(0, 5)
					: undefined;
				return {
					text: `Shown ${input.mode === "viva-voce" ? "3-minute Oral Defense (Viva Voce)" : "Protégé (Skeptical Learner)"} invitation for "${input.title}".`,
					details: {
						ok: true,
						chatId: ctx.chatId,
						mode: input.mode,
						title: input.title.trim(),
						...(input.nodeId?.trim() ? { nodeId: input.nodeId.trim() } : {}),
						...(planId ? { planId } : {}),
						reason: input.reason.trim(),
						...(suggestedTaboo && suggestedTaboo.length > 0 ? { suggestedTaboo } : {}),
					},
				};
			}),
		},
	};
}
