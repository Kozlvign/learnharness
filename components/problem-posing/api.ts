"use client";
/**
 * Browser transport for problem posing (fork, Wave 3 — Pillar 3.3,
 * docs/wave3-synthesis-and-transfer.md).
 */
import {
	PROBLEM_POSING_HEADER,
	type PosingChallengeRecord,
	type PosingChallengeSummary,
	type PosingKind,
	type PosingSubmission,
	type PosingTargetOption,
} from "@/src/core";

const WRITE_HEADERS = { "Content-Type": "application/json", [PROBLEM_POSING_HEADER]: "1" };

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

export interface PosingOverviewResponse {
	challenges: PosingChallengeSummary[];
	targets: PosingTargetOption[];
}

export function fetchPosingOverview(): Promise<PosingOverviewResponse> {
	return get("/api/problem-posing", "Could not load problem posing.");
}

export async function fetchPosingChallenge(id: string): Promise<PosingChallengeRecord> {
	return (await get<{ challenge: PosingChallengeRecord }>(`/api/problem-posing?id=${encodeURIComponent(id)}`, "Could not load the challenge.")).challenge;
}

export async function createFreePosingApi(kind: PosingKind, target: string): Promise<PosingChallengeRecord> {
	return (await post<{ challenge: PosingChallengeRecord }>("/api/problem-posing", { kind, target }, "Could not open the challenge.")).challenge;
}

export function posingGeneratePreflightApi(kind: PosingKind, target: string): Promise<{ inputTokensEst: number }> {
	return post("/api/problem-posing/preflight", { action: "generate", kind, target }, "Could not estimate the generation.");
}

export async function generatePosingApi(kind: PosingKind, target: string): Promise<PosingChallengeRecord> {
	return (await post<{ challenge: PosingChallengeRecord }>("/api/problem-posing/generate", { kind, target }, "Could not generate the challenge.")).challenge;
}

export function posingRefutePreflightApi(challengeId: string, submission: PosingSubmission): Promise<{ inputTokensEst: number }> {
	return post("/api/problem-posing/preflight", { action: "refute", challengeId, submission }, "Could not estimate the refutation.");
}

export async function submitPosingApi(challengeId: string, submission: PosingSubmission): Promise<PosingChallengeRecord> {
	return (await post<{ challenge: PosingChallengeRecord }>(`/api/problem-posing/${encodeURIComponent(challengeId)}/submit`, { submission }, "The refuter could not check your creation.")).challenge;
}

export function savePosingToBankApi(challengeId: string): Promise<{ questionId: string; created: boolean; challenge: PosingChallengeRecord }> {
	return post(`/api/problem-posing/${encodeURIComponent(challengeId)}/save-to-bank`, {}, "Could not save your creation.");
}
