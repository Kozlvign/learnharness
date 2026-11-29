"use client";
/**
 * Browser transport for the notebook endpoints (fork feature, docs/notebook.md).
 */
import {
	NOTEBOOK_HEADER,
	sanitizeNotebookDocument,
	sanitizeNotebookPrefs,
	type NotebookDocument,
	type NotebookPrefs,
	type NotebookScope,
} from "@/src/core";

const WRITE_HEADERS = { "Content-Type": "application/json", [NOTEBOOK_HEADER]: "1" };
/** Browsers cap a keepalive request's body at 64 KiB. */
const KEEPALIVE_LIMIT = 60_000;

async function readError(res: Response, fallback: string): Promise<string> {
	try {
		const body = (await res.json()) as { error?: unknown };
		if (typeof body?.error === "string" && body.error.trim()) return body.error;
	} catch {
		/* non-JSON body */
	}
	return fallback;
}

function query(scope: NotebookScope, chatId: string): string {
	return scope === "session" ? `scope=session&chatId=${encodeURIComponent(chatId)}` : "scope=global";
}

export async function fetchNotebook(scope: NotebookScope, chatId: string): Promise<NotebookDocument | null> {
	const res = await fetch(`/api/notebook?${query(scope, chatId)}`, { cache: "no-store" });
	if (!res.ok) throw new Error(await readError(res, "The notebook could not be loaded."));
	const body = (await res.json()) as { document?: unknown };
	return body.document ? sanitizeNotebookDocument(body.document) : null;
}

export async function fetchNotebookSummary(chatId: string): Promise<boolean> {
	const res = await fetch(`/api/notebook?${query("session", chatId)}&summary=1`, { cache: "no-store" });
	if (!res.ok) throw new Error(await readError(res, "The notebook could not be loaded."));
	const body = (await res.json()) as { hasContent?: unknown };
	return body.hasContent === true;
}

export async function putNotebook(scope: NotebookScope, chatId: string, document: NotebookDocument, options: { keepalive?: boolean } = {}): Promise<void> {
	const body = JSON.stringify({ scope, ...(scope === "session" ? { chatId } : {}), document });
	const res = await fetch("/api/notebook", {
		method: "PUT",
		headers: WRITE_HEADERS,
		body,
		keepalive: !!options.keepalive && body.length < KEEPALIVE_LIMIT,
	});
	if (!res.ok) throw new Error(await readError(res, "The notebook could not be saved."));
}

export async function fetchNotebookPrefs(): Promise<NotebookPrefs> {
	const res = await fetch("/api/notebook/prefs", { cache: "no-store" });
	if (!res.ok) throw new Error(await readError(res, "The notebook preferences could not be loaded."));
	const body = (await res.json()) as { prefs?: unknown };
	return sanitizeNotebookPrefs(body.prefs);
}

export async function putNotebookPrefs(prefs: NotebookPrefs, options: { keepalive?: boolean } = {}): Promise<void> {
	const res = await fetch("/api/notebook/prefs", {
		method: "PUT",
		headers: WRITE_HEADERS,
		body: JSON.stringify(prefs),
		keepalive: !!options.keepalive,
	});
	if (!res.ok) throw new Error(await readError(res, "The notebook preferences could not be saved."));
}

/** The transport the store uses; tests substitute their own. */
export interface NotebookTransport {
	fetchNotebook: typeof fetchNotebook;
	fetchNotebookSummary: typeof fetchNotebookSummary;
	putNotebook: typeof putNotebook;
	fetchNotebookPrefs: typeof fetchNotebookPrefs;
	putNotebookPrefs: typeof putNotebookPrefs;
}

export const httpNotebookTransport: NotebookTransport = {
	fetchNotebook,
	fetchNotebookSummary,
	putNotebook,
	fetchNotebookPrefs,
	putNotebookPrefs,
};
