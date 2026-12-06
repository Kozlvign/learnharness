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
 * Optional, for fading (docs/worked-examples.md, "Fading and subgoals";
 * worked-example-fading.ts): a step's `subgoal` (consecutive steps sharing
 * one are grouped under it), `faded` steps the learner completes before
 * seeing (a `prompt`, and 2–3 `choices` with the right one's index), and
 * the example's `fadingMode`, `fadedCount` and plan `nodeId`. An example
 * without them is the plain one.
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
	/** The transferable subgoal it serves; consecutive steps sharing one are
	 *  grouped under it. */
	subgoal?: string;
	/** The learner completes this step before its detail shows. */
	faded?: boolean;
	/** What to complete on a faded step (a short question or a blank). */
	prompt?: string;
	/** 2–3 quick options for a faded step… */
	choices?: string[];
	/** …and the right one (0-based). */
	correctChoiceIndex?: number;
}

/** How much of the solution the learner completes: none (`full`), the last
 *  steps (`backward`), or only the marked bottleneck step (`targeted`). */
export const WORKED_EXAMPLE_FADING_MODES = ["full", "backward", "targeted"] as const;
export type WorkedExampleFadingMode = (typeof WORKED_EXAMPLE_FADING_MODES)[number];

/** Choices a faded step may carry. */
export const WORKED_EXAMPLE_CHOICES_MIN = 2;
export const WORKED_EXAMPLE_CHOICES_MAX = 3;

export interface WorkedExampleData {
	title?: string;
	/** Where it comes from in the learner's material ("Stewart 2.1, Example 1, p. 113"). */
	source?: string;
	problem: string;
	steps: WorkedExampleStep[];
	/** The one thing to remember; shown after the last step. */
	takeaway?: string;
	fadingMode?: WorkedExampleFadingMode;
	/** With `backward` and no step marked `faded`: how many final steps fade. */
	fadedCount?: number;
	/** The plan node it teaches. */
	nodeId?: string;
}

export function isWorkedExampleFadingMode(value: unknown): value is WorkedExampleFadingMode {
	return typeof value === "string" && (WORKED_EXAMPLE_FADING_MODES as readonly string[]).includes(value);
}

function isObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value : undefined;
}

/** A faded step's choices and the right one's index, when both are sound. */
function choicesOf(step: Record<string, unknown>): Pick<WorkedExampleStep, "choices" | "correctChoiceIndex"> {
	if (!Array.isArray(step.choices)) return {};
	const choices = step.choices.filter((choice): choice is string => typeof choice === "string" && choice.trim() !== "");
	const index = step.correctChoiceIndex;
	if (choices.length !== step.choices.length || choices.length < WORKED_EXAMPLE_CHOICES_MIN || choices.length > WORKED_EXAMPLE_CHOICES_MAX) return {};
	if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= choices.length) return {};
	return { choices, correctChoiceIndex: index };
}

/** The steps, defensively: a step needs a label; its detail may be empty.
 *  The fading fields are kept only when well formed. */
export function parseWorkedExampleSteps(raw: unknown): WorkedExampleStep[] {
	if (!Array.isArray(raw)) return [];
	return raw.flatMap((step) => isObject(step) && text(step.label) !== undefined && typeof step.detail === "string"
		? [{
				label: String(step.label),
				detail: String(step.detail),
				...(text(step.subgoal) ? { subgoal: String(step.subgoal) } : {}),
				...(step.faded === true ? { faded: true } : {}),
				...(text(step.prompt) ? { prompt: String(step.prompt) } : {}),
				...choicesOf(step),
			}]
		: []);
}

/** A worked example, defensively (a tool result's details, a call's
 *  arguments or a stored sheet). Null without a problem or a step. */
export function parseWorkedExample(raw: unknown): WorkedExampleData | null {
	if (!isObject(raw) || text(raw.problem) === undefined) return null;
	const steps = parseWorkedExampleSteps(raw.steps);
	if (steps.length === 0) return null;
	const fadedCount = raw.fadedCount;
	return {
		...(text(raw.title) ? { title: String(raw.title) } : {}),
		...(text(raw.source) ? { source: String(raw.source) } : {}),
		problem: String(raw.problem),
		steps,
		...(text(raw.takeaway) ? { takeaway: String(raw.takeaway) } : {}),
		...(isWorkedExampleFadingMode(raw.fadingMode) ? { fadingMode: raw.fadingMode } : {}),
		...(typeof fadedCount === "number" && Number.isInteger(fadedCount) && fadedCount >= 1 ? { fadedCount } : {}),
		...(text(raw.nodeId) ? { nodeId: String(raw.nodeId).trim() } : {}),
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
	const steps: string[] = [];
	example.steps.forEach((step, i) => {
		// A subgoal heads the first of its consecutive steps.
		if (step.subgoal && oneLine(step.subgoal) !== oneLine(example.steps[i - 1]?.subgoal ?? "")) steps.push(`Subgoal: ${oneLine(step.subgoal)}`);
		steps.push(`${i + 1}. ${oneLine(step.label)}: ${step.detail.trim()}`);
	});
	const parts: string[] = [
		head ? `[Worked example: ${head}]` : "[Worked example]",
		`Problem: ${example.problem.trim()}`,
		"Steps:\n" + steps.join("\n"),
	];
	if (example.takeaway) parts.push(`Takeaway: ${example.takeaway.trim()}`);
	return parts.join("\n");
}
