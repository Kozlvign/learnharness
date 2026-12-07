/**
 * Cross-course synthesis HTTP handlers (fork, Wave 3 — Pillar 3.2):
 *
 *   GET   /api/synthesis/overview                    courses, eligibility (0 tokens), bridges, chimeras, capstones
 *   GET   /api/synthesis/settings                    { scanTokenCap }
 *   PUT   /api/synthesis/settings                    { scanTokenCap } (merged)
 *   POST  /api/synthesis/isomorphisms/preflight      { courseA, courseB } → token estimate (trimmed to the cap)
 *   POST  /api/synthesis/isomorphisms/scan           { courseA, courseB } → proposed bridges
 *   PATCH /api/synthesis/bridges/[id]                { action: "accept" | "dismiss" }
 *   POST  /api/synthesis/bridges/[id]/attempt        { action: "map" | "self-check" | "ai-preflight" | "ai-check", … }
 *   POST  /api/synthesis/chimeras/preflight          { bridgeId, count? } → token estimate
 *   POST  /api/synthesis/chimeras/generate           { bridgeId, count? } → chimeras
 *   POST  /api/synthesis/chimeras/[id]/attempt       { action: "answer", answer } | { action: "grade", selfGrade }
 *   POST  /api/synthesis/chimeras/[id]/save-to-bank  → { questionId } (idempotent, 0 tokens)
 *   POST  /api/synthesis/capstones/preflight         { action: "propose", chatIds } | { action: "evaluate", capstoneId }
 *   POST  /api/synthesis/capstones/propose           { chatIds } → two options
 *   PATCH /api/synthesis/capstones/[id]              { action: "start" | "draft" | "submit", markdown?, attachments? }
 *   POST  /api/synthesis/capstones/[id]/evaluate     → the rubric evaluation
 *
 * Writes need the same origin and `x-learnharness-synthesis: 1`.
 */
import { SYNTHESIS_HEADER } from "../../core/cross-course/contract.ts";
import { wave3Attempt, wave3Guard, wave3Json, wave3MethodNotAllowed } from "../wave3/http-kit.ts";
import {
	bridgeAttempt,
	capstonePreflight,
	chimeraAttempt,
	chimeraPreflight,
	DEFAULT_CROSS_COURSE_DEPS,
	evaluateCapstoneFor,
	generateChimerasFor,
	isomorphismPreflight,
	patchCapstone,
	proposeCapstonesFor,
	runIsomorphismScan,
	saveChimeraToBank,
	synthesisOverview,
	synthesisSettingsResponseBody,
	updateBridge,
	updateSynthesisSettings,
	type CrossCourseDeps,
} from "./service.ts";

const FORBIDDEN = "Synthesis requests must come from this app.";

type Deps = CrossCourseDeps;

async function guarded(
	request: Request,
	methods: readonly string[],
	maxBytes: number,
	label: string,
	run: (body: Record<string, unknown>) => unknown | Promise<unknown>,
	status = 200,
): Promise<Response> {
	if (!methods.includes(request.method)) return wave3MethodNotAllowed();
	const body = await wave3Guard(request, SYNTHESIS_HEADER, FORBIDDEN, maxBytes);
	if (body instanceof Response) return body;
	return wave3Attempt(label, () => run(body), status);
}

export function synthesisOverviewResponse(request: Request, deps: Deps = DEFAULT_CROSS_COURSE_DEPS): Promise<Response> {
	return guarded(request, ["GET"], 1024, "synthesis overview", () => synthesisOverview(deps));
}

export function synthesisSettingsResponse(request: Request, deps: Deps = DEFAULT_CROSS_COURSE_DEPS): Promise<Response> {
	return guarded(request, ["GET", "PUT"], 4 * 1024, "synthesis settings", (body) => (request.method === "GET" ? synthesisSettingsResponseBody(deps) : updateSynthesisSettings(body, deps)));
}

export function isomorphismPreflightResponse(request: Request, deps: Deps = DEFAULT_CROSS_COURSE_DEPS): Promise<Response> {
	return guarded(request, ["POST"], 4 * 1024, "isomorphism preflight", (body) => isomorphismPreflight(body, deps));
}

export function isomorphismScanResponse(request: Request, deps: Deps = DEFAULT_CROSS_COURSE_DEPS): Promise<Response> {
	return guarded(request, ["POST"], 4 * 1024, "isomorphism scan", (body) => runIsomorphismScan(body, deps, request.signal), 201);
}

export function bridgeResponse(request: Request, id: string, deps: Deps = DEFAULT_CROSS_COURSE_DEPS): Promise<Response> {
	return guarded(request, ["PATCH"], 1024, "bridge", (body) => updateBridge(id, body, deps));
}

export function bridgeAttemptResponse(request: Request, id: string, deps: Deps = DEFAULT_CROSS_COURSE_DEPS): Promise<Response> {
	return guarded(request, ["POST"], 32 * 1024, "bridge attempt", (body) => bridgeAttempt(id, body, deps, request.signal));
}

export function chimeraPreflightResponse(request: Request, deps: Deps = DEFAULT_CROSS_COURSE_DEPS): Promise<Response> {
	return guarded(request, ["POST"], 1024, "chimera preflight", (body) => chimeraPreflight(body, deps));
}

export function chimeraGenerateResponse(request: Request, deps: Deps = DEFAULT_CROSS_COURSE_DEPS): Promise<Response> {
	return guarded(request, ["POST"], 1024, "chimera generate", (body) => generateChimerasFor(body, deps, request.signal), 201);
}

export function chimeraAttemptResponse(request: Request, id: string, deps: Deps = DEFAULT_CROSS_COURSE_DEPS): Promise<Response> {
	return guarded(request, ["POST"], 32 * 1024, "chimera attempt", (body) => chimeraAttempt(id, body, deps));
}

export function chimeraSaveResponse(request: Request, id: string, deps: Deps = DEFAULT_CROSS_COURSE_DEPS): Promise<Response> {
	return guarded(request, ["POST"], 1024, "chimera save", () => {
		const result = saveChimeraToBank(id, deps);
		return wave3Json(result, result.created ? 201 : 200);
	});
}

export function capstonePreflightResponse(request: Request, deps: Deps = DEFAULT_CROSS_COURSE_DEPS): Promise<Response> {
	return guarded(request, ["POST"], 4 * 1024, "capstone preflight", (body) => capstonePreflight(body, deps));
}

export function capstoneProposeResponse(request: Request, deps: Deps = DEFAULT_CROSS_COURSE_DEPS): Promise<Response> {
	return guarded(request, ["POST"], 4 * 1024, "capstone propose", (body) => proposeCapstonesFor(body, deps, request.signal), 201);
}

export function capstoneResponse(request: Request, id: string, deps: Deps = DEFAULT_CROSS_COURSE_DEPS): Promise<Response> {
	return guarded(request, ["PATCH"], 128 * 1024, "capstone", (body) => patchCapstone(id, body, deps));
}

export function capstoneEvaluateResponse(request: Request, id: string, deps: Deps = DEFAULT_CROSS_COURSE_DEPS): Promise<Response> {
	return guarded(request, ["POST"], 1024, "capstone evaluate", () => evaluateCapstoneFor(id, deps, request.signal));
}
