/**
 * Surgical AI escalation for the question bank (fork feature,
 * docs/questions-and-mastery.md — M3):
 *
 *  - aiGradeOpenAnswer: optional AI grading of an open-ended learner answer
 *    (text and/or attached images of handwritten/notebook work).
 *  - askQuestionSideChat: persisted, streamed NDJSON side-chat grounded on
 *    the question, its options/solution, the learner's attempt, and linked
 *    graph/plan context.
 *  - buildPracticeEscalation: prepares a focused Practice session payload
 *    (linked graph propositions + opening prompt) for 1-click launch.
 */

import { composeSideChatInstructions, streamSideAnswer } from "../../agent/side-chat.ts";
import { gradeErrorHuntWithAi, gradeOpenAnswerWithAi } from "../../agent/subagents/question-worker.ts";
import type { PiEngine } from "../../agent/models.ts";
import { parseEntityKey, CONFIDENCE_BANDS, type ConfidenceBand } from "../../core/mastery/contract.ts";
import {
	newQuestionBankId,
	OPTION_LETTERS,
	QUESTION_ANSWER_TEXT_MAX,
	QUESTION_HINTS_MAX,
	type QuestionAttempt,
	type QuestionRecord,
} from "../../core/questions/contract.ts";
import { errorHuntPickLabel, gradeErrorHuntAnswer, parseErrorHuntAnswer } from "../../core/questions/error-hunt.ts";
import { errorHuntResultOf } from "../../core/questions/grading.ts";
import {
	QUESTION_SIDE_TEXT_MAX,
	type QuestionSideMessage,
	type QuestionSideThread,
} from "../../core/questions/jobs.ts";
import type { SideModelTurn } from "../../core/side-chat.ts";
import { stores } from "../stores.ts";
import {
	attemptsOf,
	commitAiOpenGrade,
	DEFAULT_QUESTION_BANK_DEPS,
	QuestionBankError,
	type AnswerResult,
	type QuestionBankDeps,
} from "./bank.ts";
import { questionBankRefusalMessage, resolveQuestionBankEngine } from "./engine.ts";
import {
	clearQuestionSideThread,
	readBank,
	readQuestionBankSettings,
	readQuestionSideThread,
	writeQuestionSideThread,
} from "./store.ts";

// ─── 1. Optional AI grading of an open-ended answer ─────────────────────────

export interface AiGradeDeps {
	resolveEngine?: () => Promise<{ engine: PiEngine } | { error: string }>;
	gradeWorker?: typeof gradeOpenAnswerWithAi;
	huntWorker?: typeof gradeErrorHuntWithAi;
	bankDeps?: QuestionBankDeps;
}

async function defaultResolveEngine(): Promise<{ engine: PiEngine } | { error: string }> {
	const choice = await resolveQuestionBankEngine();
	if ("refusal" in choice) return { error: questionBankRefusalMessage(choice.refusal) };
	return { engine: choice.engine };
}

export async function aiGradeOpenAnswer(
	runId: string,
	raw: unknown,
	deps: AiGradeDeps = {},
): Promise<AnswerResult> {
	const r = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
	const questionId = typeof r.questionId === "string" ? r.questionId.trim() : "";
	if (!questionId) throw new QuestionBankError("questionId is required.", 400);

	const bank = readBank();
	const run = bank.runs.find((c) => c.id === runId);
	if (!run) throw new QuestionBankError("No such run.", 404);
	if (!run.questionIds.includes(questionId)) throw new QuestionBankError("The question is not in this run.", 400);
	const question = bank.questions.find((q) => q.id === questionId);
	if (!question) throw new QuestionBankError("The question was deleted.", 409);
	if (question.kind === "error_hunt") return aiGradeErrorHunt(runId, question, r, deps);
	if (question.kind !== "open") throw new QuestionBankError("AI grading is only for open-ended questions.", 400);

	const answerText = typeof r.answerText === "string" ? r.answerText.replace(/\r\n?/g, "\n").trim().slice(0, QUESTION_ANSWER_TEXT_MAX) : "";
	const attachments = Array.isArray(r.attachments)
		? r.attachments.filter((item): item is string => typeof item === "string" && item.trim().length > 0).slice(0, 6)
		: [];
	if (!answerText && attachments.length === 0) {
		throw new QuestionBankError("Write an answer or attach an image of your work before asking AI to grade.", 400);
	}

	const confidence = typeof r.confidence === "string" && (CONFIDENCE_BANDS as readonly string[]).includes(r.confidence)
		? (r.confidence as ConfidenceBand)
		: undefined;
	if (readQuestionBankSettings().requireConfidence && !confidence) {
		throw new QuestionBankError("Say how sure you are: guess, unsure or certain.", 400);
	}
	const hintsRevealed = typeof r.hintsRevealed === "number" && Number.isInteger(r.hintsRevealed) ? Math.max(0, Math.min(QUESTION_HINTS_MAX, r.hintsRevealed)) : 0;
	const glossaryReveals = typeof r.glossaryReveals === "number" && Number.isInteger(r.glossaryReveals) ? Math.max(0, r.glossaryReveals) : 0;
	const topicRevealed = r.topicRevealed === true;
	const elapsedMs = typeof r.elapsedMs === "number" && Number.isFinite(r.elapsedMs) ? Math.max(0, Math.round(r.elapsedMs)) : 0;

	const resolved = await (deps.resolveEngine ?? defaultResolveEngine)();
	if ("error" in resolved) throw new QuestionBankError(resolved.error, 409);

	const worker = deps.gradeWorker ?? gradeOpenAnswerWithAi;
	const { grade, model } = await worker({
		question,
		learnerText: answerText,
		attachments,
		engine: resolved.engine,
	});

	return commitAiOpenGrade(
		runId,
		questionId,
		{
			answerText,
			attachments,
			confidence,
			hintsRevealed,
			glossaryReveals,
			...(topicRevealed ? { topicRevealed: true } : {}),
			elapsedMs,
			outcome: grade.outcome,
			missClass: grade.missClass,
			aiFeedback: {
				summary: grade.summary,
				...(grade.firstBreak ? { firstBreak: grade.firstBreak } : {}),
				...(grade.hint ? { hint: grade.hint } : {}),
				model,
				gradedAt: new Date((deps.bankDeps ?? DEFAULT_QUESTION_BANK_DEPS).now()).toISOString(),
			},
		},
		deps.bankDeps ?? DEFAULT_QUESTION_BANK_DEPS,
	);
}

/** An error hunt's counterexample and repair, graded by AI once its pick
 *  located the first break and named its class (docs/deep-rigor.md). */
async function aiGradeErrorHunt(runId: string, question: QuestionRecord, r: Record<string, unknown>, deps: AiGradeDeps): Promise<AnswerResult> {
	const spec = question.errorHunt;
	if (!spec) throw new QuestionBankError("The question has no hunt.", 409);
	const answer = parseErrorHuntAnswer(r.answer, spec.lines.length);
	if (!answer) throw new QuestionBankError("Pick the first broken line, or declare the solution solid.", 400);
	const grade = gradeErrorHuntAnswer(spec, answer.pick, question.rung);
	if (!grade.needsOpenGrade) throw new QuestionBankError("Only a located break's counterexample and repair are graded by AI.", 400);
	const counterexample = (answer.counterexample ?? "").slice(0, QUESTION_ANSWER_TEXT_MAX);
	const repair = (answer.repair ?? "").slice(0, QUESTION_ANSWER_TEXT_MAX);
	if (!counterexample && !repair) throw new QuestionBankError("Write your counterexample and repair before asking AI to grade.", 400);
	const confidence = typeof r.confidence === "string" && (CONFIDENCE_BANDS as readonly string[]).includes(r.confidence) ? (r.confidence as ConfidenceBand) : undefined;
	if (readQuestionBankSettings().requireConfidence && !confidence) throw new QuestionBankError("Say how sure you are: guess, unsure or certain.", 400);
	const hintsRevealed = typeof r.hintsRevealed === "number" && Number.isInteger(r.hintsRevealed) ? Math.max(0, Math.min(QUESTION_HINTS_MAX, r.hintsRevealed)) : 0;
	const glossaryReveals = typeof r.glossaryReveals === "number" && Number.isInteger(r.glossaryReveals) ? Math.max(0, r.glossaryReveals) : 0;
	const elapsedMs = typeof r.elapsedMs === "number" && Number.isFinite(r.elapsedMs) ? Math.max(0, Math.round(r.elapsedMs)) : 0;

	const resolved = await (deps.resolveEngine ?? defaultResolveEngine)();
	if ("error" in resolved) throw new QuestionBankError(resolved.error, 409);
	const { grade: aiGrade, model } = await (deps.huntWorker ?? gradeErrorHuntWithAi)({
		question: { stem: question.stem, errorHunt: spec },
		counterexample,
		repair,
		engine: resolved.engine,
	});
	const bankDeps = deps.bankDeps ?? DEFAULT_QUESTION_BANK_DEPS;
	return commitAiOpenGrade(
		runId,
		question.id,
		{
			answerText: "",
			answer: { kind: "error_hunt", pick: answer.pick, ...(counterexample ? { counterexample } : {}), ...(repair ? { repair } : {}) },
			errorHunt: errorHuntResultOf(spec, grade),
			confidence,
			hintsRevealed,
			glossaryReveals,
			...(r.topicRevealed === true ? { topicRevealed: true } : {}),
			elapsedMs,
			outcome: aiGrade.outcome,
			missClass: aiGrade.missClass,
			aiFeedback: {
				summary: aiGrade.summary,
				...(aiGrade.firstBreak ? { firstBreak: aiGrade.firstBreak } : {}),
				...(aiGrade.hint ? { hint: aiGrade.hint } : {}),
				model,
				gradedAt: new Date(bankDeps.now()).toISOString(),
			},
		},
		bankDeps,
	);
}

// ─── 2. Question side-chat (persisted, streamed NDJSON) ─────────────────────

export type QuestionSideStreamEvent =
	| { type: "thread"; thread: QuestionSideThread }
	| { type: "text"; text: string }
	| { type: "done"; thread: QuestionSideThread }
	| { type: "error"; error: string };

function buildQuestionSideDocument(question: QuestionRecord, latestAttempt?: QuestionAttempt): string {
	const lines: string[] = [
		"You are helping a learner understand a specific question from their Question Bank.",
		"Be direct, rigorous and concise. If the learner has NOT answered yet, guide with minimal nudges (R0–R2) without revealing the final answer unless they explicitly ask for it. If they already answered, diagnose clearly why their choice or reasoning worked or failed.",
		"",
		"--- QUESTION ---",
		question.stem,
	];
	if (question.kind === "mcq" && question.options) {
		lines.push("", "Options:");
		question.options.forEach((opt, i) => {
			lines.push(`- ${OPTION_LETTERS[i] ?? i + 1}. ${opt.text}${latestAttempt ? (opt.correct ? " [RIGHT]" : "") : ""}`);
			if (latestAttempt && opt.explanation) lines.push(`  Explanation: ${opt.explanation}`);
		});
	} else if (question.kind === "tf" && question.tf) {
		if (latestAttempt) {
			lines.push("", `Answer key: ${question.tf.answer ? "True" : "False"}`);
			if (question.tf.explanation) lines.push(`Explanation: ${question.tf.explanation}`);
		}
	} else if (question.kind === "error_hunt" && question.errorHunt) {
		const hunt = question.errorHunt;
		lines.push("", "Worked solution to inspect:", ...hunt.lines.map((line) => `${line.id}. ${line.content}`));
		if (latestAttempt) {
			lines.push("", hunt.isSolid ? "Answer key: the solution is solid." : `Answer key: first break at ${hunt.lines[hunt.firstBreakIndex ?? 0]?.id} (${hunt.faultCategory}).`);
			lines.push(`Why: ${hunt.breakExplanation}`);
			if (hunt.minimalCounterexample) lines.push(`Minimal counterexample: ${hunt.minimalCounterexample}`);
			if (hunt.minimalRepair) lines.push(`Minimal repair: ${hunt.minimalRepair}`);
			lines.push("Clean version:", hunt.cleanVersion);
		}
	} else {
		if (latestAttempt && question.answer) lines.push("", `Reference final answer: ${question.answer}`);
		if (latestAttempt && question.steps?.length) {
			lines.push("", "Worked steps:", ...question.steps.map((s, i) => `${i + 1}. ${s.label}: ${s.detail}`));
		}
	}
	if (latestAttempt && question.commentary) lines.push("", "Commentary:", question.commentary);

	if (latestAttempt) {
		lines.push("", "--- LEARNER'S LATEST ATTEMPT ---");
		lines.push(`Outcome: ${latestAttempt.outcome}${latestAttempt.missClass ? ` (${latestAttempt.missClass})` : ""}`);
		if (latestAttempt.answer.kind === "mcq" && question.options) {
			const idx = question.options.findIndex((o) => o.id === (latestAttempt.answer as { optionId: string }).optionId);
			if (idx >= 0) lines.push(`Chosen option: ${OPTION_LETTERS[idx] ?? idx + 1}. ${question.options[idx]!.text}`);
		} else if (latestAttempt.answer.kind === "tf") {
			lines.push(`Chosen verdict: ${latestAttempt.answer.value ? "True" : "False"}`);
		} else if (latestAttempt.answer.kind === "open") {
			lines.push(`Learner's written answer: ${latestAttempt.answer.text || "(empty)"}`);
		} else if (latestAttempt.answer.kind === "error_hunt") {
			lines.push(`Learner's pick: ${question.errorHunt ? errorHuntPickLabel(question.errorHunt, latestAttempt.answer.pick) : latestAttempt.answer.pick.kind}${latestAttempt.answer.pick.kind === "line" && latestAttempt.answer.pick.category ? ` (${latestAttempt.answer.pick.category})` : ""}`);
			if (latestAttempt.answer.counterexample) lines.push(`Learner's counterexample: ${latestAttempt.answer.counterexample}`);
			if (latestAttempt.answer.repair) lines.push(`Learner's repair: ${latestAttempt.answer.repair}`);
		} else {
			lines.push("Learner selected: I don't know.");
		}
		if (latestAttempt.aiFeedback?.summary) lines.push(`Prior AI feedback: ${latestAttempt.aiFeedback.summary}`);
	} else {
		lines.push("", "(The learner has NOT answered this question yet — do not spoil the final answer.)");
	}

	// Linked knowledge context
	if (question.links.length > 0) {
		const nodesById = new Map(stores.graphStore.readNodes().map((n) => [n.id, n]));
		const contextLines: string[] = [];
		for (const key of question.links) {
			const parsed = parseEntityKey(key);
			if (!parsed) continue;
			if (parsed.kind === "graph") {
				const node = nodesById.get(parsed.propositionId);
				if (node) contextLines.push(`- Proposition: ${node.name} — ${node.statement}`);
			} else if (parsed.kind === "plan") {
				const chat = stores.chatStore.getChat(parsed.chatId);
				const planNode = chat?.tree?.nodes.find((n) => n.id === parsed.nodeId)
					?? chat?.atlas?.plans.flatMap((p) => p.tree?.nodes ?? []).find((n) => n.id === parsed.nodeId);
				if (planNode) contextLines.push(`- Course node (${chat?.title ?? "course"}): ${planNode.title}`);
			}
		}
		if (contextLines.length > 0) {
			lines.push("", "--- LINKED CONCEPTS ---", ...contextLines);
		}
	}

	return lines.join("\n");
}

export function getQuestionSideChat(questionId: string): QuestionSideThread {
	const question = readBank().questions.find((q) => q.id === questionId);
	if (!question) throw new QuestionBankError("No such question.", 404);
	return readQuestionSideThread(questionId);
}

export function deleteQuestionSideChat(questionId: string): void {
	clearQuestionSideThread(questionId);
}

export async function askQuestionSideChat(
	questionId: string,
	raw: unknown,
	signal: AbortSignal,
	deps: { resolveEngine?: () => Promise<{ engine: PiEngine } | { error: string }>; stream?: typeof streamSideAnswer } = {},
): Promise<Response> {
	const r = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
	const text = typeof r.text === "string" ? r.text.replace(/\r\n?/g, "\n").trim() : "";
	if (!text || text.length > QUESTION_SIDE_TEXT_MAX) {
		throw new QuestionBankError(`Ask a question (1 to ${QUESTION_SIDE_TEXT_MAX} characters).`, 400);
	}
	const attachments = Array.isArray(r.attachments)
		? r.attachments.filter((item): item is string => typeof item === "string" && item.trim().length > 0).slice(0, 6)
		: [];
	const includeAttempt = r.includeAttempt !== false;

	const question = readBank().questions.find((q) => q.id === questionId);
	if (!question) throw new QuestionBankError("No such question.", 404);

	const resolved = await (deps.resolveEngine ?? defaultResolveEngine)();
	if ("error" in resolved) throw new QuestionBankError(resolved.error, 409);

	const thread = readQuestionSideThread(questionId);
	const now = new Date().toISOString();
	const userMsg: QuestionSideMessage = {
		id: newQuestionBankId("sm"),
		role: "user",
		text,
		...(attachments.length > 0 ? { attachments } : {}),
		at: now,
	};
	const nextThread: QuestionSideThread = {
		questionId,
		messages: [...thread.messages, userMsg],
		updatedAt: now,
	};
	writeQuestionSideThread(nextThread);

	const historyAttempts = includeAttempt ? attemptsOf(questionId) : [];
	const latestAttempt = historyAttempts.length > 0 ? historyAttempts[historyAttempts.length - 1] : undefined;
	const doc = buildQuestionSideDocument(question, latestAttempt);
	const instructions = `${composeSideChatInstructions()}\n\n---\n\n${doc}`;
	const turns: SideModelTurn[] = nextThread.messages.map((m) => ({
		role: m.role,
		text: m.text,
		...(m.attachments ? { attachments: m.attachments } : {}),
	}));

	const streamer = deps.stream ?? streamSideAnswer;
	const encoder = new TextEncoder();

	const body = new ReadableStream<Uint8Array>({
		async start(controller) {
			const write = (event: QuestionSideStreamEvent) => {
				try {
					controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
				} catch {
					// stream closed
				}
			};
			write({ type: "thread", thread: nextThread });
			try {
				const result = await streamer({
					engine: resolved.engine,
					instructions,
					turns,
					signal,
					onText: (partial) => write({ type: "text", text: partial }),
				});
				if (result.outcome === "error") {
					write({ type: "error", error: result.errorMessage || "Could not answer right now." });
				} else if (result.text.trim()) {
					const reply: QuestionSideMessage = {
						id: newQuestionBankId("sm"),
						role: "assistant",
						text: result.text.trim(),
						at: new Date().toISOString(),
						model: `${resolved.engine.model.provider}:${resolved.engine.model.id}`,
					};
					const saved: QuestionSideThread = {
						questionId,
						messages: [...nextThread.messages, reply],
						updatedAt: reply.at,
					};
					writeQuestionSideThread(saved);
					write({ type: "done", thread: saved });
				} else {
					write({ type: "done", thread: nextThread });
				}
			} catch (err) {
				write({ type: "error", error: err instanceof Error ? err.message : "Could not answer right now." });
			} finally {
				try {
					controller.close();
				} catch {
					// already closed
				}
			}
		},
	});

	return new Response(body, {
		headers: {
			"Content-Type": "application/x-ndjson; charset=utf-8",
			"Cache-Control": "no-cache, no-transform",
			"X-Content-Type-Options": "nosniff",
		},
	});
}

// ─── 3. 1-click Practice session escalation ─────────────────────────────────

export interface PracticeEscalationPayload {
	title: string;
	propositions: Array<{ id: string; name: string; statement: string }>;
	openingPrompt: string;
}

export function buildPracticeEscalation(questionId: string): PracticeEscalationPayload {
	const bank = readBank();
	const question = bank.questions.find((q) => q.id === questionId);
	if (!question) throw new QuestionBankError("No such question.", 404);

	const nodesById = new Map(stores.graphStore.readNodes().map((n) => [n.id, n]));
	const propositions: Array<{ id: string; name: string; statement: string }> = [];
	for (const key of question.links) {
		const parsed = parseEntityKey(key);
		if (parsed?.kind === "graph") {
			const node = nodesById.get(parsed.propositionId);
			if (node) propositions.push({ id: node.id, name: node.name, statement: node.statement });
		}
	}

	const topicName = question.topicId ? bank.topics.find((t) => t.id === question.topicId)?.name : undefined;
	const history = attemptsOf(questionId);
	const latest = history[history.length - 1];
	const missNote = latest && latest.outcome !== "correct"
		? `I just ${latest.outcome === "partial" ? "partially solved" : "missed"} this question${latest.missClass ? ` (${latest.missClass})` : ""}.`
		: "I want to strengthen the reasoning behind this question.";

	const title = topicName ? `Practice: ${topicName}` : `Practice: ${question.stem.replace(/\s+/g, " ").slice(0, 60)}`;
	const openingPrompt = [
		missNote,
		"",
		"Question from my Question Bank:",
		question.stem.slice(0, 1_500),
		"",
		"Help me drill the underlying idea with fresh problems (do not just repeat this exact question).",
	].join("\n");

	return { title, propositions, openingPrompt };
}
