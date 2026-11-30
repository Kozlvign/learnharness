"use client";
/**
 * The "Focused reading" preset (fork feature, docs/reading-flow.md): one
 * click in Settings → Appearance → Typography sets a narrower column
 * (46rem, the composer's width: about 65–75 characters a line), 17px text
 * and, on a theme whose bold is the text's own color, a soft bold color so
 * key words stand out. Every control stays editable afterwards.
 */
import { CheckIcon } from "lucide-react";
import { effectiveColors, TRANSCRIPT_WIDTH_MIN_REM, type AppearanceSettings, type Theme } from "@/src/core";

export const FOCUSED_READING_WIDTH_REM = TRANSCRIPT_WIDTH_MIN_REM;
export const FOCUSED_READING_FONT_PX = 17;
/** Soft bold colors: amber on dark themes, blue on light ones. */
export const FOCUSED_READING_BOLD = { dark: "#f0c674", light: "#2563eb" } as const;

type ThemeLike = Pick<Theme, "mode" | "colors">;

function boldBlendsIn(appearance: AppearanceSettings | undefined, theme: ThemeLike): boolean {
	const colors = effectiveColors(theme as Theme, appearance);
	return colors.bold.toLowerCase() === colors.text.toLowerCase();
}

/** The appearance with the preset applied. A theme (or override) that already
 *  gives bold its own color keeps it. */
export function composeFocusedReadingPreset(appearance: AppearanceSettings | undefined, theme: ThemeLike): AppearanceSettings {
	const next: AppearanceSettings = { ...appearance, transcriptMaxWidth: FOCUSED_READING_WIDTH_REM, proseFontSize: FOCUSED_READING_FONT_PX };
	if (boldBlendsIn(appearance, theme)) next.mdRendering = { ...appearance?.mdRendering, boldColor: FOCUSED_READING_BOLD[theme.mode] };
	return next;
}

/** Whether the appearance already reads as the preset. */
export function isFocusedReadingApplied(appearance: AppearanceSettings | undefined, theme: ThemeLike): boolean {
	return appearance?.transcriptMaxWidth === FOCUSED_READING_WIDTH_REM
		&& appearance?.proseFontSize === FOCUSED_READING_FONT_PX
		&& !boldBlendsIn(appearance, theme);
}

export function FocusedReadingButton({ appearance, theme, onApply }: {
	appearance: AppearanceSettings | undefined;
	theme: ThemeLike;
	onApply: (next: AppearanceSettings) => unknown;
}) {
	const applied = isFocusedReadingApplied(appearance, theme);
	return (
		<button
			type="button"
			data-testid="apply-focused-reading"
			disabled={applied}
			onClick={() => void onApply(composeFocusedReadingPreset(appearance, theme))}
			className="flex h-7 items-center gap-1.5 rounded-sm border border-border bg-background px-2 font-ui text-xs text-foreground transition-colors hover:border-muted-foreground/50 disabled:cursor-default disabled:text-muted-foreground disabled:hover:border-border"
		>
			{applied && <CheckIcon className="size-3.5" aria-hidden />}
			{applied ? "Applied" : "Apply"}
		</button>
	);
}
