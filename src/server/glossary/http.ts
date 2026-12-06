/**
 * The living glossary API (fork feature, docs/glossary.md):
 *
 *   GET    /api/glossary[?chatId=]              the session's terms (own and
 *                                               inherited), or every version
 *   POST   /api/glossary/entries                { chatId?, term, … }: a new entry
 *                                               (the session's version, or global)
 *   PATCH  /api/glossary/entries/<id>          { term, … }: the learner edits it
 *   DELETE /api/glossary/entries/<id>          delete that version
 *   POST   /api/glossary/entries/<id>/mute     { chatId, muted }: hide in a session
 *   POST   /api/glossary/entries/<id>/anki     { chatId? }: "Send to Anki"
 *   POST   /api/glossary/define                { chatId, selection, passage, sourceMessageId? }
 *   POST   /api/glossary/extract               { chatId }: "Extract glossary"
 *   POST   /api/glossary/lookup                { chatId, entryId, phase, revealed }
 *   GET    /api/glossary/settings              the settings
 *   PUT    /api/glossary/settings              { enabled?, backgroundExtractor?, model?, thinkingLevel? }
 *
 * Writes need the same-origin rule and the `x-learnharness-glossary`
 * header the other fork controls use. Errors carry `{ error }`.
 */
import {
	GLOSSARY_HEADER,
	GLOSSARY_SELECTION_MAX,
	cleanGlossaryDraft,
	isGlossaryEntryId,
	type GlossaryEntry,
	type GlossaryPhase,
	type GlossaryResolvedEntry,
	type GlossaryToolInput,
	type GlossaryView,
} from "../../core/glossary/contract.ts";
import { listGlossaryVersions, resolveGlossary } from "../../core/glossary/resolve.ts";
import { ankiSettings } from "../anki/store.ts";
import { stores } from "../stores.ts";
import { subscriptionRequestOrigin } from "../web-subscription-http.ts";
import { glossaryAnkiStatuses, sendGlossaryEntryToAnki, type GlossaryAnkiOutcome } from "./anki.ts";
import { glossaryQueue, type GlossaryQueueStatus } from "./queue.ts";
import {
	createGlobalTerm,
	deleteGlossaryEntry,
	editGlossaryEntry,
	readGlossarySettings,
	readGlossaryStore,
	recordGlossaryLookup,
	saveGlossarySettings,
	saveSessionTerm,
	setGlossaryTermMuted,
} from "./store.ts";

const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const MAX_JSON = 64 * 1024;
const PASSAGE_MAX = 12_000;
const PHASES: readonly GlossaryPhase[] = ["teach", "practice", "probe"];

function sameOrigin(request: Request): boolean {
	const origin = subscriptionRequestOrigin(request);
	if (!origin || request.headers.get("sec-fetch-site") === "cross-site") return false;
	const supplied = request.headers.get("origin");
	return request.method === "GET" ? !supplied || supplied === origin : supplied === origin && request.headers.get(GLOSSARY_HEADER) === "1";
}

function json(body: unknown, status = 200): Response {
	return Response.json(body, { status, headers: HEADERS });
}

function error(message: string, status: number): Response {
	return json({ error: message }, status);
}

function forbidden(): Response {
	return error("Glossary controls require a same-origin LearnHarness request.", 403);
}

async function readJson(request: Request, limit = MAX_JSON): Promise<unknown> {
	if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") return error("Expected JSON.", 415);
	if (Number(request.headers.get("content-length")) > limit) return error("Request too large.", 413);
	const text = await request.text().catch(() => null);
	if (text === null) return error("Expected JSON.", 400);
	if (Buffer.byteLength(text, "utf8") > limit) return error("Request too large.", 413);
	if (text.trim() === "") return {};
	try {
		return JSON.parse(text) as unknown;
	} catch {
		return error("Expected JSON.", 400);
	}
}

function isObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function chatIdOf(value: unknown): string | null {
	return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : null;
}

export interface GlossaryHttpDeps {
	chatExists(chatId: string): boolean;
	chatTitle(chatId: string): string | undefined;
	nodes(): Array<{ id: string; name: string }>;
	ankiEnabled(): boolean;
	queueStatus(chatId: string): GlossaryQueueStatus;
	enqueue(chatId: string): void;
	define(input: { chatId: string; selection: string; passage: string; sourceMessageId?: string; signal?: AbortSignal }): Promise<GlossaryEntry>;
	sendToAnki(entryId: string, chatId?: string): Promise<GlossaryAnkiOutcome>;
}

const DEFAULT_DEPS: GlossaryHttpDeps = {
	chatExists: (chatId) => stores.chatStore.getChat(chatId) !== null,
	chatTitle: (chatId) => stores.chatStore.getChat(chatId)?.title,
	nodes: () => {
		try {
			return stores.graphStore.readNodes().map((node) => ({ id: node.id, name: node.name }));
		} catch {
			return [];
		}
	},
	ankiEnabled: () => {
		try {
			return ankiSettings().enabled;
		} catch {
			return false;
		}
	},
	queueStatus: (chatId) => glossaryQueue().status(chatId),
	enqueue: (chatId) => glossaryQueue().enqueue(chatId, { manual: true }),
	define: async (input) => (await import("./pipeline.ts")).defineGlossaryTerm(input),
	sendToAnki: (entryId, chatId) => sendGlossaryEntryToAnki(entryId, chatId),
};

/** The view of a session (or of every version without one). */
export function glossaryView(chatId: string | null, deps: Pick<GlossaryHttpDeps, "nodes" | "ankiEnabled" | "queueStatus">): GlossaryView {
	const store = readGlossaryStore();
	const nodes = deps.nodes();
	const entries: GlossaryResolvedEntry[] = chatId
		? resolveGlossary({ entries: store.entries, chatId, muted: store.muted[chatId] ?? [], lookups: store.lookups[chatId] ?? [], nodes })
		: listGlossaryVersions(store.entries, nodes);
	const anki = glossaryAnkiStatuses(entries);
	const withAnki = entries.map((entry) => {
		const status = anki.get(entry.id);
		return status === "queued" || status === "sent" || status === "failed" || status === "removed" ? { ...entry, ankiStatus: status } : entry;
	});
	const status = chatId ? deps.queueStatus(chatId) : null;
	return {
		settings: readGlossarySettings(),
		entries: withAnki,
		...(status ? { extractor: status } : {}),
		ankiEnabled: deps.ankiEnabled(),
	};
}

function draftOf(body: Record<string, unknown>): GlossaryToolInput | null {
	return cleanGlossaryDraft(body);
}

export function createGlossaryHttp(overrides: Partial<GlossaryHttpDeps> = {}) {
	const deps: GlossaryHttpDeps = { ...DEFAULT_DEPS, ...overrides };
	const nodeExists = (nodeId: string) => deps.nodes().some((node) => node.id === nodeId);

	return {
		/** GET /api/glossary. */
		async viewResponse(request: Request): Promise<Response> {
			if (!sameOrigin(request)) return forbidden();
			const raw = new URL(request.url).searchParams.get("chatId");
			const chatId = raw ? chatIdOf(raw) : null;
			if (raw && !chatId) return error("Not a session id.", 400);
			return json(glossaryView(chatId, deps));
		},

		/** POST /api/glossary/entries. */
		async createResponse(request: Request): Promise<Response> {
			if (!sameOrigin(request)) return forbidden();
			const body = await readJson(request);
			if (body instanceof Response) return body;
			if (!isObject(body)) return error("Expected a JSON object.", 400);
			const draft = draftOf(body);
			if (!draft) return error("A term needs a term, an intuition and a definition.", 400);
			if (body.chatId !== undefined && body.chatId !== null) {
				const chatId = chatIdOf(body.chatId);
				if (!chatId || !deps.chatExists(chatId)) return error("No such session.", 404);
				const title = deps.chatTitle(chatId);
				const outcome = saveSessionTerm(chatId, draft, { origin: "learner", byLearner: true, ...(title ? { chatTitle: title } : {}), nodeExists });
				if (outcome.action === "refused") return error(outcome.error, 400);
				return json({ entry: outcome.entry, view: glossaryView(chatId, deps) });
			}
			const entry = createGlobalTerm(draft, { nodeExists });
			if (!entry) return error("A term needs a term, an intuition and a definition.", 400);
			return json({ entry, view: glossaryView(null, deps) });
		},

		/** PATCH / DELETE /api/glossary/entries/<id>. */
		async entryResponse(request: Request, id: string): Promise<Response> {
			if (!sameOrigin(request)) return forbidden();
			if (!isGlossaryEntryId(id)) return error("No such glossary entry.", 404);
			if (request.method === "DELETE") {
				return deleteGlossaryEntry(id) ? json({ ok: true }) : error("No such glossary entry.", 404);
			}
			const body = await readJson(request);
			if (body instanceof Response) return body;
			if (!isObject(body)) return error("Expected a JSON object.", 400);
			const draft = draftOf(body);
			if (!draft) return error("A term needs a term, an intuition and a definition.", 400);
			const entry = editGlossaryEntry(id, { ...draft, ...(body.nodeId === null ? { nodeId: null } : {}) } as GlossaryToolInput & { nodeId?: string | null }, { nodeExists });
			return entry ? json({ entry }) : error("No such glossary entry.", 404);
		},

		/** POST /api/glossary/entries/<id>/mute. */
		async muteResponse(request: Request, id: string): Promise<Response> {
			if (!sameOrigin(request)) return forbidden();
			if (!isGlossaryEntryId(id)) return error("No such glossary entry.", 404);
			const body = await readJson(request);
			if (body instanceof Response) return body;
			if (!isObject(body) || typeof body.muted !== "boolean") return error("Expected { chatId, muted }.", 400);
			const chatId = chatIdOf(body.chatId);
			if (!chatId || !deps.chatExists(chatId)) return error("No such session.", 404);
			if (!setGlossaryTermMuted(chatId, id, body.muted)) return error("No such glossary entry.", 404);
			return json(glossaryView(chatId, deps));
		},

		/** POST /api/glossary/entries/<id>/anki. */
		async ankiResponse(request: Request, id: string): Promise<Response> {
			if (!sameOrigin(request)) return forbidden();
			if (!isGlossaryEntryId(id)) return error("No such glossary entry.", 404);
			const body = await readJson(request);
			if (body instanceof Response) return body;
			const chatId = isObject(body) ? chatIdOf(body.chatId) ?? undefined : undefined;
			const outcome = await deps.sendToAnki(id, chatId);
			if (!outcome.ok) return error(outcome.error, outcome.status);
			return json({ cardId: outcome.cardId, status: outcome.status });
		},

		/** POST /api/glossary/define. */
		async defineResponse(request: Request): Promise<Response> {
			if (!sameOrigin(request)) return forbidden();
			const body = await readJson(request);
			if (body instanceof Response) return body;
			if (!isObject(body) || typeof body.selection !== "string") return error("Expected { chatId, selection, passage }.", 400);
			const chatId = chatIdOf(body.chatId);
			if (!chatId || !deps.chatExists(chatId)) return error("No such session.", 404);
			const selection = body.selection.trim();
			if (!selection) return error("Select the term first.", 400);
			if (selection.length > GLOSSARY_SELECTION_MAX) return error("Select a shorter piece of text: a term, not a sentence.", 413);
			const passage = typeof body.passage === "string" ? body.passage.slice(0, PASSAGE_MAX) : "";
			const sourceMessageId = typeof body.sourceMessageId === "string" && body.sourceMessageId.length <= 256 ? body.sourceMessageId : undefined;
			try {
				const entry = await deps.define({ chatId, selection, passage, ...(sourceMessageId ? { sourceMessageId } : {}), signal: request.signal });
				return json({ entry });
			} catch (err) {
				return error(err instanceof Error && err.message ? err.message : "The term could not be defined.", 502);
			}
		},

		/** POST /api/glossary/extract. */
		async extractResponse(request: Request): Promise<Response> {
			if (!sameOrigin(request)) return forbidden();
			const body = await readJson(request);
			if (body instanceof Response) return body;
			const chatId = isObject(body) ? chatIdOf(body.chatId) : null;
			if (!chatId || !deps.chatExists(chatId)) return error("No such session.", 404);
			if (!readGlossarySettings().enabled) return error("The glossary is turned off in Settings → Agent.", 409);
			deps.enqueue(chatId);
			return json(glossaryView(chatId, deps));
		},

		/** POST /api/glossary/lookup. */
		async lookupResponse(request: Request): Promise<Response> {
			if (!sameOrigin(request)) return forbidden();
			const body = await readJson(request, 4096);
			if (body instanceof Response) return body;
			if (!isObject(body)) return error("Expected a JSON object.", 400);
			const chatId = chatIdOf(body.chatId);
			if (!chatId || !deps.chatExists(chatId)) return error("No such session.", 404);
			if (!isGlossaryEntryId(body.entryId)) return error("No such glossary entry.", 404);
			const phase = (PHASES as readonly unknown[]).includes(body.phase) ? (body.phase as GlossaryPhase) : "teach";
			const lookup = recordGlossaryLookup(chatId, body.entryId, phase, body.revealed === true);
			return lookup ? json({ ok: true }) : error("No such glossary entry.", 404);
		},

		/** GET / PUT /api/glossary/settings. */
		async settingsResponse(request: Request): Promise<Response> {
			if (!sameOrigin(request)) return forbidden();
			if (request.method === "GET") return json({ settings: readGlossarySettings() });
			const body = await readJson(request, 4096);
			if (body instanceof Response) return body;
			if (!isObject(body)) return error("Expected a JSON object.", 400);
			if (body.model !== undefined && body.model !== null && !isObject(body.model)) return error("model must be { provider, id } or null.", 400);
			// A partial update: absent fields keep their stored value; null clears.
			const next: Record<string, unknown> = { ...readGlossarySettings() };
			if (typeof body.enabled === "boolean") next.enabled = body.enabled;
			if (typeof body.backgroundExtractor === "boolean") next.backgroundExtractor = body.backgroundExtractor;
			if ("model" in body) next.model = body.model ?? undefined;
			if ("thinkingLevel" in body) next.thinkingLevel = body.thinkingLevel ?? undefined;
			return json({ settings: saveGlossarySettings(next) });
		},
	};
}

const http = createGlossaryHttp();
export const glossaryViewResponse = http.viewResponse;
export const glossaryCreateResponse = http.createResponse;
export const glossaryEntryResponse = http.entryResponse;

/** Server-side read of one session's resolved glossary view (used by RSC seed). */
export function readGlossaryViewForChat(chatId: string): GlossaryView {
	return glossaryView(chatId, DEFAULT_DEPS);
}
export const glossaryMuteResponse = http.muteResponse;
export const glossaryAnkiResponse = http.ankiResponse;
export const glossaryDefineResponse = http.defineResponse;
export const glossaryExtractResponse = http.extractResponse;
export const glossaryLookupResponse = http.lookupResponse;
export const glossarySettingsResponse = http.settingsResponse;
