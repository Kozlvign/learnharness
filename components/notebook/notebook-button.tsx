"use client";
/**
 * The notebook button beside Dictate in the session's stats row (fork
 * feature, docs/notebook.md). A dot marks a session whose notebook already
 * holds notes; while dictation records, only the icon shows.
 */
import { NotebookPenIcon } from "lucide-react";
import { useDictationActive } from "@/components/dictation-state";
import { Hint } from "@/components/ui/hint";
import { cn } from "@/lib/utils";
import { useNotebookSnapshot, type NotebookStore } from "./notebook-store";

export interface NotebookButtonProps {
	open: boolean;
	hasContent: boolean;
	/** Icon only (dictation is recording). */
	compact?: boolean;
	onToggle(): void;
}

export function NotebookButton({ open, hasContent, compact = false, onToggle }: NotebookButtonProps) {
	const label = open ? "Close the notebook" : "Open the notebook";
	return (
		<Hint label={label} action="toggle-notebook" side="top">
			<button
				type="button"
				aria-label={label}
				aria-pressed={open}
				data-testid="notebook-toggle"
				onClick={onToggle}
				className={cn(
					"relative flex h-7 shrink-0 items-center gap-1.5 rounded-md border px-2 text-xs shadow-lg backdrop-blur transition-colors",
					open
						? "border-border bg-accent text-foreground"
						: "border-border/50 bg-card/50 text-muted-foreground/70 hover:border-border hover:text-muted-foreground",
				)}
			>
				<NotebookPenIcon className="size-3.5" />
				{!compact && <span className="max-sm:hidden">Notebook</span>}
				{hasContent && !open && (
					<span aria-hidden data-testid="notebook-dot" className="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-primary" />
				)}
			</button>
		</Hint>
	);
}

/** The button bound to the session's notebook store. */
export function NotebookDockButton({ store, open, onToggle }: { store: NotebookStore; open: boolean; onToggle(): void }) {
	const { hasSessionContent } = useNotebookSnapshot(store);
	const dictating = useDictationActive();
	return <NotebookButton open={open} hasContent={hasSessionContent} compact={dictating} onToggle={onToggle} />;
}
