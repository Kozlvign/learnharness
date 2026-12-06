/**
 * Live zero-token personal insights and staleness detection for Study Sheets
 * (fork feature, docs/study-sheets.md — Wave 1 Phase 6).
 *
 * Reads the cached Mastery Ledger (following canonical bridges plan ↔ graph ↔
 * topic), cached Question Bank attempts (for AI `firstBreak` / chosen wrong
 * distractors), and the node's provenance sessions to compute:
 *  - `personalInsights`: stage, freshness, open gaps, leech count, miss-class
 *    profile, concrete personal pitfalls, and reappearances across sessions.
 *  - `updateAvailable`: whether new sessions, worked examples, or personal
 *    pitfalls arrived since the current ready sheet was generated.
 */
import type { ChatRecord } from "../../core/contracts/chat.ts";
import type { GraphNode } from "../../core/contracts/graph.ts";
import type { MissClass } from "../../core/evidence.ts";
import {
	confidenceBandOf,
	graphEntityKey,
	stageRank,
	type MasteryEvent,
	type MasteryStage,
} from "../../core/mastery/contract.ts";
import { computeFreshness } from "../../core/mastery/freshness.ts";
import type { MasteryLedgerView } from "../../core/mastery/views.ts";
import type { QuestionAttempt, QuestionRecord } from "../../core/questions/contract.ts";
import { messageAnchorId } from "../../core/session-navigation.ts";
import type {
	StudySheetPersonalInsights,
	StudySheetPersonalPitfall,
	StudySheetRecord,
	StudySheetReappearance,
	StudySheetUpdateAvailable,
} from "../../core/study-sheets/contract.ts";
import { failedWorkedExampleCallIds, workedExamplesOfMessage } from "../../core/worked-example.ts";

const PERSONAL_PITFALLS_MAX = 8;

export interface StudySheetInsightsDeps {
	nowMs?: number;
	ledger: MasteryLedgerView | null;
	attempts: readonly QuestionAttempt[];
	questions: readonly QuestionRecord[];
	getChat: (chatId: string) => ChatRecord | null;
}

/** Distinct live session chats in a node's provenance (in provenance order). */
export function liveProvenanceChats(
	node: Pick<GraphNode, "provenance">,
	getChat: (chatId: string) => ChatRecord | null,
): Array<{ chat: ChatRecord; messageId: string }> {
	const seen = new Set<string>();
	const out: Array<{ chat: ChatRecord; messageId: string }> = [];
	for (const point of node.provenance) {
		if (!point.chatId || point.chatId.startsWith("src_") || seen.has(point.chatId)) continue;
		const chat = getChat(point.chatId);
		if (!chat) continue;
		seen.add(point.chatId);
		out.push({ chat, messageId: point.messageId || "" });
	}
	return out;
}

/** Total accepted worked examples across a node's live provenance sessions. */
export function countWorkedExamplesForNode(
	node: Pick<GraphNode, "provenance">,
	getChat: (chatId: string) => ChatRecord | null,
): number {
	let count = 0;
	for (const { chat } of liveProvenanceChats(node, getChat)) {
		const failed = failedWorkedExampleCallIds(chat.messages);
		for (const msg of chat.messages) {
			count += workedExamplesOfMessage(msg, failed).length;
		}
	}
	return count;
}

function isOverconfidentMiss(event: MasteryEvent): boolean {
	if (event.outcome !== "incorrect") return false;
	if (event.confidenceBand === "certain") return true;
	if (typeof event.confidence === "number" && confidenceBandOf(event.confidence) === "certain") return true;
	return false;
}

function attemptDetailText(attempt: QuestionAttempt, questionById: ReadonlyMap<string, QuestionRecord>): string | undefined {
	const firstBreak = attempt.aiFeedback?.firstBreak?.trim();
	if (firstBreak) return firstBreak;
	const q = questionById.get(attempt.questionId);
	if (!q) return undefined;
	if (attempt.answer.kind === "mcq" && q.options) {
		const opt = q.options.find((o) => o.id === (attempt.answer as { optionId: string }).optionId);
		if (opt && !opt.correct && opt.explanation?.trim()) return opt.explanation.trim();
	}
	if (attempt.answer.kind === "tf" && q.tf?.explanation?.trim()) {
		return q.tf.explanation.trim();
	}
	return undefined;
}

/** Deterministic zero-token personal insights for one graph proposition. */
export function buildStudySheetPersonalInsights(
	node: GraphNode,
	sheet: StudySheetRecord | null,
	deps: StudySheetInsightsDeps,
): StudySheetPersonalInsights {
	const nowMs = deps.nowMs ?? Date.now();
	const graphKey = graphEntityKey(node.id);
	const ledger = deps.ledger;

	const relatedKeys = new Set<string>([graphKey]);
	if (ledger?.bridges) {
		for (const eq of ledger.bridges.equivalents.get(graphKey) ?? []) {
			relatedKeys.add(eq.key);
		}
	}

	// Best available stage/freshness across the proposition and its canonical equivalents,
	// preferring the graph entity itself when it has evidence.
	const graphState = ledger?.states.get(graphKey);
	let primaryState = graphState;
	if (!primaryState || primaryState.stage === "not_started") {
		for (const key of relatedKeys) {
			const candidate = ledger?.states.get(key);
			if (!candidate) continue;
			if (!primaryState || stageRank(candidate.stage) > stageRank(primaryState.stage)) {
				primaryState = candidate;
			}
		}
	}

	const stage: MasteryStage = primaryState?.stage ?? "not_started";
	const freshness = primaryState ? (computeFreshness(primaryState, nowMs)?.state ?? null) : null;

	const openGaps = new Set<string>();
	const missClasses: Partial<Record<MissClass, number>> = {};
	let leechCount = 0;
	let overconfidentMisses = 0;

	for (const key of relatedKeys) {
		const st = ledger?.states.get(key);
		if (!st) continue;
		for (const gap of st.openGaps) openGaps.add(gap);
		if (st.leechAt) leechCount = Math.max(leechCount, st.leechCount);
		overconfidentMisses += st.counts.overconfidentMisses;
		for (const [cls, n] of Object.entries(st.missClasses)) {
			if (typeof n === "number" && n > 0) {
				const k = cls as MissClass;
				missClasses[k] = (missClasses[k] ?? 0) + n;
			}
		}
	}

	// Gather concrete pitfalls from Mastery events + Question Bank attempts.
	const attemptById = new Map<string, QuestionAttempt>();
	for (const a of deps.attempts) attemptById.set(a.id, a);
	const questionById = new Map<string, QuestionRecord>();
	for (const q of deps.questions) questionById.set(q.id, q);

	const pitfalls: StudySheetPersonalPitfall[] = [];
	const seenPitfall = new Set<string>();

	const events: MasteryEvent[] = [];
	if (ledger) {
		const seenEventIds = new Set<string>();
		for (const ev of ledger.events) {
			if (!seenEventIds.has(ev.id) && ev.entityKeys.some((k) => relatedKeys.has(k))) {
				seenEventIds.add(ev.id);
				events.push(ev);
			}
		}
	}

	events.sort((a, b) => b.at.localeCompare(a.at));
	for (const ev of events) {
		if (ev.outcome !== "incorrect" && ev.outcome !== "partial") continue;
		const attempt = ev.ref?.attemptId ? attemptById.get(ev.ref.attemptId) : undefined;
		const firstBreak = attempt ? attemptDetailText(attempt, questionById) : undefined;
		const overconfident = isOverconfidentMiss(ev);
		// Skip bare careless slips unless they carry a concrete diagnostic note.
		if (ev.missClass === "careless" && !firstBreak && !overconfident) continue;
		const dedupe = `${ev.source}:${ev.missClass ?? ""}:${(firstBreak ?? ev.label ?? "").slice(0, 80).toLowerCase()}`;
		if (seenPitfall.has(dedupe)) continue;
		seenPitfall.add(dedupe);
		pitfalls.push({
			at: ev.at,
			source: ev.source,
			...(ev.missClass ? { missClass: ev.missClass } : {}),
			...(overconfident ? { overconfident: true } : {}),
			...(firstBreak ? { firstBreak } : {}),
			...(ev.label ? { label: ev.label } : {}),
		});
		if (pitfalls.length >= PERSONAL_PITFALLS_MAX) break;
	}

	// Reappearances: live sessions where this node appears beyond its original sheet sourceChatId.
	const liveChats = liveProvenanceChats(node, deps.getChat);
	const originChatId = sheet?.sourceChatId ?? liveChats[0]?.chat.id;
	const reappearances: StudySheetReappearance[] = [];
	for (const { chat, messageId } of liveChats) {
		if (chat.id === originChatId) continue;
		const hash = messageId ? `#${messageAnchorId(messageId)}` : "";
		reappearances.push({
			chatId: chat.id,
			title: chat.title || chat.id,
			href: `/chat/${encodeURIComponent(chat.id)}${hash}`,
		});
	}

	return {
		stage,
		freshness,
		openGaps: [...openGaps],
		leechCount,
		missClasses,
		overconfidentMisses,
		personalPitfalls: pitfalls,
		reappearances,
	};
}

/** Whether newer sessions, worked examples, or personal pitfalls arrived since
 *  the current ready sheet was written. Null when up to date or no ready sheet. */
export function computeStudySheetUpdateAvailable(
	sheet: StudySheetRecord | null,
	node: Pick<GraphNode, "provenance">,
	insights: StudySheetPersonalInsights,
	currentProvenanceCount: number,
	currentWorkedExamplesCount: number,
): StudySheetUpdateAvailable | null {
	if (!sheet || sheet.status !== "ready") return null;

	const newSessions =
		sheet.provenanceCountAtGeneration !== undefined
			? Math.max(0, currentProvenanceCount - sheet.provenanceCountAtGeneration)
			: insights.reappearances.length;

	const newExamples =
		sheet.workedExamplesCountAtGeneration !== undefined
			? Math.max(0, currentWorkedExamplesCount - sheet.workedExamplesCountAtGeneration)
			: 0;

	let newPitfalls = 0;
	if (sheet.pitfallsCountAtGeneration !== undefined) {
		newPitfalls = Math.max(0, insights.personalPitfalls.length - sheet.pitfallsCountAtGeneration);
	} else {
		// Legacy sheets without stamped counts: count concrete pitfalls recorded after generatedAt.
		newPitfalls = insights.personalPitfalls.filter((p) => p.at > sheet.generatedAt).length;
	}

	if (newSessions === 0 && newExamples === 0 && newPitfalls === 0) return null;
	return { newSessions, newExamples, newPitfalls };
}

/** One-line summary of a personal pitfall for the study-sheet writer prompt. */
export function formatPersonalPitfallForWriter(pitfall: StudySheetPersonalPitfall): string {
	const tags = [
		pitfall.source,
		pitfall.missClass,
		pitfall.overconfident ? "confident miss" : undefined,
	].filter(Boolean).join(", ");
	const body = pitfall.firstBreak
		? pitfall.label
			? `${pitfall.label} — break: ${pitfall.firstBreak}`
			: pitfall.firstBreak
		: pitfall.label ?? "missed check";
	return tags ? `[${tags}] ${body}` : body;
}
