"use client";
/**
 * Browser transport for cross-course synthesis (fork, Wave 3 — Pillar 3.2,
 * docs/wave3-synthesis-and-transfer.md).
 */
import {
	SYNTHESIS_HEADER,
	type CapstoneEligibility,
	type CapstoneProject,
	type ChimeraSelfGrade,
	type ChimeraView,
	type CourseRef,
	type CrossCourseBridgeView,
	type EligibleCoursePair,
	type IsomorphismScanRecord,
	type SynthesisSettings,
} from "@/src/core";

const WRITE_HEADERS = { "Content-Type": "application/json", [SYNTHESIS_HEADER]: "1" };

async function readError(res: Response, fallback: string): Promise<string> {
	try {
		const body = (await res.json()) as { error?: unknown };
		if (typeof body?.error === "string" && body.error.trim()) return body.error;
	} catch {
		/* non-JSON body */
	}
	return fallback;
}

async function send<T>(method: "GET" | "POST" | "PATCH" | "PUT", url: string, body: unknown, fallback: string): Promise<T> {
	const res =
		method === "GET"
			? await fetch(url, { cache: "no-store" })
			: await fetch(url, { method, headers: WRITE_HEADERS, body: JSON.stringify(body ?? {}) });
	if (!res.ok) throw new Error(await readError(res, fallback));
	return (await res.json()) as T;
}

export interface SynthesisOverviewResponse {
	courses: Array<{ course: CourseRef; familiarCount: number; itemCount: number }>;
	eligiblePairs: EligibleCoursePair[];
	capstoneEligibility: CapstoneEligibility[];
	bridges: CrossCourseBridgeView[];
	dismissedBridges: CrossCourseBridgeView[];
	scans: IsomorphismScanRecord[];
	chimeras: ChimeraView[];
	capstones: CapstoneProject[];
	settings: SynthesisSettings;
	oralDefenseAvailable: boolean;
	minFamiliar: number;
}

export interface ScanPreflightResponse {
	inputTokensEst: number;
	cap: number;
	itemsA: number;
	itemsB: number;
	dropped: number;
}

const enc = encodeURIComponent;

export function fetchSynthesisOverview(): Promise<SynthesisOverviewResponse> {
	return send("GET", "/api/synthesis/overview", null, "Could not load the synthesis hub.");
}

export function saveSynthesisSettingsApi(patch: Partial<Pick<SynthesisSettings, "scanTokenCap">>): Promise<SynthesisSettings> {
	return send("PUT", "/api/synthesis/settings", patch, "Could not save the settings.");
}

export function scanPreflightApi(courseA: string, courseB: string): Promise<ScanPreflightResponse> {
	return send("POST", "/api/synthesis/isomorphisms/preflight", { courseA, courseB }, "Could not estimate the scan.");
}

export function scanApi(courseA: string, courseB: string): Promise<{ scan: IsomorphismScanRecord; bridges: CrossCourseBridgeView[] }> {
	return send("POST", "/api/synthesis/isomorphisms/scan", { courseA, courseB }, "The scan could not be completed.");
}

export function updateBridgeApi(id: string, action: "accept" | "dismiss"): Promise<CrossCourseBridgeView> {
	return send("PATCH", `/api/synthesis/bridges/${enc(id)}`, { action }, "Could not update the bridge.");
}

export function mapBridgeApi(id: string, mapping: Record<string, string | null>, breakStatement: string): Promise<CrossCourseBridgeView> {
	return send("POST", `/api/synthesis/bridges/${enc(id)}/attempt`, { action: "map", mapping, breakStatement }, "Could not check your mapping.");
}

export function selfCheckBridgeApi(id: string, coveredBreaks: number[]): Promise<CrossCourseBridgeView> {
	return send("POST", `/api/synthesis/bridges/${enc(id)}/attempt`, { action: "self-check", coveredBreaks }, "Could not save your check.");
}

export function breakPreflightApi(id: string): Promise<{ inputTokensEst: number }> {
	return send("POST", `/api/synthesis/bridges/${enc(id)}/attempt`, { action: "ai-preflight" }, "Could not estimate the check.");
}

export function aiCheckBridgeApi(id: string): Promise<CrossCourseBridgeView> {
	return send("POST", `/api/synthesis/bridges/${enc(id)}/attempt`, { action: "ai-check" }, "The model could not check your statement.");
}

export function chimeraPreflightApi(bridgeId: string, count: number): Promise<{ inputTokensEst: number }> {
	return send("POST", "/api/synthesis/chimeras/preflight", { bridgeId, count }, "Could not estimate the chimeras.");
}

export function generateChimerasApi(bridgeId: string, count: number): Promise<{ chimeras: ChimeraView[] }> {
	return send("POST", "/api/synthesis/chimeras/generate", { bridgeId, count }, "The chimeras could not be written.");
}

export function answerChimeraApi(id: string, answer: string): Promise<ChimeraView> {
	return send("POST", `/api/synthesis/chimeras/${enc(id)}/attempt`, { action: "answer", answer }, "Could not save your answer.");
}

export function gradeChimeraApi(id: string, selfGrade: ChimeraSelfGrade): Promise<ChimeraView> {
	return send("POST", `/api/synthesis/chimeras/${enc(id)}/attempt`, { action: "grade", selfGrade }, "Could not save your grade.");
}

export function saveChimeraToBankApi(id: string): Promise<{ questionId: string; created: boolean; chimera: ChimeraView }> {
	return send("POST", `/api/synthesis/chimeras/${enc(id)}/save-to-bank`, {}, "Could not save the chimera.");
}

export function capstoneProposePreflightApi(chatIds: string[]): Promise<{ inputTokensEst: number }> {
	return send("POST", "/api/synthesis/capstones/preflight", { action: "propose", chatIds }, "Could not estimate the proposal.");
}

export function capstoneEvaluatePreflightApi(capstoneId: string): Promise<{ inputTokensEst: number }> {
	return send("POST", "/api/synthesis/capstones/preflight", { action: "evaluate", capstoneId }, "Could not estimate the evaluation.");
}

export function proposeCapstonesApi(chatIds: string[]): Promise<{ capstones: CapstoneProject[] }> {
	return send("POST", "/api/synthesis/capstones/propose", { chatIds }, "The capstones could not be proposed.");
}

export function patchCapstoneApi(id: string, body: { action: "start" | "draft" | "submit"; markdown?: string; attachments?: string[] }): Promise<CapstoneProject> {
	return send("PATCH", `/api/synthesis/capstones/${enc(id)}`, body, "Could not update the capstone.");
}

export function evaluateCapstoneApi(id: string): Promise<CapstoneProject> {
	return send("POST", `/api/synthesis/capstones/${enc(id)}/evaluate`, {}, "The capstone could not be evaluated.");
}
