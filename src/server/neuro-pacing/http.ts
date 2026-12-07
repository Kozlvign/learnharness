/**
 * Neuro-pacing HTTP handlers (fork, Wave 3 — Pillar 3.4b):
 *
 *   GET   /api/neuro-pacing/settings
 *   PATCH /api/neuro-pacing/settings     merge a patch
 *   GET   /api/neuro-pacing/status       fatigue, rest eligibility, tonight's count
 *   GET   /api/neuro-pacing/nightly      the nightly 3-minute replay
 *   POST  /api/neuro-pacing/events       a rest taken / skipped, a replay done
 *
 * Writes need the same origin and `x-learnharness-neuro-pacing: 1`.
 */
import { NEURO_PACING_HEADER } from "../../core/neuro-pacing/contract.ts";
import { wave3Attempt, wave3Guard, wave3MethodNotAllowed } from "../wave3/http-kit.ts";
import { readNeuroPacingSettings } from "./store.ts";
import {
	DEFAULT_NEURO_PACING_DEPS,
	neuroPacingStatus,
	nightlyReplayPackage,
	recordNeuroPacingEvent,
	updateNeuroPacingSettings,
	type NeuroPacingDeps,
} from "./service.ts";

const FORBIDDEN = "Neuro-pacing requests must come from this app.";

export async function neuroPacingSettingsResponse(request: Request, deps: NeuroPacingDeps = DEFAULT_NEURO_PACING_DEPS): Promise<Response> {
	if (request.method !== "GET" && request.method !== "PATCH") return wave3MethodNotAllowed();
	const body = await wave3Guard(request, NEURO_PACING_HEADER, FORBIDDEN, 16 * 1024);
	if (body instanceof Response) return body;
	if (request.method === "GET") return wave3Attempt("neuro-pacing settings", () => ({ settings: readNeuroPacingSettings(deps.dataDir) }));
	return wave3Attempt("neuro-pacing settings", () => updateNeuroPacingSettings(body, deps));
}

export async function neuroPacingStatusResponse(request: Request, deps: NeuroPacingDeps = DEFAULT_NEURO_PACING_DEPS): Promise<Response> {
	if (request.method !== "GET") return wave3MethodNotAllowed();
	const body = await wave3Guard(request, NEURO_PACING_HEADER, FORBIDDEN);
	if (body instanceof Response) return body;
	return wave3Attempt("neuro-pacing status", () => neuroPacingStatus(deps));
}

export async function neuroPacingNightlyResponse(request: Request, deps: NeuroPacingDeps = DEFAULT_NEURO_PACING_DEPS): Promise<Response> {
	if (request.method !== "GET") return wave3MethodNotAllowed();
	const body = await wave3Guard(request, NEURO_PACING_HEADER, FORBIDDEN);
	if (body instanceof Response) return body;
	return wave3Attempt("neuro-pacing nightly", () => nightlyReplayPackage(deps));
}

export async function neuroPacingEventsResponse(request: Request, deps: NeuroPacingDeps = DEFAULT_NEURO_PACING_DEPS): Promise<Response> {
	if (request.method !== "POST") return wave3MethodNotAllowed();
	const body = await wave3Guard(request, NEURO_PACING_HEADER, FORBIDDEN, 16 * 1024);
	if (body instanceof Response) return body;
	return wave3Attempt("neuro-pacing events", () => recordNeuroPacingEvent(body, deps), 201);
}
