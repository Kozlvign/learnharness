/**
 * The mastery API (fork feature, docs/questions-and-mastery.md):
 *
 *   GET    /api/mastery/overview[?kind=&chatId=]   every entity with its stage
 *                                                 and freshness, counts, the
 *                                                 root-cause radar, the
 *                                                 Personal Bug Library
 *   GET    /api/mastery/entity/<key>[?limit=]      one entity's history
 *   GET    /api/mastery/timeline[?days=&direction=&overconfident=1&kind=&chatId=&limit=&weeks=]
 *                                                 transitions, stage series,
 *                                                 calibration, misses, retention
 *   POST   /api/mastery/backfill                   { rebuild?, force? }: fold now
 *   GET    /api/mastery/settings                   the settings
 *   PATCH  /api/mastery/settings                   { enabled?, deadlines? } (deadlines
 *                                                 replace the list; [] clears it)
 *   DELETE /api/mastery/reset                      clear the ledger; only new
 *                                                 work is recorded afterwards
 *
 * Reads fold the sessions that changed first (while recording is on), so
 * the first read backfills old sessions. Writes need the same-origin rule
 * and the `x-learnharness-mastery` header. Errors carry `{ error }`.
 */

import {
	MASTERY_DEADLINES_MAX,
	MASTERY_ENTITY_KINDS,
	MASTERY_HEADER,
	parseEntityKey,
	parseMasteryDeadline,
	type MasteryDeadline,
	type MasteryDirection,
	type MasteryEntityKind,
	type MasterySettings,
} from "../../core/mastery/contract.ts";
import {
	buildMasteryEntityDetail,
	buildMasteryOverview,
	buildMasteryTimeline,
	type MasteryLedgerView,
	type MasteryTimelineQuery,
} from "../../core/mastery/views.ts";
import { subscriptionRequestOrigin } from "../web-subscription-http.ts";
import { backfillAttemptElapsedMsOnce } from "../questions/bank.ts";
import { readMasteryVaccinations } from "../questions/store.ts";
import { buildBugLibraryView, type BugLibraryView, type MasteryVaccination } from "../../core/mastery/bugs.ts";
import { deadlineProjectionsOf } from "./deadlines.ts";
import {
	masterySnapshot,
	readMasterySettings,
	readMasterySyncInfo,
	resetMastery,
	saveMasterySettings,
	syncMastery,
	type MasterySyncInfo,
	type MasterySyncResult,
} from "./store.ts";

const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
/** Settings carry the deadlines list. */
const MAX_JSON = 32_768;
const DIRECTIONS: readonly MasteryDirection[] = ["up", "down", "recovered", "reaffirmed"];

function sameOrigin(request: Request): boolean {
	const origin = subscriptionRequestOrigin(request);
	if (!origin || request.headers.get("sec-fetch-site") === "cross-site") return false;
	const supplied = request.headers.get("origin");
	return request.method === "GET" ? !supplied || supplied === origin : supplied === origin && request.headers.get(MASTERY_HEADER) === "1";
}

function json(body: unknown, status = 200): Response {
	return Response.json(body, { status, headers: HEADERS });
}

function error(message: string, status: number): Response {
	return json({ error: message }, status);
}

function forbidden(): Response {
	return error("Mastery controls require a same-origin LearnHarness request.", 403);
}

async function readBody(request: Request): Promise<Record<string, unknown> | Response> {
	const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
	if (Number(request.headers.get("content-length")) > MAX_JSON) return error("Request too large.", 413);
	const text = await request.text().catch(() => null);
	if (text === null) return error("Expected JSON.", 400);
	if (text.trim() === "") return {};
	if (type !== "application/json") return error("Expected JSON.", 415);
	if (Buffer.byteLength(text, "utf8") > MAX_JSON) return error("Request too large.", 413);
	try {
		const value = JSON.parse(text) as unknown;
		return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : error("Expected a JSON object.", 400);
	} catch {
		return error("Expected JSON.", 400);
	}
}

function kindOf(value: string | null): MasteryEntityKind | undefined | null {
	if (value === null || value === "") return undefined;
	return (MASTERY_ENTITY_KINDS as readonly string[]).includes(value) ? (value as MasteryEntityKind) : null;
}

function chatIdOf(value: string | null): string | undefined | null {
	if (value === null || value === "") return undefined;
	return /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : null;
}

function intOf(value: string | null, min: number, max: number): number | undefined | null {
	if (value === null || value === "") return undefined;
	const n = Number(value);
	return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

export interface MasteryHttpDeps {
	/** Fold what changed (no-op while recording is off). */
	sync(): MasterySyncResult;
	snapshot(): MasteryLedgerView;
	now(): number;
	settings(): MasterySettings;
	saveSettings(next: MasterySettings): MasterySettings;
	syncInfo(): MasterySyncInfo;
	backfill(options: { force: boolean }): MasterySyncResult;
	reset(options: { rebuild: boolean }): MasterySyncResult;
	/** The finished discrimination vaccines (the bank's runs). */
	vaccinations(): MasteryVaccination[];
}

const DEFAULT_DEPS: MasteryHttpDeps = {
	sync: () => {
		const result = syncMastery();
		backfillAttemptElapsedMsOnce();
		return result;
	},
	snapshot: () => masterySnapshot(),
	now: () => Date.now(),
	settings: () => readMasterySettings(),
	saveSettings: (next) => saveMasterySettings(next),
	syncInfo: () => readMasterySyncInfo(),
	backfill: ({ force }) => syncMastery({ manual: true, force }),
	reset: ({ rebuild }) => resetMastery({ rebuild }),
	vaccinations: () => readMasteryVaccinations(),
};

export function createMasteryHttp(overrides: Partial<MasteryHttpDeps> = {}) {
	const deps: MasteryHttpDeps = { ...DEFAULT_DEPS, ...overrides };

	/** Fold what changed, then replay. A failed fold still serves the ledger. */
	const ledger = (): MasteryLedgerView => {
		try {
			deps.sync();
		} catch (err) {
			console.error("[mastery] the sync failed; serving the ledger as it is:", err);
		}
		return deps.snapshot();
	};

	return {
		/** GET /api/mastery/overview. */
		async overviewResponse(request: Request): Promise<Response> {
			if (!sameOrigin(request)) return forbidden();
			const params = new URL(request.url).searchParams;
			const kind = kindOf(params.get("kind"));
			const chatId = chatIdOf(params.get("chatId"));
			if (kind === null) return error(`kind must be one of ${MASTERY_ENTITY_KINDS.join(", ")}.`, 400);
			if (chatId === null) return error("Not a session id.", 400);
			const view = ledger();
			const nowMs = deps.now();
			const settings = deps.settings();
			const overview = buildMasteryOverview(view, nowMs, { ...(kind ? { kind } : {}), ...(chatId ? { chatId } : {}) });
			let deadlines: ReturnType<typeof deadlineProjectionsOf> = [];
			try {
				deadlines = deadlineProjectionsOf(view, settings.deadlines ?? [], nowMs);
			} catch (err) {
				console.error("[mastery] could not project the deadlines:", err);
			}
			// The library spans every course and session: it is not filtered.
			let bugLibrary: BugLibraryView = { bugs: [], pairs: [], reconsolidation: [] };
			try {
				bugLibrary = buildBugLibraryView(view.events, nowMs, { vaccinations: deps.vaccinations() });
			} catch (err) {
				console.error("[mastery] could not build the bug library:", err);
			}
			return json({ settings, sync: deps.syncInfo(), ...overview, deadlines, bugLibrary });
		},

		/** GET /api/mastery/entity/<key>. */
		async entityResponse(request: Request, rawKey: string): Promise<Response> {
			if (!sameOrigin(request)) return forbidden();
			let key = rawKey;
			try {
				key = decodeURIComponent(rawKey);
			} catch {
				return error("Not an entity key.", 400);
			}
			if (!parseEntityKey(key)) return error("Not an entity key.", 400);
			const limit = intOf(new URL(request.url).searchParams.get("limit"), 1, 1000);
			if (limit === null) return error("limit must be an integer from 1 to 1000.", 400);
			const detail = buildMasteryEntityDetail(ledger(), key, deps.now(), limit ? { limit } : {});
			return detail ? json(detail) : error("No such entity in the ledger.", 404);
		},

		/** GET /api/mastery/timeline. */
		async timelineResponse(request: Request): Promise<Response> {
			if (!sameOrigin(request)) return forbidden();
			const params = new URL(request.url).searchParams;
			const kind = kindOf(params.get("kind"));
			const chatId = chatIdOf(params.get("chatId"));
			const days = intOf(params.get("days"), 1, 3650);
			const limit = intOf(params.get("limit"), 1, 1000);
			const weeks = intOf(params.get("weeks"), 1, 104);
			if (kind === null) return error(`kind must be one of ${MASTERY_ENTITY_KINDS.join(", ")}.`, 400);
			if (chatId === null) return error("Not a session id.", 400);
			if (days === null || limit === null || weeks === null) return error("days, limit and weeks must be positive integers in range.", 400);
			const rawDirections = params.get("direction");
			const directions = rawDirections ? rawDirections.split(",").map((value) => value.trim()).filter(Boolean) : [];
			if (directions.some((direction) => !(DIRECTIONS as readonly string[]).includes(direction))) {
				return error(`direction must list ${DIRECTIONS.join(", ")}.`, 400);
			}
			const query: MasteryTimelineQuery = {
				...(kind ? { kind } : {}),
				...(chatId ? { chatId } : {}),
				...(days ? { days } : {}),
				...(limit ? { limit } : {}),
				...(weeks ? { weeks } : {}),
				...(directions.length > 0 ? { directions: directions as MasteryDirection[] } : {}),
				...(params.get("overconfident") === "1" ? { overconfidentOnly: true } : {}),
			};
			return json(buildMasteryTimeline(ledger(), deps.now(), query));
		},

		/** POST /api/mastery/backfill. */
		async backfillResponse(request: Request): Promise<Response> {
			if (!sameOrigin(request)) return forbidden();
			const body = await readBody(request);
			if (body instanceof Response) return body;
			if (!deps.settings().enabled) return error("Mastery recording is turned off.", 409);
			const result = body.rebuild === true ? deps.reset({ rebuild: true }) : deps.backfill({ force: body.force === true });
			return json({ result, sync: deps.syncInfo(), eventCount: deps.snapshot().events.length });
		},

		/** GET / PATCH /api/mastery/settings. */
		async settingsResponse(request: Request): Promise<Response> {
			if (!sameOrigin(request)) return forbidden();
			if (request.method === "GET") return json({ settings: deps.settings() });
			const body = await readBody(request);
			if (body instanceof Response) return body;
			if (body.enabled !== undefined && typeof body.enabled !== "boolean") return error("enabled must be a boolean.", 400);
			const next: MasterySettings = { ...deps.settings(), ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}) };
			if (body.deadlines !== undefined) {
				if (!Array.isArray(body.deadlines) || body.deadlines.length > MASTERY_DEADLINES_MAX) {
					return error(`deadlines must be a list of up to ${MASTERY_DEADLINES_MAX}.`, 400);
				}
				const deadlines: MasteryDeadline[] = [];
				for (const raw of body.deadlines) {
					const deadline = parseMasteryDeadline(raw);
					if (!deadline) return error("Each deadline needs an id, a course or topic, a title and a valid date (target R 0.75–0.97).", 400);
					if (deadlines.some((other) => other.id === deadline.id)) return error("Deadline ids must be unique.", 400);
					deadlines.push(deadline);
				}
				if (deadlines.length > 0) next.deadlines = deadlines;
				else delete next.deadlines;
			}
			return json({ settings: deps.saveSettings(next) });
		},

		/** DELETE /api/mastery/reset. */
		async resetResponse(request: Request): Promise<Response> {
			if (!sameOrigin(request)) return forbidden();
			const result = deps.reset({ rebuild: false });
			return json({ ok: true, result, sync: deps.syncInfo() });
		},
	};
}

const http = createMasteryHttp();
export const masteryOverviewResponse = http.overviewResponse;
export const masteryEntityResponse = http.entityResponse;
export const masteryTimelineResponse = http.timelineResponse;
export const masteryBackfillResponse = http.backfillResponse;
export const masterySettingsResponse = http.settingsResponse;
export const masteryResetResponse = http.resetResponse;
