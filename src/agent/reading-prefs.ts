/**
 * The stored reading flow preferences and the tutor's pace note (fork
 * feature, docs/reading-flow.md).
 *
 * The record lives in its own file, `<data>/reading.json`, beside upstream's
 * settings record, so upstream's settings schema stays untouched (the same
 * pattern as language.json). It sits here, beside language.ts, because the
 * teacher reads the pace when its prompt is built; the HTTP route
 * (src/server/reading-http.ts) reads and writes through this module too.
 */
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import {
	applyReadingPrefsPatch,
	DEFAULT_READING_PREFS,
	effectiveDeliveryMode,
	effectiveTeachingPace,
	sanitizeReadingPrefs,
	teachingPaceNote,
	type ReadingPrefs,
} from "../core/reading-prefs.ts";

const STATE = Symbol.for("lh.reading-prefs");
type State = { file: string; mtimeMs: number; prefs: ReadingPrefs };
const globalState = globalThis as typeof globalThis & { [STATE]?: State };

/** Resolved per call, so tests can point LH_DATA_DIR at a scratch folder. */
export function readingPrefsFile(): string {
	const root = process.env.LH_DATA_DIR ? path.resolve(/* turbopackIgnore: true */ process.env.LH_DATA_DIR) : PATHS.data;
	return path.join(/* turbopackIgnore: true */ root, "reading.json");
}

function copy(prefs: ReadingPrefs): ReadingPrefs {
	return {
		...prefs,
		sessionPaces: { ...prefs.sessionPaces },
		sessionDeliveryModes: { ...prefs.sessionDeliveryModes },
		tts: { ...prefs.tts },
		stuckNudge: { ...prefs.stuckNudge },
	};
}

/** The current preferences. The file is re-read only when it changes on disk;
 *  a missing or unreadable file means the defaults. */
export function readReadingPrefs(): ReadingPrefs {
	const file = readingPrefsFile();
	let mtimeMs = -1;
	try { mtimeMs = statSync(file).mtimeMs; } catch { /* no file yet: defaults */ }
	const cached = globalState[STATE];
	if (cached && cached.file === file && cached.mtimeMs === mtimeMs) return copy(cached.prefs);
	let prefs = sanitizeReadingPrefs(DEFAULT_READING_PREFS);
	if (mtimeMs >= 0) {
		try { prefs = sanitizeReadingPrefs(JSON.parse(readFileSync(file, "utf8"))); } catch { /* unreadable: defaults */ }
	}
	globalState[STATE] = { file, mtimeMs, prefs };
	return copy(prefs);
}

/** Applies a partial update; null when the patch is invalid (nothing is written). */
export function saveReadingPrefs(patch: unknown): ReadingPrefs | null {
	const next = applyReadingPrefsPatch(readReadingPrefs(), patch);
	if (!next) return null;
	const file = readingPrefsFile();
	mkdirSync(path.dirname(file), { recursive: true });
	// Like language.json: a temporary file beside it, then a rename, so a
	// reader never sees half a record (the agent layer has no store adapters).
	const temporary = `${file}.${process.pid}.tmp`;
	writeFileSync(temporary, `${JSON.stringify(next, null, "\t")}\n`);
	renameSync(temporary, file);
	let mtimeMs = -1;
	try { mtimeMs = statSync(file).mtimeMs; } catch { /* re-read next time */ }
	globalState[STATE] = { file, mtimeMs, prefs: next };
	return copy(next);
}

/** The `<teaching_pace>` note for a teaching session's prompt. Never throws:
 *  a storage problem falls back to the default pace. */
export function teachingPaceContextNote(chatId: string | undefined): string {
	let prefs: ReadingPrefs;
	try { prefs = readReadingPrefs(); } catch { prefs = sanitizeReadingPrefs(DEFAULT_READING_PREFS); }
	return teachingPaceNote(effectiveTeachingPace(prefs, chatId), effectiveDeliveryMode(prefs, chatId));
}
