/**
 * Problem-posing HTTP handlers (fork, Wave 3 — Pillar 3.3):
 *
 *   GET  /api/problem-posing                   history + targets (`?id=` one challenge)
 *   POST /api/problem-posing                   { kind, target } → a free challenge (0 tokens)
 *   POST /api/problem-posing/preflight         { action: "generate", kind, target }
 *                                              | { action: "refute", challengeId, submission } → token estimate
 *   POST /api/problem-posing/generate          { kind, target } → a generated challenge
 *   POST /api/problem-posing/[id]/submit       { submission } → the refuter's verdict
 *   POST /api/problem-posing/[id]/save-to-bank → { questionId } (idempotent, 0 tokens)
 *
 * Writes need the same origin and `x-learnharness-posing: 1`.
 */
import { PROBLEM_POSING_HEADER } from "../../core/problem-posing/contract.ts";
import { wave3Attempt, wave3Guard, wave3Json, wave3MethodNotAllowed, Wave3Error } from "../wave3/http-kit.ts";
import {
	createFreePosingChallenge,
	DEFAULT_PROBLEM_POSING_DEPS,
	generatePosingChallengeFor,
	posingGeneratePreflight,
	posingOverview,
	posingRefutePreflight,
	readPosingChallengeOrThrow,
	savePosingToBank,
	submitPosingCreation,
	type ProblemPosingDeps,
} from "./service.ts";

const FORBIDDEN = "Problem-posing requests must come from this app.";

export async function problemPosingResponse(request: Request, deps: ProblemPosingDeps = DEFAULT_PROBLEM_POSING_DEPS): Promise<Response> {
	if (request.method !== "GET" && request.method !== "POST") return wave3MethodNotAllowed();
	const body = await wave3Guard(request, PROBLEM_POSING_HEADER, FORBIDDEN, 16 * 1024);
	if (body instanceof Response) return body;
	if (request.method === "GET") {
		const id = new URL(request.url).searchParams.get("id");
		return wave3Attempt("problem-posing", () => (id ? readPosingChallengeOrThrow(id, deps) : posingOverview(deps)));
	}
	return wave3Attempt("problem-posing create", () => createFreePosingChallenge(body, deps), 201);
}

export async function problemPosingPreflightResponse(request: Request, deps: ProblemPosingDeps = DEFAULT_PROBLEM_POSING_DEPS): Promise<Response> {
	if (request.method !== "POST") return wave3MethodNotAllowed();
	const body = await wave3Guard(request, PROBLEM_POSING_HEADER, FORBIDDEN, 32 * 1024);
	if (body instanceof Response) return body;
	return wave3Attempt("problem-posing preflight", () => {
		if (body.action === "generate") return posingGeneratePreflight(body, deps);
		if (body.action === "refute") return posingRefutePreflight(typeof body.challengeId === "string" ? body.challengeId : "", body, deps);
		throw new Wave3Error('action must be "generate" or "refute".', 400);
	});
}

export async function problemPosingGenerateResponse(request: Request, deps: ProblemPosingDeps = DEFAULT_PROBLEM_POSING_DEPS): Promise<Response> {
	if (request.method !== "POST") return wave3MethodNotAllowed();
	const body = await wave3Guard(request, PROBLEM_POSING_HEADER, FORBIDDEN, 16 * 1024);
	if (body instanceof Response) return body;
	return wave3Attempt("problem-posing generate", () => generatePosingChallengeFor(body, deps), 201);
}

export async function problemPosingSubmitResponse(request: Request, id: string, deps: ProblemPosingDeps = DEFAULT_PROBLEM_POSING_DEPS): Promise<Response> {
	if (request.method !== "POST") return wave3MethodNotAllowed();
	const body = await wave3Guard(request, PROBLEM_POSING_HEADER, FORBIDDEN, 32 * 1024);
	if (body instanceof Response) return body;
	return wave3Attempt("problem-posing submit", () => submitPosingCreation(id, body, deps));
}

export async function problemPosingSaveResponse(request: Request, id: string, deps: ProblemPosingDeps = DEFAULT_PROBLEM_POSING_DEPS): Promise<Response> {
	if (request.method !== "POST") return wave3MethodNotAllowed();
	const body = await wave3Guard(request, PROBLEM_POSING_HEADER, FORBIDDEN, 1024);
	if (body instanceof Response) return body;
	return wave3Attempt("problem-posing save", () => {
		const result = savePosingToBank(id, deps);
		return wave3Json(result, result.created ? 201 : 200);
	});
}
