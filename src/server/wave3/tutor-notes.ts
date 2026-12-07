/**
 * Wave 3's live tutor notes (fork, docs/wave3-synthesis-and-transfer.md):
 * `<neuro_pacing_state>` and the other per-turn notes ride the cache-safe
 * tutor-state block with the mastery digest (src/core/tutor-state.ts),
 * never the system prompt. Each note is present only when it applies.
 */
import { crossCourseTutorNote } from "../cross-course/service.ts";
import { neuroPacingTutorNote } from "../neuro-pacing/service.ts";
import { wildModeTutorNoteForChat } from "../wild-mode/service.ts";

export interface Wave3TutorNoteSources {
	neuroPacing(): Promise<string | undefined>;
	/** `<cross_course_context>`: the accepted bridges touching the session. */
	crossCourse(chatId: string): Promise<string | undefined>;
	/** `<wild_mode>`: active only when opted in AND target concepts are proficient+. */
	wildMode(chatId: string): Promise<string | undefined>;
}

const DEFAULT_SOURCES: Wave3TutorNoteSources = {
	neuroPacing: () => neuroPacingTutorNote(),
	crossCourse: async (chatId) => crossCourseTutorNote(chatId),
	wildMode: async (chatId) => wildModeTutorNoteForChat(chatId),
};

/** This turn's Wave 3 notes for a session, joined; undefined when none applies. */
export async function wave3TutorNotes(chatId: string, sources: Wave3TutorNoteSources = DEFAULT_SOURCES): Promise<string | undefined> {
	const notes = await Promise.all([
		sources.neuroPacing().catch(() => undefined),
		sources.crossCourse(chatId).catch(() => undefined),
		sources.wildMode(chatId).catch(() => undefined),
	]);
	return notes.filter((note): note is string => Boolean(note?.trim())).join("\n\n") || undefined;
}

/** The mastery digest and the Wave 3 notes as one tutor-state text. */
export function joinTutorNotes(...notes: Array<string | undefined>): string | undefined {
	return notes.filter((note): note is string => Boolean(note?.trim())).join("\n\n") || undefined;
}
