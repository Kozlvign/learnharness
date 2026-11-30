/**
 * Study time HTTP handlers (fork feature, docs/study-time.md):
 *
 *   GET    /api/study-time               active timer + settings + today/session totals
 *   PUT    /api/study-time/settings      partial settings update
 *   POST   /api/study-time/action        timer transitions, reconciliation, heartbeat, shutdown, offline
 *   GET    /api/study-time/stats         analytics, heatmap, time-of-day, activity, blocks
 *   GET    /api/study-time/blocks        all or filtered blocks
 *   POST   /api/study-time/blocks        create manual block
 *   PUT    /api/study-time/blocks/[id]   edit block
 *   DELETE /api/study-time/blocks/[id]   delete block
 *   GET    /api/study-time/export        downloadable CSV or JSON export
 *
 * Writes require a same-origin request with `x-lh-study-time: 1`, matching
 * `src/server/anki/http.ts`.
 */
import { placementOf } from "../../core/source-organization.ts";
import {
	computeStudyStats,
	serializeStudyBlocksCsv,
	serializeStudyBlocksJson,
	sessionTotalMs,
	todayTotalMs,
} from "../../core/study-time/analytics.ts";
import { parseDayKey, periodRange, studyDayKey } from "../../core/study-time/calendar.ts";
import {
	GENERAL_STUDY_CONTEXT,
	STUDY_GRANULARITIES,
	STUDY_TIME_HEADER,
	type StudyBlockUpdateInput,
	type StudyContext,
	type StudyGranularity,
	type StudyManualBlockInput,
	type StudyStatsMeta,
	type StudyTimeActionPayload,
	type StudyTimeSettings,
	type StudyTimeStatus,
} from "../../core/study-time/contract.ts";
import { normalizeStudyContext } from "../../core/study-time/settings.ts";
import { stores } from "../stores.ts";
import { subscriptionRequestOrigin } from "../web-subscription-http.ts";
import { studyActivityInRange } from "./activity.ts";
import {
	applyStudyTimeAction,
	createManualStudyBlock,
	deleteStudyBlock,
	readActiveStudyTimer,
	readStudyBlocks,
	readStudyTimeSettings,
	saveStudyTimeSettings,
	updateStudyBlock,
} from "./store.ts";

const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const MAX_JSON = 16_384;
const BLOCK_ID = /^[a-zA-Z0-9_-]{4,64}$/;

function sameOrigin(request: Request): boolean {
	const origin = subscriptionRequestOrigin(request);
	if (!origin || request.headers.get("sec-fetch-site") === "cross-site") return false;
	const supplied = request.headers.get("origin");
	if (request.method === "GET") return !supplied || supplied === origin;
	// navigator.sendBeacon on shutdown sends text/plain or application/json without custom headers;
	// allow same-origin shutdown beacon separately in action handler while keeping custom header for normal writes.
	return supplied === origin && request.headers.get(STUDY_TIME_HEADER) === "1";
}

function sameOriginBeacon(request: Request): boolean {
	const origin = subscriptionRequestOrigin(request);
	if (!origin || request.headers.get("sec-fetch-site") === "cross-site") return false;
	const supplied = request.headers.get("origin");
	return supplied === origin;
}

function json(body: unknown, status = 200): Response {
	return Response.json(body, { status, headers: HEADERS });
}

function error(message: string, status: number): Response {
	return Response.json({ error: message }, { status, headers: HEADERS });
}

function forbidden(): Response {
	return error("Study time controls require a same-origin LearnHarness request.", 403);
}

function isObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

async function readJson(request: Request, limit = MAX_JSON): Promise<unknown> {
	const contentType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
	if (contentType !== "application/json" && contentType !== "text/plain") {
		return error("Expected JSON.", 415);
	}
	if (Number(request.headers.get("content-length")) > limit) return error("Request too large.", 413);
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
				return error("Request too large.", 413);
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

/** Snapshot live folders and sessions to resolve authoritative names/placements. */
function readLiveCatalog(): {
	folders: Map<string, string>;
	sessions: Map<string, { title: string; kind: "teach" | "practice"; folderId: string | null }>;
	meta: StudyStatsMeta;
} {
	const folders = new Map<string, string>();
	const sessions = new Map<string, { title: string; kind: "teach" | "practice"; folderId: string | null }>();
	let organization: ReturnType<typeof stores.sourceOrganizationStore.read> | null = null;
	try {
		organization = stores.sourceOrganizationStore.read();
		for (const folder of organization.folders) {
			folders.set(folder.id, folder.name);
		}
	} catch {
		/* tolerate missing org */
	}

	const metaSessions: StudyStatsMeta["sessions"] = [];
	try {
		for (const chat of stores.chatStore.listChats()) {
			const folderId = organization ? (placementOf(organization, chat.id)?.folderId ?? null) : null;
			const validFolderId = folderId && folders.has(folderId) ? folderId : null;
			const folderName = validFolderId ? (folders.get(validFolderId) ?? null) : null;
			sessions.set(chat.id, { title: chat.title, kind: chat.kind, folderId: validFolderId });
			metaSessions.push({
				id: chat.id,
				title: chat.title,
				kind: chat.kind,
				folderId: validFolderId,
				folderName,
			});
		}
	} catch {
		/* tolerate chat store read errors */
	}

	const metaFolders = [...folders.entries()]
		.map(([id, name]) => ({ id, name }))
		.sort((a, b) => a.name.localeCompare(b.name));

	return { folders, sessions, meta: { folders: metaFolders, sessions: metaSessions } };
}

function makeContextResolver() {
	const { folders, sessions } = readLiveCatalog();
	return (partial?: Partial<StudyContext>): StudyContext => {
		const normalized = normalizeStudyContext(partial, GENERAL_STUDY_CONTEXT);
		if (normalized.chatId) {
			const live = sessions.get(normalized.chatId);
			if (live) {
				const folderName = live.folderId ? (folders.get(live.folderId) ?? null) : null;
				return {
					kind: live.kind,
					chatId: normalized.chatId,
					chatTitle: live.title,
					folderId: live.folderId,
					folderName,
					pluginId: null,
				};
			}
		}
		if (normalized.folderId) {
			const liveFolderName = folders.get(normalized.folderId) ?? normalized.folderName;
			return { ...normalized, folderName: liveFolderName };
		}
		return normalized;
	};
}

async function buildStatus(chatId?: string | null, nowMs = Date.now()): Promise<StudyTimeStatus> {
	const settings = readStudyTimeSettings();
	const timer = await readActiveStudyTimer(nowMs);
	const blocks = readStudyBlocks();
	return {
		timer,
		settings,
		todayTotalMs: todayTotalMs(blocks, nowMs, settings.dayStartHour),
		sessionTotalMs: chatId ? sessionTotalMs(blocks, chatId) : null,
		serverNow: new Date(nowMs).toISOString(),
	};
}

/** GET /api/study-time */
export async function studyTimeResponse(request: Request): Promise<Response> {
	if (!sameOrigin(request)) return forbidden();
	if (request.method !== "GET") return error("Unsupported method.", 405);
	try {
		const url = new URL(request.url);
		const chatId = url.searchParams.get("chatId");
		return json(await buildStatus(chatId));
	} catch (cause) {
		console.error("[study-time] GET status failed:", cause);
		return error("Could not read study time status.", 500);
	}
}

/** PUT /api/study-time/settings */
export async function studyTimeSettingsResponse(request: Request): Promise<Response> {
	if (!sameOrigin(request)) return forbidden();
	if (request.method !== "PUT") return error("Unsupported method.", 405);
	const body = await readJson(request);
	if (body instanceof Response) return body;
	if (!isObject(body)) return error("Expected study time settings.", 400);
	try {
		await saveStudyTimeSettings(body as Partial<StudyTimeSettings>);
		return json(await buildStatus());
	} catch (cause) {
		console.error("[study-time] PUT settings failed:", cause);
		return error("Could not save study time settings.", 500);
	}
}

const VALID_ACTIONS = new Set([
	"start",
	"pause",
	"resume",
	"stop",
	"switch-context",
	"off-screen",
	"soft-goal",
	"start-break",
	"end-break",
	"reconcile-away",
	"heartbeat",
	"shutdown",
	"offline",
]);

/** POST /api/study-time/action */
export async function studyTimeActionResponse(request: Request): Promise<Response> {
	if (request.method !== "POST") return error("Unsupported method.", 405);
	const hasHeader = sameOrigin(request);
	if (!hasHeader && !sameOriginBeacon(request)) return forbidden();
	const body = await readJson(request);
	if (body instanceof Response) return body;
	if (!isObject(body) || typeof body.action !== "string" || !VALID_ACTIONS.has(body.action)) {
		return error("Unsupported study time action.", 400);
	}
	// Only shutdown beacons may omit the custom header.
	if (!hasHeader && body.action !== "shutdown") return forbidden();
	try {
		await applyStudyTimeAction(body as StudyTimeActionPayload, { resolveContext: makeContextResolver() });
		const url = new URL(request.url);
		const chatId = url.searchParams.get("chatId");
		return json(await buildStatus(chatId));
	} catch (cause) {
		console.error("[study-time] action failed:", cause);
		return error("Could not update study timer.", 500);
	}
}

/** GET /api/study-time/stats?granularity=week&anchor=YYYY-MM-DD */
export async function studyTimeStatsResponse(request: Request): Promise<Response> {
	if (!sameOrigin(request)) return forbidden();
	if (request.method !== "GET") return error("Unsupported method.", 405);
	try {
		const url = new URL(request.url);
		const rawGranularity = url.searchParams.get("granularity") ?? "week";
		const granularity: StudyGranularity = (STUDY_GRANULARITIES as readonly string[]).includes(rawGranularity)
			? (rawGranularity as StudyGranularity)
			: "week";
		const nowMs = Date.now();
		const settings = readStudyTimeSettings();
		// Trigger stale recovery so stats reflect any flushed confirmed segment.
		await readActiveStudyTimer(nowMs);
		const todayDayKey = studyDayKey(nowMs, settings.dayStartHour);
		const rawAnchor = url.searchParams.get("anchor");
		const anchorDayKey = rawAnchor && parseDayKey(rawAnchor) ? rawAnchor : todayDayKey;
		const blocks = readStudyBlocks();
		const { folders, sessions, meta } = readLiveCatalog();

		let earliestDayKey: string | null = null;
		for (const block of blocks) {
			const dk = studyDayKey(block.startedAt, settings.dayStartHour);
			if (earliestDayKey === null || dk < earliestDayKey) earliestDayKey = dk;
		}
		const bounds = periodRange(granularity, anchorDayKey, settings, { earliestDayKey, todayDayKey });
		const activity = studyActivityInRange(bounds.startMs, bounds.endMs);

		const stats = computeStudyStats({
			blocks,
			granularity,
			anchorDayKey,
			todayDayKey,
			settings,
			activity,
			meta,
			liveFolders: folders,
			liveSessions: sessions,
		});
		return json(stats);
	} catch (cause) {
		console.error("[study-time] stats failed:", cause);
		return error("Could not compute study statistics.", 500);
	}
}

/** GET/POST /api/study-time/blocks */
export async function studyTimeBlocksResponse(request: Request): Promise<Response> {
	if (!sameOrigin(request)) return forbidden();
	if (request.method === "GET") {
		try {
			const blocks = readStudyBlocks().sort((a, b) => b.startedAt.localeCompare(a.startedAt));
			return json({ blocks });
		} catch (cause) {
			console.error("[study-time] GET blocks failed:", cause);
			return error("Could not read study blocks.", 500);
		}
	}
	if (request.method !== "POST") return error("Unsupported method.", 405);
	const body = await readJson(request);
	if (body instanceof Response) return body;
	if (!isObject(body) || typeof body.startedAt !== "string" || typeof body.endedAt !== "string") {
		return error("Expected start and end timestamps.", 400);
	}
	try {
		const block = await createManualStudyBlock(body as unknown as StudyManualBlockInput, {
			resolveContext: makeContextResolver(),
		});
		return json({ block }, 201);
	} catch (cause) {
		const msg = cause instanceof Error ? cause.message : "Could not save study block.";
		return error(msg, 400);
	}
}

/** PUT/DELETE /api/study-time/blocks/[id] */
export async function studyTimeBlockByIdResponse(request: Request, id: string): Promise<Response> {
	if (!sameOrigin(request)) return forbidden();
	if (!BLOCK_ID.test(id)) return error("Unknown study block.", 404);
	if (request.method === "DELETE") {
		try {
			const removed = await deleteStudyBlock(id);
			if (!removed) return error("Unknown study block.", 404);
			return json({ deleted: true, id });
		} catch (cause) {
			console.error("[study-time] DELETE block failed:", cause);
			return error("Could not delete study block.", 500);
		}
	}
	if (request.method !== "PUT") return error("Unsupported method.", 405);
	const body = await readJson(request);
	if (body instanceof Response) return body;
	if (!isObject(body)) return error("Expected study block updates.", 400);
	try {
		const updated = await updateStudyBlock(id, body as StudyBlockUpdateInput, {
			resolveContext: makeContextResolver(),
		});
		if (!updated) return error("Unknown study block.", 404);
		return json({ block: updated });
	} catch (cause) {
		const msg = cause instanceof Error ? cause.message : "Could not update study block.";
		return error(msg, 400);
	}
}

/** GET /api/study-time/export?format=csv|json */
export async function studyTimeExportResponse(request: Request): Promise<Response> {
	if (!sameOrigin(request)) return forbidden();
	if (request.method !== "GET") return error("Unsupported method.", 405);
	try {
		const url = new URL(request.url);
		const format = url.searchParams.get("format") === "json" ? "json" : "csv";
		const blocks = readStudyBlocks();
		const dateStamp = new Date().toISOString().slice(0, 10);
		if (format === "json") {
			return new Response(serializeStudyBlocksJson(blocks), {
				status: 200,
				headers: {
					...HEADERS,
					"Content-Type": "application/json; charset=utf-8",
					"Content-Disposition": `attachment; filename="learnharness-study-time-${dateStamp}.json"`,
				},
			});
		}
		return new Response(serializeStudyBlocksCsv(blocks), {
			status: 200,
			headers: {
				...HEADERS,
				"Content-Type": "text/csv; charset=utf-8",
				"Content-Disposition": `attachment; filename="learnharness-study-time-${dateStamp}.csv"`,
			},
		});
	} catch (cause) {
		console.error("[study-time] export failed:", cause);
		return error("Could not export study time.", 500);
	}
}
