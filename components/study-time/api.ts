"use client";
/**
 * Browser transport for study time endpoints (fork feature, docs/study-time.md).
 */
import {
	STUDY_TIME_HEADER,
	type StudyBlockRecord,
	type StudyBlockUpdateInput,
	type StudyGranularity,
	type StudyManualBlockInput,
	type StudyTimeActionPayload,
	type StudyTimeSettings,
	type StudyTimeStatsResponse,
	type StudyTimeStatus,
} from "@/src/core";

const WRITE_HEADERS = {
	"Content-Type": "application/json",
	[STUDY_TIME_HEADER]: "1",
};

async function readError(res: Response, fallback: string): Promise<string> {
	try {
		const body = (await res.json()) as { error?: unknown };
		if (typeof body?.error === "string" && body.error.trim()) return body.error;
	} catch {
		/* non-JSON body */
	}
	return fallback;
}

export async function fetchStudyTimeStatus(chatId?: string | null): Promise<StudyTimeStatus> {
	const qs = chatId ? `?chatId=${encodeURIComponent(chatId)}` : "";
	const res = await fetch(`/api/study-time${qs}`, { cache: "no-store" });
	if (!res.ok) throw new Error(await readError(res, "Could not load study time."));
	return (await res.json()) as StudyTimeStatus;
}

export async function postStudyTimeAction(
	payload: StudyTimeActionPayload,
	chatId?: string | null,
): Promise<StudyTimeStatus> {
	const qs = chatId ? `?chatId=${encodeURIComponent(chatId)}` : "";
	const res = await fetch(`/api/study-time/action${qs}`, {
		method: "POST",
		headers: WRITE_HEADERS,
		body: JSON.stringify(payload),
	});
	if (!res.ok) throw new Error(await readError(res, "Could not update study timer."));
	return (await res.json()) as StudyTimeStatus;
}

export async function saveStudyTimeSettingsApi(patch: Partial<StudyTimeSettings>): Promise<StudyTimeStatus> {
	const res = await fetch("/api/study-time/settings", {
		method: "PUT",
		headers: WRITE_HEADERS,
		body: JSON.stringify(patch),
	});
	if (!res.ok) throw new Error(await readError(res, "Could not save study time settings."));
	return (await res.json()) as StudyTimeStatus;
}

export async function fetchStudyTimeStats(
	granularity: StudyGranularity,
	anchorDayKey?: string,
): Promise<StudyTimeStatsResponse> {
	const params = new URLSearchParams({ granularity });
	if (anchorDayKey) params.set("anchor", anchorDayKey);
	const res = await fetch(`/api/study-time/stats?${params.toString()}`, { cache: "no-store" });
	if (!res.ok) throw new Error(await readError(res, "Could not load study statistics."));
	return (await res.json()) as StudyTimeStatsResponse;
}

export async function createManualBlockApi(input: StudyManualBlockInput): Promise<StudyBlockRecord> {
	const res = await fetch("/api/study-time/blocks", {
		method: "POST",
		headers: WRITE_HEADERS,
		body: JSON.stringify(input),
	});
	if (!res.ok) throw new Error(await readError(res, "Could not save study block."));
	const body = (await res.json()) as { block: StudyBlockRecord };
	return body.block;
}

export async function updateStudyBlockApi(id: string, patch: StudyBlockUpdateInput): Promise<StudyBlockRecord> {
	const res = await fetch(`/api/study-time/blocks/${encodeURIComponent(id)}`, {
		method: "PUT",
		headers: WRITE_HEADERS,
		body: JSON.stringify(patch),
	});
	if (!res.ok) throw new Error(await readError(res, "Could not update study block."));
	const body = (await res.json()) as { block: StudyBlockRecord };
	return body.block;
}

export async function deleteStudyBlockApi(id: string): Promise<void> {
	const res = await fetch(`/api/study-time/blocks/${encodeURIComponent(id)}`, {
		method: "DELETE",
		headers: { [STUDY_TIME_HEADER]: "1" },
	});
	if (!res.ok) throw new Error(await readError(res, "Could not delete study block."));
}
