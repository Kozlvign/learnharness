/**
 * Local neural TTS HTTP handlers (fork feature, docs/multimodal-explainers.md — Phase 3):
 *
 *   GET    /api/tts             settings + voice download statuses
 *   PUT    /api/tts             update engine ("local-neural" | "system") or voice choices
 *   POST   /api/tts/model       { voiceId } — start downloading a Piper neural voice
 *   DELETE /api/tts/model       { voiceId, cancelOnly? } — cancel download or remove voice
 *   POST   /api/tts/synthesize  { text, locale?, voiceId?, speed? } -> audio/wav
 */
import {
	defaultLocalTtsVoice,
	localTtsVoiceById,
	MAX_TTS_TEXT_CHARS,
	TTS_HEADER,
	type TtsStatusSnapshot,
} from "../../core/tts-local.ts";
import type { SpeechLocale } from "../../core/tts-text.ts";
import { subscriptionRequestOrigin } from "../web-subscription-http.ts";
import { localNeuralTtsProvider, stopLocalTtsWorker, type TtsSynthesisProvider } from "./engine.ts";
import {
	allTtsVoiceStatuses,
	cancelTtsVoiceDownload,
	removeTtsVoice,
	startTtsVoiceDownload,
	ttsVoiceReady,
} from "./model.ts";
import { readTtsSettings, saveTtsSettings } from "./store.ts";

const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const MAX_JSON = 16 * 1024;

function sameOrigin(request: Request): boolean {
	const origin = subscriptionRequestOrigin(request);
	if (!origin || request.headers.get("sec-fetch-site") === "cross-site") return false;
	const supplied = request.headers.get("origin");
	if (request.method === "GET") return !supplied || supplied === origin;
	return supplied === origin && request.headers.get(TTS_HEADER) === "1";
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

function snapshot(): TtsStatusSnapshot {
	return { settings: readTtsSettings(), models: allTtsVoiceStatuses() };
}

export async function ttsResponse(request: Request): Promise<Response> {
	if (!sameOrigin(request)) return err("TTS controls require a same-origin LearnHarness request.", 403);
	if (request.method === "GET") return json(snapshot());
	if (request.method !== "PUT") return err("Unsupported method.", 405);
	const body = await readJson(request);
	if (body instanceof Response) return body;
	const saved = saveTtsSettings(body);
	if (!saved) return err("Invalid TTS settings.", 400);
	return json(snapshot());
}

export async function ttsModelResponse(request: Request, fetchImpl: typeof fetch = fetch): Promise<Response> {
	if (!sameOrigin(request)) return err("TTS controls require a same-origin LearnHarness request.", 403);
	if (request.method !== "POST" && request.method !== "DELETE") return err("Unsupported method.", 405);
	const body = await readJson(request);
	if (body instanceof Response) return body;
	const voice = typeof body.voiceId === "string" ? localTtsVoiceById(body.voiceId) : undefined;
	if (!voice) return err("Unknown TTS voice id.", 400);

	if (request.method === "POST") {
		startTtsVoiceDownload(voice, fetchImpl);
		return json(snapshot());
	}
	if (body.cancelOnly === true) {
		await cancelTtsVoiceDownload(voice);
	} else {
		stopLocalTtsWorker();
		await removeTtsVoice(voice);
	}
	return json(snapshot());
}

export async function ttsSynthesizeResponse(
	request: Request,
	provider: TtsSynthesisProvider = localNeuralTtsProvider,
): Promise<Response> {
	if (!sameOrigin(request)) return err("TTS controls require a same-origin LearnHarness request.", 403);
	if (request.method !== "POST") return err("Unsupported method.", 405);
	const body = await readJson(request);
	if (body instanceof Response) return body;
	const text = typeof body.text === "string" ? body.text.trim() : "";
	if (!text) return err("text is required.", 400);
	if (text.length > MAX_TTS_TEXT_CHARS) return err("text is too long.", 413);

	const locale: SpeechLocale = body.locale === "pt-BR" ? "pt-BR" : "en";
	const settings = readTtsSettings();
	if (settings.engine === "system") return err("Local neural TTS is disabled.", 409);
	const chosenId = typeof body.voiceId === "string" ? body.voiceId : settings.voices[locale];
	const voice = (chosenId ? localTtsVoiceById(chosenId) : undefined) ?? defaultLocalTtsVoice(locale);
	if (!ttsVoiceReady(voice)) return err("Voice model is not downloaded.", 409);

	const rawSpeed = typeof body.speed === "number" && Number.isFinite(body.speed) ? body.speed : 1.0;
	const speed = Math.min(1.75, Math.max(0.75, rawSpeed));

	try {
		const wav = await provider.synthesize({ text, voice, speed });
		return new Response(new Uint8Array(wav), {
			status: 200,
			headers: {
				...HEADERS,
				"Content-Type": "audio/wav",
				"Content-Length": String(wav.length),
			},
		});
	} catch (cause) {
		console.error("[tts] synthesis failed:", cause);
		return err(cause instanceof Error ? cause.message : "Synthesis failed.", 500);
	}
}
