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
import { mutateBank, readAttempts, readBank } from "./store.ts";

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
 * Heal previously captured session questions whose MCQ options or correct-answer
 * key were corrupted by the pre-fix shuffled-index capture bug. Preserves id,
 * topicId, flagged, archived, and createdAt. Idempotent; no model calls.
 */
export function repairCapturedQuestionsForChat(
	chatId: string,
	deps: QuestionBankDeps = DEFAULT_QUESTION_BANK_DEPS,
): number {
	const chat = stores.chatStore.getChat(chatId);
	if (!chat) return 0;
	const graphNodes = stores.graphStore.readNodes();
	const bank = readBank();
	const candidates = bank.questions.filter(
		(q) => q.origin === "captured" && q.source?.chatId === chatId && Boolean(q.source.callId),
	);
	if (candidates.length === 0) return 0;

	const fixes = new Map<string, ReturnType<typeof captureDraftFromSession>>();
	for (const existing of candidates) {
		const callId = existing.source?.callId;
		if (!callId) continue;
		const rebuilt = captureDraftFromSession(chat, callId, graphNodes, {
			topicId: existing.topicId,
			extraTags: existing.tags.includes("session-mistake") ? ["session-mistake"] : undefined,
		});
		if (!rebuilt.ok) continue;
		const draft = rebuilt.draft;
		if (draft.kind !== "mcq" || !draft.options?.length) continue;

		const existingCorrectText = existing.kind === "mcq"
			? existing.options?.find((o) => o.correct)?.text
			: undefined;
		const rebuiltCorrectText = draft.options.find((o) => o.correct)?.text;
		const needsRepair =
			existing.kind !== "mcq" ||
			existingCorrectText !== rebuiltCorrectText ||
			/\\n(?![a-z])/.test(existing.stem) ||
			(existing.commentary !== undefined && /\\n(?![a-z])/.test(existing.commentary));
		if (needsRepair) fixes.set(existing.id, rebuilt);
	}
	if (fixes.size === 0) return 0;

	const nowIso = new Date(deps.now()).toISOString();
	return mutateBank((store) => {
		let repaired = 0;
		for (let i = 0; i < store.questions.length; i++) {
			const q = store.questions[i]!;
			const built = fixes.get(q.id);
			if (!built || !built.ok) continue;
			store.questions[i] = {
				...q,
				kind: built.draft.kind,
				stem: built.draft.stem,
				options: built.draft.options,
				commentary: built.draft.commentary ?? q.commentary,
				updatedAt: nowIso,
			};
			repaired += 1;
		}
		return repaired;
	});
}

function normalizeStemKey(stem: string): string {
	return stem.replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * Heal and deduplicate captured session questions whose `source.callId` was
 * silently stripped by the legacy 64-char `ID_RE` bug (e.g. OpenAI Responses
 * `call_...|fc_...` ids). Restores canonical `callId`s from the chat when
 * available, keeps the copy with attempts/notes/Anki links (or earliest
 * createdAt), and cleans notebook references. Idempotent; no model calls.
 */
export function deduplicateCapturedQuestionsForChat(
	chatId?: string,
	deps: QuestionBankDeps = DEFAULT_QUESTION_BANK_DEPS,
): { removed: number; restoredCallIds: number } {
	const bank = readBank();
	const captured = bank.questions.filter(
		(q) => q.origin === "captured" && q.source?.chatId && (!chatId || q.source.chatId === chatId),
	);
	if (captured.length === 0) return { removed: 0, restoredCallIds: 0 };

	// Fast exit: nothing missing callId and no duplicate (chatId, callId) pairs.
	const quickSeen = new Set<string>();
	let needsWork = false;
	for (const q of captured) {
		const cid = q.source?.callId;
		if (!cid) {
			needsWork = true;
			break;
		}
		const k = `${q.source!.chatId}:${cid}`;
		if (quickSeen.has(k)) {
			needsWork = true;
			break;
		}
		quickSeen.add(k);
	}
	if (!needsWork) return { removed: 0, restoredCallIds: 0 };

	const graphNodes = stores.graphStore.readNodes();
	const chatIds = [...new Set(captured.map((q) => q.source!.chatId!))];
	const stemToCallIdByChat = new Map<string, Map<string, string>>();
	for (const cid of chatIds) {
		const chat = stores.chatStore.getChat(cid);
		if (!chat) continue;
		const map = new Map<string, string>();
		const mistakeCalls = sessionMistakeCallIds(chat, graphNodes);
		for (const callId of mistakeCalls) {
			const built = captureDraftFromSession(chat, callId, graphNodes);
			if (!built.ok) continue;
			const key = normalizeStemKey(built.draft.stem);
			if (!map.has(key)) map.set(key, built.canonicalCallId);
		}
		stemToCallIdByChat.set(cid, map);
	}

	const attemptedIds = new Set(readAttempts().map((a) => a.questionId));
	const nowIso = new Date(deps.now()).toISOString();

	return mutateBank((store) => {
		const groups = new Map<string, { resolvedCallId?: string; items: QuestionRecord[] }>();
		for (const q of store.questions) {
			if (q.origin !== "captured" || !q.source?.chatId) continue;
			if (chatId && q.source.chatId !== chatId) continue;
			const stemKey = normalizeStemKey(q.stem);
			const restoredCallId = q.source.callId ?? stemToCallIdByChat.get(q.source.chatId)?.get(stemKey);
			const groupKey = restoredCallId
				? `${q.source.chatId}:call:${restoredCallId}`
				: `${q.source.chatId}:stem:${stemKey}|${[...q.links].sort().join(",")}`;
			const existing = groups.get(groupKey);
			if (existing) {
				existing.items.push(q);
				if (!existing.resolvedCallId && restoredCallId) existing.resolvedCallId = restoredCallId;
			} else {
				groups.set(groupKey, { resolvedCallId: restoredCallId, items: [q] });
			}
		}

		const score = (q: QuestionRecord): number =>
			(attemptedIds.has(q.id) ? 1000 : 0) +
			(q.ankiCardId ? 100 : 0) +
			(q.note ? 50 : 0) +
			(q.verified ? 25 : 0) +
			(q.flagged ? 10 : 0) +
			(q.source?.callId ? 5 : 0);

		const duplicateToKeeper = new Map<string, string>();
		let restoredCallIds = 0;

		for (const { resolvedCallId, items } of groups.values()) {
			items.sort((a, b) => score(b) - score(a) || a.createdAt.localeCompare(b.createdAt));
			const keeper = items[0]!;
			let keeperChanged = false;
			if (resolvedCallId && keeper.source && !keeper.source.callId) {
				keeper.source = { ...keeper.source, callId: resolvedCallId };
				restoredCallIds += 1;
				keeperChanged = true;
			}
			for (let i = 1; i < items.length; i++) {
				const dup = items[i]!;
				duplicateToKeeper.set(dup.id, keeper.id);
				for (const tag of dup.tags) {
					if (!keeper.tags.includes(tag) && keeper.tags.length < 12) {
						keeper.tags.push(tag);
						keeperChanged = true;
					}
				}
				for (const link of dup.links) {
					if (!keeper.links.includes(link) && keeper.links.length < 12) {
						keeper.links.push(link);
						keeperChanged = true;
					}
				}
			}
			if (keeperChanged) keeper.updatedAt = nowIso;
		}

		if (duplicateToKeeper.size === 0 && restoredCallIds === 0) {
			return { removed: 0, restoredCallIds: 0 };
		}

		if (duplicateToKeeper.size > 0) {
			store.questions = store.questions.filter((q) => !duplicateToKeeper.has(q.id));
			for (const nb of store.notebooks) {
				let changed = false;
				const nextIds: string[] = [];
				const seen = new Set<string>();
				for (const id of nb.questionIds) {
					const mapped = duplicateToKeeper.get(id) ?? id;
					if (mapped !== id) changed = true;
					if (seen.has(mapped)) {
						changed = true;
						continue;
					}
					seen.add(mapped);
					nextIds.push(mapped);
				}
				if (changed) {
					nb.questionIds = nextIds;
					nb.updatedAt = nowIso;
				}
			}
		}

		return { removed: duplicateToKeeper.size, restoredCallIds };
	});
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
	deduplicateCapturedQuestionsForChat(chatId, deps);
	repairCapturedQuestionsForChat(chatId, deps);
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
