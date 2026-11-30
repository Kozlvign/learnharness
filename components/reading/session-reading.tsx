"use client";
/**
 * The session view's reading-flow seam (fork feature, docs/reading-flow.md):
 * block focus mode over the transcript, and reading aloud stops when the
 * learner leaves the session. Draws nothing.
 */
import { useEffect } from "react";
import { FocusModeController } from "./focus-mode";
import { stopReadAloud } from "./read-aloud";

export function SessionReading({ chatId, transcript }: { chatId: string; transcript: HTMLElement | null }) {
	useEffect(() => () => stopReadAloud(), [chatId]);
	return <FocusModeController chatId={chatId} root={transcript} />;
}

/** A tutor message's Markdown for reading aloud: its text parts, in order. */
export function messageSpeechMarkdown(parts: readonly { type: string; text?: string }[]): string {
	return parts.filter((part) => part.type === "text" && typeof part.text === "string").map((part) => part.text!).join("\n\n");
}
