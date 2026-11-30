/**
 * worked_example: the teacher shows a problem solved step by step (fork
 * feature, docs/worked-examples.md). Teacher only, always on like
 * show_image. SERVER-SIDE and instant: the call's checked, trimmed content
 * lands in the record as `details`, which the session's card, the side
 * panel and the study sheets read (core/worked-example.ts). The teacher's
 * result is one confirmation line; the content is already in its own call.
 *
 * The card starts with the steps hidden, so nothing of the solution shows
 * before the learner asks for it, not even while the call streams.
 */
import { Type, type Static } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { invalidInputResult, serverExecute } from "../tool-execute.ts";
import { WORKED_EXAMPLE_TOOL, type WorkedExampleData } from "../../core/worked-example.ts";

const stepSchema = Type.Object({
	label: Type.String({ description: "What this step does, in a few words, without its result. The learner can open it alone, as a hint, before the work." }),
	detail: Type.String({ description: "The work of this step and why it is done (Markdown, math in $…$)." }),
});

export const workedExampleInputSchema = Type.Object({
	title: Type.Optional(Type.String({ description: "A short title for the example." })),
	source: Type.Optional(Type.String({
		description: "Where the example comes from in the learner's material: book, section, example number and page, e.g. \"Stewart 2.1, Example 1, p. 113\". Omit for an example of your own.",
	})),
	problem: Type.String({ description: "The problem, stated in full (Markdown, math in $…$)." }),
	steps: Type.Array(stepSchema, { minItems: 1, description: "The solution, one step per entry, in order." }),
	takeaway: Type.Optional(Type.String({ description: "The one thing to remember from this example. Shown after the last step." })),
});

export type WorkedExampleInput = Static<typeof workedExampleInputSchema>;

export const WORKED_EXAMPLE_DESCRIPTION =
	"Show the learner a worked example: a problem solved step by step, as a card in the lesson. " +
	"Its steps start hidden. The learner reveals them one at a time (a step's label alone first, as a hint, then its detail) " +
	"or all at once, and the takeaway shows after the last step. The learner can also open the card in the side panel. " +
	"Markdown with math in $…$ in every field. Instant; the result only confirms what was shown.";

/** What the schema cannot say: no blank problem, label or detail. */
export function workedExampleProblems(input: WorkedExampleInput): string[] {
	const problems: string[] = [];
	if (!input.problem?.trim()) problems.push("problem is empty: state the problem in full.");
	const steps = Array.isArray(input.steps) ? input.steps : [];
	if (steps.length === 0) problems.push("steps is empty: solve the problem in at least one step.");
	steps.forEach((step, index) => {
		if (!step?.label?.trim() || !step?.detail?.trim()) problems.push(`steps[${index}] needs both a label and a detail.`);
	});
	return problems;
}

/** The checked input as the record keeps it: trimmed, empty options left out. */
export function workedExampleData(input: WorkedExampleInput): WorkedExampleData {
	const title = input.title?.trim();
	const source = input.source?.trim();
	const takeaway = input.takeaway?.trim();
	return {
		...(title ? { title } : {}),
		...(source ? { source } : {}),
		problem: input.problem.trim(),
		steps: input.steps.map((step) => ({ label: step.label.trim(), detail: step.detail.trim() })),
		...(takeaway ? { takeaway } : {}),
	};
}

const show = serverExecute(WORKED_EXAMPLE_TOOL, workedExampleInputSchema, (input) => {
	const example = workedExampleData(input);
	const count = example.steps.length;
	const name = example.title ? ` "${example.title}"` : "";
	return {
		text: `Shown to the learner: worked example${name}, ${count} step${count === 1 ? "" : "s"}. Its steps start hidden; the learner reveals them at their own pace.`,
		details: example,
	};
});

export const workedExampleTool: AgentTool<typeof workedExampleInputSchema> = {
	name: WORKED_EXAMPLE_TOOL,
	label: WORKED_EXAMPLE_TOOL,
	description: WORKED_EXAMPLE_DESCRIPTION,
	parameters: workedExampleInputSchema,
	execute: async (toolCallId, input, signal) => {
		const problems = workedExampleProblems(input);
		if (problems.length > 0) return invalidInputResult(WORKED_EXAMPLE_TOOL, problems);
		return show(toolCallId, input, signal);
	},
};
