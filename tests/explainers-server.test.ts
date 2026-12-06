import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { createAssistantMessageEventStream, type AssistantMessage, type Model, type StreamFunction } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import { explainerTool } from "../src/agent/tools/explainer.ts";
import { SUBMIT_RECAST_TOOL } from "../src/agent/subagents/explainer-recast.ts";
import { DEFAULT_ANKI_SETTINGS, EXPLAINERS_HEADER, LOCAL_TTS_VOICES, TTS_HEADER } from "../src/core/index.ts";
import {
	explainersAnkiResponse,
	explainersEventResponse,
	explainersRecastResponse,
	explainersStateResponse,
} from "../src/server/explainers/http.ts";
import { deleteSessionExplainers, readSessionExplainerState } from "../src/server/explainers/store.ts";
import { explainerSignalUpdates } from "../src/server/explainers/tutor.ts";
import { saveAnkiSettings } from "../src/server/anki/store.ts";
import { readCachedWav, ttsCacheKey, writeCachedWav } from "../src/server/tts/cache.ts";
import { encodeWavPcm16 } from "../src/server/tts/engine.ts";
import { ttsModelResponse, ttsResponse, ttsSynthesizeResponse } from "../src/server/tts/http.ts";
import { startTtsVoiceDownload, ttsVoiceDir, ttsVoiceReady } from "../src/server/tts/model.ts";

let tmpDir: string;
let prevDataDir: string | undefined;

const ORIGIN = "http://localhost:3000";

function makeReq(url: string, init: RequestInit & { headerName?: string } = {}): Request {
	const headers = new Headers(init.headers);
	headers.set("origin", ORIGIN);
	if (init.method && init.method !== "GET") {
		headers.set("content-type", "application/json");
		headers.set(init.headerName ?? EXPLAINERS_HEADER, "1");
	}
	return new Request(`${ORIGIN}${url}`, { ...init, headers });
}

function fakeRecastEngine(payload: Record<string, unknown>): { engine: PiEngine; calls: number } {
	const state = { calls: 0 };
	const model = {
		id: "fake-recast-model",
		name: "Fake Recast",
		provider: "openai",
		api: "openai-responses",
		baseUrl: "https://example.invalid",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128_000,
		maxTokens: 4096,
	} as unknown as Model<any>;

	const streamFn: StreamFunction = () => {
		state.calls += 1;
		const stream = createAssistantMessageEventStream();
		queueMicrotask(() => {
			const msg: AssistantMessage = {
				role: "assistant",
				content: [{ type: "toolCall", id: `call_${state.calls}`, name: SUBMIT_RECAST_TOOL, arguments: payload as any }],
				api: model.api,
				provider: model.provider,
				model: model.id,
				usage: { input: 10, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 30, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "toolUse",
				timestamp: Date.now(),
			};
			stream.push({ type: "done", reason: "toolUse", message: msg });
			stream.end();
		});
		return stream;
	};
	return { engine: { model, streamFn }, get calls() { return state.calls; } };
}

before(() => {
	prevDataDir = process.env.LH_DATA_DIR;
	tmpDir = mkdtempSync(path.join(os.tmpdir(), "lh-explainers-test-"));
	process.env.LH_DATA_DIR = tmpDir;
});

after(() => {
	if (prevDataDir === undefined) delete process.env.LH_DATA_DIR;
	else process.env.LH_DATA_DIR = prevDataDir;
	rmSync(tmpDir, { recursive: true, force: true });
});

describe("explainer tool, in-place recast, quiet signals, and Anki HTTP routes", () => {
	it("validates explainerTool calls and returns structured details instantly", async () => {
		const bad = await explainerTool.execute("tc1", { kind: "analogy", title: "T", core: "C" } as any);
		assert.ok(((bad.details as { problems?: string[] } | undefined)?.problems?.length ?? 0) > 0);

		const ok = await explainerTool.execute("tc2", {
			kind: "stepper",
			title: "Binary search",
			core: "Each check halves the search interval.",
			steps: [
				{ label: "Start", action: "Inspect middle index 4.", state: [{ key: "lo", value: "0" }, { key: "hi", value: "8" }] },
				{ label: "Narrow", action: "Target is larger, move lo up.", state: [{ key: "lo", value: "5", changed: true }, { key: "hi", value: "8" }] },
			],
		} as any);
		assert.equal((ok.details as { kind?: string }).kind, "stepper");
	});

	it("runs in-place recast, caches on disk, emits quiet signal once, and enforces CSRF header", async () => {
		const chatId = "chat_recast_1";
		// Missing custom header -> 403
		const forbidden = await explainersRecastResponse(
			new Request(`${ORIGIN}/api/explainers/${chatId}/recast`, {
				method: "POST",
				headers: { origin: ORIGIN, "content-type": "application/json" },
				body: JSON.stringify({ messageId: "m1", targetKind: "analogy", sourceText: "Gravity pulls mass." }),
			}),
			chatId,
		);
		assert.equal(forbidden.status, 403);

		const fake = fakeRecastEngine({
			kind: "analogy",
			title: "Gravity as a stretched sheet",
			core: "Mass curves spacetime and tells objects how to move.",
			concreteTitle: "Trampoline",
			formalTitle: "Spacetime",
			scenario: "A bowling ball bends a trampoline so marbles curve inward.",
			mappings: [
				{ id: "1", concrete: "Bowling ball", formal: "Massive star", bridge: "Both create the bend." },
				{ id: "2", concrete: "Rolling marble", formal: "Orbiting planet", bridge: "Follows the curved surface." },
			],
			whereItBreaks: ["Real spacetime is 4D, not a 2D sheet pulled down by another gravity."],
		});

		const first = await explainersRecastResponse(
			makeReq(`/api/explainers/${chatId}/recast`, {
				method: "POST",
				body: JSON.stringify({ messageId: "m1", targetKind: "analogy", sourceText: "Mass bends spacetime." }),
			}),
			chatId,
			{ resolveEngine: async () => ({ engine: fake.engine }) },
		);
		assert.equal(first.status, 200);
		const firstBody = (await first.json()) as { cached: boolean; recast: { data: { kind: string } } };
		assert.equal(firstBody.cached, false);
		assert.equal(firstBody.recast.data.kind, "analogy");
		assert.equal(fake.calls, 1);

		// Second call hits disk cache (0 model calls)
		const second = await explainersRecastResponse(
			makeReq(`/api/explainers/${chatId}/recast`, {
				method: "POST",
				body: JSON.stringify({ messageId: "m1", targetKind: "analogy", sourceText: "Mass bends spacetime." }),
			}),
			chatId,
			{ resolveEngine: async () => ({ engine: fake.engine }) },
		);
		assert.equal(second.status, 200);
		assert.equal(((await second.json()) as { cached: boolean }).cached, true);
		assert.equal(fake.calls, 1);

		// GET state returns saved recast
		const stateRes = await explainersStateResponse(makeReq(`/api/explainers/${chatId}`, { method: "GET" }), chatId);
		assert.equal(stateRes.status, 200);
		const stateJson = (await stateRes.json()) as { state: { recasts: Record<string, Record<string, unknown>> } };
		assert.ok(stateJson.state.recasts.m1?.analogy);

		// Quiet tutor signal delivers once, then deduplicates
		const updates1 = explainerSignalUpdates(chatId, []);
		assert.equal(updates1.length, 1);
		assert.ok(updates1[0]!.content.includes("analogy"));
		const updates2 = explainerSignalUpdates(chatId, updates1);
		assert.equal(updates2.length, 0);

		// Events endpoint logs demo discovery
		const evRes = await explainersEventResponse(
			makeReq(`/api/explainers/${chatId}/events`, {
				method: "POST",
				body: JSON.stringify({ kind: "demo_discovery", sourceId: "d1", label: "Found zero slope at x=0", ok: true }),
			}),
			chatId,
		);
		assert.equal(evRes.status, 201);
		const updates3 = explainerSignalUpdates(chatId, updates1);
		assert.equal(updates3.length, 1);
		assert.ok(updates3[0]!.content.includes("Found zero slope at x=0"));

		// 1-click Anki export queues a card when Anki is enabled
		saveAnkiSettings({
			...DEFAULT_ANKI_SETTINGS,
			enabled: true,
			deckTemplate: "LearnHarness::{session}",
		});
		const ankiRes = await explainersAnkiResponse(
			makeReq(`/api/explainers/${chatId}/anki`, {
				method: "POST",
				body: JSON.stringify({ explainerKey: "recast:m1:analogy", data: firstBody.recast.data }),
			}),
			chatId,
		);
		assert.equal(ankiRes.status, 200);
		const ankiJson = (await ankiRes.json()) as { cardId: string; status: string };
		assert.ok(ankiJson.cardId);
		assert.equal(ankiJson.status, "queued");

		// Chat deletion cleans up explainer files
		deleteSessionExplainers(chatId);
		assert.deepEqual(readSessionExplainerState(chatId), { recasts: {}, ankiCards: {} });
	});
});

describe("local neural TTS engine, cache, verified download, and routes", () => {
	it("encodes valid RIFF WAV PCM16 and caches clips on disk", () => {
		const wav = encodeWavPcm16(new Float32Array([0, 0.5, -0.5, 1, -1]), 22050);
		assert.equal(wav.subarray(0, 4).toString("ascii"), "RIFF");
		assert.equal(wav.subarray(8, 12).toString("ascii"), "WAVE");
		assert.equal(wav.readUInt32LE(24), 22050);
		assert.equal(wav.length, 44 + 10);

		const key = ttsCacheKey("v1", 1.1, "Olá mundo");
		assert.equal(readCachedWav(key), null);
		writeCachedWav(key, wav);
		assert.deepEqual(readCachedWav(key), wav);
	});

	it("downloads files with SHA-256 verification and synthesizes through pluggable provider", async () => {
		const modelBytes = Buffer.from("fake-onnx-model-bytes");
		const tokensBytes = Buffer.from("a 0\nb 1\n");
		const testVoice = {
			id: "test-piper-voice",
			locale: "pt-BR" as const,
			label: "Test Voice",
			attribution: "Test",
			approxMb: 1,
			modelFile: "model.onnx",
			tokensFile: "tokens.txt",
			files: [
				{ name: "model.onnx", url: "http://local.test/model.onnx", bytes: modelBytes.length, sha256: createHash("sha256").update(modelBytes).digest("hex") },
				{ name: "tokens.txt", url: "http://local.test/tokens.txt", bytes: tokensBytes.length, sha256: createHash("sha256").update(tokensBytes).digest("hex") },
			],
		};
		const fakeFetch: typeof fetch = async (input) => {
			const url = String(input);
			const payload = url.endsWith("model.onnx") ? modelBytes : tokensBytes;
			return new Response(new Uint8Array(payload), { status: 200, headers: { "content-length": String(payload.length) } });
		};
		startTtsVoiceDownload(testVoice, fakeFetch);
		// Wait briefly for async pipeline to finish
		for (let i = 0; i < 40 && !ttsVoiceReady(testVoice); i++) {
			await new Promise((r) => setTimeout(r, 25));
		}
		assert.equal(ttsVoiceReady(testVoice), true);

		// Ready real catalog voice dir for HTTP synthesize test
		const ptVoice = LOCAL_TTS_VOICES[0]!;
		const dir = ttsVoiceDir(ptVoice);
		mkdirSync(dir, { recursive: true });
		writeFileSync(path.join(dir, ptVoice.modelFile), modelBytes);
		writeFileSync(path.join(dir, ptVoice.tokensFile), tokensBytes);

		const statusRes = await ttsResponse(makeReq("/api/tts", { method: "GET", headerName: TTS_HEADER }));
		assert.equal(statusRes.status, 200);

		const synthRes = await ttsSynthesizeResponse(
			makeReq("/api/tts/synthesize", {
				method: "POST",
				headerName: TTS_HEADER,
				body: JSON.stringify({ text: "Olá!", locale: "pt-BR", speed: 1.1 }),
			}),
			{ synthesize: async () => encodeWavPcm16(new Float32Array([0.1, -0.1]), 22050) },
		);
		assert.equal(synthRes.status, 200);
		assert.equal(synthRes.headers.get("content-type"), "audio/wav");

		// DELETE removes voice cleanly
		const delRes = await ttsModelResponse(
			makeReq("/api/tts/model", {
				method: "DELETE",
				headerName: TTS_HEADER,
				body: JSON.stringify({ voiceId: ptVoice.id }),
			}),
		);
		assert.equal(delRes.status, 200);
		assert.equal(ttsVoiceReady(ptVoice), false);
	});
});
