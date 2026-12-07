/**
 * A finished run's report (fork feature, docs/questions-and-mastery.md):
 * answered, skipped and graded counts, time, results by topic and the
 * mastery changes the run's answers caused; a triage sprint adds its
 * perceptual metrics (triage.ts). Pure and browser-safe.
 */

import type { MasteryDirection, MasteryStage, MasteryTransition } from "../mastery/contract.ts";
import type { QuestionAttempt, QuestionRecord, QuestionRun } from "./contract.ts";
import { primaryKeyOf } from "./challenge.ts";
import { buildTriageMetrics, type TriageRunMetrics } from "./triage.ts";
import { errorHuntFalsePositiveRate } from "./error-hunt.ts";

export interface QuestionRunTopicResult {
	key: string;
	title: string;
	answered: number;
	correct: number;
	partial: number;
	incorrect: number;
}

export interface QuestionRunTransition {
	entityKey: string;
	title: string;
	from: MasteryStage;
	to: MasteryStage;
	direction: MasteryDirection;
	reason: MasteryTransition["reason"];
	questionId?: string;
}

export interface QuestionRunReport {
	total: number;
	answered: number;
	/** Not answered (exams) or not reached. */
	skipped: number;
	/** Open exam answers still waiting for the learner's grade. */
	pendingGrade: number;
	correct: number;
	partial: number;
	incorrect: number;
	totalElapsedMs: number;
	meanElapsedMs: number | null;
	byTopic: QuestionRunTopicResult[];
	transitions: QuestionRunTransition[];
	/** A triage sprint's perceptual metrics. */
	triage?: TriageRunMetrics;
	/** Fork, Wave 2 (docs/deep-rigor.md): the run's graded error hunts, the
	 *  breaks located, and the false alarms on solid solutions. */
	errorHunts?: QuestionRunErrorHunts;
}

export interface QuestionRunErrorHunts {
	answered: number;
	/** First breaks found, or solid solutions declared solid. */
	located: number;
	/** Hunts on solid solutions (the false-positive rate's denominator). */
	solid: number;
	/** Solid solutions the learner flagged as broken. */
	falsePositives: number;
}

/** The run's last attempt per question. */
export function runAttempts(run: Pick<QuestionRun, "id">, attempts: readonly QuestionAttempt[]): Map<string, QuestionAttempt> {
	const out = new Map<string, QuestionAttempt>();
	for (const attempt of attempts) {
		if (attempt.runId !== run.id) continue;
		const prior = out.get(attempt.questionId);
		if (!prior || prior.at <= attempt.at) out.set(attempt.questionId, attempt);
	}
	return out;
}

export function buildRunReport(
	run: QuestionRun,
	questions: ReadonlyMap<string, QuestionRecord>,
	attempts: readonly QuestionAttempt[],
	transitions: readonly MasteryTransition[],
	titleOf: (key: string) => string,
): QuestionRunReport {
	const own = runAttempts(run, attempts);
	const report: QuestionRunReport = {
		total: run.questionIds.length,
		answered: 0,
		skipped: 0,
		pendingGrade: 0,
		correct: 0,
		partial: 0,
		incorrect: 0,
		totalElapsedMs: 0,
		meanElapsedMs: null,
		byTopic: [],
		transitions: [],
	};
	const topics = new Map<string, QuestionRunTopicResult>();
	for (const questionId of run.questionIds) {
		const attempt = own.get(questionId);
		if (!attempt) {
			if (run.drafts?.[questionId]) report.pendingGrade += 1;
			else report.skipped += 1;
			continue;
		}
		report.answered += 1;
		report[attempt.outcome] += 1;
		report.totalElapsedMs += attempt.elapsedMs;
		const question = questions.get(questionId);
		const key = question ? primaryKeyOf(question) : `question:${questionId}`;
		const topic = topics.get(key) ?? { key, title: question ? titleOf(key) : "Deleted question", answered: 0, correct: 0, partial: 0, incorrect: 0 };
		topic.answered += 1;
		topic[attempt.outcome] += 1;
		topics.set(key, topic);
	}
	report.meanElapsedMs = report.answered > 0 ? Math.round(report.totalElapsedMs / report.answered) : null;
	if (run.mode === "triage") {
		const triage = buildTriageMetrics(run, questions, own);
		if (triage) report.triage = triage;
	}
	const hunts = [...own.values()].flatMap((attempt) => (attempt.errorHunt ? [attempt.errorHunt] : []));
	if (hunts.length > 0) {
		const rate = errorHuntFalsePositiveRate(hunts);
		report.errorHunts = {
			answered: hunts.length,
			located: hunts.filter((hunt) => hunt.located).length,
			solid: rate?.solid ?? 0,
			falsePositives: rate?.falsePositives ?? 0,
		};
	}
	report.byTopic = [...topics.values()].sort((a, b) => b.incorrect + b.partial - (a.incorrect + a.partial) || a.title.localeCompare(b.title));
	const eventQuestion = new Map<string, string>();
	for (const attempt of own.values()) if (attempt.masteryEventId) eventQuestion.set(attempt.masteryEventId, attempt.questionId);
	report.transitions = transitions
		.filter((transition) => eventQuestion.has(transition.eventId))
		.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))
		.map((transition) => ({
			entityKey: transition.entityKey,
			title: titleOf(transition.entityKey),
			from: transition.from,
			to: transition.to,
			direction: transition.direction,
			reason: transition.reason,
			questionId: eventQuestion.get(transition.eventId),
		}));
	return report;
}
