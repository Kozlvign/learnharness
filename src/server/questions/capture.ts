/**
 * Server-side capture of questions from Teaching & Practice sessions
 * (fork feature, docs/questions-and-mastery.md — M3).
 *
 *  - captureQuestionFromSession: 1-click capture (idempotent by chatId+callId).
 *  - capturedCallsForChat: returns { [callId]: questionId } for live chat badges.
 *  - autoCaptureSessionMistakes: background capture of missed checks / struggled
 *    practice problems when `settings.autoCaptureMistakes` is on.
 */

import { captureDraftFromSession, isCapturedFromCall, sessionMistakeCallIds } from "../../core/questions/capture.ts";
import { newQuestionBankId, type QuestionRecord } from "../../core/questions/contract.ts";
import { stores } from "../stores.ts";
import { createQuestionsBatch, DEFAULT_QUESTION_BANK_DEPS, QuestionBankError, type QuestionBankDeps } from "./bank.ts";
import { mutateBank, readBank } from "./store.ts";

const AUTO_MISTAKES_NOTEBOOK_NAME = "Session mistakes";

export interface CaptureOutcome {
	question: QuestionRecord;
	alreadyExisted: boolean;
}

/** Find or create the "Session mistakes" notebook used by auto-capture. */
function ensureMistakesNotebook(at: string): string {
	const existing = readBank().notebooks.find((n) => n.name.toLowerCase() === AUTO_MISTAKES_NOTEBOOK_NAME.toLowerCase());
	if (existing) return existing.id;
	return mutateBank((bank) => {
		const again = bank.notebooks.find((n) => n.name.toLowerCase() === AUTO_MISTAKES_NOTEBOOK_NAME.toLowerCase());
		if (again) return again.id;
		const created = { id: newQuestionBankId("nb"), name: AUTO_MISTAKES_NOTEBOOK_NAME, questionIds: [], createdAt: at, updatedAt: at };
		bank.notebooks.push(created);
		return created.id;
	});
}

/** 1-click capture of one teach or practice call into the bank (idempotent). */
export function captureQuestionFromSession(
	input: { chatId: string; callId: string; topicId?: string; notebookId?: string },
	deps: QuestionBankDeps = DEFAULT_QUESTION_BANK_DEPS,
): CaptureOutcome {
	const chat = stores.chatStore.getChat(input.chatId);
	if (!chat) throw new QuestionBankError("Session not found.", 404);
	const graphNodes = stores.graphStore.readNodes();
	const built = captureDraftFromSession(chat, input.callId, graphNodes, { topicId: input.topicId });
	if (!built.ok) throw new QuestionBankError(built.error, 400);

	const bank = readBank();
	const existing = bank.questions.find((q) => isCapturedFromCall(q, chat.id, built.canonicalCallId));
	if (existing) {
		if (input.notebookId) {
			mutateBank((store) => {
				const nb = store.notebooks.find((n) => n.id === input.notebookId);
				if (nb && !nb.questionIds.includes(existing.id)) {
					nb.questionIds.push(existing.id);
					nb.updatedAt = new Date(deps.now()).toISOString();
				}
			});
		}
		return { question: existing, alreadyExisted: true };
	}

	const [created] = createQuestionsBatch([built.draft], deps, { notebookId: input.notebookId });
	return { question: created!, alreadyExisted: false };
}

/** Map of callId → questionId for questions already saved from `chatId` (includes paired conclude callIds in practice). */
export function capturedCallsForChat(chatId: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const q of readBank().questions) {
		if (q.source?.chatId === chatId && q.source.callId) {
			out[q.source.callId] = q.id;
		}
	}
	if (Object.keys(out).length > 0) {
		const chat = stores.chatStore.getChat(chatId);
		if (chat?.kind === "practice") {
			const openProblems: string[] = [];
			for (const msg of chat.messages) {
				if (msg.role !== "assistant" || !Array.isArray(msg.content)) continue;
				for (const block of msg.content) {
					if (block.type !== "toolCall") continue;
					if (block.name === "problem") openProblems.push(block.id);
					else if (block.name === "conclude") {
						const probId = openProblems.pop();
						if (probId && out[probId]) out[block.id] = out[probId];
					}
				}
			}
		}
	}
	return out;
}

/**
 * Capture every newly missed check or struggled practice problem in `chatId`
 * into the bank + "Session mistakes" notebook. Idempotent; makes no model calls.
 */
export function autoCaptureSessionMistakes(
	chatId: string,
	deps: QuestionBankDeps = DEFAULT_QUESTION_BANK_DEPS,
): QuestionRecord[] {
	const chat = stores.chatStore.getChat(chatId);
	if (!chat) return [];
	const graphNodes = stores.graphStore.readNodes();
	const callIds = sessionMistakeCallIds(chat, graphNodes);
	if (callIds.length === 0) return [];

	const bank = readBank();
	const drafts = [];
	for (const callId of callIds) {
		const built = captureDraftFromSession(chat, callId, graphNodes, { extraTags: ["session-mistake"] });
		if (!built.ok) continue;
		if (bank.questions.some((q) => isCapturedFromCall(q, chat.id, built.canonicalCallId))) continue;
		drafts.push(built.draft);
	}
	if (drafts.length === 0) return [];

	const notebookId = ensureMistakesNotebook(new Date(deps.now()).toISOString());
	return createQuestionsBatch(drafts, deps, { notebookId });
}
