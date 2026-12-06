"use client";
/**
 * The read-aloud button under a tutor message (fork feature,
 * docs/reading-flow.md): quiet until the message is hovered, always shown
 * while it reads. It reads the message's text in the tutor's language;
 * collapsed `[!DETAILS]` blocks, code and diagrams are not read.
 */
import { SquareIcon, Volume2Icon } from "lucide-react";
import { memo, useCallback } from "react";
import { cn } from "@/lib/utils";
import { speechTextFromMarkdown, tutorLocale, type SpeechLocale } from "@/src/core";
import { useLanguage } from "@/components/i18n/language-provider";
import { readAloud, stopReadAloud, useReadAloudAvailable, useSpeakingId } from "./read-aloud";
import { useReadingPrefs } from "./reading-prefs";

/** The tutor's language, as the voices know it. */
export function useSpeechLocale(): SpeechLocale {
	const { settings } = useLanguage();
	return settings ? tutorLocale(settings) : "en";
}

export const MessageReadAloud = memo(function MessageReadAloud({ id, markdown, hidden = false }: {
	/** The message's id: one message reads at a time. */
	id: string;
	/** The message's Markdown (its text parts). */
	markdown: string;
	/** While the message is still arriving. */
	hidden?: boolean;
}) {
	const available = useReadAloudAvailable();
	const speaking = useSpeakingId() === id;
	const { prefs } = useReadingPrefs();
	const locale = useSpeechLocale();
	const hasContent = markdown.trim().length > 0;
	const handleClick = useCallback(() => {
		if (speaking) {
			stopReadAloud();
			return;
		}
		const text = speechTextFromMarkdown(markdown, locale);
		if (text) readAloud(id, text, prefs.tts, locale);
	}, [speaking, markdown, locale, id, prefs.tts]);
	if (!available || hidden || !hasContent) return null;
	return (
		<div className="flex">
			<button
				type="button"
				data-testid="message-read-aloud"
				data-speaking={speaking || undefined}
				aria-pressed={speaking}
				aria-label={speaking ? "Stop reading" : "Read aloud"}
				title={speaking ? "Stop reading (Esc)" : "Read aloud"}
				onClick={handleClick}
				className={cn(
					"lh-no-drag flex items-center gap-1.5 rounded-md px-1.5 py-0.5 font-ui text-xs text-muted-foreground transition-[opacity,color] hover:bg-accent hover:text-foreground focus-visible:opacity-100",
					speaking ? "opacity-100 text-foreground" : "opacity-0 group-hover:opacity-100",
				)}
			>
				{speaking ? <SquareIcon className="size-3" aria-hidden /> : <Volume2Icon className="size-3.5" aria-hidden />}
				<span>{speaking ? "Stop" : "Listen"}</span>
			</button>
		</div>
	);
});
