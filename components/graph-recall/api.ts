"use client";
/**
 * Browser transport for blank-canvas recall (fork, Wave 3 — Pillar 3.1,
 * docs/wave3-synthesis-and-transfer.md).
 */
import {
	GRAPH_RECALL_HEADER,
	type RecallCanvasSubmission,
	type RecallLevel,
	type RecallSessionSummary,
	type RecallSessionView,
	type RecallTargetSpec,
} from "@/src/core";

const WRITE_HEADERS = { "Content-Type": "application/json", [GRAPH_RECALL_HEADER]: "1" };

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

async function post<T>(url: string, body: unknown, fallback: string): Promise<T> {
	const res = await fetch(url, { method: "POST", headers: WRITE_HEADERS, body: JSON.stringify(body) });
	if (!res.ok) throw new Error(await readError(res, fallback));
	return (await res.json()) as T;
}

/** Mirrors `RecallTargetOption` (src/server/graph-recall/service.ts). */
export interface RecallTargetOption {
	target: RecallTargetSpec;
	targetKey: string;
	title: string;
	subtitle?: string;
	nodeCount: number;
	argumentCount: number;
	jointCount: number;
	coldCheckpoint: "D+7" | "D+21" | null;
	sessions: number;
	lastScore?: number;
	lastLevel?: RecallLevel;
}

export interface RecallTargetsResponse {
	clusters: RecallTargetOption[];
	plans: RecallTargetOption[];
	recent: RecallSessionSummary[];
}

export function fetchRecallTargets(): Promise<RecallTargetsResponse> {
	return get("/api/graph-recall/targets", "Could not load what to rebuild.");
}

export function fetchRecallSession(id: string): Promise<{ session: RecallSessionView }> {
	return get(`/api/graph-recall/sessions/${encodeURIComponent(id)}`, "Could not load that reconstruction.");
}

export function prepareRecallApi(target: RecallTargetSpec, level: RecallLevel): Promise<{ session: RecallSessionView }> {
	return post("/api/graph-recall/prepare", { target, level }, "Could not prepare the challenge.");
}

export function submitRecallApi(sessionId: string, submission: RecallCanvasSubmission): Promise<{ session: RecallSessionView }> {
	return post("/api/graph-recall/submit", { sessionId, submission }, "Could not grade the reconstruction.");
}

export function recallSemanticPreflightApi(sessionId: string): Promise<{ freeNodes: number; inputTokensEst: number }> {
	return post("/api/graph-recall/semantic-preflight", { sessionId }, "Could not estimate the semantic grade.");
}

export function recallSemanticGradeApi(sessionId: string): Promise<{ session: RecallSessionView }> {
	return post("/api/graph-recall/semantic-grade", { sessionId }, "Could not run the semantic grade.");
}
