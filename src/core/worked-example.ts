/**
 * Worked examples (fork feature, docs/worked-examples.md): the shape the
 * teacher's `worked_example` tool, the session's card, the side panel and
 * the study sheets share.
 *
 * A worked example is a problem solved step by step. Each step has a short
 * label (what is done, which works as the step's hint) and a detail (the
 * work and why). In a session the steps start hidden and the learner
 * reveals them; in a study sheet they all show at first.
 *
 * Pure types and parsers: no Node imports, safe in the browser. The tool's
 * schema and its refusals live with the tool (src/agent/tools/worked-example.ts).
 */

/** The teacher's tool name. */
export const WORKED_EXAMPLE_TOOL = "worked_example";

/** One step: what is done, then the work and why. */
export interface WorkedExampleStep {
	label: string;
	detail: string;
}

export interface WorkedExampleData {
	title?: string;
	/** Where it comes from in the learner's material ("Stewart 2.1, Example 1, p. 113"). */
	source?: string;
	problem: string;
	steps: WorkedExampleStep[];
	/** The one thing to remember; shown after the last step. */
	takeaway?: string;
}

function isObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value : undefined;
}

/** The steps, defensively: a step needs a label; its detail may be empty. */
export function parseWorkedExampleSteps(raw: unknown): WorkedExampleStep[] {
	if (!Array.isArray(raw)) return [];
	return raw.flatMap((step) => isObject(step) && text(step.label) !== undefined && typeof step.detail === "string"
		? [{ label: String(step.label), detail: String(step.detail) }]
		: []);
}

/** A worked example, defensively (a tool result's details, a call's
 *  arguments or a stored sheet). Null without a problem or a step. */
export function parseWorkedExample(raw: unknown): WorkedExampleData | null {
	if (!isObject(raw) || text(raw.problem) === undefined) return null;
	const steps = parseWorkedExampleSteps(raw.steps);
	if (steps.length === 0) return null;
	return {
		...(text(raw.title) ? { title: String(raw.title) } : {}),
		...(text(raw.source) ? { source: String(raw.source) } : {}),
		problem: String(raw.problem),
		steps,
		...(text(raw.takeaway) ? { takeaway: String(raw.takeaway) } : {}),
	};
}
