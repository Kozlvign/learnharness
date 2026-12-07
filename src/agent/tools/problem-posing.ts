/**
 * problem_posing_challenge (fork, Wave 3 — Pillar 3.3, PP1,
 * docs/wave3-synthesis-and-transfer.md): the tutor (Teaching at Rung 6,
 * Practice on proficient material) asks the learner to AUTHOR — a
 * counterexample, a distractor, or the case that breaks a claim.
 *
 * Server-side and instant, non-blocking: the challenge the tutor writes in
 * the call is saved (no extra model call) and a card shows it in the chat.
 * The learner writes the creation in the card; the refuter (a separate,
 * on-demand worker with a token preflight) tries to break it there, and
 * what survives can be saved to /questions in one click.
 */
import { Type, type Static } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import {
	POSING_CONSTRAINT_MAX,
	POSING_CONSTRAINT_ROLES,
	POSING_CONSTRAINTS_MAX,
	POSING_CONTEXT_MAX,
	POSING_KINDS,
	POSING_TASK_MAX,
	POSING_TITLE_MAX,
	PROBLEM_POSING_TOOL,
	type PosingToolDetails,
} from "../../core/problem-posing/contract.ts";
import { serverExecute } from "../tool-execute.ts";

export const problemPosingInputSchema = Type.Object({
	kind: Type.Union(
		POSING_KINDS.map((kind) => Type.Literal(kind)),
		{
			description:
				"counterexample = the learner builds an object that keeps some conditions and breaks a conclusion; distractor = the learner crafts a plausible wrong answer that catches whoever forgets a hypothesis; break_system = the learner finds the input, case or step that brings down a conjecture, a proof sketch or a design.",
		},
	),
	title: Type.String({ minLength: 2, maxLength: POSING_TITLE_MAX, description: "A short title for the challenge." }),
	context: Type.String({
		maxLength: POSING_CONTEXT_MAX,
		description: "The setting, self-contained: the statement, the question, the conjecture, the proof sketch or the design the learner works from.",
	}),
	task: Type.Optional(Type.String({ maxLength: POSING_TASK_MAX, description: "What to create, in one or two sentences (a default per format otherwise)." })),
	constraints: Type.Array(
		Type.Object({
			text: Type.String({ minLength: 2, maxLength: POSING_CONSTRAINT_MAX, description: "One precise, checkable condition." }),
			role: Type.Union(POSING_CONSTRAINT_ROLES.map((role) => Type.Literal(role)), {
				description: "satisfy = the creation must meet it; violate = the creation must break it (a counterexample's conclusion); target = the hypothesis a distractor preys on, or the claim a breaking case brings down.",
			}),
		}),
		{
			minItems: 1,
			maxItems: POSING_CONSTRAINTS_MAX,
			description: "The checklist the refuter tests. counterexample: at least one satisfy and one violate; distractor and break_system: at least one target.",
		},
	),
	nodeId: Type.Optional(Type.String({ description: "Teaching: the plan node this challenge is about (its mastery records the outcome)." })),
	propositionIds: Type.Optional(Type.Array(Type.String(), { maxItems: 6, description: "Proposition ids from the session context this challenge is about." })),
});

export type ProblemPosingToolInput = Static<typeof problemPosingInputSchema>;

export interface ProblemPosingToolContext {
	/** Save the challenge (the chat handler binds the server's store). */
	create(input: ProblemPosingToolInput, toolCallId: string): { challengeId: string };
}

export const PROBLEM_POSING_DESCRIPTION = [
	"Show a problem-posing card: the learner AUTHORS instead of answering (Rung 6). Use it occasionally, at Rung 6 or when closing a unit of a rigorous, applied or synthesis plan, on material the learner already handles (proficient or better).",
	"",
	"The card shows your challenge; the learner writes the creation there, and a separate refuter tries to break it and checks each constraint. What survives can be saved to the learner's question bank. The call never blocks: keep the turn short, say what the challenge asks in one sentence, and stop.",
	"",
	"Write constraints that are precise and checkable, and never hint at a valid creation. If the learner brings the creation into the chat, try honestly to refute it (check every constraint, look for the breaking case) before any praise.",
].join("\n");

export function problemPosingTools(ctx: ProblemPosingToolContext): Record<string, AgentTool<any>> {
	return {
		[PROBLEM_POSING_TOOL]: {
			name: PROBLEM_POSING_TOOL,
			label: PROBLEM_POSING_TOOL,
			description: PROBLEM_POSING_DESCRIPTION,
			parameters: problemPosingInputSchema,
			executionMode: "sequential",
			execute: serverExecute(PROBLEM_POSING_TOOL, problemPosingInputSchema, (input, { toolCallId }) => {
				try {
					const { challengeId } = ctx.create(input as ProblemPosingToolInput, toolCallId);
					const details: PosingToolDetails = { ok: true, challengeId, kind: input.kind, title: input.title.trim() };
					return { text: `Shown the ${input.kind} challenge "${input.title.trim()}" as a card. The learner answers there; the refuter checks it.`, details };
				} catch (err) {
					const error = `The challenge could not be shown: ${err instanceof Error ? err.message : String(err)}`;
					console.error(`[problem-posing] ${PROBLEM_POSING_TOOL} failed:`, err);
					const details: PosingToolDetails = { ok: false, error };
					return { text: error, details };
				}
			}),
		},
	};
}
