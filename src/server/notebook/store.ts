/**
 * Notebook storage (fork feature, docs/notebook.md).
 *
 * Persists under `<data>/notebooks/`, apart from upstream's records:
 *   - sessions/<chatId>.json  one session's notebook
 *   - global.json             the notebook every session shares
 *   - prefs.json              the drawer's preferences (height, mode, tools)
 *
 * Every read and write passes through the core sanitizer. Writes replace the
 * file atomically (src/store/atomic-write.ts). A file that no longer parses
 * is moved aside, never overwritten, so a damaged notebook can be recovered.
 */
import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../../config.ts";
import {
	DEFAULT_NOTEBOOK_PREFS,
	isNotebookChatId,
	notebookHasContent,
	sanitizeNotebookDocument,
	sanitizeNotebookPrefs,
	type NotebookDocument,
	type NotebookPrefs,
	type NotebookScope,
} from "../../core/notebook.ts";
import { writeFileAtomicSync } from "../../store/atomic-write.ts";

export function notebookDir(): string {
	const root = process.env.LH_DATA_DIR ? path.resolve(/* turbopackIgnore: true */ process.env.LH_DATA_DIR) : PATHS.data;
	return path.join(/* turbopackIgnore: true */ root, "notebooks");
}

export class NotebookIdError extends Error {}

/** The file of one notebook. Session ids follow the chat store's id rule. */
export function notebookFile(scope: NotebookScope, chatId?: string): string {
	if (scope === "global") return path.join(notebookDir(), "global.json");
	if (!isNotebookChatId(chatId)) throw new NotebookIdError("Invalid session id.");
	return path.join(notebookDir(), "sessions", `${chatId}.json`);
}

export function notebookPrefsFile(): string {
	return path.join(notebookDir(), "prefs.json");
}

function readJsonFile(file: string): { found: false } | { found: true; value: unknown } {
	let text: string;
	try {
		text = fs.readFileSync(file, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { found: false };
		throw error;
	}
	try {
		return { found: true, value: JSON.parse(text) as unknown };
	} catch {
		// Keep the damaged bytes beside the notebook instead of overwriting them.
		const aside = `${file}.corrupt-${Date.now()}`;
		try {
			fs.renameSync(file, aside);
			console.warn(`[notebook] ${file} could not be read; kept it as ${aside}`);
		} catch (cause) {
			console.warn(`[notebook] ${file} could not be read or moved aside:`, cause);
		}
		return { found: false };
	}
}

function writeJsonFile(file: string, value: unknown): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	writeFileAtomicSync(file, `${JSON.stringify(value)}\n`);
}

/** The saved notebook, or null when none was saved yet. */
export function readNotebook(scope: NotebookScope, chatId?: string): NotebookDocument | null {
	const read = readJsonFile(notebookFile(scope, chatId));
	return read.found ? sanitizeNotebookDocument(read.value) : null;
}

/** Saves the notebook and answers what was stored (sanitized). */
export function saveNotebook(scope: NotebookScope, chatId: string | undefined, value: unknown): NotebookDocument | null {
	const document = sanitizeNotebookDocument(value);
	if (!document) return null;
	writeJsonFile(notebookFile(scope, chatId), document);
	return document;
}

/** The dock button's dot: does this session's notebook hold anything? */
export function hasSessionNotebookContent(chatId: string): boolean {
	return notebookHasContent(readNotebook("session", chatId));
}

export function readNotebookPrefs(): NotebookPrefs {
	const read = readJsonFile(notebookPrefsFile());
	return read.found ? sanitizeNotebookPrefs(read.value) : { ...DEFAULT_NOTEBOOK_PREFS };
}

/** Merges a partial update over the saved preferences. */
export function saveNotebookPrefs(patch: unknown): NotebookPrefs {
	const prefs = sanitizeNotebookPrefs(patch, readNotebookPrefs());
	writeJsonFile(notebookPrefsFile(), prefs);
	return prefs;
}
