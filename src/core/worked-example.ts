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

/** Tool-call ids of `worked_example` calls that failed server validation. */
export function failedWorkedExampleCallIds(messages: ReadonlyArray<unknown>): Set<string> {
	const failed = new Set<string>();
	for (const message of messages) {
		if (!isObject(message) || message.role !== "toolResult") continue;
		if (message.toolName === WORKED_EXAMPLE_TOOL && message.isError === true && typeof message.toolCallId === "string") {
			failed.add(message.toolCallId);
		}
	}
	return failed;
}

/** Valid `worked_example` calls inside one assistant message, skipping any
 *  whose call id appears in `failed`. */
export function workedExamplesOfMessage(
	message: unknown,
	failed?: ReadonlySet<string>,
): WorkedExampleData[] {
	if (!isObject(message) || message.role !== "assistant" || !Array.isArray(message.content)) return [];
	const out: WorkedExampleData[] = [];
	for (const block of message.content) {
		if (!isObject(block) || block.type !== "toolCall" || block.name !== WORKED_EXAMPLE_TOOL) continue;
		if (typeof block.id === "string" && failed?.has(block.id)) continue;
		const parsed = parseWorkedExample(block.arguments);
		if (parsed) out.push(parsed);
	}
	return out;
}

const oneLine = (value: string): string => value.replace(/\s+/g, " ").trim();

/** Compact, deterministic plain-text rendering of a worked example for graph
 *  extraction and Anki card writing. */
export function formatWorkedExampleText(example: WorkedExampleData): string {
	const head = [
		example.title ? oneLine(example.title) : "",
		example.source ? `(${oneLine(example.source)})` : "",
	].filter(Boolean).join(" ");
	const parts: string[] = [
		head ? `[Worked example: ${head}]` : "[Worked example]",
		`Problem: ${example.problem.trim()}`,
		"Steps:\n" + example.steps.map((step, i) => `${i + 1}. ${oneLine(step.label)}: ${step.detail.trim()}`).join("\n"),
	];
	if (example.takeaway) parts.push(`Takeaway: ${example.takeaway.trim()}`);
	return parts.join("\n");
}
