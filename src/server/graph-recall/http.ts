/**
 * Blank-canvas recall HTTP handlers (fork, Wave 3 — Pillar 3.1):
 *
 *   GET  /api/graph-recall/targets                  clusters, plans, cold checkpoints, history
 *   POST /api/graph-recall/prepare                  { target, level } → a challenge
 *   GET  /api/graph-recall/sessions/[id]            a session (reference hidden until submitted)
 *   POST /api/graph-recall/submit                   { sessionId, submission } → the causal diff
 *   POST /api/graph-recall/semantic-preflight       { sessionId } → the token estimate
 *   POST /api/graph-recall/semantic-grade           { sessionId } → the diff re-aligned by a model
 *
 * Writes need the same origin and `x-learnharness-recall: 1`.
 */
import { GRAPH_RECALL_HEADER } from "../../core/graph-recall/contract.ts";
import { wave3Attempt, wave3Guard, wave3MethodNotAllowed } from "../wave3/http-kit.ts";
import {
	DEFAULT_GRAPH_RECALL_DEPS,
	getRecallSession,
	listRecallTargets,
	prepareRecall,
	recallSemanticGrade,
	recallSemanticPreflight,
	submitRecall,
	type GraphRecallDeps,
} from "./service.ts";

const FORBIDDEN = "Recall requests must come from this app.";

function sessionIdOf(body: Record<string, unknown>): string {
	return typeof body.sessionId === "string" ? body.sessionId : "";
}

export async function graphRecallTargetsResponse(request: Request, deps: GraphRecallDeps = DEFAULT_GRAPH_RECALL_DEPS): Promise<Response> {
	if (request.method !== "GET") return wave3MethodNotAllowed();
	const body = await wave3Guard(request, GRAPH_RECALL_HEADER, FORBIDDEN);
	if (body instanceof Response) return body;
	return wave3Attempt("graph-recall targets", () => listRecallTargets(deps));
}

export async function graphRecallPrepareResponse(request: Request, deps: GraphRecallDeps = DEFAULT_GRAPH_RECALL_DEPS): Promise<Response> {
	if (request.method !== "POST") return wave3MethodNotAllowed();
	const body = await wave3Guard(request, GRAPH_RECALL_HEADER, FORBIDDEN);
	if (body instanceof Response) return body;
	return wave3Attempt("graph-recall prepare", () => prepareRecall(body, deps), 201);
}

export async function graphRecallSessionResponse(request: Request, id: string, deps: GraphRecallDeps = DEFAULT_GRAPH_RECALL_DEPS): Promise<Response> {
	if (request.method !== "GET") return wave3MethodNotAllowed();
	const body = await wave3Guard(request, GRAPH_RECALL_HEADER, FORBIDDEN);
	if (body instanceof Response) return body;
	return wave3Attempt("graph-recall session", () => getRecallSession(id, deps));
}

export async function graphRecallSubmitResponse(request: Request, deps: GraphRecallDeps = DEFAULT_GRAPH_RECALL_DEPS): Promise<Response> {
	if (request.method !== "POST") return wave3MethodNotAllowed();
	const body = await wave3Guard(request, GRAPH_RECALL_HEADER, FORBIDDEN);
	if (body instanceof Response) return body;
	return wave3Attempt("graph-recall submit", () => submitRecall(sessionIdOf(body), body, deps));
}

export async function graphRecallSemanticPreflightResponse(request: Request, deps: GraphRecallDeps = DEFAULT_GRAPH_RECALL_DEPS): Promise<Response> {
	if (request.method !== "POST") return wave3MethodNotAllowed();
	const body = await wave3Guard(request, GRAPH_RECALL_HEADER, FORBIDDEN);
	if (body instanceof Response) return body;
	return wave3Attempt("graph-recall semantic preflight", () => recallSemanticPreflight(sessionIdOf(body), deps));
}

export async function graphRecallSemanticGradeResponse(request: Request, deps: GraphRecallDeps = DEFAULT_GRAPH_RECALL_DEPS): Promise<Response> {
	if (request.method !== "POST") return wave3MethodNotAllowed();
	const body = await wave3Guard(request, GRAPH_RECALL_HEADER, FORBIDDEN);
	if (body instanceof Response) return body;
	return wave3Attempt("graph-recall semantic grade", () => recallSemanticGrade(sessionIdOf(body), deps));
}
