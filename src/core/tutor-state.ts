/**
 * The turn's tutor state (fork, docs/performance.md).
 *
 * The notes that change from turn to turn (`<course_atlas>`,
 * `<learner_mastery>`, the pedagogical supervisor's directive) used to sit
 * in the system prompt's tail. Any change there rewrote the start of every
 * request, so the provider's prompt cache missed the whole conversation on
 * almost every turn, and the Claude Code CLI could not keep its process.
 *
 * Now the system prompt holds only what changes when the learner changes
 * it, and the live state is one user-role block at a FIXED point: right
 * after the transcript the turn started from. Every request of the run
 * carries the same block at the same place, so each request extends the
 * previous one's prefix. The block is model-facing only: it is never saved
 * in the record (the next turn builds a fresh one after its own starting
 * transcript), so it stays compaction-proof exactly like the old tail.
 *
 * Pure; browser-safe.
 */

import type { AgentMessage } from "@earendil-works/pi-agent-core";

/** The marker's custom type: model-facing, never persisted or displayed. */
export const TUTOR_STATE_TYPE = "tutor-state";

/** Tags the user message the block becomes on the wire. Non-enumerable, so
 * no serialization or provider payload ever carries it. */
const TUTOR_STATE_MARK = Symbol.for("lh.tutorState");

/** Marks `message` as the model-facing form of a tutor-state block. The
 * bridges that keep a live session (Claude Code, Antigravity) match a
 * conversation without it: each run rebuilds the block at a new place. */
export function markTutorStateMessage<T extends object>(message: T): T {
	Object.defineProperty(message, TUTOR_STATE_MARK, { value: true, enumerable: false });
	return message;
}

/** Whether `message` is the model-facing form of a tutor-state block. */
export function isTutorStateMessage(message: unknown): boolean {
	return typeof message === "object" && message !== null && (message as { [TUTOR_STATE_MARK]?: unknown })[TUTOR_STATE_MARK] === true;
}

/**
 * Returns the conversion step for one run: given the agent's messages, the
 * same list with the tutor-state block inserted after the last message of
 * `initial` (the run's starting transcript). The block's object is built
 * once, so every request carries identical bytes. When the anchor is gone
 * (never expected), the block goes last.
 */
export function withTutorState(initial: readonly AgentMessage[], text: string): (messages: AgentMessage[]) => AgentMessage[] {
	let anchor: string | undefined;
	for (let i = initial.length - 1; i >= 0; i--) {
		const message = initial[i] as { role?: string; id?: unknown };
		if (message.role === "system") continue;
		if (typeof message.id === "string") anchor = message.id;
		break;
	}
	const marker = {
		role: "custom",
		customType: TUTOR_STATE_TYPE,
		content: text,
		display: false,
		details: {},
		timestamp: Date.now(),
		id: `${TUTOR_STATE_TYPE}-${anchor ?? "start"}`,
	} as unknown as AgentMessage;
	return (messages) => {
		const index = anchor === undefined ? -1 : messages.findIndex((message) => (message as { id?: unknown }).id === anchor);
		if (index < 0) return [...messages, marker];
		return [...messages.slice(0, index + 1), marker, ...messages.slice(index + 1)];
	};
}
