"use client";
/**
 * A finished run's report (fork feature, docs/questions-and-mastery.md):
 * accuracy, time, results by topic, the mastery changes the run caused,
 * open exam answers still to grade, and a way back into the misses; a
 * triage sprint adds its perceptual metrics.
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckIcon, CircleHelpIcon, MinusIcon, XIcon } from "lucide-react";
import type { ErrorHuntPick, MissClass, QuestionOutcome, QuestionRecord, QuestionRunErrorHunts, TriageRunMetrics } from "@/src/core";
import { HostMarkdown } from "@/components/host-markdown";
import { QuestionSnippet } from "@/components/question-preview";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { createRunApi, gradeOpenApi, type QuestionRunView } from "./api";
import { GateGapList } from "./gate-gap-list";
import { ErrorHuntLinesReview, ErrorHuntReference } from "./error-hunt-reveal";
import { TransitionList } from "./question-card";
import { CONFIDENCE_LABEL, formatDuration, MISS_LABEL, MODE_LABEL, OUTCOME_LABEL, percent, TRIAGE_SUBTYPE_LABEL } from "./labels";
import { formatTriageSeconds } from "./triage-runner-bar";

export function RunReport({ view, onReload }: { view: QuestionRunView; onReload(): void }) {
	const router = useRouter();
	const { run, report } = view;
	const [error, setError] = useState<string | null>(null);
	const [starting, setStarting] = useState(false);
	if (!report) return null;
	const byId = new Map(view.questions.map((question) => [question.id, question]));
	const misses = run.questionIds.filter((questionId) => {
		const outcome = view.attempts[questionId]?.outcome;
		return outcome === "incorrect" || outcome === "partial";
	});
	const pending = Object.entries(run.drafts ?? {}).filter(([questionId]) => byId.has(questionId));

	const start = async (body: Parameters<typeof createRunApi>[0]) => {
		setStarting(true);
		setError(null);
		try {
			const result = await createRunApi(body);
			if (!result.run) {
				setError("No questions to practice.");
				return;
			}
			router.push(`/questions?run=${encodeURIComponent(result.run.id)}`);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not start the run.");
		} finally {
			setStarting(false);
		}
	};

	return (
		<div data-testid="run-report" className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-5 py-6">
			<header className="flex flex-col gap-1">
				<span className="text-xs uppercase tracking-wider text-muted-foreground">{MODE_LABEL[run.mode]} · finished</span>
				<h2 data-lh-i18n="off" className="text-xl font-semibold">{run.title}</h2>
			</header>

			<div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
				<Tile label="Accuracy" value={percent(report.correct + report.partial / 2, report.answered)} detail={`${report.correct} right · ${report.partial} partly · ${report.incorrect} wrong`} />
				<Tile label="Answered" value={`${report.answered}/${report.total}`} detail={report.skipped > 0 ? `${report.skipped} skipped` : "none skipped"} />
				<Tile label="Mean time" value={report.meanElapsedMs === null ? "—" : formatDuration(report.meanElapsedMs)} detail="per question" />
				<Tile label="Total time" value={formatDuration(report.totalElapsedMs)} detail="answering" />
			</div>

			{report.triage && <TriageMetrics metrics={report.triage} />}
			{report.errorHunts && <ErrorHuntMetrics metrics={report.errorHunts} />}

			{pending.length > 0 && (
				<section className="flex flex-col gap-3">
					<h3 className="text-sm font-semibold">Grade your open answers ({pending.length})</h3>
					<p className="text-xs text-muted-foreground">Compare each answer with the solution and grade it honestly; the grade counts toward mastery.</p>
					{pending.map(([questionId, draft]) => (
						<PendingOpen
							key={questionId}
							question={byId.get(questionId)!}
							text={draft.answer.kind === "open"
								? draft.answer.text
								: draft.answer.kind === "error_hunt"
									? [draft.answer.counterexample, draft.answer.repair].filter(Boolean).join("\n\n")
									: ""}
							{...(draft.answer.kind === "error_hunt" ? { huntPick: draft.answer.pick } : {})}
							onGrade={async (selfGrade) => {
								try {
									await gradeOpenApi(run.id, { questionId, selfGrade });
									onReload();
								} catch (err) {
									setError(err instanceof Error ? err.message : "Could not save the grade.");
								}
							}}
						/>
					))}
				</section>
			)}

			{report.transitions.length > 0 && (
				<section className="flex flex-col gap-2">
					<h3 className="text-sm font-semibold">What changed in your mastery</h3>
					<TransitionList transitions={report.transitions} />
				</section>
			)}

			{report.byTopic.length > 0 && (
				<section className="flex flex-col gap-2">
					<h3 className="text-sm font-semibold">By topic</h3>
					<ul className="flex flex-col gap-1.5">
						{report.byTopic.map((topic) => (
							<li key={topic.key} className="flex items-center gap-3 text-sm">
								<span data-lh-i18n="off" className="min-w-0 flex-1 truncate">{topic.title}</span>
								<span className="tabular-nums text-muted-foreground">{topic.correct}/{topic.answered}</span>
								<span aria-hidden className="h-1.5 w-24 overflow-hidden rounded-full bg-muted">
									<span className="block h-full bg-[color:var(--lh-success)]" style={{ width: `${topic.answered ? (topic.correct / topic.answered) * 100 : 0}%` }} />
								</span>
							</li>
						))}
					</ul>
				</section>
			)}

			{run.gaps && run.gaps.length > 0 && (
				<section className="flex flex-col gap-2">
					<h3 className="text-sm font-semibold">Topics that need better questions</h3>
					<GateGapList gaps={run.gaps} titleOf={(key) => view.titles[key] ?? key} />
				</section>
			)}

			<section className="flex flex-col gap-2">
				<h3 className="text-sm font-semibold">Questions</h3>
				<ol className="flex flex-col gap-1">
					{run.questionIds.map((questionId, position) => {
						const question = byId.get(questionId);
						const attempt = view.attempts[questionId];
						return (
							<li key={questionId} className="flex items-start gap-2 text-sm">
								<span className="w-6 shrink-0 tabular-nums text-muted-foreground">{position + 1}.</span>
								<OutcomeIcon outcome={attempt?.outcome} dontKnow={attempt?.answer.kind === "dontKnow"} />
								<span data-lh-i18n="off" className="min-w-0 flex-1">{question ? <QuestionSnippet lines={1}>{question.stem}</QuestionSnippet> : "Deleted question"}</span>
								{attempt?.confidence && <span className="shrink-0 text-xs text-muted-foreground">{CONFIDENCE_LABEL[attempt.confidence]}</span>}
								{attempt?.missClass && <span className="shrink-0 text-xs text-muted-foreground">{MISS_LABEL[attempt.missClass]}</span>}
							</li>
						);
					})}
				</ol>
			</section>

			{error && <p role="alert" className="text-sm text-destructive">{error}</p>}
			<div className="flex flex-wrap gap-2">
				{misses.length > 0 && (
					<Button disabled={starting} data-testid="practice-misses" onClick={() => void start({ mode: "drill", questionIds: misses, title: `Misses: ${run.title}` })}>
						Practice the misses again ({misses.length})
					</Button>
				)}
				{run.mode === "challenge" && (
					<Button variant="outline" disabled={starting} onClick={() => void start({ mode: "challenge" })}>New mastery challenge</Button>
				)}
				<Button variant="ghost" onClick={() => router.push("/questions")}>Back to the bank</Button>
			</div>
		</div>
	);
}

/** A triage sprint's perceptual metrics (questions/triage.ts). */
function TriageMetrics({ metrics }: { metrics: TriageRunMetrics }) {
	const delta = metrics.speedDeltaMs;
	return (
		<section data-testid="triage-metrics" className="flex flex-col gap-3">
			<div className="flex flex-col gap-0.5">
				<h3 className="text-sm font-semibold">Perceptual triage metrics</h3>
				<p className="text-xs text-muted-foreground">How fast you recognized each problem&apos;s structure. Triage answers count as light evidence: they never prove proficiency.</p>
			</div>
			<div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
				<Tile label="Triage accuracy" value={percent(metrics.correct, metrics.answered)} detail={`${metrics.correct} of ${metrics.answered} right`} />
				<Tile label="Median time" value={metrics.medianElapsedMs === null ? "—" : formatTriageSeconds(metrics.medianElapsedMs)} detail="per item" />
				<Tile label="Right within target" value={`${Math.round(metrics.withinTargetShare * 100)}%`} detail="of the items answered" />
				<Tile
					label="Speed change"
					value={delta === undefined ? "—" : `${delta > 0 ? "+" : delta < 0 ? "−" : ""}${formatTriageSeconds(Math.abs(delta))}`}
					detail={delta === undefined ? "needs 4 answers" : delta < 0 ? "faster in the second half" : delta > 0 ? "slower in the second half" : "same pace"}
				/>
			</div>
			<ul className="flex flex-col gap-1.5" data-testid="triage-by-subtype">
				{metrics.bySubtype.map((row) => (
					<li key={row.subtype} className="flex flex-wrap items-center gap-3 text-sm">
						<span className="min-w-0 flex-1">{TRIAGE_SUBTYPE_LABEL[row.subtype]}</span>
						<span className="tabular-nums text-muted-foreground">{`${row.correct}/${row.answered} right`}</span>
						<span className="tabular-nums text-muted-foreground">{row.medianElapsedMs === null ? "—" : formatTriageSeconds(row.medianElapsedMs)}</span>
						<span className="tabular-nums text-muted-foreground">{`${row.withinTarget} within target`}</span>
					</li>
				))}
			</ul>
		</section>
	);
}

/** Fork, Wave 2: the run's error hunts (docs/deep-rigor.md, EH1). */
function ErrorHuntMetrics({ metrics }: { metrics: QuestionRunErrorHunts }) {
	return (
		<section data-testid="error-hunt-metrics" className="flex flex-col gap-3">
			<div className="flex flex-col gap-0.5">
				<h3 className="text-sm font-semibold">Error hunts</h3>
				<p className="text-xs text-muted-foreground">Rigor is also knowing when a solution holds: a false alarm on a solid proof counts against you.</p>
			</div>
			<div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
				<Tile label="First break found" value={percent(metrics.located, metrics.answered)} detail={`${metrics.located} of ${metrics.answered} hunts`} />
				<Tile
					label="False-positive rate on solid proofs"
					value={metrics.solid > 0 ? percent(metrics.falsePositives, metrics.solid) : "—"}
					detail={metrics.solid > 0 ? `${metrics.falsePositives} of ${metrics.solid} solid solutions flagged` : "no solid solutions in this run"}
				/>
			</div>
		</section>
	);
}

function Tile({ label, value, detail }: { label: string; value: string; detail: string }) {
	return (
		<div className="flex flex-col gap-0.5 rounded-md border border-border px-3 py-2">
			<span className="text-xs text-muted-foreground">{label}</span>
			<span className="text-lg font-semibold tabular-nums">{value}</span>
			<span className="text-xs text-muted-foreground">{detail}</span>
		</div>
	);
}

function OutcomeIcon({ outcome, dontKnow }: { outcome?: QuestionOutcome; dontKnow?: boolean }) {
	if (!outcome) return <MinusIcon aria-label="Not answered" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />;
	if (dontKnow) return <CircleHelpIcon aria-label="Didn't know" className="mt-0.5 size-4 shrink-0 text-destructive" />;
	if (outcome === "correct") return <CheckIcon aria-label={OUTCOME_LABEL.correct} className="mt-0.5 size-4 shrink-0 text-[color:var(--lh-success)]" />;
	if (outcome === "partial") return <MinusIcon aria-label={OUTCOME_LABEL.partial} className="mt-0.5 size-4 shrink-0 text-[color:var(--lh-warning)]" />;
	return <XIcon aria-label={OUTCOME_LABEL.incorrect} className="mt-0.5 size-4 shrink-0 text-destructive" />;
}

const bankMarkdown = (text: string) => <HostMarkdown text={text} />;

function PendingOpen({ question, text, huntPick, onGrade }: { question: QuestionRecord; text: string; huntPick?: ErrorHuntPick; onGrade(grade: { outcome: QuestionOutcome; missClass?: MissClass }): Promise<void> }) {
	const [busy, setBusy] = useState(false);
	const grade = async (outcome: QuestionOutcome) => {
		setBusy(true);
		try {
			await onGrade({ outcome });
		} finally {
			setBusy(false);
		}
	};
	return (
		<div data-testid="pending-open" className="flex flex-col gap-3 rounded-md border border-border px-3 py-3">
			<div data-lh-i18n="off"><HostMarkdown text={question.stem} /></div>
			<div className="rounded-md bg-muted/40 px-3 py-2">
				<p className="mb-1 text-xs uppercase tracking-wide text-muted-foreground">Your answer</p>
				<div data-lh-i18n="off" className="whitespace-pre-wrap text-sm">{text || "—"}</div>
			</div>
			{question.errorHunt && (
				<div className="flex flex-col gap-2">
					<ErrorHuntLinesReview spec={question.errorHunt} pick={huntPick ?? null} md={bankMarkdown} />
					<ErrorHuntReference spec={question.errorHunt} md={bankMarkdown} />
				</div>
			)}
			<div className="flex flex-col gap-2">
				<p className="text-xs uppercase tracking-wide text-muted-foreground">Solution</p>
				{question.answer && <div data-lh-i18n="off"><HostMarkdown text={question.answer} /></div>}
				{question.steps && question.steps.length > 0 && (
					<ol data-lh-i18n="off" className="flex list-decimal flex-col gap-1 pl-5">
						{question.steps.map((step, index) => (
							<li key={index}>
								<div className="font-medium"><HostMarkdown text={step.label} /></div>
								<HostMarkdown text={step.detail} />
							</li>
						))}
					</ol>
				)}
				{question.commentary && <div data-lh-i18n="off"><HostMarkdown text={question.commentary} /></div>}
			</div>
			<div className="flex flex-wrap gap-2">
				{(["correct", "partial", "incorrect"] as const).map((outcome) => (
					<Button key={outcome} size="sm" variant="outline" disabled={busy} className={cn(outcome === "incorrect" && "text-destructive")} onClick={() => void grade(outcome)}>
						{OUTCOME_LABEL[outcome]}
					</Button>
				))}
			</div>
		</div>
	);
}
