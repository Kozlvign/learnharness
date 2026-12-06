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
 *
 * Fading (docs/worked-examples.md, "Fading and subgoals"): steps may carry
 * a `subgoal`, `faded` steps a `prompt` and 2–3 `choices`; the example a
 * `fadingMode`, `fadedCount` and plan `nodeId`. With a scaffold reader
 * (createWorkedExampleTool), the record also keeps the scaffold the
 * learner's mastery prescribed for the node (`prescribed`), for the audit.
 */
import { Type, type Static } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { invalidInputResult, serverExecute } from "../tool-execute.ts";
import {
	WORKED_EXAMPLE_CHOICES_MAX,
	WORKED_EXAMPLE_CHOICES_MIN,
	WORKED_EXAMPLE_TOOL,
	type WorkedExampleData,
	type WorkedExampleStep,
} from "../../core/worked-example.ts";
import { fadedStepIndexes, type WorkedExamplePrescription } from "../../core/worked-example-fading.ts";

const stepSchema = Type.Object({
	label: Type.String({ description: "What this step does, in a few words, without its result. The learner can open it alone, as a hint, before the work." }),
	detail: Type.String({ description: "The work of this step and why it is done (Markdown, math in $…$)." }),
	subgoal: Type.Optional(Type.String({
		description: "The transferable subgoal this step serves (e.g. \"Isolate the variable\"), the same for consecutive steps of one subgoal. Use subgoals from three steps on.",
	})),
	faded: Type.Optional(Type.Boolean({ description: "The learner completes this step before its detail shows (fading)." })),
	prompt: Type.Optional(Type.String({ description: "On a faded step: what to complete, as a short question or a blank." })),
	choices: Type.Optional(Type.Array(Type.String(), {
		minItems: WORKED_EXAMPLE_CHOICES_MIN,
		maxItems: WORKED_EXAMPLE_CHOICES_MAX,
		description: "On a faded step: 2–3 quick options instead of a short written answer.",
	})),
	correctChoiceIndex: Type.Optional(Type.Integer({ minimum: 0, description: "The right option in choices (0-based)." })),
});

export const workedExampleInputSchema = Type.Object({
	title: Type.Optional(Type.String({ description: "A short title for the example." })),
	source: Type.Optional(Type.String({
		description: "Where the example comes from in the learner's material: book, section, example number and page, e.g. \"Stewart 2.1, Example 1, p. 113\". Omit for an example of your own.",
	})),
	problem: Type.String({ description: "The problem, stated in full (Markdown, math in $…$)." }),
	steps: Type.Array(stepSchema, { minItems: 1, description: "The solution, one step per entry, in order." }),
	takeaway: Type.Optional(Type.String({ description: "The one thing to remember from this example. Shown after the last step." })),
	fadingMode: Type.Optional(Type.Union([Type.Literal("full"), Type.Literal("backward"), Type.Literal("targeted")], {
		description:
			"How much the learner completes, following the active node's scaffolding line in <learner_mastery>: " +
			"full (nothing; the default), backward (the last steps; mark them faded or set fadedCount), targeted (only the step marked faded, the bottleneck).",
	})),
	fadedCount: Type.Optional(Type.Integer({ minimum: 1, description: "With backward and no step marked faded: how many final steps fade (default 1, or 2 from four steps on)." })),
	nodeId: Type.Optional(Type.String({ description: "The plan node this example teaches." })),
});

export type WorkedExampleInput = Static<typeof workedExampleInputSchema>;

export const WORKED_EXAMPLE_DESCRIPTION =
	"Show the learner a worked example: a problem solved step by step, as a card in the lesson. " +
	"Its steps start hidden. The learner reveals them one at a time (a step's label alone first, as a hint, then its detail) " +
	"or all at once, and the takeaway shows after the last step. The learner can also open the card in the side panel. " +
	"Steps may be grouped under subgoals, and faded steps are completed by the learner (a short answer they compare, or 2–3 choices) before their detail shows. " +
	"Markdown with math in $…$ in every field. Instant; the result only confirms what was shown.";

/** What the schema cannot say: no blank problem, label or detail; sound
 *  choices; a fading that leaves a worked step and fades something. */
export function workedExampleProblems(input: WorkedExampleInput): string[] {
	const problems: string[] = [];
	if (!input.problem?.trim()) problems.push("problem is empty: state the problem in full.");
	const steps = Array.isArray(input.steps) ? input.steps : [];
	if (steps.length === 0) problems.push("steps is empty: solve the problem in at least one step.");
	steps.forEach((step, index) => {
		if (!step?.label?.trim() || !step?.detail?.trim()) problems.push(`steps[${index}] needs both a label and a detail.`);
		if (step?.choices !== undefined) {
			if (step.choices.some((choice) => !choice?.trim())) problems.push(`steps[${index}].choices has an empty option.`);
			if (typeof step.correctChoiceIndex !== "number" || step.correctChoiceIndex >= step.choices.length) {
				problems.push(`steps[${index}].correctChoiceIndex must point at one of its ${step.choices.length} choices.`);
			}
			if (step.faded !== true && input.fadingMode !== "backward") problems.push(`steps[${index}] has choices but is not faded: mark it faded, or drop the choices.`);
		} else if (step?.correctChoiceIndex !== undefined) {
			problems.push(`steps[${index}].correctChoiceIndex needs choices.`);
		}
	});
	const marked = steps.filter((step) => step?.faded === true).length;
	if (input.fadingMode === "full" && marked > 0) problems.push("fadingMode is full but steps are marked faded: use backward or targeted, or unmark them.");
	if (input.fadingMode === "targeted" && marked === 0) problems.push("fadingMode is targeted: mark the bottleneck step faded.");
	if (steps.length > 0 && marked >= steps.length) problems.push("every step is faded: keep at least one step worked, or pose a problem instead.");
	if (input.fadingMode === "backward" && marked === 0) {
		if (steps.length < 2) problems.push("fadingMode backward needs at least two steps (one worked, one faded).");
		else if (input.fadedCount !== undefined && input.fadedCount >= steps.length) problems.push(`fadedCount must leave a worked step: at most ${steps.length - 1}.`);
	}
	return problems;
}

function stepData(step: WorkedExampleInput["steps"][number]): WorkedExampleStep {
	const subgoal = step.subgoal?.trim();
	const prompt = step.prompt?.trim();
	const choices = step.choices?.map((choice) => choice.trim());
	return {
		label: step.label.trim(),
		detail: step.detail.trim(),
		...(subgoal ? { subgoal } : {}),
		...(step.faded === true ? { faded: true } : {}),
		...(prompt ? { prompt } : {}),
		...(choices && typeof step.correctChoiceIndex === "number" ? { choices, correctChoiceIndex: step.correctChoiceIndex } : {}),
	};
}

/** The checked input as the record keeps it: trimmed, empty options left out. */
export function workedExampleData(input: WorkedExampleInput): WorkedExampleData {
	const title = input.title?.trim();
	const source = input.source?.trim();
	const takeaway = input.takeaway?.trim();
	const nodeId = input.nodeId?.trim();
	return {
		...(title ? { title } : {}),
		...(source ? { source } : {}),
		problem: input.problem.trim(),
		steps: input.steps.map(stepData),
		...(takeaway ? { takeaway } : {}),
		...(input.fadingMode ? { fadingMode: input.fadingMode } : {}),
		...(input.fadedCount !== undefined && input.fadingMode === "backward" ? { fadedCount: input.fadedCount } : {}),
		...(nodeId ? { nodeId } : {}),
	};
}

/** Reads the scaffold the learner's mastery prescribes for a node (the
 *  call's `nodeId`, else the session's current node); null without one. */
export type WorkedExampleScaffoldReader = (nodeId: string | undefined) => WorkedExamplePrescription | null;

function confirmation(example: WorkedExampleData): string {
	const count = example.steps.length;
	const name = example.title ? ` "${example.title}"` : "";
	const faded = fadedStepIndexes(example).length;
	const fading = faded > 0 ? ` ${faded} faded step${faded === 1 ? "" : "s"} for the learner to complete first.` : "";
	return `Shown to the learner: worked example${name}, ${count} step${count === 1 ? "" : "s"}. Its steps start hidden; the learner reveals them at their own pace.${fading}`;
}

/** The tool; with a scaffold reader, the record keeps the prescription. */
export function createWorkedExampleTool(options: { scaffoldOf?: WorkedExampleScaffoldReader } = {}): AgentTool<typeof workedExampleInputSchema> {
	const show = serverExecute(WORKED_EXAMPLE_TOOL, workedExampleInputSchema, (input) => {
		const example = workedExampleData(input);
		let prescribed: WorkedExamplePrescription | null = null;
		try {
			prescribed = options.scaffoldOf?.(example.nodeId) ?? null;
		} catch {
			prescribed = null;
		}
		return { text: confirmation(example), details: prescribed ? { ...example, prescribed } : example };
	});
	return {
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
}

export const workedExampleTool: AgentTool<typeof workedExampleInputSchema> = createWorkedExampleTool();
