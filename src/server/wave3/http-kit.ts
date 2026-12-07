/**
 * The shared HTTP seam of Wave 3's modules (fork,
 * docs/wave3-synthesis-and-transfer.md): the same-origin rule with each
 * module's write header, JSON bodies with a size cap, and a typed refusal
 * mapped to its status. Matches `src/server/questions/http.ts`.
 */
import { subscriptionRequestOrigin } from "../web-subscription-http.ts";

const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

/** A refusal the handlers turn into `{ error }` with its status. */
export class Wave3Error extends Error {
	constructor(
		message: string,
		readonly status: number,
	) {
		super(message);
		this.name = "Wave3Error";
	}
}

export function wave3Json(body: unknown, status = 200): Response {
	return Response.json(body, { status, headers: HEADERS });
}

export function wave3ErrorResponse(message: string, status: number): Response {
	return wave3Json({ error: message }, status);
}

/** Reads need the same origin; writes also need the module's header. */
export function wave3SameOrigin(request: Request, header: string): boolean {
	const origin = subscriptionRequestOrigin(request);
	if (!origin || request.headers.get("sec-fetch-site") === "cross-site") return false;
	const supplied = request.headers.get("origin");
	if (request.method === "GET") return !supplied || supplied === origin;
	return supplied === origin && request.headers.get(header) === "1";
}

export async function wave3ReadBody(request: Request, maxBytes = 256 * 1024): Promise<Record<string, unknown> | Response> {
	if (Number(request.headers.get("content-length")) > maxBytes) return wave3ErrorResponse("Request too large.", 413);
	const text = await request.text().catch(() => null);
	if (text === null) return wave3ErrorResponse("Expected JSON.", 400);
	if (text.trim() === "") return {};
	const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
	if (type !== "application/json") return wave3ErrorResponse("Expected JSON.", 415);
	if (Buffer.byteLength(text, "utf8") > maxBytes) return wave3ErrorResponse("Request too large.", 413);
	try {
		const value = JSON.parse(text) as unknown;
		return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : wave3ErrorResponse("Expected a JSON object.", 400);
	} catch {
		return wave3ErrorResponse("Expected JSON.", 400);
	}
}

/** Guard a request: the same origin, then the body for writes. */
export async function wave3Guard(request: Request, header: string, forbiddenMessage: string, maxBytes?: number): Promise<Record<string, unknown> | Response> {
	if (!wave3SameOrigin(request, header)) return wave3ErrorResponse(forbiddenMessage, 403);
	if (request.method === "GET" || request.method === "DELETE") return {};
	return wave3ReadBody(request, maxBytes);
}

/** Run an operation, mapping refusals to their status. */
export async function wave3Attempt(label: string, operation: () => unknown | Promise<unknown>, status = 200): Promise<Response> {
	try {
		const value = await operation();
		return value instanceof Response ? value : wave3Json(value, status);
	} catch (err) {
		if (err instanceof Wave3Error) return wave3ErrorResponse(err.message, err.status);
		if (err instanceof Error && err.name === "ModelsNotConfiguredError") return wave3ErrorResponse(err.message, 409);
		console.error(`[${label}] request failed:`, err);
		return wave3ErrorResponse(err instanceof Error && err.message ? err.message : "The request could not be completed.", 500);
	}
}

export function wave3MethodNotAllowed(): Response {
	return wave3ErrorResponse("Method not allowed.", 405);
}
