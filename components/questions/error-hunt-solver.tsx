"use client";

/**
 * An error hunt in a /questions run (fork, Wave 2 — docs/deep-rigor.md,
 * EH1). Act 1 picks the first broken line (or declares the solution solid),
 * Act 2a names the fault's class; from rung 5 a picked line also asks for a
 * minimal counterexample and a minimal repair. "Check my pick" grades Acts
 * 1–2a at once — unless they are right at an open rung: then the reference
 * and the clean version open beside the learner's prose for an honest
 * self-grade (or the AI's). Every close shows the clean version.
 *
 * Controlled like the rest of the card: the runner owns the state and keys
 * (1–6 pick a line, S declares it solid; 7–9 stay the confidence keys).
 */
import { HostMarkdown } from "@/components/host-markdown";
import { Textarea } from "@/components/ui/textarea";
import {
	errorHuntAsksOpenActs,
	gradeErrorHuntAnswer,
	isEligibleForErrorHunt,
	type ErrorHuntPick,
	type MasteryStage,
	type QuestionAttempt,
	type QuestionRecord,
} from "@/src/core";
import { ErrorHuntPicker } from "./error-hunt-picker";
import { ErrorHuntLinesReview, ErrorHuntReference, ErrorHuntVerdict } from "./error-hunt-reveal";

/** The hunt's slice of the card state (question-card's CardState). */
export interface ErrorHuntCardState {
	huntPick?: ErrorHuntPick;
	huntCounterexample?: string;
	huntRepair?: string;
	solutionShown: boolean;
}

const bankMarkdown = (text: string) => <HostMarkdown text={text} />;

/** Whether this pick asks for the open acts (a line, at rung 5+). */
export function errorHuntNeedsProse(question: Pick<QuestionRecord, "rung">, pick: ErrorHuntPick): boolean {
	return pick.kind === "line" && errorHuntAsksOpenActs(question.rung);
}

/**
 * What "Check my pick" does: "compare" opens the reference for the open
 * acts' self-grade, "submit" sends an auto-graded pick; null while the pick
 * is incomplete (no pick, a line without its class, or missing prose).
 */
export function errorHuntNextStep(question: Pick<QuestionRecord, "errorHunt" | "rung">, state: Pick<ErrorHuntCardState, "huntPick" | "huntCounterexample" | "huntRepair">): "compare" | "submit" | null {
	const spec = question.errorHunt;
	const pick = state.huntPick;
	if (!spec || !pick || (pick.kind === "line" && !pick.category)) return null;
	if (errorHuntNeedsProse(question, pick) && !(state.huntCounterexample?.trim() || state.huntRepair?.trim())) return null;
	return gradeErrorHuntAnswer(spec, pick, question.rung).needsOpenGrade ? "compare" : "submit";
}

export function ErrorHuntSolver({
	question,
	state,
	onChange,
	attempt,
	examPending,
	stage,
}: {
	question: QuestionRecord;
	state: ErrorHuntCardState;
	onChange(patch: Partial<ErrorHuntCardState> & { dontKnow?: boolean }): void;
	attempt?: QuestionAttempt;
	examPending: boolean;
	/** The question's entity stage, for the non-blocking "familiar first" note. */
	stage?: MasteryStage;
}) {
	const spec = question.errorHunt;
	if (!spec) return <p className="text-sm text-muted-foreground">This error hunt has lost its lines.</p>;
	const answered = attempt?.answer.kind === "error_hunt" ? attempt.answer : null;
	const pick = attempt ? (answered?.pick ?? null) : (state.huntPick ?? null);
	const counterexample = attempt ? (answered?.counterexample ?? "") : (state.huntCounterexample ?? "");
	const repair = attempt ? (answered?.repair ?? "") : (state.huntRepair ?? "");
	const revealed = !examPending && (Boolean(attempt) || state.solutionShown);
	const grade = revealed && pick ? gradeErrorHuntAnswer(spec, pick, question.rung) : null;
	const asksProse = pick ? errorHuntNeedsProse(question, pick) : false;

	return (
		<div className="flex flex-col gap-3" data-testid="error-hunt-solver">
			{!attempt && stage && !isEligibleForErrorHunt(stage) && (
				<p data-testid="error-hunt-stage-note" className="rounded-md border border-[color:var(--lh-warning)]/40 bg-[color:var(--lh-warning)]/5 px-3 py-2 text-xs text-muted-foreground">
					Recommended once you are familiar with this topic — so the error is not what sticks.
				</p>
			)}
			{revealed ? (
				<>
					<ErrorHuntLinesReview spec={spec} pick={pick} md={bankMarkdown} />
					<ErrorHuntVerdict spec={spec} grade={grade} pick={pick} />
				</>
			) : (
				<ErrorHuntPicker
					lines={spec.lines}
					pick={pick}
					onPick={(huntPick) => onChange({ huntPick, dontKnow: false })}
					disabled={Boolean(attempt)}
					keysHint="1–6 · S"
					md={bankMarkdown}
				/>
			)}
			{revealed
				? (counterexample || repair) && (
					<div className="flex flex-col gap-2 rounded-md border border-border px-3 py-2 text-sm">
						{counterexample && <LearnerProse label="Your counterexample" text={counterexample} />}
						{repair && <LearnerProse label="Your repair" text={repair} />}
					</div>
				)
				: asksProse && (
					<div className="flex flex-col gap-2">
						<label className="flex flex-col gap-1 text-xs text-muted-foreground">
							Minimal counterexample — the smallest case where that line fails
							<Textarea
								data-testid="error-hunt-counterexample"
								value={state.huntCounterexample ?? ""}
								onChange={(event) => onChange({ huntCounterexample: event.target.value })}
								rows={3}
								className="font-mono text-sm text-foreground"
							/>
						</label>
						<label className="flex flex-col gap-1 text-xs text-muted-foreground">
							Minimal repair — the smallest change that saves the solution (or why none can)
							<Textarea
								data-testid="error-hunt-repair"
								value={state.huntRepair ?? ""}
								onChange={(event) => onChange({ huntRepair: event.target.value })}
								rows={3}
								className="font-mono text-sm text-foreground"
							/>
						</label>
					</div>
				)}
			{revealed && <ErrorHuntReference spec={spec} md={bankMarkdown} />}
		</div>
	);
}

function LearnerProse({ label, text }: { label: string; text: string }) {
	return (
		<div>
			<p className="mb-0.5 text-xs uppercase tracking-wide text-muted-foreground">{label}</p>
			<div data-lh-i18n="off" className="whitespace-pre-wrap">{text}</div>
		</div>
	);
}
