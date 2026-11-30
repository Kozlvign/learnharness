"use client";
/**
 * "Thinking while reading", made active (fork feature, docs/reading-flow.md):
 * the field asks for the core idea in one sentence, in the learner's own
 * words, and has its own Dictate button — saying it aloud keeps the focus
 * on the lesson. Both are optional: the check opens and answers as before.
 */
import { MicIcon, SquareIcon } from "lucide-react";
import { bindingForAction, formatBinding } from "@/src/core";
import { useDictationActive } from "@/components/dictation-state";

/** The field's placeholder, with the live dictation shortcut. */
export function readingThinkingPlaceholder(): string {
	return `Summarize the core idea in one sentence, in your own words (${formatBinding(bindingForAction("toggle-dictation"))} to dictate).`;
}

/** Dictation into this field: the same capture as the dictation bar's
 *  (the field holds the dictation claim while the check waits closed). */
export function ReadingDictateButton() {
	const active = useDictationActive();
	return (
		<button
			type="button"
			data-testid="reading-thinking-dictate"
			aria-pressed={active}
			aria-label={active ? "Stop dictation" : "Dictate"}
			title={`${active ? "Stop dictation" : "Dictate"} (${formatBinding(bindingForAction("toggle-dictation"))})`}
			// Keep the caret where it is: the dictated text lands in the field.
			onMouseDown={(e) => e.preventDefault()}
			onClick={() => window.dispatchEvent(new CustomEvent("lh:kbd-toggle-dictation"))}
			className={`-my-1 flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 normal-case tracking-normal transition-colors hover:bg-accent hover:text-foreground ${active ? "text-foreground" : "text-muted-foreground"}`}
		>
			{active ? <SquareIcon className="size-3" aria-hidden /> : <MicIcon className="size-3.5" aria-hidden />}
			<span>{active ? "Stop" : "Dictate"}</span>
		</button>
	);
}
