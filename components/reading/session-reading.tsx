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

/** One tutor block inside a grouped assistant view message. Answered checks
 *  do not break the view group, so one group can hold several blocks; each
 *  block gets its own Listen, recast and side question. */
export interface AssistantMessageSegment {
	/** Stable id: the view message's id for its first block, else the source
	 *  message id of the step that opens the block. Keys Listen and recasts. */
	id: string;
	/** The block's first part index in the view message (its opening step). */
	start: number;
	/** One past the block's last part index; also its side entry's key. */
	end: number;
	/** The first part index shown (the transcript window may start mid-block). */
	renderFrom: number;
}

/** Split a grouped assistant view message's parts at the side segment
 *  boundaries (the same boundaries as the side question entries: an answered
 *  check or a real learner input ends a block; the tutor's own tool steps do
 *  not). Blocks with nothing shown at or after `partStart` are left out. */
export function splitAssistantMessageSegments(
	messageId: string,
	parts: readonly { type: string; sourceMessageId?: string }[],
	segmentOf: ReadonlyMap<string, string | null>,
	partStart = 0,
): AssistantMessageSegment[] {
	const starts: { start: number; id: string }[] = [{ start: 0, id: messageId }];
	let source: string | null = null;
	for (const [index, part] of parts.entries()) {
		if (part.type !== "step-start") continue;
		const next = segmentOf.get(part.sourceMessageId ?? "") ?? null;
		if (index > 0 && next !== source) starts.push({ start: index, id: part.sourceMessageId || `${messageId}-s${index}` });
		source = next;
	}
	const segments: AssistantMessageSegment[] = [];
	for (const [i, { start, id }] of starts.entries()) {
		const end = starts[i + 1]?.start ?? parts.length;
		const renderFrom = Math.max(start, partStart);
		if (renderFrom < end) segments.push({ id, start, end, renderFrom });
	}
	return segments;
}
