/**
 * Adaptive multimodal explainers HTTP handlers (fork feature,
 * docs/multimodal-explainers.md):
 *
 *   GET  /api/explainers/<chatId>         stored recasts & Anki links for the session
 *   POST /api/explainers/<chatId>/recast  { messageId, targetKind, sourceText?, force? }
 *   POST /api/explainers/<chatId>/events  { kind, sourceId, explainerKind?, label?, ok?, attempts? }
 *   POST /api/explainers/<chatId>/anki    { explainerKey, data }
 *
 * Protected by same-origin + `x-learnharness-explainers: 1` on writes.
 */
import {
	EXPLAINERS_HEADER,
	isExplainerKind,
	isRecastTargetKind,
} from "../../core/explainer/contract.ts";
import type { ExplainerEventKind } from "../../core/explainer/signals.ts";
import { subscriptionRequestOrigin } from "../web-subscription-http.ts";
import { sendExplainerToAnki } from "./anki.ts";
import { runExplainerRecast, type RecastDeps } from "./recast.ts";
import { appendExplainerEvent, isValidExplainerChatId, readSessionExplainerState } from "./store.ts";

const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const MAX_JSON = 128 * 1024;

const ALLOWED_EVENTS = new Set<ExplainerEventKind>([
	"recast_requested",
	"anatomy_part_clicked",
	"micro_check_answered",
	"sandbox_mission_completed",
	"sandbox_mission_skipped",
	"puzzle_completed",
	"puzzle_revealed",
	"chalkboard_played",
	"demo_discovery",
	"worked_example_step_completed",
	"worked_example_step_revealed",
	"worked_example_all_revealed",
	"variation_completed",
]);

function sameOrigin(request: Request): boolean {
	const origin = subscriptionRequestOrigin(request);
	if (!origin || request.headers.get("sec-fetch-site") === "cross-site") return false;
	const supplied = request.headers.get("origin");
	if (request.method === "GET") return !supplied || supplied === origin;
	return supplied === origin && request.headers.get(EXPLAINERS_HEADER) === "1";
}

function json(body: unknown, status = 200): Response {
	return Response.json(body, { status, headers: HEADERS });
}

function err(message: string, status: number): Response {
	return json({ error: message }, status);
}

async function readJson(request: Request): Promise<Record<string, unknown> | Response> {
	if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
		return err("Expected JSON.", 415);
	}
	const text = await request.text().catch(() => null);
	if (text === null) return err("Expected JSON.", 400);
	if (Buffer.byteLength(text, "utf8") > MAX_JSON) return err("Request too large.", 413);
	try {
		const parsed = JSON.parse(text) as unknown;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return err("Expected JSON object.", 400);
		return parsed as Record<string, unknown>;
	} catch {
		return err("Expected JSON.", 400);
	}
}

export async function explainersStateResponse(request: Request, chatId: string): Promise<Response> {
	if (!sameOrigin(request)) return err("Explainer controls require a same-origin LearnHarness request.", 403);
	if (!isValidExplainerChatId(chatId)) return err("Invalid chat id.", 400);
	if (request.method !== "GET") return err("Unsupported method.", 405);
	return json({ state: readSessionExplainerState(chatId) });
}

export async function explainersRecastResponse(request: Request, chatId: string, deps?: RecastDeps): Promise<Response> {
	if (!sameOrigin(request)) return err("Explainer controls require a same-origin LearnHarness request.", 403);
	if (!isValidExplainerChatId(chatId)) return err("Invalid chat id.", 400);
	if (request.method !== "POST") return err("Unsupported method.", 405);
	const body = await readJson(request);
	if (body instanceof Response) return body;
	const messageId = typeof body.messageId === "string" ? body.messageId.trim() : "";
	if (!messageId || messageId.length > 160) return err("messageId is required.", 400);
	if (!isRecastTargetKind(body.targetKind)) return err("Invalid targetKind.", 400);
	const sourceText = typeof body.sourceText === "string" ? body.sourceText : undefined;
	const force = body.force === true;
	const outcome = await runExplainerRecast(chatId, messageId, body.targetKind, { sourceText, force, signal: request.signal }, deps);
	if (!outcome.ok) return err(outcome.error, outcome.status);
	return json({ recast: outcome.recast, cached: outcome.cached });
}

export async function explainersEventResponse(request: Request, chatId: string): Promise<Response> {
	if (!sameOrigin(request)) return err("Explainer controls require a same-origin LearnHarness request.", 403);
	if (!isValidExplainerChatId(chatId)) return err("Invalid chat id.", 400);
	if (request.method !== "POST") return err("Unsupported method.", 405);
	const body = await readJson(request);
	if (body instanceof Response) return body;
	const kind = body.kind;
	const sourceId = typeof body.sourceId === "string" ? body.sourceId.trim() : "";
	if (typeof kind !== "string" || !ALLOWED_EVENTS.has(kind as ExplainerEventKind)) return err("Invalid event kind.", 400);
	if (!sourceId || sourceId.length > 160) return err("sourceId is required.", 400);
	const explainerKind = isExplainerKind(body.explainerKind) || isRecastTargetKind(body.explainerKind)
		? body.explainerKind
		: undefined;
	const label = typeof body.label === "string" && body.label.trim() ? body.label.trim() : undefined;
	const ok = typeof body.ok === "boolean" ? body.ok : undefined;
	const attempts = typeof body.attempts === "number" && Number.isInteger(body.attempts) && body.attempts >= 0 ? body.attempts : undefined;
	const event = appendExplainerEvent(chatId, {
		kind: kind as ExplainerEventKind,
		sourceId,
		...(explainerKind ? { explainerKind } : {}),
		...(label ? { label } : {}),
		...(ok !== undefined ? { ok } : {}),
		...(attempts !== undefined ? { attempts } : {}),
	});
	return json({ event }, 201);
}

export async function explainersAnkiResponse(request: Request, chatId: string): Promise<Response> {
	if (!sameOrigin(request)) return err("Explainer controls require a same-origin LearnHarness request.", 403);
	if (!isValidExplainerChatId(chatId)) return err("Invalid chat id.", 400);
	if (request.method !== "POST") return err("Unsupported method.", 405);
	const body = await readJson(request);
	if (body instanceof Response) return body;
	const explainerKey = typeof body.explainerKey === "string" ? body.explainerKey.trim() : "";
	if (!explainerKey || explainerKey.length > 200) return err("explainerKey is required.", 400);
	const outcome = await sendExplainerToAnki(chatId, explainerKey, body.data);
	if (!outcome.ok) return err(outcome.error, outcome.status);
	return json({ cardId: outcome.cardId, status: outcome.status });
}
