/**
 * glossary_term: the tutor adds a term to the session's living glossary
 * (fork feature, docs/glossary.md).
 *
 * The teacher and the practice agent carry it while the feature is on (the
 * chat handler passes it through AgentBuildOptions.extraTools); never the
 * prober. SERVER-SIDE and instant: the execute hands the entry to an
 * injected closure (the chat handler binds src/server/glossary/tutor.ts to
 * the chat), so this layer never imports the server. Nothing shows in the
 * conversation: the term appears marked in the tutor's text and in the
 * session's Glossary tab.
 *
 * The description is static, so the prompt cache holds across turns.
 */
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { GLOSSARY_TOOL, type GlossaryToolInput, type GlossaryToolResult } from "../../core/glossary/contract.ts";
import { glossaryToolInputSchema } from "../../core/glossary/tool.ts";
import { GLOSSARY_ENTRY_RULES } from "../subagents/glossary-writer.ts";
import { serverExecute } from "../tool-execute.ts";

export interface GlossaryTermToolContext {
	/** Save the entry (the chat handler binds the server's saveTutorTerm). */
	save(input: GlossaryToolInput, toolCallId: string): Promise<{ text: string; details: GlossaryToolResult }> | { text: string; details: GlossaryToolResult };
}

export const GLOSSARY_TERM_DESCRIPTION = [
	"Add a term to the learner's glossary for this session. Every occurrence of the term (and its aliases) in your text is then marked, and the learner hovers it to recall what it means, without interrupting the lesson.",
	"",
	"WHEN: right when you introduce or formalize a key term of the subject that the learner will need again (a named concept, property, theorem, operation or notation), once per term. Not for everyday words or terms the lesson only mentions in passing. Calling it again for the same term updates this session's entry (for example when you make the definition more precise).",
	"Do not announce it or talk about the glossary: the marks speak for themselves. Keep teaching in the same reply.",
	"",
	"HOW:",
	GLOSSARY_ENTRY_RULES,
].join("\n");

export function glossaryTermTools(ctx: GlossaryTermToolContext): Record<string, AgentTool<any>> {
	return {
		[GLOSSARY_TOOL]: {
			name: GLOSSARY_TOOL,
			label: GLOSSARY_TOOL,
			description: GLOSSARY_TERM_DESCRIPTION,
			parameters: glossaryToolInputSchema,
			execute: serverExecute(GLOSSARY_TOOL, glossaryToolInputSchema, async (input, { toolCallId }) => {
				try {
					return await ctx.save(input as GlossaryToolInput, toolCallId);
				} catch (err) {
					const error = `The term could not be saved: ${err instanceof Error ? err.message : String(err)}`;
					console.error(`[glossary] ${GLOSSARY_TOOL} failed:`, err);
					const details: GlossaryToolResult = { ok: false, error };
					return { text: error, details };
				}
			}),
		},
	};
}
