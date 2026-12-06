import { CHECK_VERDICT_TOOL, GLOSSARY_TOOL, QUESTION_TOOLS, RENAME_SESSION_TOOL, textPartMessageId, type LhViewMessage, type LhViewPart } from "@/src/core";

/** Initial number of visible transcript units (rows / assistant parts) rendered
 *  from the bottom of a long session on open. Large enough to cover 2–3 full
 *  viewports while keeping initial Markdown/KaTeX mount cost tiny. */
export const INITIAL_TRANSCRIPT_UNITS = 36;

/** How many additional earlier units load automatically each time the learner
 *  scrolls near the top sentinel. */
export const TRANSCRIPT_LOAD_STEP = 36;

const SILENT_TOOLS: ReadonlySet<string> = new Set([
	`tool-${RENAME_SESSION_TOOL}`,
	`tool-${GLOSSARY_TOOL}`,
	`tool-${CHECK_VERDICT_TOOL}`,
	"tool-plan_init",
	"tool-atlas_init",
	"tool-atlas_mutate",
]);

const QUESTION_TOOL_TYPES: ReadonlySet<string> = new Set(
	(QUESTION_TOOLS as readonly string[]).map((name) => `tool-${name}`),
);

/** Visual weight of one assistant part for windowing. Silent bookkeeping calls
 *  and pending questions (which live in the dock, not the transcript) cost 0
 *  so they never crowd out visible prose or cards. */
export function assistantPartWeight(part: LhViewPart): number {
	if (part.pluginProblem || part.pluginQuestion) return 1;
	if (part.state === "output-error" && part.type.startsWith("tool-")) {
		return part.errorText === "Operation aborted" ? 0 : 1;
	}
	if (SILENT_TOOLS.has(part.type)) return 0;
	if (QUESTION_TOOL_TYPES.has(part.type)) {
		return part.state === "output-available" ? 1 : 0;
	}
	if (part.type === "step-start") return 0;
	return 1;
}

export interface TranscriptWindowSlice {
	message: LhViewMessage;
	/** Original index in the full `messages` array (preserves phase/anchor math). */
	messageIndex: number;
	/** Original first part index rendered inside `message.parts` (0 = full message). */
	partStart: number;
}

export interface TranscriptWindow {
	slices: TranscriptWindowSlice[];
	totalUnits: number;
	hiddenUnits: number;
	hasMore: boolean;
}

/** Count the total display units across the projected transcript. */
export function countTranscriptUnits(messages: readonly LhViewMessage[]): number {
	let total = 0;
	for (const message of messages) {
		if (message.role !== "assistant") {
			total += 1;
			continue;
		}
		let msgUnits = 0;
		for (const part of message.parts) msgUnits += assistantPartWeight(part);
		total += Math.max(1, msgUnits);
	}
	return total;
}

/**
 * Slice the trailing `maxUnits` display units from `messages`, preserving exact
 * original `messageIndex` and `partStart` indices. In teaching sessions,
 * `projectView` groups many consecutive turns into a single assistant message,
 * so slicing inside `message.parts` is essential to bound initial mount cost.
 */
export function sliceTranscriptWindow(
	messages: readonly LhViewMessage[],
	maxUnits: number,
): TranscriptWindow {
	const totalUnits = countTranscriptUnits(messages);
	if (!Number.isFinite(maxUnits) || maxUnits >= totalUnits || messages.length === 0) {
		return {
			slices: messages.map((message, messageIndex) => ({ message, messageIndex, partStart: 0 })),
			totalUnits,
			hiddenUnits: 0,
			hasMore: false,
		};
	}

	const budget = Math.max(1, Math.floor(maxUnits));
	let taken = 0;
	const reversed: TranscriptWindowSlice[] = [];

	for (let mi = messages.length - 1; mi >= 0 && taken < budget; mi--) {
		const message = messages[mi]!;
		if (message.role !== "assistant") {
			reversed.push({ message, messageIndex: mi, partStart: 0 });
			taken += 1;
			continue;
		}

		const parts = message.parts;
		if (parts.length === 0) {
			reversed.push({ message, messageIndex: mi, partStart: 0 });
			taken += 1;
			continue;
		}

		let partStart = parts.length;
		let takenInMessage = 0;
		for (let pi = parts.length - 1; pi >= 0; pi--) {
			const w = assistantPartWeight(parts[pi]!);
			if (w > 0 && taken + takenInMessage >= budget) break;
			partStart = pi;
			takenInMessage += w;
		}

		// Include any immediately preceding step-start / reasoning header paired with the first shown part.
		while (partStart > 0 && (parts[partStart - 1]!.type === "step-start" || parts[partStart - 1]!.type === "reasoning")) {
			partStart -= 1;
		}

		reversed.push({ message, messageIndex: mi, partStart });
		taken += Math.max(1, takenInMessage);
	}

	reversed.reverse();
	const hiddenUnits = Math.max(0, totalUnits - taken);
	return {
		slices: reversed,
		totalUnits,
		hiddenUnits,
		hasMore: hiddenUnits > 0 && (reversed[0]!.messageIndex > 0 || reversed[0]!.partStart > 0),
	};
}

/**
 * Compute how many trailing units must be visible to include a target message
 * or part (for URL hashes, glossary jumps, citation jumps, or "Show in chat").
 * Returns `null` when the target is not found in `messages`.
 */
export function unitsToReachSourceMessage(
	messages: readonly LhViewMessage[],
	sourceMessageId: string,
): number | null {
	let trailingUnits = 0;
	for (let mi = messages.length - 1; mi >= 0; mi--) {
		const message = messages[mi]!;
		if (message.role !== "assistant") {
			trailingUnits += 1;
			if (message.id === sourceMessageId) return trailingUnits;
			continue;
		}
		if (message.id === sourceMessageId) {
			let msgUnits = 0;
			for (const part of message.parts) msgUnits += assistantPartWeight(part);
			return trailingUnits + Math.max(1, msgUnits);
		}
		for (let pi = message.parts.length - 1; pi >= 0; pi--) {
			const part = message.parts[pi]!;
			trailingUnits += assistantPartWeight(part);
			const partSourceId = part.sourceMessageId ?? (part.type === "text" ? textPartMessageId(part.id) : null);
			if (partSourceId === sourceMessageId || part.toolCallId === sourceMessageId) {
				// Add small headroom so surrounding context above the target renders cleanly.
				return trailingUnits + 4;
			}
		}
	}
	return null;
}
