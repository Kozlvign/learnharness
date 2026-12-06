"use client";
/**
 * Browser transport for the mastery ledger API (fork feature,
 * docs/questions-and-mastery.md — M4).
 */
import {
	MASTERY_HEADER,
	type BugLibraryView,
	type DeadlineProjection,
	type MasteryDirection,
	type MasteryEntityDetail,
	type MasteryEntityKind,
	type MasteryOverview,
	type MasterySettings,
	type MasteryTimelineView,
} from "@/src/core";

const WRITE_HEADERS = { "Content-Type": "application/json", [MASTERY_HEADER]: "1" };

async function readError(res: Response, fallback: string): Promise<string> {
	try {
		const body = (await res.json()) as { error?: unknown };
		if (typeof body?.error === "string" && body.error.trim()) return body.error;
	} catch {
		/* non-JSON body */
	}
	return fallback;
}

async function get<T>(url: string, fallback: string): Promise<T> {
	const res = await fetch(url, { cache: "no-store" });
	if (!res.ok) throw new Error(await readError(res, fallback));
	return (await res.json()) as T;
}

async function write<T>(method: "POST" | "PATCH" | "DELETE", url: string, body: unknown, fallback: string): Promise<T> {
	const res = await fetch(url, {
		method,
		headers: WRITE_HEADERS,
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	if (!res.ok) throw new Error(await readError(res, fallback));
	return (await res.json()) as T;
}

export interface MasterySyncInfo {
	lastBackfillAt?: string;
	lastSyncAt?: string;
	resetAt?: string;
}

export interface MasteryOverviewResponse extends MasteryOverview {
	settings: MasterySettings;
	sync: MasterySyncInfo;
	/** Each exam deadline's projection, soonest first (absent on older servers). */
	deadlines?: DeadlineProjection[];
	/** The Personal Bug Library, the confusable pairs and the reconsolidation
	 *  queue, across every course (absent on older servers). */
	bugLibrary?: BugLibraryView;
}

export function fetchMasteryOverview(filter: { kind?: MasteryEntityKind; chatId?: string } = {}): Promise<MasteryOverviewResponse> {
	const params = new URLSearchParams();
	if (filter.kind) params.set("kind", filter.kind);
	if (filter.chatId) params.set("chatId", filter.chatId);
	const qs = params.toString();
	return get<MasteryOverviewResponse>(`/api/mastery/overview${qs ? `?${qs}` : ""}`, "Could not load mastery overview.");
}

export function fetchMasteryEntity(key: string, limit = 150): Promise<MasteryEntityDetail> {
	return get<MasteryEntityDetail>(
		`/api/mastery/entity/${encodeURIComponent(key)}?limit=${limit}`,
		"Could not load topic details.",
	);
}

export interface MasteryTimelineParams {
	days?: number;
	directions?: MasteryDirection[];
	overconfident?: boolean;
	kind?: MasteryEntityKind;
	chatId?: string;
	limit?: number;
	weeks?: number;
}

export function fetchMasteryTimeline(query: MasteryTimelineParams = {}): Promise<MasteryTimelineView> {
	const params = new URLSearchParams();
	if (query.days) params.set("days", String(query.days));
	if (query.directions && query.directions.length > 0) params.set("direction", query.directions.join(","));
	if (query.overconfident) params.set("overconfident", "1");
	if (query.kind) params.set("kind", query.kind);
	if (query.chatId) params.set("chatId", query.chatId);
	if (query.limit) params.set("limit", String(query.limit));
	if (query.weeks) params.set("weeks", String(query.weeks));
	const qs = params.toString();
	return get<MasteryTimelineView>(`/api/mastery/timeline${qs ? `?${qs}` : ""}`, "Could not load mastery evolution.");
}

export function syncMasteryApi(opts: { force?: boolean; rebuild?: boolean } = {}) {
	return write<{ result: { scanned: number; folded: number; eventsAdded: number }; sync: MasterySyncInfo; eventCount: number }>(
		"POST",
		"/api/mastery/backfill",
		opts,
		"Could not sync mastery ledger.",
	);
}

export function saveMasterySettingsApi(patch: Partial<MasterySettings>) {
	return write<{ settings: MasterySettings }>("PATCH", "/api/mastery/settings", patch, "Could not save mastery settings.");
}

export function resetMasteryApi() {
	return write<{ ok: true }>("DELETE", "/api/mastery/reset", undefined, "Could not reset mastery ledger.");
}
