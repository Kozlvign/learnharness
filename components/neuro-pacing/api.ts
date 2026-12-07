"use client";
/**
 * Browser transport for neuro-pacing (fork, Wave 3 — Pillar 3.4b,
 * docs/wave3-synthesis-and-transfer.md).
 */
import {
	NEURO_PACING_HEADER,
	type NeuroPacingEvent,
	type NeuroPacingSettings,
	type NeuroPacingStatus,
	type NightlyMark,
	type NightlyReplayPackage,
} from "@/src/core";

const WRITE_HEADERS = { "Content-Type": "application/json", [NEURO_PACING_HEADER]: "1" };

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

async function write<T>(method: "POST" | "PATCH", url: string, body: unknown, fallback: string): Promise<T> {
	const res = await fetch(url, { method, headers: WRITE_HEADERS, body: JSON.stringify(body) });
	if (!res.ok) throw new Error(await readError(res, fallback));
	return (await res.json()) as T;
}

export function fetchNeuroPacingStatus(): Promise<NeuroPacingStatus> {
	return get("/api/neuro-pacing/status", "Could not read the neuro-pacing status.");
}

export function fetchNeuroPacingSettings(): Promise<{ settings: NeuroPacingSettings }> {
	return get("/api/neuro-pacing/settings", "Could not read the neuro-pacing settings.");
}

export function saveNeuroPacingSettingsApi(patch: Partial<NeuroPacingSettings>): Promise<{ settings: NeuroPacingSettings }> {
	return write("PATCH", "/api/neuro-pacing/settings", patch, "Could not save the neuro-pacing settings.");
}

export function fetchNightlyReplay(): Promise<NightlyReplayPackage> {
	return get("/api/neuro-pacing/nightly", "Could not prepare tonight's replay.");
}

export function postNeuroPacingEvent(event: {
	kind: NeuroPacingEvent["kind"];
	seconds?: number;
	boundary?: string;
	marks?: Record<string, NightlyMark>;
	dayKey?: string;
}): Promise<{ event: NeuroPacingEvent }> {
	return write("POST", "/api/neuro-pacing/events", event, "Could not record it.");
}
