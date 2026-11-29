/**
 * Study sheets, server storage (fork feature, docs/study-sheets.md):
 *
 *   <data>/study-sheets/<nodeId>.json        the generated sheet
 *   <data>/study-sheets/notes/<nodeId>.json  the learner's notes (apart, so
 *                                            a new generation never touches them)
 *   <data>/study-sheets/settings.json        the optional model override
 *   <data>/study-sheets/usage.jsonl          one line per generation
 *
 * Nothing here touches the graph's ledgers. Records are replaced atomically
 * (src/store/atomic-write.ts); a reader sees the old file or the new one.
 * Deleting a node removes its sheet and notes (`pruneStudySheets`, called
 * by the four places that remove nodes); the usage log stays, because the
 * money was spent.
 *
 * Every change is announced on the event bus as `study-sheets-changed`.
 */
import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { PATHS } from "../../../config.ts";
import {
	isStudySheetNodeId,
	parseStudySheetNote,
	parseStudySheetRecord,
	parseStudySheetSettings,
	STUDY_SHEET_NOTE_MAX,
	type StudySheetNote,
	type StudySheetRecord,
	type StudySheetRunUsage,
	type StudySheetSettings,
} from "../../core/study-sheets/contract.ts";
import { emit } from "../../core/events.ts";
import { writeFileAtomicSync } from "../../store/atomic-write.ts";
import type { GraphStore } from "../../core/ports.ts";

export function studySheetsDir(): string {
	return path.join(PATHS.data, "study-sheets");
}

function sheetFile(nodeId: string): string {
	return path.join(studySheetsDir(), `${nodeId}.json`);
}

function noteFile(nodeId: string): string {
	return path.join(studySheetsDir(), "notes", `${nodeId}.json`);
}

function settingsFile(): string {
	return path.join(studySheetsDir(), "settings.json");
}

function usageFile(): string {
	return path.join(studySheetsDir(), "usage.jsonl");
}

function readJson(file: string): unknown {
	try {
		return JSON.parse(readFileSync(file, "utf8")) as unknown;
	} catch {
		return undefined;
	}
}

function writeJson(file: string, value: unknown): void {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileAtomicSync(file, `${JSON.stringify(value, null, "\t")}\n`, { allowInPlaceFallback: true });
}

function assertNodeId(nodeId: string): void {
	if (!isStudySheetNodeId(nodeId)) throw new Error(`Not a node id: ${nodeId}`);
}

/** Tell open views to re-read. */
export function announceStudySheets(nodeId?: string): void {
	emit("study-sheets-changed", nodeId ? { nodeId } : {});
}

// ─── sheets ─────────────────────────────────────────────────────────────────

export function readStudySheet(nodeId: string): StudySheetRecord | null {
	if (!isStudySheetNodeId(nodeId)) return null;
	return parseStudySheetRecord(readJson(sheetFile(nodeId)), nodeId);
}

export function writeStudySheet(record: StudySheetRecord): void {
	assertNodeId(record.nodeId);
	writeJson(sheetFile(record.nodeId), record);
	announceStudySheets(record.nodeId);
}

/** The node ids that have a sheet file (ready or error). */
export function listStudySheetIds(): string[] {
	let names: string[];
	try {
		names = readdirSync(studySheetsDir());
	} catch {
		return [];
	}
	return names.flatMap((name) => {
		if (!name.endsWith(".json")) return [];
		const id = name.slice(0, -".json".length);
		return isStudySheetNodeId(id) ? [id] : [];
	});
}

// ─── notes ──────────────────────────────────────────────────────────────────

export function readStudySheetNote(nodeId: string): StudySheetNote | null {
	if (!isStudySheetNodeId(nodeId)) return null;
	return parseStudySheetNote(readJson(noteFile(nodeId)));
}

/** Save the learner's notes; empty text removes the file. */
export function saveStudySheetNote(nodeId: string, text: string): StudySheetNote | null {
	assertNodeId(nodeId);
	const value = text.slice(0, STUDY_SHEET_NOTE_MAX);
	if (value.trim() === "") {
		rmSync(noteFile(nodeId), { force: true });
		return null;
	}
	const note: StudySheetNote = { text: value, updatedAt: new Date().toISOString() };
	writeJson(noteFile(nodeId), note);
	return note;
}

// ─── settings ───────────────────────────────────────────────────────────────

export function readStudySheetSettings(): StudySheetSettings {
	return parseStudySheetSettings(readJson(settingsFile()));
}

export function saveStudySheetSettings(next: StudySheetSettings): StudySheetSettings {
	const settings = parseStudySheetSettings(next);
	writeJson(settingsFile(), settings);
	announceStudySheets();
	return settings;
}

// ─── usage ──────────────────────────────────────────────────────────────────

export function appendStudySheetUsage(run: StudySheetRunUsage): void {
	mkdirSync(studySheetsDir(), { recursive: true });
	appendFileSync(usageFile(), `${JSON.stringify(run)}\n`);
}

/** Every logged generation; malformed lines are skipped. */
export function readStudySheetUsage(): StudySheetRunUsage[] {
	let raw: string;
	try {
		raw = readFileSync(usageFile(), "utf8");
	} catch {
		return [];
	}
	return raw.split(/\r?\n/).flatMap((line) => {
		if (!line.trim()) return [];
		try {
			const run = JSON.parse(line) as Partial<StudySheetRunUsage>;
			if (typeof run.startedAt !== "number" || typeof run.model !== "string" || !Array.isArray(run.steps)) return [];
			return [{
				startedAt: run.startedAt,
				at: typeof run.at === "string" ? run.at : new Date(run.startedAt).toISOString(),
				durationMs: typeof run.durationMs === "number" ? run.durationMs : 0,
				nodeId: typeof run.nodeId === "string" ? run.nodeId : "",
				nodeName: typeof run.nodeName === "string" ? run.nodeName : "",
				model: run.model,
				steps: run.steps,
				ok: run.ok === true,
			}];
		} catch {
			return [];
		}
	});
}

// ─── deletion ───────────────────────────────────────────────────────────────

/** Cancels queued or running generations of nodes that are gone. The
 *  pipeline registers it when it loads; until then nothing is queued. */
const CANCEL = Symbol.for("lh.study-sheets.cancel");
const globalState = globalThis as typeof globalThis & { [CANCEL]?: (isGone: (nodeId: string) => boolean) => void };

export function registerStudySheetCancel(cancel: (isGone: (nodeId: string) => boolean) => void): void {
	globalState[CANCEL] = cancel;
}

/** Remove one node's sheet and notes, and stop its generation. */
export function deleteStudySheet(nodeId: string): void {
	if (!isStudySheetNodeId(nodeId)) return;
	globalState[CANCEL]?.((id) => id === nodeId);
	rmSync(sheetFile(nodeId), { force: true });
	rmSync(noteFile(nodeId), { force: true });
}

/**
 * After a deletion rewrote the graph: remove the sheets and notes of every
 * node that no longer exists. Synchronous, so it fits inside the deletion
 * paths' own synchronous blocks. Never throws: a sheet that could not be
 * removed is only an orphan file, and the deletion itself has succeeded.
 */
export function pruneStudySheets(graphStore: Pick<GraphStore, "readNodes">): void {
	try {
		const alive = new Set(graphStore.readNodes().map((node) => node.id));
		const ids = new Set(listStudySheetIds());
		try {
			for (const name of readdirSync(path.join(studySheetsDir(), "notes"))) {
				if (name.endsWith(".json")) ids.add(name.slice(0, -".json".length));
			}
		} catch { /* no notes yet */ }
		const gone = new Set([...ids].filter((id) => isStudySheetNodeId(id) && !alive.has(id)));
		// Queued nodes may have no file yet: the pipeline checks its own queue.
		globalState[CANCEL]?.((id) => !alive.has(id));
		for (const id of gone) {
			rmSync(sheetFile(id), { force: true });
			rmSync(noteFile(id), { force: true });
		}
		if (gone.size > 0) announceStudySheets();
	} catch (err) {
		console.error("[study-sheets] could not prune sheets of deleted nodes:", err);
	}
}
