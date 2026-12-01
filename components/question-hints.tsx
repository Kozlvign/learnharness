"use client";
/**
 * A teach question's progressive hints (fork feature, docs/rigor.md): one
 * quiet button opens them one at a time, least revealing first; the opened
 * ones stay listed. The count opened rides the answer to the tutor. The
 * question dock and the notebook's peek strip share one count per question.
 */
import { LightbulbIcon } from "lucide-react";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { cn } from "@/lib/utils";

export interface QuestionHintsState {
	/** The question's hints (questionHints), in order. */
	items: readonly string[];
	/** How many are open. */
	revealed: number;
	/** Opens the next one. */
	onReveal(): void;
}

export function QuestionHints({ items, revealed, onReveal, className, shown = true, testId = "question-hints" }: QuestionHintsState & {
	className?: string;
	/** False hides the opened hints and keeps only the button (a folded strip). */
	shown?: boolean;
	testId?: string;
}) {
	const total = items.length;
	const open = Math.max(0, Math.min(revealed, total));
	if (total === 0 || ((!shown || open === 0) && open >= total)) return null;
	return (
		<div data-testid={testId} className={cn("flex flex-col gap-1.5", className)}>
			{shown && items.slice(0, open).map((hint, index) => (
				<div key={index} data-testid={`${testId}-item`} className="flex items-baseline gap-2 rounded-md bg-muted/50 px-2.5 py-1.5 text-sm">
					<span className="shrink-0 text-xs font-medium uppercase tracking-wide text-muted-foreground">Hint {index + 1}</span>
					<div className="min-w-0 flex-1">
						<ToolContentResponse>{hint}</ToolContentResponse>
					</div>
				</div>
			))}
			{open < total && (
				<button
					type="button"
					data-testid={`${testId}-reveal`}
					onClick={onReveal}
					className="flex items-center gap-1 self-start rounded-md px-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
				>
					<LightbulbIcon aria-hidden className="size-3" />
					{open === 0 ? `Hint (0/${total})` : `Next hint (${open}/${total})`}
				</button>
			)}
		</div>
	);
}
