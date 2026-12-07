"use client";

/**
 * The error hunt's close (fork, Wave 2 — docs/deep-rigor.md, EH1), shared by
 * the chat's answered card and the /questions card: the lines with the
 * planted first break struck in soft red and the learner's pick marked, the
 * verdict of Acts 1–2a, the reference, and — always open — the solid or
 * repaired version, so the broken line is never the last thing read.
 *
 * `md` renders model-authored Markdown (the chat's tool renderer, or the
 * bank's host renderer).
 */
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { errorHuntFeedback, type ErrorHuntGrade, type ErrorHuntPick, type ErrorHuntSpec } from "@/src/core";
import { FAULT_CATEGORY_LABEL } from "./error-hunt-picker";

export type HuntMarkdown = (text: string) => ReactNode;

export function ErrorHuntLinesReview({ spec, pick, md }: { spec: ErrorHuntSpec; pick: ErrorHuntPick | null; md: HuntMarkdown }) {
	const picked = pick?.kind === "line" ? pick.index : null;
	return (
		<ol className="flex flex-col gap-1.5" aria-label="The solution's lines" data-testid="error-hunt-lines-review">
			{spec.lines.map((line, i) => {
				const isBreak = !spec.isSolid && spec.firstBreakIndex === i;
				const isPick = picked === i;
				return (
					<li
						key={line.id}
						data-testid={`error-hunt-review-line-${i}`}
						data-first-break={isBreak || undefined}
						data-picked={isPick || undefined}
						className={cn(
							"flex items-start gap-2.5 rounded-lg border px-3 py-2 text-sm",
							isBreak && "border-[color:var(--lh-error)]/40 bg-[color:var(--lh-error)]/5",
							isPick && !isBreak && "border-[color:var(--lh-warning)]/60",
						)}
					>
						<span
							className={cn(
								"mt-0.5 shrink-0 rounded px-1.5 py-0.5 font-mono text-[11px] leading-none",
								isBreak ? "bg-[color:var(--lh-error)]/80 text-white" : "bg-muted text-muted-foreground",
							)}
						>
							{line.id}
						</span>
						<span className={cn("min-w-0 flex-1", isBreak && "text-muted-foreground line-through decoration-[color:var(--lh-error)]/60")}>
							{line.label && <span data-lh-i18n="off" className="mb-0.5 block text-xs font-medium text-muted-foreground">{line.label}</span>}
							<span data-lh-i18n="off">{md(line.content)}</span>
						</span>
						{isPick && <span className="shrink-0 text-xs font-medium text-muted-foreground">your pick</span>}
					</li>
				);
			})}
		</ol>
	);
}

/** The verdict line of Acts 1–2a (absent pick: "I don't know"). */
export function ErrorHuntVerdict({ spec, grade, pick }: { spec: ErrorHuntSpec; grade: ErrorHuntGrade | null; pick: ErrorHuntPick | null }) {
	const picked = pick?.kind === "line" ? pick : null;
	return (
		<div className="flex flex-col gap-1">
			<div className="text-sm" data-testid="error-hunt-feedback">
				{pick?.kind === "solid" && <span className="text-muted-foreground">You declared the solution solid. </span>}
				<span>
					{grade
						? errorHuntFeedback(spec, grade)
						: spec.isSolid
							? "This solution was solid — every line holds."
							: `The first break is at line ${(spec.firstBreakIndex ?? 0) + 1}.`}
				</span>
			</div>
			{!spec.isSolid && spec.faultCategory && (
				<div className="text-xs text-muted-foreground" data-testid="error-hunt-diagnosis">
					The fault: <span className="font-medium text-foreground">{FAULT_CATEGORY_LABEL[spec.faultCategory]}</span>
					{picked?.category && picked.category !== spec.faultCategory && <> · your call: {FAULT_CATEGORY_LABEL[picked.category]}</>}
				</div>
			)}
		</div>
	);
}

/** The reference (why, minimal counterexample, minimal repair) and the
 *  clean version, open by default. */
export function ErrorHuntReference({ spec, md }: { spec: ErrorHuntSpec; md: HuntMarkdown }) {
	return (
		<>
			<div className="flex flex-col gap-2 rounded-lg bg-muted px-3 py-2 text-sm text-muted-foreground" data-testid="error-hunt-reference">
				<ReferenceRow label={spec.isSolid ? "Why it holds" : "Why it breaks"}>{md(spec.breakExplanation)}</ReferenceRow>
				{spec.minimalCounterexample && <ReferenceRow label="Minimal counterexample">{md(spec.minimalCounterexample)}</ReferenceRow>}
				{spec.irrecoverableThesis && <div className="font-medium text-foreground">The thesis itself is false — no repair saves it.</div>}
				{spec.minimalRepair && <ReferenceRow label="Minimal repair">{md(spec.minimalRepair)}</ReferenceRow>}
			</div>
			<details
				open
				data-testid="error-hunt-clean-version"
				className="rounded-lg border border-[color:var(--lh-success)]/50 bg-[color:var(--lh-success)]/10 px-3 py-2 text-sm"
			>
				<summary className="cursor-pointer text-xs font-medium uppercase tracking-wide text-[color:var(--lh-success)]">
					{spec.isSolid ? "The solid version" : "Solid / repaired version"}
				</summary>
				<div data-lh-i18n="off" className="mt-1.5">{md(spec.cleanVersion)}</div>
			</details>
		</>
	);
}

function ReferenceRow({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div>
			<div className="text-xs font-medium uppercase tracking-wide text-foreground/80">{label}</div>
			<div data-lh-i18n="off">{children}</div>
		</div>
	);
}
