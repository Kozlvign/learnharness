/**
 * Protégé ("Skeptical Learner") + Viva Voce HTTP handlers (fork, Wave 2 — Pillar 2.2):
 *
 *   GET    /api/protege/sessions[?chatId=&limit=]
 *   POST   /api/protege/sessions                  create a session (+ automatic Living Glossary Taboo terms)
 *   GET    /api/protege/sessions/[id]             read a session
 *   PATCH  /api/protege/sessions/[id]             update tabooEnabled / tabooTerms / status before finishing
 *   DELETE /api/protege/sessions/[id]             delete a session
 *   POST   /api/protege/sessions/[id]/turn        append learner turn (scanning Taboo live) & stream NDJSON reply
 *   POST   /api/protege/sessions/[id]/finish      grade rubric via submit-agent & record Rung 5–6 mastery evidence
 *   POST   /api/protege/sessions/[id]/apply-handover  merge rubric into Atlas PlanHandover
 */
import type { PiEngine } from "../../agent/models.ts";
import { evaluateProtegeRubric, streamProtegeTurn } from "../../agent/protege-agent.ts";
import { languageSettings } from "../../agent/language.ts";
import { tutorLanguageNote } from "../../core/i18n/tutor.ts";
import {
	PROTEGE_HEADER,
	PROTEGE_MAX_TURNS,
	PROTEGE_MODES,
	PROTEGE_PHASES,
	chatIdOfProtegeTarget,
	parseProtegeTarget,
	parseTabooTerm,
	type ProtegeMode,
	type ProtegePhase,
	type ProtegeSessionRecord,
	type TabooTerm,
} from "../../core/protege/contract.ts";
import { tabooScanText } from "../../core/protege/taboo.ts";
import { sessionSubagentEngine } from "../subagent-engines.ts";
import { subscriptionRequestOrigin } from "../web-subscription-http.ts";
import {
	appendProtegeTurn,
	applyProtegeToAtlasHandover,
	completeProtegeSession,
	createProtegeSession,
	deleteProtegeSession,
	listProtegeSessions,
	readProtegeSession,
	saveProtegeSession,
} from "./store.ts";

const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const MAX_JSON = 128 * 1024;

export interface ProtegeHttpDeps {
	dataDir?: string;
	resolveEngine?: (chatId?: string) => Promise<PiEngine | null>;
}

function sameOrigin(request: Request): boolean {
	const origin = subscriptionRequestOrigin(request);
	if (!origin || request.headers.get("sec-fetch-site") === "cross-site") return false;
	const supplied = request.headers.get("origin");
	if (request.method === "GET") return !supplied || supplied === origin;
	return supplied === origin && request.headers.get(PROTEGE_HEADER) === "1";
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
	const raw = await request.text().catch(() => null);
	if (raw === null) return err("Expected JSON.", 400);
	if (Buffer.byteLength(raw, "utf8") > MAX_JSON) return err("Request too large.", 413);
	try {
		const parsed = JSON.parse(raw) as unknown;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return err("Expected JSON object.", 400);
		return parsed as Record<string, unknown>;
	} catch {
		return err("Expected JSON.", 400);
	}
}

async function resolveProtegeEngine(chatId: string | undefined, deps?: ProtegeHttpDeps): Promise<{ engine: PiEngine } | { error: string; status: number }> {
	if (deps?.resolveEngine) {
		const engine = await deps.resolveEngine(chatId);
		if (!engine) return { error: "No model configured for Protégé / Oral Defense.", status: 503 };
		return { engine };
	}
	const choice = await sessionSubagentEngine("teacher", chatId);
	if ("refusal" in choice) {
		return { error: "No active model is configured for this session. Check Settings → Models.", status: 503 };
	}
	return { engine: choice.engine };
}

export async function protegeSessionsResponse(request: Request, deps?: ProtegeHttpDeps): Promise<Response> {
	if (!sameOrigin(request)) return err("Protégé routes require a same-origin LearnHarness request.", 403);
	if (request.method === "GET") {
		const url = new URL(request.url);
		const chatId = url.searchParams.get("chatId")?.trim() || undefined;
		const rawLimit = Number(url.searchParams.get("limit"));
		const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(50, rawLimit) : 20;
		const sessions = listProtegeSessions({ chatId, limit, dataDir: deps?.dataDir });
		return json({ sessions });
	}
	if (request.method !== "POST") return err("Unsupported method.", 405);
	const body = await readJson(request);
	if (body instanceof Response) return body;

	const mode = typeof body.mode === "string" && (PROTEGE_MODES as readonly string[]).includes(body.mode)
		? (body.mode as ProtegeMode)
		: "skeptical-learner";
	const target = parseProtegeTarget(body.target);
	if (!target) return err("Valid target is required (plan-node, atlas-plan, graph-proposition, or capstone).", 400);

	const tabooEnabled = typeof body.tabooEnabled === "boolean" ? body.tabooEnabled : true;
	const suggestedTaboo = Array.isArray(body.suggestedTaboo)
		? body.suggestedTaboo.filter((t): t is string => typeof t === "string" && t.trim().length > 0).slice(0, 8)
		: undefined;
	const tabooTerms = Array.isArray(body.tabooTerms)
		? body.tabooTerms.map(parseTabooTerm).filter((t): t is TabooTerm => t !== null)
		: undefined;
	const durationTargetSec =
		typeof body.durationTargetSec === "number" && Number.isInteger(body.durationTargetSec) && body.durationTargetSec >= 30 && body.durationTargetSec <= 900
			? body.durationTargetSec
			: undefined;

	const session = createProtegeSession({
		mode,
		target,
		tabooEnabled,
		...(tabooTerms && tabooTerms.length > 0 ? { tabooTerms } : {}),
		...(suggestedTaboo ? { suggestedTaboo } : {}),
		...(durationTargetSec !== undefined ? { durationTargetSec } : {}),
		dataDir: deps?.dataDir,
	});
	return json({ session }, 201);
}

export async function protegeSessionByIdResponse(request: Request, id: string, deps?: ProtegeHttpDeps): Promise<Response> {
	if (!sameOrigin(request)) return err("Protégé routes require a same-origin LearnHarness request.", 403);
	if (request.method === "GET") {
		const session = readProtegeSession(id, deps?.dataDir);
		if (!session) return err("Protégé session not found.", 404);
		return json({ session });
	}
	if (request.method === "DELETE") {
		const deleted = deleteProtegeSession(id, deps?.dataDir);
		if (!deleted) return err("Protégé session not found.", 404);
		return json({ ok: true });
	}
	if (request.method !== "PATCH") return err("Unsupported method.", 405);
	const session = readProtegeSession(id, deps?.dataDir);
	if (!session) return err("Protégé session not found.", 404);
	const body = await readJson(request);
	if (body instanceof Response) return body;

	const next: ProtegeSessionRecord = { ...session, updatedAt: new Date().toISOString() };
	if (typeof body.tabooEnabled === "boolean") next.tabooEnabled = body.tabooEnabled;
	if (Array.isArray(body.tabooTerms)) {
		next.tabooTerms = body.tabooTerms.map(parseTabooTerm).filter((t): t is TabooTerm => t !== null).slice(0, 8);
	}
	if (body.status === "abandoned" && session.status === "active") next.status = "abandoned";
	saveProtegeSession(next, deps?.dataDir);
	return json({ session: next });
}

export async function protegeTurnResponse(request: Request, id: string, deps?: ProtegeHttpDeps): Promise<Response> {
	if (!sameOrigin(request)) return err("Protégé routes require a same-origin LearnHarness request.", 403);
	if (request.method !== "POST") return err("Unsupported method.", 405);

	let session = readProtegeSession(id, deps?.dataDir);
	if (!session) return err("Protégé session not found.", 404);
	if (session.status !== "active") return err("This Protégé session is already closed.", 409);
	if (session.turns.length >= PROTEGE_MAX_TURNS) return err("Turn limit reached — finish and grade this defense.", 409);

	const body = await readJson(request);
	if (body instanceof Response) return body;

	const kickoff = body.kickoff === true && session.turns.length === 0;
	const learnerText = typeof body.text === "string" ? body.text.replace(/\r\n?/g, "\n").trim() : "";
	if (!kickoff && !learnerText) return err("Message text is required.", 400);

	const phase: ProtegePhase =
		typeof body.phase === "string" && (PROTEGE_PHASES as readonly string[]).includes(body.phase)
			? (body.phase as ProtegePhase)
			: session.mode === "viva-voce"
				? (session.turns.filter((t) => t.role === "learner").length === 0 ? "free-explanation" : "cross-exam")
				: "causal-probe";
	const inputChannel = body.inputChannel === "voice" ? "voice" : "text";
	const elapsedSec = typeof body.elapsedSec === "number" && Number.isFinite(body.elapsedSec) && body.elapsedSec >= 0 ? body.elapsedSec : undefined;

	const resolved = await resolveProtegeEngine(chatIdOfProtegeTarget(session.target), deps);
	if ("error" in resolved) return err(resolved.error, resolved.status);

	if (!kickoff) {
		const scan = session.tabooEnabled ? tabooScanText(learnerText, session.tabooTerms) : { violations: [], matches: [], totalCount: 0 };
		session = appendProtegeTurn(
			id,
			{
				role: "learner",
				phase,
				text: learnerText,
				inputChannel,
				...(scan.violations.length > 0 ? { tabooViolations: scan.violations } : {}),
			},
			deps?.dataDir,
		)!;
	}

	const replyPhase: ProtegePhase = session.mode === "viva-voce" ? (session.turns.length <= 1 ? "free-explanation" : "cross-exam") : "causal-probe";
	const languageNote = tutorLanguageNote(languageSettings());
	const encoder = new TextEncoder();

	const stream = new ReadableStream<Uint8Array>({
		async start(controller) {
			const send = (payload: unknown) => {
				try {
					controller.enqueue(encoder.encode(`${JSON.stringify(payload)}\n`));
				} catch {
					// client disconnected
				}
			};
			try {
				const result = await streamProtegeTurn({
					session: session!,
					engine: resolved.engine,
					nextPhase: replyPhase,
					elapsedSec,
					languageNote: languageNote || undefined,
					signal: request.signal,
					onText: (text) => send({ type: "delta", text }),
				});
				if (result.outcome === "done" && result.text.trim()) {
					const updated = appendProtegeTurn(
						id,
						{ role: "agent", phase: replyPhase, text: result.text.trim() },
						deps?.dataDir,
					);
					send({ type: "done", text: result.text.trim(), session: updated });
				} else if (result.outcome === "aborted") {
					send({ type: "aborted", text: result.text });
				} else {
					send({ type: "error", error: result.errorMessage ?? "The Protégé turn failed." });
				}
			} catch (cause) {
				send({ type: "error", error: cause instanceof Error ? cause.message : "The Protégé turn failed." });
			} finally {
				try {
					controller.close();
				} catch {
					// already closed
				}
			}
		},
	});

	return new Response(stream, {
		status: 200,
		headers: {
			...HEADERS,
			"Content-Type": "application/x-ndjson; charset=utf-8",
		},
	});
}

export async function protegeFinishResponse(request: Request, id: string, deps?: ProtegeHttpDeps): Promise<Response> {
	if (!sameOrigin(request)) return err("Protégé routes require a same-origin LearnHarness request.", 403);
	if (request.method !== "POST") return err("Unsupported method.", 405);

	const session = readProtegeSession(id, deps?.dataDir);
	if (!session) return err("Protégé session not found.", 404);
	if (session.status === "completed" && session.rubric) return json({ session });

	const learnerTurns = session.turns.filter((t) => t.role === "learner");
	if (learnerTurns.length === 0) return err("Give at least one explanation turn before grading the defense.", 400);

	const resolved = await resolveProtegeEngine(chatIdOfProtegeTarget(session.target), deps);
	if ("error" in resolved) return err(resolved.error, resolved.status);

	try {
		const rubric = await evaluateProtegeRubric({
			session,
			engine: resolved.engine,
			signal: request.signal,
		});
		const completed = completeProtegeSession(id, rubric, { dataDir: deps?.dataDir });
		return json({ session: completed });
	} catch (cause) {
		return err(cause instanceof Error ? cause.message : "Could not grade the defense.", 500);
	}
}

export async function protegeApplyHandoverResponse(request: Request, id: string, deps?: ProtegeHttpDeps): Promise<Response> {
	if (!sameOrigin(request)) return err("Protégé routes require a same-origin LearnHarness request.", 403);
	if (request.method !== "POST") return err("Unsupported method.", 405);

	let planId: string | undefined;
	let nextStatus: "consolidated" | "paused" | undefined;
	if (request.headers.get("content-type")?.includes("application/json")) {
		const body = await readJson(request);
		if (body instanceof Response) return body;
		if (typeof body.planId === "string" && body.planId.trim()) planId = body.planId.trim();
		if (body.nextStatus === "consolidated" || body.nextStatus === "paused") nextStatus = body.nextStatus;
	}

	const applied = applyProtegeToAtlasHandover(id, { planId, nextStatus, dataDir: deps?.dataDir });
	if (!applied.ok) return err(applied.error, applied.status);
	return json({ session: applied.session });
}
