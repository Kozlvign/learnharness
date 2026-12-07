/**
 * Deterministic 1-click capture of questions from Teaching and Practice
 * sessions (fork feature, docs/questions-and-mastery.md — M3).
 *
 * No model call required: reads the persisted tool call and its result
 * directly from a ChatRecord and builds a validated `BankQuestionDraft`,
 * preserving links (`plan:<chatId>:<nodeId>` or `graph:<propId>`), rung,
 * hints, options/explanations, and model solution. Pure and browser-safe.
 */

import { healEncodedArguments } from "../argument-heal.ts";
import { resolveTargetId } from "../chains.ts";
import type { ChatRecord } from "../contracts/chat.ts";
import type { GraphNode } from "../contracts/graph.ts";
import { practiceEvidenceOf } from "../evidence.ts";
import { PRACTICE_CONCLUDE_TOOL, PRACTICE_PROBLEM_TOOL, type LhMessage } from "../native-messages.ts";
import { readPluginQuestionMessageAnnotation } from "../plugin-questions.ts";
import { normalizeQuizType, optionLetterAt, questionHints, resolveCorrect, TEACH_INTENTS, type QuizOption } from "../question-core.ts";
import { CHECK_VERDICT_TOOL, graphEntityKey, parseCheckVerdictDetails, parseEntityKey, planEntityKey, type CheckVerdictRecord } from "../mastery/contract.ts";
import {
	newQuestionBankId,
	parseQuestionDraft,
	QUESTION_HINTS_MAX,
	QUESTION_OPTIONS_MAX,
	type BankQuestionDraft,
	type QuestionOption,
	type QuestionRecord,
} from "./contract.ts";
import { ERROR_HUNT_TOOL } from "./error-hunt-core.ts";

export type CaptureFoldRecord = Pick<ChatRecord, "id" | "title" | "kind" | "messages">;
export type CaptureGraphNode = Pick<GraphNode, "id" | "name">;

const TEACH_HEAL_SCHEMA = {
	properties: {
		type: { anyOf: [{ const: "predict" }, { const: "check" }] },
		intent: { anyOf: TEACH_INTENTS.map((intent) => ({ const: intent })) },
		rung: { type: "integer" },
		hints: { type: "array" },
		options: { type: "array" },
		correct: { type: "integer" },
		correctIndex: { type: "integer" },
		correctIndices: { type: "array" },
	},
};

function isObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function cleanText(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	// Heal double-escaped literal `\n` from models (e.g. `\\n$$\\n`) while preserving
	// LaTeX commands starting with `\n` (`\neq`, `\neg`, `\nu`, `\nabla`, `\notin`, etc.)
	// and LaTeX line breaks (`\\`).
	const unescaped = value.replace(/(?<!\\)\\n(?![a-z])/g, "\n");
	const trimmed = unescaped.replace(/\r\n?/g, "\n").trim();
	return trimmed || undefined;
}

function cleanInt(value: unknown): number | undefined {
	if (typeof value === "number" && Number.isInteger(value)) return value;
	if (typeof value === "string" && value.trim() && Number.isInteger(Number(value))) return Number(value);
	return undefined;
}

function extractAssistantTextAfter(messages: readonly LhMessage[], resultIndex: number): string | undefined {
	for (let i = resultIndex + 1; i < messages.length; i++) {
		const msg = messages[i]!;
		if (msg.role === "user") break;
		if (msg.role !== "assistant" || !Array.isArray(msg.content)) continue;
		const prose = msg.content
			.filter((b): b is { type: "text"; text: string } => b.type === "text" && typeof b.text === "string")
			.map((b) => b.text.trim())
			.filter(Boolean)
			.join("\n\n");
		if (prose) return prose.slice(0, 6_000);
	}
	return undefined;
}

/** Whether a bank question was already captured from this session call. */
export function isCapturedFromCall(question: Pick<QuestionRecord, "source">, chatId: string, callId: string): boolean {
	return question.source?.chatId === chatId && question.source?.callId === callId;
}

export interface CaptureDraftResult {
	ok: true;
	/** Canonical callId stored on `source.callId` (for practice, always the `problem` callId). */
	canonicalCallId: string;
	draft: BankQuestionDraft;
}

export type CaptureResult = CaptureDraftResult | { ok: false; error: string };

/** Build a validated `BankQuestionDraft` from a teach `quiz`/`explain` or practice `problem`/`conclude` call. */
export function captureDraftFromSession(
	record: CaptureFoldRecord,
	callId: string,
	graphNodes: readonly CaptureGraphNode[] = [],
	opts: { topicId?: string; extraTags?: readonly string[] } = {},
): CaptureResult {
	if (!callId.trim()) return { ok: false, error: "callId is required." };

	// Index tool results by toolCallId (with message index for prose lookahead).
	const resultById = new Map<string, { msg: Extract<LhMessage, { role: "toolResult" }>; index: number }>();
	record.messages.forEach((msg, index) => {
		if (msg.role === "toolResult") resultById.set(msg.toolCallId, { msg, index });
	});

	// 1. Practice sessions: pair `problem` and `conclude` calls (caller may pass either callId).
	if (record.kind === "practice") {
		interface ProblemEntry {
			id: string;
			statement: string;
			modelSolution?: string;
			targets: string[];
			mode?: string;
			concludeId?: string;
			concludeReveal?: string;
			verdict?: string;
			missClass?: string;
		}
		const problems: ProblemEntry[] = [];
		const openStack: ProblemEntry[] = [];
		for (const msg of record.messages) {
			if (msg.role !== "assistant" || !Array.isArray(msg.content)) continue;
			for (const block of msg.content) {
				if (block.type !== "toolCall") continue;
				const res = resultById.get(block.id);
				if (res?.msg.isError) continue;
				if (block.name === PRACTICE_PROBLEM_TOOL) {
					const args = isObject(block.arguments) ? block.arguments : {};
					const statement = cleanText(args.statement);
					if (!statement) continue;
					const rawTargets = Array.isArray(args.target) ? args.target : [];
					const targets: string[] = [];
					for (const item of rawTargets) {
						if (typeof item !== "string") continue;
						const resolved = resolveTargetId(item, graphNodes as GraphNode[]);
						if (resolved) targets.push(resolved);
					}
					const entry: ProblemEntry = {
						id: block.id,
						statement,
						modelSolution: cleanText(args.modelSolution),
						targets: [...new Set(targets)],
						mode: cleanText(args.mode),
					};
					problems.push(entry);
					openStack.push(entry);
				} else if (block.name === PRACTICE_CONCLUDE_TOOL) {
					const target = openStack.pop();
					if (!target) continue;
					const args = isObject(block.arguments) ? block.arguments : {};
					target.concludeId = block.id;
					target.concludeReveal = cleanText(args.solutionReveal);
					target.verdict = cleanText(args.verdict);
					target.missClass = cleanText(args.missClass);
				}
			}
		}

		const match = problems.find((p) => p.id === callId || p.concludeId === callId);
		if (!match) return { ok: false, error: "Could not find that practice problem in the session." };

		const links = match.targets
			.map((id) => graphEntityKey(id))
			.filter((key) => parseEntityKey(key) !== null);
		const commentaryParts = [match.modelSolution ?? match.concludeReveal, match.verdict ? `**Feedback:** ${match.verdict}` : undefined]
			.filter((part): part is string => Boolean(part));
		const tags = [
			...(match.mode ? [match.mode] : []),
			...(opts.extraTags ?? []),
		].slice(0, 12);

		const parsed = parseQuestionDraft({
			kind: "open",
			origin: "captured",
			stem: match.statement,
			commentary: commentaryParts.join("\n\n") || "Practice problem captured from session.",
			answer: match.modelSolution ? undefined : (match.verdict ?? "Compare with the session discussion."),
			hints: [],
			topicId: opts.topicId,
			links,
			tags,
			rung: match.mode === "composition" ? 4 : match.mode === "discrimination" ? 3 : 3,
			source: {
				label: (record.title || "Practice session").slice(0, 180),
				chatId: record.id,
				callId: match.id,
			},
			flagged: false,
			archived: false,
		});
		if (!parsed.ok) return parsed;
		return { ok: true, canonicalCallId: match.id, draft: parsed.value };
	}

	// 2. Teaching / probing sessions: `quiz` or `explain` (or teach plugin question).
	for (const msg of record.messages) {
		if (msg.role !== "assistant" || !Array.isArray(msg.content)) continue;
		for (const [contentIndex, block] of msg.content.entries()) {
			if (block.type !== "toolCall" || block.id !== callId) continue;
			const annotation = readPluginQuestionMessageAnnotation(msg, contentIndex);
			const rawInput = annotation.status === "posed" ? annotation.snapshot.input : block.arguments;
			const args = isObject(healEncodedArguments(rawInput ?? {}, TEACH_HEAL_SCHEMA))
				? (healEncodedArguments(rawInput ?? {}, TEACH_HEAL_SCHEMA) as Record<string, unknown>)
				: {};

			// Fork, Wave 2 (docs/deep-rigor.md): an error hunt keeps its whole
			// spec, its tags and its planted bug.
			if (block.name === ERROR_HUNT_TOOL) return captureErrorHunt(record, block.id, isObject(block.arguments) ? block.arguments : {}, opts);

			const questionText = cleanText(args.question);
			if (!questionText) return { ok: false, error: "This call has no question statement." };
			const details = cleanText(args.details);
			const stem = details ? `${questionText}\n\n${details}` : questionText;

			const nodeId = cleanText(args.nodeId);
			const links: string[] = [];
			if (nodeId) {
				const key = planEntityKey(record.id, nodeId);
				if (parseEntityKey(key)) links.push(key);
			}
			const rung = cleanInt(args.rung);
			const gap = cleanText(args.gap);
			const hints = questionHints(args).slice(0, QUESTION_HINTS_MAX);
			const resultInfo = resultById.get(block.id);
			const resultDetails = isObject(resultInfo?.msg.details) ? resultInfo!.msg.details : {};
			const sourceText = cleanText(args.source);
			const sourceLabel = (sourceText ?? record.title ?? "Teaching session").slice(0, 180);
			const tags = [
				...(gap ? [gap] : []),
				...(opts.extraTags ?? []),
			].slice(0, 12);

			// Quiz with multiple-choice options
			if (block.name === "quiz" || Array.isArray(args.options)) {
				const rawOptions = Array.isArray(args.options) ? args.options : [];
				const resultOptions = Array.isArray(resultDetails.options) ? resultDetails.options : [];
				const optionOrder = isObject(resultDetails.optionOrder) ? resultDetails.optionOrder : undefined;

				const normalizedForResolve: QuizOption[] = [];
				const parsedRawOptions: Array<{ oneBased: number; text: string; value: string; explanation?: string; explicitCorrect: boolean }> = [];
				rawOptions.slice(0, QUESTION_OPTIONS_MAX).forEach((opt, i) => {
					const oneBased = i + 1;
					let optText: string | undefined;
					let optValue: string | undefined;
					let optExplanation: string | undefined;
					let explicitCorrect = false;
					if (typeof opt === "string") {
						optText = cleanText(opt);
					} else if (isObject(opt)) {
						optText = cleanText(opt.text ?? opt.label);
						optValue = cleanText(opt.value);
						optExplanation = cleanText(opt.explanation ?? opt.why);
						if (opt.correct === true) explicitCorrect = true;
					}
					if (!optExplanation && resultOptions.length > 0) {
						// Match result option by unshuffled position when optionOrder exists, or by label.
						const displayIdx = optionOrder
							? Object.entries(optionOrder).find(([, pos]) => cleanInt(pos) === oneBased)?.[0]
							: undefined;
						const displayOneBased = displayIdx ? displayIdx.charCodeAt(0) - 64 : oneBased;
						const resOpt = resultOptions.find((ro) =>
							isObject(ro) && (ro.index === displayOneBased || (optText && cleanText(ro.label) === optText)),
						);
						if (isObject(resOpt)) optExplanation = cleanText(resOpt.explanation);
					}
					if (optText) {
						const value = optValue ?? optText;
						parsedRawOptions.push({ oneBased, text: optText, value, explanation: optExplanation, explicitCorrect });
						normalizedForResolve.push({ label: optText, value });
					}
				});

				// Resolve correct 1-based indices in AUTHORED (unshuffled) option order:
				// 1. Canonical: args.correctAnswer matched by option value/label (shuffle-proof).
				// 2. Fallback: resultDetails.correctIndices unshuffled via resultDetails.optionOrder.
				// 3. Legacy: args.correctIndex / args.correct (1-based, or 0 for first option).
				const authoredCorrect = new Set<number>();
				if (args.correctAnswer !== undefined && normalizedForResolve.length > 0) {
					const rawAnswer = args.correctAnswer;
					if (typeof rawAnswer === "string" || (Array.isArray(rawAnswer) && rawAnswer.every((v) => typeof v === "string"))) {
						const resolved = resolveCorrect(rawAnswer as string | string[], normalizedForResolve);
						if (!resolved.error) {
							for (const idx of resolved.indices) authoredCorrect.add(idx);
						}
					}
				}
				if (authoredCorrect.size === 0 && Array.isArray(resultDetails.correctIndices)) {
					for (const idx of resultDetails.correctIndices) {
						const displayIdx = cleanInt(idx);
						if (displayIdx === undefined) continue;
						if (optionOrder) {
							const letter = optionLetterAt(displayIdx);
							const authoredPos = letter ? cleanInt(optionOrder[letter]) : undefined;
							if (authoredPos !== undefined) authoredCorrect.add(authoredPos);
						} else {
							authoredCorrect.add(displayIdx);
						}
					}
				}
				const singleCorrect = cleanInt(args.correctIndex) ?? cleanInt(args.correct);
				if (authoredCorrect.size === 0 && singleCorrect !== undefined) {
					authoredCorrect.add(singleCorrect === 0 ? 1 : singleCorrect);
				}

				// Build MCQ options only when there is exactly one right option and 2..6 choices.
				const builtOptions: QuestionOption[] = parsedRawOptions.map((opt) => ({
					id: newQuestionBankId("o"),
					text: opt.text,
					correct: opt.explicitCorrect || authoredCorrect.has(opt.oneBased),
					...(opt.explanation ? { explanation: opt.explanation } : {}),
				}));

				const rightCount = builtOptions.filter((o) => o.correct).length;
				const commentary = cleanText(args.explanation) ?? (resultInfo ? extractAssistantTextAfter(record.messages, resultInfo.index) : undefined);

				if (builtOptions.length >= 2 && rightCount === 1) {
					const parsed = parseQuestionDraft({
						kind: "mcq",
						origin: "captured",
						stem,
						options: builtOptions,
						...(commentary ? { commentary } : {}),
						hints,
						topicId: opts.topicId,
						links,
						tags,
						...(rung && rung >= 1 && rung <= 6 ? { rung } : { rung: 3 }),
						source: { label: sourceLabel, chatId: record.id, callId: block.id },
						flagged: false,
						archived: false,
					});
					if (!parsed.ok) return parsed;
					return { ok: true, canonicalCallId: block.id, draft: parsed.value };
				}
			}

			// Explain / free-response (or multi-select quiz fallback → open-ended)
			const followUp = resultInfo ? extractAssistantTextAfter(record.messages, resultInfo.index) : undefined;
			const commentary =
				cleanText(args.explanation) ??
				cleanText(args.correctAnswer) ??
				cleanText(args.rubric) ??
				followUp ??
				"Captured from session check.";
			const parsed = parseQuestionDraft({
				kind: "open",
				origin: "captured",
				stem,
				commentary,
				hints,
				topicId: opts.topicId,
				links,
				tags,
				...(rung && rung >= 1 && rung <= 6 ? { rung } : { rung: 3 }),
				source: { label: sourceLabel, chatId: record.id, callId: block.id },
				flagged: false,
				archived: false,
			});
			if (!parsed.ok) return parsed;
			return { ok: true, canonicalCallId: block.id, draft: parsed.value };
		}
	}

	return { ok: false, error: "Could not find that question call in the session." };
}

/** A teach `error_hunt` call as a bank error hunt (zero tokens). */
function captureErrorHunt(
	record: CaptureFoldRecord,
	callId: string,
	args: Record<string, unknown>,
	opts: { topicId?: string; extraTags?: readonly string[] },
): CaptureResult {
	const claim = cleanText(args.claim);
	if (!claim) return { ok: false, error: "This call has no claim." };
	const nodeId = cleanText(args.nodeId);
	const links: string[] = [];
	if (nodeId) {
		const key = planEntityKey(record.id, nodeId);
		if (parseEntityKey(key)) links.push(key);
	}
	const rung = cleanInt(args.rung);
	const gap = cleanText(args.gap);
	const sourceLabel = (cleanText(args.source) ?? record.title ?? "Teaching session").slice(0, 180);
	const parsed = parseQuestionDraft({
		kind: "error_hunt",
		origin: "captured",
		stem: claim,
		errorHunt: { ...args, claim },
		hints: questionHints(args).slice(0, QUESTION_HINTS_MAX),
		topicId: opts.topicId,
		links,
		tags: [...(gap ? [gap] : []), ...(opts.extraTags ?? [])].slice(0, 12),
		...(rung && rung >= 1 && rung <= 6 ? { rung } : { rung: 4 }),
		source: { label: sourceLabel, chatId: record.id, callId },
		flagged: false,
		archived: false,
	});
	if (!parsed.ok) return parsed;
	return { ok: true, canonicalCallId: callId, draft: parsed.value };
}

/**
 * Call ids of missed checks and struggled practice problems in a session,
 * used by optional `autoCaptureMistakes`.
 */
export function sessionMistakeCallIds(record: CaptureFoldRecord, graphNodes: readonly CaptureGraphNode[] = []): string[] {
	const out: string[] = [];
	const seen = new Set<string>();

	if (record.kind === "practice") {
		const evidence = practiceEvidenceOf(record as ChatRecord, graphNodes as GraphNode[]);
		for (const item of evidence) {
			if (item.outcome === "dismissed") continue;
			const struggled = item.outcome === "surrendered" || item.outcome === "movedOn" || (item.outcome === "solvedWithHints" && item.rung !== null && item.rung !== "R0" && item.rung !== "R1");
			if (struggled && !seen.has(item.problemCallId)) {
				seen.add(item.problemCallId);
				out.push(item.problemCallId);
			}
		}
		return out;
	}

	const results = new Map<string, Extract<LhMessage, { role: "toolResult" }>>();
	const verdicts = new Map<string, CheckVerdictRecord>();
	for (const msg of record.messages) {
		if (msg.role === "toolResult") {
			results.set(msg.toolCallId, msg);
			if (!msg.isError && msg.toolName === CHECK_VERDICT_TOOL) {
				const parsed = parseCheckVerdictDetails(msg.details);
				if (parsed) verdicts.set(parsed.toolCallId, parsed);
			}
		}
	}
	for (const msg of record.messages) {
		if (msg.role !== "assistant" || !Array.isArray(msg.content)) continue;
		for (const block of msg.content) {
			if (block.type !== "toolCall" || (block.name !== "quiz" && block.name !== "explain" && block.name !== ERROR_HUNT_TOOL) || seen.has(block.id)) continue;
			const args = isObject(block.arguments) ? block.arguments : {};
			if (normalizeQuizType(args.type) === "predict") continue;
			const res = results.get(block.id);
			if (!res || res.isError) continue;
			const details = isObject(res.details) ? res.details : null;
			if (!details || details.dismissed === true) continue;
			const verdict = verdicts.get(block.id);
			// An error hunt whose pick missed counts before any verdict.
			const hunt = isObject(details.errorHunt) ? details.errorHunt : null;
			const missedMcq = details.correct === false || details.dontKnow === true || (hunt !== null && (hunt.outcome === "incorrect" || hunt.outcome === "partial"));
			const missedVerdict =
				verdict !== undefined &&
				(verdict.verdict === "incorrect" || (verdict.verdict === "partial" && verdict.missClass !== "careless"));
			if (missedMcq || missedVerdict) {
				seen.add(block.id);
				out.push(block.id);
			}
		}
	}
	return out;
}
