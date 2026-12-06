"use client";
/**
 * Fork: a faded step of a worked example (docs/worked-examples.md, "Fading
 * and subgoals"). The learner completes the step before its detail shows:
 *
 *  - With 2–3 `choices`: pick one; it is checked at once, the detail opens
 *    and the step counts as done on their own (right) or partly (wrong).
 *  - Otherwise: write a short answer, compare it with the solution, then
 *    say how it went (got it, partly, had to look).
 *
 * Either way "Reveal step" shows the detail without an attempt. No written
 * self-explanation is ever required. The card lives inside the example's
 * step list, which is learner content (`data-lh-i18n="off"`): its interface
 * text opts back in with `data-lh-i18n="on"`.
 */
import { useState, type ReactNode } from "react";
import type { WorkedExampleStep } from "@/src/core";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type FadedStepOutcome = "self_solved" | "partial" | "revealed";

/** How a faded step was done. */
export interface FadedStepRecord {
	mode: "choice" | "open" | "revealed";
	outcome: FadedStepOutcome;
	/** The learner's short answer (open completion). */
	draft?: string;
	/** The option picked (choices). */
	choice?: number;
}

const DRAFT_MAX = 600;

export function WorkedExampleFadedStep({
	step,
	prose,
	renderProse,
	onDone,
}: {
	step: WorkedExampleStep;
	prose?: string;
	renderProse(text: string, className?: string): ReactNode;
	onDone(record: FadedStepRecord): void;
}) {
	const [draft, setDraft] = useState("");
	const [comparing, setComparing] = useState(false);
	const choices = step.choices && step.choices.length >= 2 && typeof step.correctChoiceIndex === "number" ? step.choices : null;

	return (
		<div data-testid="worked-example-faded-card" className="flex flex-col gap-2 rounded-lg border border-dashed border-border bg-muted/20 px-3 py-2.5">
			{renderProse(step.label, cn(prose, "font-medium"))}
			{step.prompt ? (
				renderProse(step.prompt, prose)
			) : (
				<p data-lh-i18n="on" className="text-xs text-muted-foreground">Complete this step before you see it.</p>
			)}

			{choices ? (
				<div data-testid="worked-example-faded-choices" className="flex flex-col gap-1.5">
					{choices.map((choice, index) => (
						<button
							key={index}
							type="button"
							data-testid="worked-example-faded-choice"
							onClick={() => onDone({ mode: "choice", outcome: index === step.correctChoiceIndex ? "self_solved" : "partial", choice: index })}
							className="rounded-md border border-border bg-background px-3 py-1.5 text-left text-sm hover:border-foreground/40"
						>
							{renderProse(choice, prose)}
						</button>
					))}
				</div>
			) : comparing ? (
				<div data-testid="worked-example-faded-compare" className="flex flex-col gap-2">
					<div className="rounded-md border border-border/70 bg-background px-3 py-2">
						<p data-lh-i18n="on" className="mb-1 text-[11px] uppercase tracking-wide text-muted-foreground">Your answer</p>
						<p className="whitespace-pre-wrap text-sm">{draft}</p>
					</div>
					<div className="rounded-md border-l-2 border-primary bg-accent/30 px-3 py-2">
						<p data-lh-i18n="on" className="mb-1 text-[11px] uppercase tracking-wide text-muted-foreground">The step</p>
						{renderProse(step.detail, prose)}
					</div>
					<div data-lh-i18n="on" className="flex flex-wrap items-center gap-1.5">
						<span className="text-xs text-muted-foreground">How did it go?</span>
						<Button type="button" size="xs" variant="outline" data-testid="worked-example-faded-self-solved" onClick={() => onDone({ mode: "open", outcome: "self_solved", draft })}>
							I got it
						</Button>
						<Button type="button" size="xs" variant="outline" data-testid="worked-example-faded-partial" onClick={() => onDone({ mode: "open", outcome: "partial", draft })}>
							Partly
						</Button>
						<Button type="button" size="xs" variant="ghost" data-testid="worked-example-faded-looked" onClick={() => onDone({ mode: "open", outcome: "revealed", draft })}>
							I had to look
						</Button>
					</div>
				</div>
			) : (
				<div className="flex flex-col gap-1.5">
					<label className="flex flex-col gap-1">
						<span data-lh-i18n="on" className="text-xs text-muted-foreground">Your answer</span>
						<textarea
							data-testid="worked-example-faded-draft"
							value={draft}
							maxLength={DRAFT_MAX}
							rows={2}
							onChange={(event) => setDraft(event.target.value)}
							className="min-h-14 w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
						/>
					</label>
					<div data-lh-i18n="on" className="flex flex-wrap items-center gap-1">
						<Button type="button" size="xs" variant="outline" data-testid="worked-example-faded-compare-button" disabled={!draft.trim()} onClick={() => setComparing(true)}>
							Compare with the solution
						</Button>
					</div>
				</div>
			)}

			{!comparing && (
				<div data-lh-i18n="on">
					<Button type="button" size="xs" variant="ghost" data-testid="worked-example-faded-reveal" onClick={() => onDone({ mode: "revealed", outcome: "revealed" })}>
						Reveal step
					</Button>
				</div>
			)}
		</div>
	);
}
