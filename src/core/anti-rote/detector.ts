/**
 * Anti-Rote Morphing detectors (fork, Wave 3 — Pillar 3.4c,
 * docs/wave3-synthesis-and-transfer.md):
 *
 * Pure, zero-token detectors that flag mature items (S >= 14d or S >= 45d)
 * at risk of surface-cue memorization across both:
 *  - Flashcards (Proposition -> Cues with FSRS-6 stability);
 *  - Question Bank (QuestionRecord + QuestionAttempt + mastery stability).
 */

import { questionEntityKeys, type QuestionAttempt, type QuestionRecord } from "../questions/contract.ts";

export const ANTI_ROTE_MILESTONES = [14, 45] as const;
export type AntiRoteMilestone = (typeof ANTI_ROTE_MILESTONES)[number];

export const ANTI_ROTE_TAG = "anti-rote-variant";

export interface FlashcardPropForRote {
	id: string;
	name: string;
	archived?: boolean;
	origin?: string;
	schedule: { state: number; stability: number };
	cues: ReadonlyArray<{ id: string; deleted?: boolean }>;
}

export interface FlashcardReviewForRote {
	propositionId: string;
	cueId: string;
	rating: number;
}

export interface FlashcardRoteCandidate {
	propositionId: string;
	name: string;
	stabilityDays: number;
	milestone: AntiRoteMilestone;
	activeCueCount: number;
	goodOrEasyCount: number;
	maxCueReviews: number;
	reason: string;
}

/**
 * Detect mature Flashcard propositions (FSRS Review state = 2, S >= 14d or 45d)
 * with >= 3 Good/Easy reviews and cue saturation (fewer than 3 active cues at
 * 14d, fewer than 4 at 45d, or any single cue reviewed >= 4 times).
 */
export function detectFlashcardRoteRisk(
	propositions: readonly FlashcardPropForRote[],
	reviews: readonly FlashcardReviewForRote[],
): FlashcardRoteCandidate[] {
	const goodByProp = new Map<string, number>();
	const countByCue = new Map<string, number>();
	for (const r of reviews) {
		if (r.rating >= 3) {
			goodByProp.set(r.propositionId, (goodByProp.get(r.propositionId) ?? 0) + 1);
		}
		countByCue.set(r.cueId, (countByCue.get(r.cueId) ?? 0) + 1);
	}

	const out: FlashcardRoteCandidate[] = [];
	for (const p of propositions) {
		if (p.archived) continue;
		if (p.schedule.state !== 2) continue;
		const stabilityDays = Number(p.schedule.stability);
		if (!Number.isFinite(stabilityDays) || stabilityDays < 14) continue;

		const goodOrEasyCount = goodByProp.get(p.id) ?? 0;
		if (goodOrEasyCount < 3) continue;

		const activeCues = p.cues.filter((c) => !c.deleted);
		const activeCueCount = activeCues.length;
		if (activeCueCount === 0) continue;

		const milestone: AntiRoteMilestone = stabilityDays >= 45 ? 45 : 14;
		const cueTarget = milestone === 45 ? 4 : 3;
		const maxCueReviews = activeCues.reduce((max, c) => Math.max(max, countByCue.get(c.id) ?? 0), 0);
		const saturated = activeCueCount < cueTarget || maxCueReviews >= 4;
		if (!saturated) continue;

		const reason =
			activeCueCount < cueTarget
				? `S=${Math.round(stabilityDays)}d with only ${activeCueCount} active ${activeCueCount === 1 ? "cue" : "cues"}`
				: `S=${Math.round(stabilityDays)}d and a single cue reviewed ${maxCueReviews}×`;
		out.push({
			propositionId: p.id,
			name: p.name,
			stabilityDays: Math.round(stabilityDays * 10) / 10,
			milestone,
			activeCueCount,
			goodOrEasyCount,
			maxCueReviews,
			reason,
		});
	}

	return out.sort((a, b) => b.stabilityDays - a.stabilityDays);
}

export interface BankRoteCandidate {
	questionId: string;
	milestone: AntiRoteMilestone;
	stabilityDays: number;
	correctCount: number;
	reason: string;
}

/**
 * Detect Question Bank items whose linked topic/entity is mature (S >= 14d or 45d),
 * answered correctly >= 2 times, and with no unanswered morphed variant yet.
 */
export function detectBankRoteRisk(
	questions: readonly QuestionRecord[],
	attempts: readonly QuestionAttempt[],
	stabilityByEntityKey: ReadonlyMap<string, number>,
): BankRoteCandidate[] {
	const attemptsByQuestion = new Map<string, number>();
	const correctByQuestion = new Map<string, number>();
	for (const a of attempts) {
		attemptsByQuestion.set(a.questionId, (attemptsByQuestion.get(a.questionId) ?? 0) + 1);
		if (a.outcome === "correct") {
			correctByQuestion.set(a.questionId, (correctByQuestion.get(a.questionId) ?? 0) + 1);
		}
	}

	const hasUnansweredChild = new Set<string>();
	for (const q of questions) {
		if (q.archived || !q.variantOf) continue;
		if ((attemptsByQuestion.get(q.id) ?? 0) === 0) {
			hasUnansweredChild.add(q.variantOf);
		}
	}

	const out: BankRoteCandidate[] = [];
	for (const q of questions) {
		if (q.archived) continue;
		if (hasUnansweredChild.has(q.id)) continue;

		const correctCount = correctByQuestion.get(q.id) ?? 0;
		if (correctCount < 2) continue;

		let maxStability = 0;
		for (const key of questionEntityKeys(q)) {
			const s = stabilityByEntityKey.get(key) ?? 0;
			if (s > maxStability) maxStability = s;
		}
		if (maxStability < 14) continue;

		const milestone: AntiRoteMilestone = maxStability >= 45 ? 45 : 14;
		out.push({
			questionId: q.id,
			milestone,
			stabilityDays: Math.round(maxStability * 10) / 10,
			correctCount,
			reason: `Answered right ${correctCount}× with S=${Math.round(maxStability)}d`,
		});
	}

	return out.sort((a, b) => b.stabilityDays - a.stabilityDays);
}
