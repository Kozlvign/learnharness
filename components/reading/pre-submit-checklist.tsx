"use client";
/**
 * Quiet, non-blocking 3-item self-check strip shown above Submit on multi-step
 * open checks (rung 3+) and practice problems. Helps counter working-memory and
 * impulsivity slips without ever locking or gating submission.
 */
import { useEffect, useState } from "react";
import { CheckIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export const PRE_SUBMIT_CHECKLIST_ITEMS = [
	{ id: "terms", label: "All terms solved" },
	{ id: "signs", label: "Signs & exponents checked" },
	{ id: "magnitude", label: "Size / sign makes sense" },
] as const;

export type PreSubmitChecklistId = (typeof PRE_SUBMIT_CHECKLIST_ITEMS)[number]["id"];

export interface PreSubmitChecklistProps {
	/** Resets the checkboxes whenever the active question or problem changes. */
	questionId: string;
	className?: string;
}

export function PreSubmitChecklist({ questionId, className }: PreSubmitChecklistProps) {
	const [checked, setChecked] = useState<ReadonlySet<PreSubmitChecklistId>>(() => new Set());

	useEffect(() => {
		setChecked(new Set());
	}, [questionId]);

	const toggle = (id: PreSubmitChecklistId) => {
		setChecked((prev) => {
			const next = new Set(prev);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			return next;
		});
	};

	return (
		<div
			role="group"
			aria-label="Quick check before submitting"
			data-testid="pre-submit-checklist"
			className={cn(
				"flex flex-wrap items-center gap-1.5 border-t border-border/40 px-2.5 py-1.5 text-[11px] text-muted-foreground",
				className,
			)}
		>
			{PRE_SUBMIT_CHECKLIST_ITEMS.map((item) => {
				const isChecked = checked.has(item.id);
				return (
					<button
						key={item.id}
						type="button"
						role="checkbox"
						aria-checked={isChecked}
						data-testid={`pre-submit-check-${item.id}`}
						onClick={() => toggle(item.id)}
						className={cn(
							"inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 transition-colors",
							isChecked
								? "border-[color:var(--lh-success)]/50 bg-[color:var(--lh-success)]/10 text-foreground"
								: "border-border/50 bg-transparent text-muted-foreground hover:border-border hover:text-foreground",
						)}
					>
						<span
							aria-hidden
							className={cn(
								"flex size-3 shrink-0 items-center justify-center rounded-[3px] border",
								isChecked
									? "border-[color:var(--lh-success)] bg-[color:var(--lh-success)] text-background"
									: "border-muted-foreground/45",
							)}
						>
							{isChecked && <CheckIcon className="size-2.5 stroke-[3]" />}
						</span>
						<span>{item.label}</span>
					</button>
				);
			})}
		</div>
	);
}
