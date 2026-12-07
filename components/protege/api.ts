"use client";
/**
 * Client HTTP helpers for Protégé ("Skeptical Learner") & 3-minute Viva Voce
 * Oral Defense sessions (fork, Wave 2 — Pillar 2.2).
 */
import {
	PROTEGE_HEADER,
	type ProtegeMode,
	type ProtegePhase,
	type ProtegeSessionRecord,
	type ProtegeTarget,
	type TabooTerm,
} from "@/src/core";

const WRITE_HEADERS = {
	"Content-Type": "application/json",
	[PROTEGE_HEADER]: "1",
};

async function readError(res: Response, fallback: string): Promise<string> {
	try {
		const data = (await res.json()) as { error?: string };
		if (typeof data.error === "string" && data.error.trim()) return data.error;
	} catch {
		// ignore
	}
	return fallback;
}

export async function listProtegeSessionsApi(chatId?: string, limit = 10): Promise<ProtegeSessionRecord[]> {
	const params = new URLSearchParams();
	if (chatId) params.set("chatId", chatId);
	params.set("limit", String(limit));
	const res = await fetch(`/api/protege/sessions?${params.toString()}`);
	if (!res.ok) throw new Error(await readError(res, "Could not load defense sessions."));
	const data = (await res.json()) as { sessions?: ProtegeSessionRecord[] };
	return data.sessions ?? [];
}

export async function createProtegeSessionApi(input: {
	mode: ProtegeMode;
	target: ProtegeTarget;
	tabooEnabled?: boolean;
	suggestedTaboo?: string[];
	durationTargetSec?: number;
}): Promise<ProtegeSessionRecord> {
	const res = await fetch("/api/protege/sessions", {
		method: "POST",
		headers: WRITE_HEADERS,
		body: JSON.stringify(input),
	});
	if (!res.ok) throw new Error(await readError(res, "Could not start the defense session."));
	const data = (await res.json()) as { session: ProtegeSessionRecord };
	return data.session;
}

export async function patchProtegeSessionApi(
	id: string,
	patch: { tabooEnabled?: boolean; tabooTerms?: TabooTerm[]; status?: "abandoned" },
): Promise<ProtegeSessionRecord> {
	const res = await fetch(`/api/protege/sessions/${encodeURIComponent(id)}`, {
		method: "PATCH",
		headers: WRITE_HEADERS,
		body: JSON.stringify(patch),
	});
	if (!res.ok) throw new Error(await readError(res, "Could not update the session."));
	const data = (await res.json()) as { session: ProtegeSessionRecord };
	return data.session;
}

export async function streamProtegeTurnApi(
	id: string,
	input: { text?: string; kickoff?: boolean; phase?: ProtegePhase; inputChannel?: "voice" | "text"; elapsedSec?: number },
	opts: { signal?: AbortSignal; onDelta?: (text: string) => void },
): Promise<{ text: string; session?: ProtegeSessionRecord }> {
	const res = await fetch(`/api/protege/sessions/${encodeURIComponent(id)}/turn`, {
		method: "POST",
		headers: WRITE_HEADERS,
		body: JSON.stringify(input),
		signal: opts.signal,
	});
	if (!res.ok) throw new Error(await readError(res, "Could not send your response."));
	if (!res.body) throw new Error("Empty response stream.");

	const reader = res.body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	let latestText = "";
	let finalSession: ProtegeSessionRecord | undefined;

	while (true) {
		const { value, done } = await reader.read();
		if (done) break;
		buffer += decoder.decode(value, { stream: true });
		let nl = buffer.indexOf("\n");
		while (nl >= 0) {
			const line = buffer.slice(0, nl).trim();
			buffer = buffer.slice(nl + 1);
			if (line) {
				const event = JSON.parse(line) as { type: string; text?: string; error?: string; session?: ProtegeSessionRecord };
				if (event.type === "delta" && typeof event.text === "string") {
					latestText = event.text;
					opts.onDelta?.(event.text);
				} else if (event.type === "done") {
					if (typeof event.text === "string") latestText = event.text;
					finalSession = event.session;
				} else if (event.type === "error") {
					throw new Error(event.error ?? "The turn failed.");
				}
			}
			nl = buffer.indexOf("\n");
		}
	}
	return { text: latestText, session: finalSession };
}

export async function finishProtegeSessionApi(id: string): Promise<ProtegeSessionRecord> {
	const res = await fetch(`/api/protege/sessions/${encodeURIComponent(id)}/finish`, {
		method: "POST",
		headers: WRITE_HEADERS,
		body: JSON.stringify({}),
	});
	if (!res.ok) throw new Error(await readError(res, "Could not grade the defense."));
	const data = (await res.json()) as { session: ProtegeSessionRecord };
	return data.session;
}

export async function applyProtegeHandoverApi(
	id: string,
	opts: { planId?: string; nextStatus?: "consolidated" | "paused" } = {},
): Promise<ProtegeSessionRecord> {
	const res = await fetch(`/api/protege/sessions/${encodeURIComponent(id)}/apply-handover`, {
		method: "POST",
		headers: WRITE_HEADERS,
		body: JSON.stringify(opts),
	});
	if (!res.ok) throw new Error(await readError(res, "Could not apply defense to the plan handover."));
	const data = (await res.json()) as { session: ProtegeSessionRecord };
	return data.session;
}
