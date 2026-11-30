/**
 * Reading flow HTTP handler (fork feature, docs/reading-flow.md):
 *
 *   GET /api/reading   the preferences
 *   PUT /api/reading   a partial update (ReadingPrefsPatch) → the stored preferences
 *
 * Reads need a same-origin request; writes also need `x-learnharness-reading: 1`,
 * like the other fork controls (src/server/language-http.ts).
 */
import { readReadingPrefs, saveReadingPrefs } from "../agent/reading-prefs.ts";
import { READING_HEADER } from "../core/reading-prefs.ts";
import { subscriptionRequestOrigin } from "./web-subscription-http.ts";

const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const MAX_BODY = 4096;

function sameOrigin(request: Request): boolean {
	const origin = subscriptionRequestOrigin(request);
	if (!origin || request.headers.get("sec-fetch-site") === "cross-site") return false;
	const supplied = request.headers.get("origin");
	if (request.method === "GET") return !supplied || supplied === origin;
	return supplied === origin && request.headers.get(READING_HEADER) === "1";
}

function json(body: unknown, status = 200): Response {
	return Response.json(body, { status, headers: HEADERS });
}

function error(message: string, status: number): Response {
	return json({ error: message }, status);
}

export async function readingPrefsResponse(request: Request): Promise<Response> {
	if (!sameOrigin(request)) return error("Reading preferences require a same-origin LearnHarness request.", 403);
	if (request.method === "GET") {
		try {
			return json({ prefs: readReadingPrefs() });
		} catch (cause) {
			console.error("[reading] could not read preferences:", cause);
			return error("The reading preferences could not be read.", 500);
		}
	}
	if (request.method !== "PUT") return error("Unsupported method.", 405);
	if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") return error("Expected JSON.", 415);
	const text = await request.text();
	if (text.length > MAX_BODY) return error("Request too large.", 413);
	let body: unknown;
	try { body = JSON.parse(text); } catch { return error("Expected JSON.", 400); }
	try {
		const prefs = saveReadingPrefs(body);
		return prefs ? json({ prefs }) : error("Invalid reading preferences.", 400);
	} catch (cause) {
		console.error("[reading] could not save preferences:", cause);
		return error("The reading preferences could not be saved.", 500);
	}
}
