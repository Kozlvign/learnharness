"use client";
/**
 * Browser transport for the living glossary API (fork feature, docs/glossary.md).
 */
import {
	GLOSSARY_HEADER,
	type GlossaryEntry,
	type GlossaryPhase,
	type GlossarySettings,
	type GlossaryToolInput,
	type GlossaryView,
} from "@/src/core";

const WRITE_HEADERS = {
	"Content-Type": "application/json",
	[GLOSSARY_HEADER]: "1",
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

export async function fetchGlossaryView(chatId?: string): Promise<GlossaryView> {
	const query = chatId ? `?chatId=${encodeURIComponent(chatId)}` : "";
	const res = await fetch(`/api/glossary${query}`, { cache: "no-store" });
	if (!res.ok) throw new Error(await readError(res, "Could not load the glossary."));
	return (await res.json()) as GlossaryView;
}

export async function createGlossaryEntryApi(
	input: GlossaryToolInput & { chatId?: string },
): Promise<{ entry: GlossaryEntry; view: GlossaryView }> {
	const res = await fetch("/api/glossary/entries", {
		method: "POST",
		headers: WRITE_HEADERS,
		body: JSON.stringify(input),
	});
	if (!res.ok) throw new Error(await readError(res, "Could not save the glossary term."));
	return (await res.json()) as { entry: GlossaryEntry; view: GlossaryView };
}

export async function updateGlossaryEntryApi(
	id: string,
	input: GlossaryToolInput & { nodeId?: string | null },
): Promise<{ entry: GlossaryEntry }> {
	const res = await fetch(`/api/glossary/entries/${encodeURIComponent(id)}`, {
		method: "PATCH",
		headers: WRITE_HEADERS,
		body: JSON.stringify(input),
	});
	if (!res.ok) throw new Error(await readError(res, "Could not update the glossary term."));
	return (await res.json()) as { entry: GlossaryEntry };
}

export async function deleteGlossaryEntryApi(id: string): Promise<void> {
	const res = await fetch(`/api/glossary/entries/${encodeURIComponent(id)}`, {
		method: "DELETE",
		headers: WRITE_HEADERS,
	});
	if (!res.ok) throw new Error(await readError(res, "Could not delete the glossary term."));
}

export async function muteGlossaryEntryApi(id: string, chatId: string, muted: boolean): Promise<GlossaryView> {
	const res = await fetch(`/api/glossary/entries/${encodeURIComponent(id)}/mute`, {
		method: "POST",
		headers: WRITE_HEADERS,
		body: JSON.stringify({ chatId, muted }),
	});
	if (!res.ok) throw new Error(await readError(res, "Could not update the glossary visibility."));
	return (await res.json()) as GlossaryView;
}

export async function sendGlossaryToAnkiApi(
	id: string,
	chatId?: string,
): Promise<{ cardId: string; status: "queued" | "sent" }> {
	const res = await fetch(`/api/glossary/entries/${encodeURIComponent(id)}/anki`, {
		method: "POST",
		headers: WRITE_HEADERS,
		body: JSON.stringify(chatId ? { chatId } : {}),
	});
	if (!res.ok) throw new Error(await readError(res, "Could not send the term to Anki."));
	return (await res.json()) as { cardId: string; status: "queued" | "sent" };
}

export async function defineGlossarySelectionApi(input: {
	chatId: string;
	selection: string;
	passage: string;
	sourceMessageId?: string;
}): Promise<{ entry: GlossaryEntry }> {
	const res = await fetch("/api/glossary/define", {
		method: "POST",
		headers: WRITE_HEADERS,
		body: JSON.stringify(input),
	});
	if (!res.ok) throw new Error(await readError(res, "Could not define the selected term."));
	return (await res.json()) as { entry: GlossaryEntry };
}

export async function extractSessionGlossaryApi(chatId: string): Promise<GlossaryView> {
	const res = await fetch("/api/glossary/extract", {
		method: "POST",
		headers: WRITE_HEADERS,
		body: JSON.stringify({ chatId }),
	});
	if (!res.ok) throw new Error(await readError(res, "Could not start glossary extraction."));
	return (await res.json()) as GlossaryView;
}

export async function recordGlossaryLookupApi(input: {
	chatId: string;
	entryId: string;
	phase: GlossaryPhase;
	revealed: boolean;
}): Promise<void> {
	const res = await fetch("/api/glossary/lookup", {
		method: "POST",
		headers: WRITE_HEADERS,
		body: JSON.stringify(input),
	});
	if (!res.ok) throw new Error(await readError(res, "Could not record the glossary lookup."));
}

export async function fetchGlossarySettingsApi(): Promise<GlossarySettings> {
	const res = await fetch("/api/glossary/settings", { cache: "no-store" });
	if (!res.ok) throw new Error(await readError(res, "Could not load the glossary settings."));
	return ((await res.json()) as { settings: GlossarySettings }).settings;
}

export async function saveGlossarySettingsApi(
	patch: Partial<Omit<GlossarySettings, "model" | "thinkingLevel">> & {
		model?: { provider: string; id: string } | null;
		thinkingLevel?: GlossarySettings["thinkingLevel"] | null;
	},
): Promise<GlossarySettings> {
	const res = await fetch("/api/glossary/settings", {
		method: "PUT",
		headers: WRITE_HEADERS,
		body: JSON.stringify(patch),
	});
	if (!res.ok) throw new Error(await readError(res, "Could not save the glossary settings."));
	return ((await res.json()) as { settings: GlossarySettings }).settings;
}
