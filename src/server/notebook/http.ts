/**
 * Notebook HTTP handlers (fork feature, docs/notebook.md):
 *
 *   GET /api/notebook?scope=session&chatId=<id>            the session's notebook (null before the first save)
 *   GET /api/notebook?scope=global                         the shared notebook
 *   GET /api/notebook?scope=session&chatId=<id>&summary=1  { hasContent } for the dock button's dot
 *   PUT /api/notebook                                      { scope, chatId?, document } → the stored notebook
 *   GET /api/notebook/prefs                                the drawer's preferences
 *   PUT /api/notebook/prefs                                a partial preferences update
 *
 * Reads need a same-origin request; writes also need `x-learnharness-notebook: 1`,
 * like the other fork controls (src/server/language-http.ts).
 */
import { NOTEBOOK_HEADER, NOTEBOOK_MAX_BODY, isNotebookChatId, type NotebookScope } from "../../core/notebook.ts";
import { subscriptionRequestOrigin } from "../web-subscription-http.ts";
import { hasSessionNotebookContent, readNotebook, readNotebookPrefs, saveNotebook, saveNotebookPrefs } from "./store.ts";

const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const MAX_PREFS_BODY = 4096;

function sameOrigin(request: Request): boolean {
	const origin = subscriptionRequestOrigin(request);
	if (!origin || request.headers.get("sec-fetch-site") === "cross-site") return false;
	const supplied = request.headers.get("origin");
	if (request.method === "GET") return !supplied || supplied === origin;
	return supplied === origin && request.headers.get(NOTEBOOK_HEADER) === "1";
}

function json(body: unknown, status = 200): Response {
	return Response.json(body, { status, headers: HEADERS });
}

function error(message: string, status: number): Response {
	return json({ error: message }, status);
}

function forbidden(): Response {
	return error("The notebook requires a same-origin LearnHarness request.", 403);
}

function isObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Reads a JSON body up to `limit` bytes, streaming so an oversized body stops early. */
async function readJson(request: Request, limit: number): Promise<unknown> {
	if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") return error("Expected JSON.", 415);
	if (Number(request.headers.get("content-length")) > limit) return error("The notebook is too large to save.", 413);
	const reader = request.body?.getReader();
	if (!reader) return error("Expected JSON.", 400);
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		for (;;) {
			const next = await reader.read();
			if (next.done) break;
			size += next.value.byteLength;
			if (size > limit) {
				await reader.cancel().catch(() => undefined);
				return error("The notebook is too large to save.", 413);
			}
			chunks.push(next.value);
		}
	} finally {
		reader.releaseLock();
	}
	try {
		return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
	} catch {
		return error("Expected JSON.", 400);
	}
}

function scopeOf(value: unknown): NotebookScope | null {
	return value === "session" || value === "global" ? value : null;
}

function storageFailure(cause: unknown): Response {
	console.error("[notebook] could not save:", cause);
	return error("The notebook could not be saved.", 500);
}

export async function notebookResponse(request: Request): Promise<Response> {
	if (!sameOrigin(request)) return forbidden();
	if (request.method === "GET") {
		const query = new URL(request.url).searchParams;
		const scope = scopeOf(query.get("scope"));
		const chatId = query.get("chatId") ?? undefined;
		if (!scope) return error("Unknown notebook scope.", 400);
		if (scope === "session" && !isNotebookChatId(chatId)) return error("Invalid session id.", 400);
		try {
			if (query.get("summary") === "1") {
				if (scope !== "session") return error("Summaries are per session.", 400);
				return json({ hasContent: hasSessionNotebookContent(chatId!) });
			}
			return json({ document: readNotebook(scope, chatId) });
		} catch (cause) {
			console.error("[notebook] could not read:", cause);
			return error("The notebook could not be read.", 500);
		}
	}
	if (request.method !== "PUT") return error("Unsupported method.", 405);
	const body = await readJson(request, NOTEBOOK_MAX_BODY);
	if (body instanceof Response) return body;
	if (!isObject(body)) return error("Expected a notebook.", 400);
	const scope = scopeOf(body.scope);
	if (!scope) return error("Unknown notebook scope.", 400);
	const chatId = scope === "session" ? body.chatId : undefined;
	if (scope === "session" && !isNotebookChatId(chatId)) return error("Invalid session id.", 400);
	try {
		const document = saveNotebook(scope, chatId as string | undefined, body.document);
		if (!document) return error("Expected a notebook.", 400);
		return json({ document });
	} catch (cause) {
		return storageFailure(cause);
	}
}

export async function notebookPrefsResponse(request: Request): Promise<Response> {
	if (!sameOrigin(request)) return forbidden();
	if (request.method === "GET") {
		try {
			return json({ prefs: readNotebookPrefs() });
		} catch (cause) {
			console.error("[notebook] could not read preferences:", cause);
			return error("The notebook preferences could not be read.", 500);
		}
	}
	if (request.method !== "PUT") return error("Unsupported method.", 405);
	const body = await readJson(request, MAX_PREFS_BODY);
	if (body instanceof Response) return body;
	if (!isObject(body)) return error("Expected preferences.", 400);
	try {
		return json({ prefs: saveNotebookPrefs(body) });
	} catch (cause) {
		return storageFailure(cause);
	}
}
