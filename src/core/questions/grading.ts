/**
 * Grading a bank answer and turning it into mastery evidence (fork feature,
 * docs/questions-and-mastery.md). Pure and browser-safe: the runner shows
 * the same verdict the server records.
 *
 *  - Multiple choice and true/false grade themselves; a wrong option's
 *    diagnostic miss class becomes the attempt's.
 *  - An open answer is graded by the learner against the solution
 *    (correct, partial or incorrect, with an optional miss class).
 *  - "I don't know" is a miss.
 *  - A triage item's answer (or any answer in a triage sprint) carries its
 *    subtype: the ledger takes it as light evidence (triage.ts).
 */

import { clipMasteryLabel, MASTERY_ELAPSED_MS_MAX, type MasteryEventDraft } from "../mastery/contract.ts";
import type { MissClass } from "../evidence.ts";
import {
	questionEntityKeys,
	type QuestionAnswer,
	type QuestionAttempt,
	type QuestionOutcome,
	type QuestionRecord,
	type QuestionSelfGrade,
} from "./contract.ts";

export type GradeResult =
	| { ok: true; outcome: QuestionOutcome; gradedBy: "auto" | "self"; missClass?: MissClass }
	| { ok: false; error: string };

/** The verdict on an answer; open answers need the learner's grade. */
export function gradeAnswer(question: QuestionRecord, answer: QuestionAnswer, selfGrade?: QuestionSelfGrade): GradeResult {
	if (answer.kind === "dontKnow") return { ok: true, outcome: "incorrect", gradedBy: "auto" };
	if (answer.kind !== question.kind) return { ok: false, error: "The answer does not match the question's type." };
	if (answer.kind === "mcq") {
		const option = question.options?.find((candidate) => candidate.id === answer.optionId);
		if (!option) return { ok: false, error: "No such option." };
		if (option.correct) return { ok: true, outcome: "correct", gradedBy: "auto" };
		return { ok: true, outcome: "incorrect", gradedBy: "auto", ...(option.missClass ? { missClass: option.missClass } : {}) };
	}
	if (answer.kind === "tf") {
		if (!question.tf) return { ok: false, error: "The question has no answer key." };
		if (answer.value === question.tf.answer) return { ok: true, outcome: "correct", gradedBy: "auto" };
		return { ok: true, outcome: "incorrect", gradedBy: "auto", ...(question.tf.missClass ? { missClass: question.tf.missClass } : {}) };
	}
	if (!selfGrade) return { ok: false, error: "Grade your answer against the solution." };
	return {
		ok: true,
		outcome: selfGrade.outcome,
		gradedBy: "self",
		...(selfGrade.missClass && selfGrade.outcome !== "correct" ? { missClass: selfGrade.missClass } : {}),
	};
}

/** The right option's id (multiple choice). */
export function correctOptionId(question: QuestionRecord): string | undefined {
	return question.options?.find((option) => option.correct)?.id;
}

/** The ledger evidence for an attempt, or null when the question counts
 *  for no topic or link. The dedupe key is the attempt's: a regrade
 *  replaces the evidence. */
export function masteryDraftOfAttempt(question: QuestionRecord, attempt: QuestionAttempt): MasteryEventDraft | null {
	const entityKeys = questionEntityKeys(question);
	if (entityKeys.length === 0) return null;
	const dontKnow = attempt.answer.kind === "dontKnow";
	const label = clipMasteryLabel(question.stem);
	const hintsTotal = question.hints.length;
	return {
		dedupeKey: `questions:${attempt.id}`,
		at: attempt.at,
		source: "questions",
		entityKeys,
		outcome: attempt.outcome,
		mixedContext: attempt.mixedContext && !attempt.topicRevealed,
		format: question.kind,
		...(question.kind === "open" ? { reasoning: true } : {}),
		...(question.rung ? { rung: question.rung } : {}),
		...(attempt.hintsRevealed > 0 ? { hintsRevealed: attempt.hintsRevealed } : {}),
		...(hintsTotal > 0 ? { hintsTotal } : {}),
		...(attempt.glossaryReveals > 0 ? { glossaryReveals: attempt.glossaryReveals } : {}),
		...(attempt.topicRevealed ? { givenAway: true } : {}),
		...(attempt.confidence && !dontKnow ? { confidenceBand: attempt.confidence } : {}),
		...(dontKnow ? { dontKnow: true } : {}),
		...(attempt.missClass ? { missClass: attempt.missClass } : {}),
		ref: { questionId: question.id, attemptId: attempt.id, runId: attempt.runId },
		...(label ? { label } : {}),
		...(elapsedMsOfAttempt(attempt) !== undefined ? { elapsedMs: elapsedMsOfAttempt(attempt) } : {}),
		...triageSubtypeOf(question, attempt),
		...(attempt.autopsy && attempt.outcome !== "correct" ? { autopsy: attempt.autopsy } : {}),
	};
}

/** The triage subtype the evidence carries: the question's, or, for an
 *  item answered in a triage sprint without one, `first_move`. */
function triageSubtypeOf(question: Pick<QuestionRecord, "triage">, attempt: Pick<QuestionAttempt, "mode">): Pick<MasteryEventDraft, "triageSubtype"> {
	if (question.triage) return { triageSubtype: question.triage.subtype };
	return attempt.mode === "triage" ? { triageSubtype: "first_move" } : {};
}

/** The attempt's answer time as the ledger keeps it (a whole number of ms,
 *  at most an hour), or undefined when it was not timed. */
export function elapsedMsOfAttempt(attempt: Pick<QuestionAttempt, "elapsedMs">): number | undefined {
	const elapsedMs = attempt.elapsedMs;
	if (typeof elapsedMs !== "number" || !Number.isFinite(elapsedMs) || elapsedMs <= 0) return undefined;
	return Math.min(MASTERY_ELAPSED_MS_MAX, Math.round(elapsedMs));
}
