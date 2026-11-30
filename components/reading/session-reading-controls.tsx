"use client";
/**
 * The session top bar's reading controls (fork feature, docs/reading-flow.md):
 *
 * - The pace chip (teaching sessions): Concise ↔ Question first for this
 *   session. The tutor reads it when it next replies.
 * - The focus button: block focus mode on/off (Mod+Shift+O); while on, the
 *   position and ↑/↓ arrows to move between blocks.
 */
import { AlignLeftIcon, ChevronDownIcon, ChevronUpIcon, FocusIcon, MessageCircleQuestionIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { effectiveTeachingPace, type TeachingPace } from "@/src/core";
import { Hint } from "@/components/ui/hint";
import { moveFocus, useFocusMode, useFocusPosition } from "./focus-mode";
import { useReadingPrefs } from "./reading-prefs";

const PACE_LABEL: Record<TeachingPace, string> = { concise: "Concise", "question-first": "Question first" };
const PACE_HINT: Record<TeachingPace, string> = {
	concise: "Concise: the core first, details on demand. Click for question first",
	"question-first": "Question first: try first, the explanation follows your attempt. Click for concise",
};

/** The session's pace; a choice equal to the default is stored as no override. */
export function TeachingPaceChip({ chatId }: { chatId: string }) {
	const { prefs, update } = useReadingPrefs();
	const pace = effectiveTeachingPace(prefs, chatId);
	const next: TeachingPace = pace === "concise" ? "question-first" : "concise";
	const Icon = pace === "concise" ? AlignLeftIcon : MessageCircleQuestionIcon;
	return (
		<Hint label={PACE_HINT[pace]} side="bottom">
			<button
				type="button"
				data-testid="teaching-pace-chip"
				data-pace={pace}
				onClick={(e) => {
					if (e.detail > 0) e.currentTarget.blur();
					void update({ session: { chatId, pace: next === prefs.defaultPace ? null : next } });
				}}
				className="lh-no-drag flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-border/80 px-2 py-0.5 text-xs font-medium uppercase tracking-wide text-muted-foreground transition-colors hover:border-border hover:text-foreground"
			>
				<Icon className="size-3.5 text-primary" aria-hidden />
				{PACE_LABEL[pace]}
			</button>
		</Hint>
	);
}

export function FocusModeButton({ chatId }: { chatId: string }) {
	const { active, toggle } = useFocusMode(chatId);
	const { index, total } = useFocusPosition();
	return (
		<div className="flex shrink-0 items-center gap-0.5">
			{active && total > 0 && (
				<div data-testid="focus-mode-nav" className="lh-no-drag flex items-center gap-0.5 font-ui text-xs tabular-nums text-muted-foreground">
					<Hint label="Previous block" binding="arrowup" side="bottom">
						<button type="button" aria-label="Previous block" data-testid="focus-mode-prev" disabled={index === 0}
							onClick={() => moveFocus(-1)}
							className="flex size-6 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-accent hover:text-foreground disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent">
							<ChevronUpIcon className="size-3.5" aria-hidden />
						</button>
					</Hint>
					<span data-testid="focus-mode-position">{index + 1}/{total}</span>
					<Hint label="Next block" binding="arrowdown" side="bottom">
						<button type="button" aria-label="Next block" data-testid="focus-mode-next"
							onClick={() => moveFocus(1)}
							className="flex size-6 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-accent hover:text-foreground">
							<ChevronDownIcon className="size-3.5" aria-hidden />
						</button>
					</Hint>
				</div>
			)}
			<Hint label={active ? "Turn off block focus mode" : "Read one block at a time"} action="toggle-focus-mode" side="bottom">
				<button
					type="button"
					data-testid="focus-mode-toggle"
					aria-label="Block focus mode"
					aria-pressed={active}
					onClick={(e) => {
						if (e.detail > 0) e.currentTarget.blur();
						toggle();
					}}
					className={cn("lh-no-drag flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-accent hover:text-foreground",
						active ? "bg-accent text-foreground" : "text-muted-foreground")}
				>
					<FocusIcon className="size-4" aria-hidden />
				</button>
			</Hint>
		</div>
	);
}
