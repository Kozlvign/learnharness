import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import type { Root } from "react-dom/client";
import {
	INITIAL_TRANSCRIPT_UNITS,
	countTranscriptUnits,
	sliceTranscriptWindow,
	unitsToReachSourceMessage,
} from "../components/transcript-window.ts";
import { projectView, type LhViewMessage } from "../src/core/view.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { AnkiCardRecord, GlossaryView } from "../src/core/index.ts";
import { createTranslator, CATALOGS } from "../src/core/index.ts";
import { startDomTranslation } from "../components/i18n/dom-translator.ts";
import { AnkiSessionProvider } from "../components/anki/anki-session-context.tsx";
import { AnkiCardChip } from "../components/anki/anki-card-chip.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { useGlossary } from "../components/glossary/glossary-context.tsx";
import { createAnkiHttp } from "../src/server/anki/http.ts";
import { Reasoning, ReasoningContent, ReasoningTrigger } from "../components/ai-elements/reasoning.tsx";

const { window, document } = parseHTML("<html><body><div id='root'></div></body></html>");
Object.assign(globalThis, {
	window,
	document,
	Element: window.Element,
	HTMLElement: window.HTMLElement,
	Node: window.Node,
	Event: window.Event,
	CustomEvent: window.CustomEvent,
	MutationObserver: (window as unknown as { MutationObserver: unknown }).MutationObserver,
	getComputedStyle: () => ({ animationName: "none" }),
	requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
	cancelAnimationFrame: (id: number) => clearTimeout(id),
	EventSource: class StubEventSource {
		addEventListener() {}
		removeEventListener() {}
		close() {}
	},
});

const roots: { root: Root; host: HTMLElement }[] = [];

async function mount(element: React.ReactElement) {
	const host = document.createElement("div") as unknown as HTMLElement;
	document.body.append(host);
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(host);
	roots.push({ root, host });
	await act(async () => { root.render(element); });
	return host;
}

afterEach(async () => {
	for (const { root, host } of roots.splice(0)) {
		await act(async () => { root.unmount(); });
		host.remove();
	}
});

describe("progressive transcript windowing", () => {
	it("slices inside a giant grouped teaching assistant message while preserving indices", () => {
		const parts: LhViewMessage["parts"] = [];
		for (let i = 0; i < 120; i++) {
			parts.push({ type: "step-start", sourceMessageId: `msg_${i}` });
			parts.push({ type: "reasoning", id: `msg_${i}-r0`, text: `Thinking ${i}` });
			parts.push({ type: "text", id: `msg_${i}-t0`, text: `Lesson block ${i}` });
			parts.push({
				type: "tool-quiz",
				toolCallId: `call_${i}`,
				sourceMessageId: `msg_${i}`,
				sourceContentIndex: 1,
				state: "output-available",
				input: { question: `Q${i}` },
				output: { kind: "quiz", questionText: `Q${i}`, answers: [] },
			});
		}
		const messages: LhViewMessage[] = [
			{ id: "u0", role: "user", parts: [{ type: "text", text: "Start" }] },
			{ id: "msg_0", role: "assistant", parts },
		];

		assert.equal(countTranscriptUnits(messages), 1 + 120 * 3);

		const initial = sliceTranscriptWindow(messages, INITIAL_TRANSCRIPT_UNITS);
		assert.equal(initial.hasMore, true);
		assert.equal(initial.slices.length, 1);
		assert.equal(initial.slices[0]!.messageIndex, 1);
		assert.ok(initial.slices[0]!.partStart > 0, "trims earlier parts inside the giant assistant message");
		assert.ok(parts.length - initial.slices[0]!.partStart < 60, "initial rendered slice stays small");

		// Targeted jump to an old message computes the exact trailing units needed.
		const needed = unitsToReachSourceMessage(messages, "msg_10");
		assert.ok(needed !== null && needed > INITIAL_TRANSCRIPT_UNITS);
		const expanded = sliceTranscriptWindow(messages, needed);
		assert.ok(expanded.slices[0]!.partStart <= 10 * 4, "expanded slice includes msg_10");
		assert.ok(
			expanded.slices[0]!.message.parts
				.slice(expanded.slices[0]!.partStart)
				.some((part) => part.id === "msg_10-t0"),
		);

		// Expanding to Infinity reveals everything cleanly.
		const all = sliceTranscriptWindow(messages, Infinity);
		assert.equal(all.hasMore, false);
		assert.equal(all.slices.length, 2);
		assert.equal(all.slices[0]!.messageIndex, 0);
		assert.equal(all.slices[1]!.partStart, 0);
	});

	it("leaves short sessions completely untouched", () => {
		const messages: LhViewMessage[] = [
			{ id: "u0", role: "user", parts: [{ type: "text", text: "Hi" }] },
			{ id: "a0", role: "assistant", parts: [{ type: "text", id: "a0-t0", text: "Hello" }] },
		];
		const win = sliceTranscriptWindow(messages, INITIAL_TRANSCRIPT_UNITS);
		assert.equal(win.hasMore, false);
		assert.equal(win.hiddenUnits, 0);
		assert.equal(win.slices.length, 2);
		assert.equal(win.slices[1]!.partStart, 0);
	});
});

describe("projectView linear performance on large transcripts", () => {
	it("projects 300 turns (600 native messages) in linear time with exact tool pairing", () => {
		const native: LhMessage[] = [
			{ id: "u_0", role: "user", content: "Teach me math", timestamp: 1 } as LhMessage,
		];
		for (let i = 0; i < 300; i++) {
			native.push({
				id: `a_${i}`,
				role: "assistant",
				content: [
					{ type: "thinking", thinking: `Thought step ${i}` },
					{ type: "text", text: `Explanation ${i}: $a + b\\sqrt{2} = ${i}$.` },
					{ type: "toolCall", id: `call_${i}`, name: "quiz", arguments: { question: `Q${i}` } },
				],
				api: "anthropic-messages",
				provider: "anthropic",
				model: "claude",
				usage: { input: 100, output: 100, cacheRead: 0, cacheWrite: 0, totalTokens: 200, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "toolUse",
				timestamp: i + 2,
			} as unknown as LhMessage);
			native.push({
				id: `tr_${i}`,
				role: "toolResult",
				toolCallId: `call_${i}`,
				toolName: "quiz",
				content: [{ type: "text", text: `Answered ${i}` }],
				details: { kind: "quiz", questionText: `Q${i}`, answers: [], correct: true },
				isError: false,
				timestamp: i + 2,
			} as unknown as LhMessage);
		}

		const t0 = performance.now();
		const projected = projectView(native);
		const elapsed = performance.now() - t0;

		assert.equal(projected.length, 2);
		const assistant = projected[1]!;
		assert.equal(assistant.role, "assistant");
		const quizzes = assistant.parts.filter((p) => p.type === "tool-quiz");
		assert.equal(quizzes.length, 300);
		assert.ok(quizzes.every((q) => q.state === "output-available"));
		assert.ok(elapsed < 500, `expected linear projectView under 500ms, got ${elapsed.toFixed(1)}ms`);
	});
});

describe("zero-fetch server seeding for glossary and Anki cards", () => {
	it("useGlossary seeded with initialView is ready on frame 1 with zero fetches", async () => {
		const originalFetch = globalThis.fetch;
		let fetchCount = 0;
		globalThis.fetch = (async () => {
			fetchCount++;
			return new Response("{}", { status: 200 });
		}) as typeof fetch;

		const initialView: GlossaryView = {
			settings: { enabled: true, backgroundExtractor: true },
			entries: [
				{
					id: "g_1",
					term: "número inteiro",
					aliases: ["inteiros"],
					intuition: "Sem parte fracionária",
					definition: "Elemento de $\\mathbb{Z}$.",
					scope: "session",
					origin: "tutor",
					chatId: "chat_1",
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
					muted: false,
					lookupCount: 0,
				},
			],
			ankiEnabled: true,
		};

		const snapshots: Array<{ loading: boolean; key: string; size: number }> = [];
		function Probe() {
			const g = useGlossary("chat_1", initialView);
			snapshots.push({ loading: g.loading, key: g.matcher.key, size: g.matcher.size });
			return <div>{g.matcher.key}</div>;
		}

		try {
			await mount(<ServerEventsProvider><Probe /></ServerEventsProvider>);
			assert.equal(fetchCount, 0, "seeded glossary should make 0 mount fetches");
			assert.equal(snapshots[0]?.loading, false);
			assert.ok(snapshots[0]!.size >= 2);
			assert.notEqual(snapshots[0]?.key, "empty");
			assert.equal(new Set(snapshots.map((s) => s.key)).size, 1, "matcher key stays stable with no remount");
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	it("AnkiSessionProvider serves 30 cards on mount with zero HTTP requests", async () => {
		const originalFetch = globalThis.fetch;
		let fetchCount = 0;
		globalThis.fetch = (async () => {
			fetchCount++;
			return new Response(JSON.stringify({ card: null }), { status: 200 });
		}) as typeof fetch;

		const initialCards: AnkiCardRecord[] = Array.from({ length: 30 }, (_, i) => ({
			id: i.toString(16).padStart(16, "0"),
			key: `chat_1:c_${i}`,
			chatId: "chat_1",
			toolCallId: `tc_${i}`,
			sessionTitle: "Math ENEM",
			phase: "teach",
			kind: "concept",
			missClass: null,
			confident: false,
			deck: "Math",
			tags: [],
			status: "queued",
			targets: [],
			attempts: 0,
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
			card: { front: `Front ${i}`, back: `Back ${i}`, why: "", pitfall: "" },
		}));

		try {
			const host = await mount(
				<ServerEventsProvider>
					<AnkiSessionProvider chatId="chat_1" initialCards={initialCards}>
						{initialCards.map((card) => (
							<AnkiCardChip
								key={card.id}
								part={{
									type: "tool-anki_card",
									state: "output-available",
									toolCallId: `tc_${card.id}`,
									input: { front: card.card!.front, back: card.card!.back, why: "", pitfall: "", reason: "concept" },
									output: { ok: true, cardId: card.id },
								}}
							/>
						))}
					</AnkiSessionProvider>
				</ServerEventsProvider>,
			);
			assert.equal(fetchCount, 0, "30 AnkiCardChips inside seeded AnkiSessionProvider fire 0 HTTP requests");
			assert.equal(host.querySelectorAll('[data-testid="anki-card-chip"]').length, 30);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	it("GET /api/anki?chatId=...&ledgerOnly=1 skips AnkiConnect network probe", async () => {
		let clientCreated = 0;
		const http = createAnkiHttp({
			createClient: () => {
				clientCreated++;
				throw new Error("should not probe AnkiConnect for ledgerOnly");
			},
		});
		const req = new Request("http://localhost:3000/api/anki?chatId=chat_fast&ledgerOnly=1", {
			method: "GET",
			headers: { host: "localhost:3000" },
		});
		const res = await http.ankiResponse(req);
		assert.equal(res.status, 200);
		assert.equal(clientCreated, 0);
		const body = (await res.json()) as { cards: unknown[]; pending: number };
		assert.ok(Array.isArray(body.cards));
		assert.equal(typeof body.pending, "number");
	});
});

describe("collapsed ReasoningContent skips markdown rendering", () => {
	it("does not mount Streamdown while closed", async () => {
		const host = await mount(
			<Reasoning>
				<ReasoningTrigger />
				<ReasoningContent>{"Step 1: $a + b\\sqrt{2}$"}</ReasoningContent>
			</Reasoning>,
		);
		assert.equal(host.querySelector(".katex"), null);
		assert.equal(host.textContent?.includes("Step 1"), false);
	});
});

describe("DOM translator fast-skips KaTeX subtrees while translating UI chrome", () => {
	it("skips math spans and still translates UI labels", () => {
		const root = document.createElement("div");
		root.innerHTML = `
			<button>New session</button>
			<div class="lh-prose">
				<span class="katex"><span class="katex-html"><span>Settings</span></span></span>
				<p>Settings</p>
			</div>
		`;
		document.body.append(root);
		const stop = startDomTranslation(createTranslator(CATALOGS["pt-BR"]), root);
		try {
			const button = root.querySelector("button")!;
			assert.notEqual(button.textContent, "New session", "UI chrome translates");
			const katexText = root.querySelector(".katex-html span")!;
			assert.equal(katexText.textContent, "Settings", "KaTeX math content stays untouched");
		} finally {
			stop();
			root.remove();
		}
	});
});
