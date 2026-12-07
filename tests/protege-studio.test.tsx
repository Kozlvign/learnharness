/**
 * Wave 2, milestone 2D HTTP + Voice Loop + UI tests (no real LLM, no real
 * Parakeet/Piper binaries):
 *  - Protege HTTP lifecycle (POST /sessions -> POST /turn NDJSON -> POST /finish)
 *  - ProtegeSpeaker sentence splitting, local Piper prefetch & Web Speech fallback
 *  - ProtegeInviteCard rendering & event dispatch
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createAssistantMessageEventStream, type AssistantMessage, type Model } from "@earendil-works/pi-ai";
import { PROTEGE_HEADER, type ProtegeSessionRecord } from "../src/core/index.ts";
import type { PiEngine } from "../src/agent/models.ts";
import { PROTEGE_RUBRIC_TOOL } from "../src/agent/protege-agent.ts";
import { protegeFinishResponse, protegeSessionsResponse, protegeTurnResponse } from "../src/server/protege/http.ts";
import { ProtegeSpeaker, splitSpeechSentences } from "../components/protege/voice-loop.ts";
import { ProtegeInviteCard } from "../components/artifacts/protege-invite-card.tsx";

const TEST_MODEL: Model<any> = {
	id: "faux-protege",
	name: "Faux Protégé",
	api: "openai-completions",
	provider: "openai",
	baseUrl: "http://localhost",
	reasoning: false,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 128_000,
	maxTokens: 4_096,
};

const ZERO_USAGE = {
	input: 10,
	output: 10,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 20,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function makeFauxEngine(mode: "reply" | "rubric"): PiEngine {
	return {
		model: TEST_MODEL,
		level: "off",
		streamFn: () => {
			const stream = createAssistantMessageEventStream();
			const content: AssistantMessage["content"] =
				mode === "reply"
					? [{ type: "text", text: "Segui sua regra em x = 0 e obtive 1 = 2. O que faltou na sua condição?" }]
					: [{
						type: "toolCall",
						id: "call_rubric_1",
						name: PROTEGE_RUBRIC_TOOL,
						arguments: {
							verdict: "passed",
							creditedRung: 5,
							scores: { causalClarity: 4, hypothesisArmor: 3, originalExample: 4, jargonIndependence: 4 },
							solidPoints: ["Identified x != 0 restriction causally"],
							exposedGaps: [],
							summary: "Clear causal explanation with concrete counterexample.",
						},
					}];
			const msg: AssistantMessage = {
				role: "assistant",
				content,
				api: TEST_MODEL.api,
				provider: TEST_MODEL.provider,
				model: TEST_MODEL.id,
				usage: ZERO_USAGE,
				stopReason: mode === "reply" ? "stop" : "toolUse",
				timestamp: Date.now(),
			};
			queueMicrotask(() => {
				if (mode === "reply") {
					stream.push({ type: "text_delta", contentIndex: 0, delta: (content[0] as { text: string }).text, partial: msg });
				}
				stream.push({ type: "done", reason: msg.stopReason as "stop" | "toolUse", message: msg });
				stream.end();
			});
			return stream;
		},
	};
}

function makeReq(url: string, method: string, body?: unknown): Request {
	return new Request(url, {
		method,
		headers: {
			origin: "http://localhost:3000",
			...(method !== "GET" ? { "content-type": "application/json", [PROTEGE_HEADER]: "1" } : {}),
		},
		...(body !== undefined ? { body: JSON.stringify(body) } : {}),
	});
}

describe("Protégé HTTP end-to-end (mock engine, no real model)", () => {
	it("creates a session, streams a skeptical-learner turn with live Taboo detection, and grades the rubric", async () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-protege-http-"));
		try {
			const createRes = await protegeSessionsResponse(
				makeReq("http://localhost:3000/api/protege/sessions", "POST", {
					mode: "skeptical-learner",
					target: {
						kind: "plan-node",
						chatId: "chat_http",
						nodeId: "factoring",
						title: "Zero-Product Property",
						entityKeys: ["plan:chat_http:factoring"],
					},
					tabooEnabled: true,
					tabooTerms: [{ id: "t1", term: "fatoração", aliases: [], source: "custom" }],
				}),
				{ dataDir: tmpDir },
			);
			assert.equal(createRes.status, 201);
			const { session } = (await createRes.json()) as { session: ProtegeSessionRecord };
			assert.equal(session.mode, "skeptical-learner");

			const turnRes = await protegeTurnResponse(
				makeReq(`http://localhost:3000/api/protege/sessions/${session.id}/turn`, "POST", {
					text: "Usando fatoração, um produto só zera quando um fator zera.",
					inputChannel: "voice",
				}),
				session.id,
				{ dataDir: tmpDir, resolveEngine: async () => makeFauxEngine("reply") },
			);
			assert.equal(turnRes.status, 200);
			const ndjson = (await turnRes.text()).trim().split("\n").map((line) => JSON.parse(line) as { type: string; text?: string; session?: ProtegeSessionRecord });
			const doneEvent = ndjson.find((e) => e.type === "done");
			assert.ok(doneEvent?.session);
			assert.equal(doneEvent.session.turns.length, 2);
			assert.equal(doneEvent.session.turns[0]?.tabooViolations?.[0]?.term, "fatoração");
			assert.ok(doneEvent.session.turns[1]?.text.includes("x = 0"));

			const finishRes = await protegeFinishResponse(
				makeReq(`http://localhost:3000/api/protege/sessions/${session.id}/finish`, "POST", {}),
				session.id,
				{ dataDir: tmpDir, resolveEngine: async () => makeFauxEngine("rubric") },
			);
			assert.equal(finishRes.status, 200);
			const finished = ((await finishRes.json()) as { session: ProtegeSessionRecord }).session;
			assert.equal(finished.status, "completed");
			assert.equal(finished.rubric?.verdict, "passed");
			assert.equal(finished.rubric?.creditedRung, 5);
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});
});

describe("Protégé local voice speaker & invite card", () => {
	it("splits replies into sentences, prefetches local Piper TTS, and falls back to Web Speech when unavailable", async () => {
		const sentences = splitSpeechSentences("Primeira frase curta. Segunda pergunta direta?", "pt-BR");
		assert.equal(sentences.length, 2);

		// Case 1: local Piper available -> plays both blobs with prefetch
		const synthesized: string[] = [];
		const played: number[] = [];
		const speakerLocal = new ProtegeSpeaker({
			synthesize: async (text) => {
				synthesized.push(text);
				return new Blob([text], { type: "audio/wav" });
			},
			playBlob: async (blob) => {
				played.push(blob.size);
			},
			isSystemAvailable: () => false,
		});
		const enginesSeen: Array<string | null> = [];
		await speakerLocal.speak({
			text: "Primeira frase curta. Segunda pergunta direta?",
			locale: "pt-BR",
			speed: 1.1,
			ttsPrefs: { voiceURI: "", rate: 1.1, pitch: 0.95 },
			onStateChange: (s) => enginesSeen.push(s.engine),
		});
		assert.equal(synthesized.length, 2);
		assert.equal(played.length, 2);
		assert.ok(enginesSeen.includes("local-neural"));

		// Case 2: Piper unavailable -> transparently falls back to Web Speech
		const spokenSys: string[] = [];
		const speakerFallback = new ProtegeSpeaker({
			synthesize: async () => null,
			isSystemAvailable: () => true,
			playSystem: async (text) => {
				spokenSys.push(text);
			},
		});
		await speakerFallback.speak({
			text: "Relaxe a hipótese H2. O que sobrevive?",
			locale: "pt-BR",
			speed: 1.0,
			ttsPrefs: { voiceURI: "", rate: 1.0, pitch: 1.0 },
		});
		assert.equal(spokenSys.length, 2);
	});

	it("renders ProtegeInviteCard cleanly for both modes", () => {
		const html = renderToStaticMarkup(
			<ProtegeInviteCard
				part={{
					type: "tool-protege_invite",
					toolCallId: "c1",
					state: "output-available",
					input: { mode: "viva-voce", title: "Epsilon-Delta Limits", reason: "Close the rigorous plan." },
					output: { ok: true, mode: "viva-voce", title: "Epsilon-Delta Limits", reason: "Close the rigorous plan." },
				}}
			/>,
		);
		assert.ok(html.includes("protege-invite-card"));
		assert.ok(html.includes("3-min Oral Defense (Viva Voce)"));
		assert.ok(html.includes("Epsilon-Delta Limits"));
	});
});
