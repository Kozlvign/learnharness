"use client";
/**
 * Browser transport for the study sheets API (fork feature,
 * docs/study-sheets.md).
 */
import {
	STUDY_SHEET_HEADER,
	type StudySheetNote,
	type StudySheetSettings,
	type StudySheetsOverview,
	type StudySheetView,
} from "@/src/core";

const WRITE_HEADERS = {
	"Content-Type": "application/json",
	[STUDY_SHEET_HEADER]: "1",
};

async function readError(res: Response, fallback: string): Promise<string> {
	try {
		const body = (await res.json()) as { error?: unknown };
		if (typeof body?.error === "string" && body.error.trim()) return body.error;
	} catch {
		/* non-JSON body */
	}
	return fallback;
}

export async function fetchStudySheetsOverview(): Promise<StudySheetsOverview> {
	const res = await fetch("/api/study-sheets", { cache: "no-store" });
	if (!res.ok) throw new Error(await readError(res, "Could not load the study sheets."));
	return (await res.json()) as StudySheetsOverview;
}

export async function fetchStudySheet(nodeId: string): Promise<StudySheetView> {
	const res = await fetch(`/api/study-sheets/${encodeURIComponent(nodeId)}`, { cache: "no-store" });
	if (!res.ok) throw new Error(await readError(res, "Could not load the study sheet."));
	return (await res.json()) as StudySheetView;
}

export async function generateStudySheet(nodeId: string, options: { force?: boolean; instruction?: string } = {}): Promise<StudySheetView> {
	const res = await fetch(`/api/study-sheets/${encodeURIComponent(nodeId)}/generate`, {
		method: "POST",
		headers: WRITE_HEADERS,
		body: JSON.stringify(options),
	});
	if (!res.ok) throw new Error(await readError(res, "Could not start the study sheet."));
	return (await res.json()) as StudySheetView;
}

export async function generateMissingStudySheets(): Promise<StudySheetsOverview> {
	const res = await fetch("/api/study-sheets/generate-missing", { method: "POST", headers: WRITE_HEADERS, body: "{}" });
	if (!res.ok) throw new Error(await readError(res, "Could not start the study sheets."));
	return (await res.json()) as StudySheetsOverview;
}

export async function saveStudySheetNote(nodeId: string, text: string): Promise<StudySheetNote | null> {
	const res = await fetch(`/api/study-sheets/${encodeURIComponent(nodeId)}/note`, {
		method: "PUT",
		headers: WRITE_HEADERS,
		body: JSON.stringify({ text }),
	});
	if (!res.ok) throw new Error(await readError(res, "Could not save your notes."));
	return ((await res.json()) as { note: StudySheetNote | null }).note;
}

export async function fetchStudySheetSettings(): Promise<StudySheetSettings> {
	const res = await fetch("/api/study-sheets/settings", { cache: "no-store" });
	if (!res.ok) throw new Error(await readError(res, "Could not load the study sheet settings."));
	return ((await res.json()) as { settings: StudySheetSettings }).settings;
}

export async function saveStudySheetSettings(settings: StudySheetSettings): Promise<StudySheetSettings> {
	const res = await fetch("/api/study-sheets/settings", {
		method: "PUT",
		headers: WRITE_HEADERS,
		body: JSON.stringify(settings),
	});
	if (!res.ok) throw new Error(await readError(res, "Could not save the study sheet settings."));
	return ((await res.json()) as { settings: StudySheetSettings }).settings;
}
