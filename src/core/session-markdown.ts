/**
 * Session → markdown — the ONE formatting engine (owner ruling 2026-09-27).
 *
 * Native messages in (LhMessage), readable markdown out: speaker
 * headers, check blocks and practice outcomes, with optional id anchors.
 * The export route opts into `learnerRecord` for recorded thinking,
 * selections, confidence, revealed answers and timestamps, without ids.
 * Export times use the server process's local time zone (the user's
 * machine in desktop mode), with an ISO numeric offset per instant.
 * The default rendering remains unchanged for model-facing callers (side-chat).
 *
 * Coverage fingerprints hash the separate coverage line format, not
 * this presentation. Failed tool calls and model reasoning never render;
 * custom markers stay invisible except recorded learner submissions
 * (plugin problems, and practice thinking in the learner record).
 */

import { citationsToReadableText } from "./citations.ts";
import type { LhMessage } from "./native-messages.ts";
import {
	failedOutputCallIds,
	PRACTICE_CONCLUDE_TOOL,
	PRACTICE_PROBLEM_TOOL,
	problemInputForConclude,
	SEND_TO_USER_TOOL,
	userFacingTextOf,
	pluginQuestionResultMatches,
} from "./native-messages.ts";
import { readPluginQuestionMessageAnnotation, readPluginQuestionAnswer, readPluginQuestionCancellation } from "./plugin-questions.ts";
import { readPluginProblemSnapshot, readPluginProblemSubmission, pluginProblemById } from "./plugin-problems.ts";
import { RENAME_SESSION_TOOL } from "./session-title.ts";
import { GLOSSARY_TOOL } from "./glossary/contract.ts";
// Fork: silent verdict tool (docs/questions-and-mastery.md — M5).
import { CHECK_VERDICT_TOOL } from "./mastery/contract.ts";
// Fork: worked examples (docs/worked-examples.md).
import { parseWorkedExample, WORKED_EXAMPLE_TOOL, type WorkedExampleData } from "./worked-example.ts";
import { groupWorkedExampleSubgoals, hasWorkedExampleSubgoals } from "./worked-example-fading.ts";
import type { ToolResultMessage } from "@earendil-works/pi-ai";
import type { QuestionAnswerData, QuestionKind } from "./question-core.ts";
import { answeredOptionLetters, answerForPresentation } from "./answer-presentation.ts";

/** The practice join context (owner-approved, 2026-10-06 export round):
 *  practice tool RESULTS are acks — the statement, outcome, and verdict
 *  all live in the assistant's call arguments, and the model solution
 *  commits at POSE time. The markdown blocks join them the same way the
 *  view seam folds cards (clean-only: a refused pose's result is errored
 *  and renders nothing before this join is ever reached). */
export interface MarkdownContext {
	messages: ReadonlyArray<LhMessage>;
	/** toolCallId → the call part's name + arguments. */
	calls: Map<string, { name: string; args: Record<string, unknown> | undefined }>;
	failedOutputCalls?: ReadonlySet<string>;
	/** Explicit export-only projection; omitted by model-facing callers. */
	learnerRecord?: boolean;
	/** The preceding matching call per result, never a later reuse of its id. */
	answeredInputs?: ReadonlyMap<ToolResultMessage, Record<string, unknown>>;
}

function markdownContext(messages: ReadonlyArray<LhMessage>, learnerRecord?: boolean): MarkdownContext {
	const calls: MarkdownContext["calls"] = new Map();
	const answeredInputs = learnerRecord ? new Map<ToolResultMessage, Record<string, unknown>>() : undefined;
	for (const message of messages) {
		if (answeredInputs && message.role === "toolResult" && !message.isError) {
			const call = calls.get(message.toolCallId);
			if (call?.name === message.toolName && call.args) answeredInputs.set(message, call.args);
		}
		if ((message as { role?: string }).role !== "assistant") continue;
		const content = (message as { content?: unknown }).content;
		if (!Array.isArray(content)) continue;
		for (const part of content) {
			const block = part as { type?: string; id?: string; name?: string; arguments?: unknown };
			if (block.type === "toolCall" && typeof block.id === "string") {
				calls.set(block.id, {
					name: typeof block.name === "string" ? block.name : "",
					args: (block.arguments ?? undefined) as Record<string, unknown> | undefined,
				});
			}
		}
	}
	return { messages, calls, failedOutputCalls: failedOutputCallIds(messages), learnerRecord, answeredInputs };
}

/** solvedWithHints → "Solved with hints" — the outcome enum reads as prose. */
function outcomeLabel(outcome: string): string {
	const spaced = outcome.replace(/([a-z])([A-Z])/g, (_, lo: string, hi: string) => `${lo} ${hi.toLowerCase()}`);
	return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** Fork (docs/worked-examples.md): a worked example as Markdown — the
 *  whole solution, whatever the learner had revealed. Continuation lines of
 *  a step are indented so multi-line work stays inside its list item. Steps
 *  under a subgoal follow it in their own list, numbered on. */
export function workedExampleMarkdown(example: WorkedExampleData): string {
	const blocks: string[] = [];
	if (example.title?.trim()) blocks.push(`**${example.title.trim()}**`);
	if (example.source?.trim()) blocks.push(`*Source: ${example.source.trim()}*`);
	blocks.push(`**Problem.** ${example.problem.trim()}`);
	const stepLine = (step: WorkedExampleData["steps"][number], index: number) => {
		const detail = step.detail.trim();
		return `${index + 1}. **${step.label.trim()}**${detail ? ` — ${detail.replace(/\r?\n/g, "\n    ")}` : ""}`;
	};
	if (hasWorkedExampleSubgoals(example)) {
		for (const group of groupWorkedExampleSubgoals(example.steps)) {
			if (group.subgoal) blocks.push(`*Subgoal: ${group.subgoal}*`);
			blocks.push(group.steps.map(({ step, index }) => stepLine(step, index)).join("\n"));
		}
	} else {
		blocks.push(example.steps.map(stepLine).join("\n"));
	}
	if (example.takeaway?.trim()) blocks.push(`**Takeaway.** ${example.takeaway.trim()}`);
	return blocks.join("\n\n");
}

type BodyLine = string | { quotedText: string };

/** Keep learner and reveal Markdown readable but contained: a heading or
 * unclosed fence in quoted text cannot become a transcript-level block.
 * Expand citations BEFORE quoting, since that expansion adds newlines. */
function quotedMarkdown(text: string): string {
	return citationsToReadableText(text).split(/\r\n?|\n/).map(line => `> ${line}`).join("\n");
}

function formattedTime(value: string | number | undefined): string {
	const date = new Date(value ?? NaN);
	if (!Number.isFinite(date.getTime())) return "time unavailable";
	const pad = (n: number) => String(n).padStart(2, "0");
	// Ask the zone for this instant, not for today's offset: a session can
	// cross a daylight-saving transition (even repeat a local clock hour).
	const offset = -date.getTimezoneOffset();
	const sign = offset < 0 ? "-" : "+";
	const absoluteOffset = Math.abs(offset);
	return `${String(date.getFullYear()).padStart(4, "0")}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${pad(Math.floor(absoluteOffset / 60))}:${pad(absoluteOffset % 60)}`;
}

/** Historical answers could contain strings instead of option records. */
type SavedAnswer = Partial<Omit<QuestionAnswerData, "answers">> & {
	answers?: Array<string | { label?: unknown; index?: unknown; value?: unknown } | null>;
};

function answerLabel(answer: NonNullable<SavedAnswer["answers"]>[number]): string {
	return typeof answer === "string" ? answer : typeof answer?.label === "string" ? answer.label : "";
}

function appendThinking(body: BodyLine[], answer: SavedAnswer | undefined, learnerRecord: boolean): void {
	if (learnerRecord) {
		if (typeof answer?.readingThinking === "string" && answer.readingThinking.trim()) {
			body.push("**Reading thinking:**", { quotedText: answer.readingThinking });
		}
		const thinking = answer?.thinking ?? answer?.note;
		if (typeof thinking === "string" && thinking.trim()) body.push("**Thinking:**", { quotedText: thinking });
	} else if (typeof answer?.note === "string" && answer.note) {
		body.push(`*(his thinking: ${answer.note})*`);
	}
}

function savedOptions(answer: SavedAnswer | undefined): NonNullable<QuestionAnswerData["options"]> {
	return Array.isArray(answer?.options) ? answer.options.filter(option => option && typeof option.index === "number" && typeof option.label === "string") : [];
}

/** The snapshot's indices and array order are DISPLAY order, not authored
 * positions. Let the answered-card projection interpret saved letters
 * and verify eligibility on older rows. Never reconstruct a shuffle or
 * print internal option values. Older string answers bind by label only
 * when it uniquely identifies an offered option; otherwise retain each
 * recorded choice separately as text. */
function optionBody(answer: SavedAnswer | undefined, kind: QuestionKind, input: unknown, projected?: Pick<QuestionAnswerData, "options" | "correctIndices">): BodyLine[] {
	const options = savedOptions(answer);
	const selected = new Set<number>();
	const unbound: string[] = [];
	for (const choice of Array.isArray(answer?.answers) ? answer.answers : []) {
		const label = answerLabel(choice);
		const index = typeof choice === "object" && choice !== null ? choice.index : undefined;
		const byIndex = options.find(option => option.index === index);
		if (byIndex) selected.add(byIndex.index);
		else if (label) {
			const matches = options.filter(option => option.label === label);
			if (matches.length === 1) selected.add(matches[0]!.index);
			else unbound.push(label);
		}
	}
	const body: BodyLine[] = [];
	const letters = answeredOptionLetters({ kind, options, optionOrder: answer?.optionOrder, dismissed: answer?.dismissed }, input);
	const correct = new Set(kind === "quiz" && !answer?.dismissed && Array.isArray(projected?.correctIndices) ? projected.correctIndices : []);
	if (options.length > 0) body.push("**Options:**", (projected?.options ?? options).map(option => {
		const letter = letters.get(option.index);
		const label = option.label.replace(/\r\n?|\n/g, "\n  ");
		return `- ${letter ? `${letter}. ` : ""}${selected.has(option.index) ? "*(chosen)* " : ""}${correct.has(option.index) ? "*(correct)* " : ""}${label}`;
	}).join("\n"));
	if (unbound.length > 0) body.push("**Chosen options (recorded text):**", ...unbound.map(quotedText => ({ quotedText })));
	return body;
}

/** Fork (docs/rigor.md): the progressive hints the learner opened before
 * answering. Never shown on a skipped question. */
function appendHintsRevealed(body: BodyLine[], answer: SavedAnswer | undefined): void {
	if (answer?.dismissed === true || typeof answer?.hintsRevealed !== "number" || answer.hintsRevealed <= 0) return;
	body.push(`**Hints revealed:** ${answer.hintsRevealed}${typeof answer.hintsTotal === "number" ? `/${answer.hintsTotal}` : ""}`);
}

/** Fork: each quiz option's own explanation (the answered card's Why list),
 * from the projection: recovered from the call, else the saved snapshot's.
 * Lettered like the Options list; unlettered options repeat their label.
 * Continuation lines are indented so headings, fences and citations stay
 * inside their list item. */
function optionExplanationsBody(answer: SavedAnswer | undefined, input: unknown, projected: Pick<QuestionAnswerData, "options"> | undefined): BodyLine[] {
	const withWhy = (projected?.options ?? []).filter(option => typeof option.explanation === "string" && option.explanation.trim());
	if (answer?.dismissed === true || withWhy.length === 0) return [];
	const letters = answeredOptionLetters({ kind: "quiz", options: savedOptions(answer), optionOrder: answer?.optionOrder, dismissed: answer?.dismissed }, input);
	const indent = (text: string) => text.replace(/\r\n?|\n/g, "\n  ");
	return ["**Option explanations:**", withWhy.map(option => {
		const letter = letters.get(option.index);
		const name = letter ? `${letter} — ${indent(option.label)}` : indent(option.label);
		return `- **${name}:** ${indent(citationsToReadableText(option.explanation!.trim()))}`;
	}).join("\n")];
}

/** One tool result's learner-visible outcome, rendered as body lines. */
function toolResultBody(result: ToolResultMessage, ctx?: MarkdownContext): { heading: string; body: BodyLine[] } {
	const learnerRecord = ctx?.learnerRecord === true;
	const pluginAnswer = readPluginQuestionAnswer(result.details);
	const cancellation = readPluginQuestionCancellation(result.details);
	if (pluginAnswer || cancellation) {
		const bound = ctx?.messages.some(message => message.role === "assistant" && Array.isArray(message.content) && message.content.some((block, contentIndex) => {
			if (block.type !== "toolCall") return false;
			const annotation = readPluginQuestionMessageAnnotation(message, contentIndex);
			return annotation.status !== "absent" && pluginQuestionResultMatches(result as LhMessage, { messageId: message.id, contentIndex, toolCallId: block.id, toolName: block.name }, annotation);
		}));
		if (!bound) return { heading: "Question", body: ["Question unavailable"] };
		if (cancellation) return { heading: "Question", body: ["The question was cancelled without a learner answer."] };
		const body: BodyLine[] = [];
		const answer = typeof pluginAnswer!.answer === "string" ? pluginAnswer!.answer : JSON.stringify(pluginAnswer!.answer);
		for (const [label, text] of [["Answer", answer], ["Thinking", pluginAnswer!.thinking], ["Reading thinking", pluginAnswer!.readingThinking]] as const) {
			if (text !== undefined) {
				if (learnerRecord) body.push(`**${label}:**`, { quotedText: text });
				else body.push(`**${label}:** ${text}`);
			}
		}
		return { heading: "Learner answer", body };
	}
	const out = result.details as SavedAnswer | undefined;

	if (
		result.toolName === "quiz" ||
		result.toolName === "probe" ||
		result.toolName === "explain" ||
		result.toolName === "recall"
	) {
		const heading =
			result.toolName === "quiz"
				? "Quiz"
				: result.toolName === "probe"
					? "Probe"
					: result.toolName === "recall"
						? "Recall"
						: "Recall check"; // explain — the teach free-recall name
		const isChoice = result.toolName === "quiz" || result.toolName === "probe";
		const input = ctx?.answeredInputs?.get(result);
		const kind = isChoice ? "quiz" : "explain";
		// The answered card's projection may recover the public Why/reference
		// answer, question and old display labels from the preceding call. Never derive
		// a key from that call or reveal a skipped/unanswered question.
		const hasAnswer = out && typeof out.questionText === "string" && (Array.isArray(out.answers) || typeof out.correct === "boolean"
			|| out.dontKnow === true || typeof out.text === "string" || typeof out.explanation === "string" || typeof out.committed === "string");
		const presented = learnerRecord && hasAnswer && !out.dismissed && (out.kind === undefined || out.kind === kind)
			? answerForPresentation({ ...out, kind, options: savedOptions(out) }, input) : undefined;
		const question = presented?.questionText ?? out?.questionText;
		const body: BodyLine[] = [`**Q:** ${typeof question === "string" && question ? question : "(no question text)"}`];
		if (learnerRecord && isChoice) body.push(...optionBody(out, "quiz", input, presented));
		if (out?.dismissed === true) body.push("The learner skipped this check.");
		else if (out?.dontKnow === true) body.push("The learner did not know.");
		else if (out?.correct === true) body.push("The learner answered correctly.");
		else if (out?.correct === false) body.push("The learner answered incorrectly.");
		else if (typeof out?.text === "string" && out.text.trim()) {
			const text = `The learner answered in his own words: ${out.text.trim()}`;
			body.push(learnerRecord ? { quotedText: text } : text);
		}
		if (learnerRecord && isChoice && !out?.dismissed && !out?.dontKnow && typeof out?.confidence === "number" && Number.isFinite(out.confidence)) {
			body.push(`**Confidence:** ${out.confidence}%`);
		}
		// Fork: hints opened before answering.
		if (learnerRecord) appendHintsRevealed(body, out);
		appendThinking(body, out, learnerRecord);
		if (isChoice && typeof presented?.explanation === "string" && presented.explanation.trim()) body.push("**Explanation:**", { quotedText: presented.explanation });
		// Fork: each option's own explanation (the answered card's Why list).
		if (isChoice) body.push(...optionExplanationsBody(out, input, presented));
		if (!isChoice && typeof presented?.committed === "string" && presented.committed.trim()) body.push("**The answer:**", { quotedText: presented.committed });
		return { heading, body };
	}

	// Fork, Wave 2 (docs/deep-rigor.md): an error hunt's pick and its grade.
	// The default rendering keeps its shape (the pick, else the learner's
	// words); the learner record adds both, the hints, the thinking and the
	// reference the card reveals (the recorded commitment).
	if (result.toolName === "error_hunt") {
		const question = typeof out?.questionText === "string" && out.questionText ? out.questionText : "(no question text)";
		const body: BodyLine[] = [`**Q:** ${question}`];
		if (out?.dismissed === true) body.push("The learner skipped this check.");
		else if (out?.dontKnow === true) body.push("The learner did not know.");
		else if (out?.correct === true) body.push("The learner answered correctly.");
		else if (out?.correct === false) body.push("The learner answered incorrectly.");
		const picked = out?.dismissed !== true && out?.dontKnow !== true && typeof out?.errorHunt?.pickLabel === "string";
		if (picked) {
			body.push(`The learner's pick: ${out.errorHunt!.pickLabel === "solid" ? "the solution is solid" : `first break at ${out.errorHunt!.pickLabel}`} (${out.errorHunt!.outcome ?? "ungraded"}).`);
		}
		if ((!picked || learnerRecord) && typeof out?.text === "string" && out.text.trim()) {
			const text = `The learner answered in his own words: ${out.text.trim()}`;
			body.push(learnerRecord ? { quotedText: text } : text);
		}
		if (learnerRecord) {
			if (out?.dismissed !== true && out?.dontKnow !== true && typeof out?.confidence === "number" && Number.isFinite(out.confidence)) {
				body.push(`**Confidence:** ${out.confidence}%`);
			}
			appendHintsRevealed(body, out);
		}
		appendThinking(body, out, learnerRecord);
		if (learnerRecord && out?.dismissed !== true && typeof out?.committed === "string" && out.committed.trim()) {
			body.push("**The answer:**", { quotedText: out.committed });
		}
		return { heading: "Error hunt", body };
	}

	const pluginProblem = readPluginProblemSnapshot((result.details as { pluginProblem?: unknown } | undefined)?.pluginProblem);
	if (pluginProblem && ctx && pluginProblemById(ctx.messages, pluginProblem.problemId)) {
		return { heading: "Problem", body: [pluginProblem.input.statement] };
	}
	if (ctx !== undefined && result.toolName === PRACTICE_PROBLEM_TOOL) {
		const statement = ctx.calls.get(result.toolCallId)?.args?.statement;
		return {
			heading: "Problem",
			body: [typeof statement === "string" && statement.trim() ? statement.trim() : "(no statement)"],
		};
	}

	if (ctx !== undefined && result.toolName === PRACTICE_CONCLUDE_TOOL) {
		const args = ctx.calls.get(result.toolCallId)?.args;
		const outcome = typeof args?.outcome === "string" && args.outcome.trim() ? args.outcome.trim() : "";
		const verdict = typeof args?.verdict === "string" && args.verdict.trim() ? args.verdict.trim() : undefined;
		if (outcome === "dismissed") return { heading: "Concluded", body: ["The learner skipped this problem."] };
		const label = outcome !== "" ? `**${outcomeLabel(outcome)}.**` : "**Concluded.**";
		const body = [verdict !== undefined ? `${label} ${verdict}` : label];
		// The reveal (owner round, 2026-10-05): the solution committed at
		// pose time — the newest cleanly-posed problem before this conclude.
		const input = problemInputForConclude(ctx.messages, result.toolCallId);
		const solution = typeof input?.modelSolution === "string" && input.modelSolution.trim() ? input.modelSolution.trim() : undefined;
		if (solution !== undefined) body.push(`> **Model solution**\n>\n> ${solution.replace(/\n/g, "\n> ")}`);
		return { heading: "Concluded", body };
	}

	if (result.toolName === "ask_user_question") {
		const question = typeof out?.questionText === "string" && out.questionText ? out.questionText : "(no question text)";
		const body: BodyLine[] = [`**Q:** ${question}`];
		if (learnerRecord) {
			body.push(...optionBody(out, "ask", ctx?.answeredInputs?.get(result)));
			if (typeof out?.text === "string" && out.text.trim()) body.push({ quotedText: `The learner answered: ${out.text.trim()}` });
			if (typeof out?.other === "string" && out.other.trim()) body.push("**Other:**", { quotedText: out.other });
			if (out?.dismissed === true) body.push("The learner skipped this question.");
		} else {
			const chosen = [
				...(Array.isArray(out?.answers) ? out.answers.map(answerLabel).filter(Boolean) : []),
				...(typeof out?.other === "string" && out.other.trim() ? [out.other.trim()] : []),
			];
			const response = typeof out?.text === "string" && out.text.trim() ? `The learner answered: ${out.text.trim()}`
				: chosen.length > 0 ? `The learner chose: ${chosen.join(", ")}` : undefined;
			if (response !== undefined) body.push(response);
			else if (out?.dismissed === true) body.push("The learner skipped this question.");
		}
		appendThinking(body, out, learnerRecord);
		return { heading: "Question", body };
	}

	// Fork (docs/worked-examples.md): the example itself, from the record's
	// checked details (the call's arguments for a record without them).
	if (result.toolName === WORKED_EXAMPLE_TOOL) {
		const example = parseWorkedExample(result.details) ?? parseWorkedExample(ctx?.calls.get(result.toolCallId)?.args);
		if (example) return { heading: "Worked example", body: [workedExampleMarkdown(example)] };
	}

	// Parity with the line builder: other clean tool results are one line.
	return { heading: "Tool", body: [`*${result.toolName} result delivered*`] };
}

/**
 * ONE message as a markdown block — `null` when the message renders
 * nothing (a failed tool call, a bare marker, an empty text part set).
 * `mid` is the provenance anchor shown when `anchors` is on.
 */
export function messageMarkdown(
	message: LhMessage,
	mid: string,
	anchors = true,
	ctx?: MarkdownContext,
): string | null {
	const role = (message as { role?: string }).role;
	const learnerRecord = ctx?.learnerRecord === true;
	const anchor = (anchors ? ` · ${mid}` : "") + (learnerRecord ? ` · ${formattedTime(message.timestamp)}` : "");
	const parts: string[] = [];

	if (message.role === "custom" && message.customType === "plugin-problem-submission") {
		const submitted = readPluginProblemSubmission(message.details);
		if (submitted) parts.push(`### Learner${anchor}\n\n\`\`\`json\n${JSON.stringify({ submission: submitted.submission, thinking: submitted.thinking, ...(submitted.processing ? { processing: submitted.processing } : {}) }, null, 2)}\n\`\`\``);
	} else if (learnerRecord && message.role === "custom" && message.customType === "practice-thinking") {
		const text = (message.details as { text?: unknown } | null)?.text;
		if (typeof text === "string" && text.trim()) parts.push(`### Learner (notes on the problem)${anchor}\n\n${quotedMarkdown(text)}`);
	} else if (role === "user") {
		for (const text of userFacingTextOf((message as { content: unknown }).content)) {
			parts.push(`### Learner${anchor}\n\n${learnerRecord ? quotedMarkdown(text) : citationsToReadableText(text).trim()}`);
		}
	} else if (role === "assistant") {
		for (const text of userFacingTextOf((message as { content: unknown }).content, ctx?.failedOutputCalls ?? failedOutputCallIds([message]))) {
			parts.push(`### Teacher${anchor}\n\n${text.trim()}`);
		}
		if (message.role === "assistant" && Array.isArray(message.content)) {
			for (const [contentIndex, block] of message.content.entries()) {
				if (block.type !== "toolCall") continue;
				const annotation = readPluginQuestionMessageAnnotation(message, contentIndex);
				if (annotation.status === "posed") parts.push(`### Question${anchor}\n\n${annotation.snapshot.input.question}`);
			}
		}
	} else if (role === "toolResult") {
		const result = message as ToolResultMessage;
		// Fork (docs/session-titles.md): a rename ack is not learning evidence either.
		// Fork (docs/glossary.md): a glossary ack is not learning evidence either.
		// Fork (docs/questions-and-mastery.md): a check verdict ack is internal metadata.
		if (result.isError || result.toolName === SEND_TO_USER_TOOL || result.toolName === RENAME_SESSION_TOOL || result.toolName === GLOSSARY_TOOL || result.toolName === CHECK_VERDICT_TOOL) return null; // retry context or output ack, not learning evidence
		const { heading, body } = toolResultBody(result, ctx);
		const rendered = learnerRecord
			? body.map(line => typeof line === "string" ? citationsToReadableText(line) : quotedMarkdown(line.quotedText)).join("\n\n")
			: citationsToReadableText(body.join("\n\n"));
		parts.push(`### ${heading}${anchor}\n\n${rendered}`);
	}

	// All other custom markers are invisible.
	return parts.length > 0 ? parts.join("\n\n") : null;
}

/**
 * A whole session (or one extraction BATCH — same engine, subset of
 * messages) as one markdown document. Blocks render in message order;
 * messages that render nothing are skipped silently. The optional title
 * mints the document header (`# <title>`).
 */
export function sessionMarkdown(
	messages: ReadonlyArray<LhMessage>,
	opts: { title?: string; anchors?: boolean; learnerRecord?: boolean; createdAt?: string } = {},
): string {
	const blocks: string[] = [];
	if (opts.title !== undefined && opts.title.length > 0) blocks.push(`# ${opts.title}`);
	if (opts.learnerRecord && opts.createdAt !== undefined) blocks.push(`**Created:** ${formattedTime(opts.createdAt)}`);
	const ctx = markdownContext(messages, opts.learnerRecord);
	for (const message of messages) {
		const block = messageMarkdown(message, (message as { id?: string }).id ?? "", opts.anchors ?? true, ctx);
		if (block !== null) blocks.push(block);
	}
	return blocks.join("\n\n");
}
