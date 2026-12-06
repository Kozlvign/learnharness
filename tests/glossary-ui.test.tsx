/**
 * Living glossary (fork feature, docs/glossary.md): UI tests —
 * rehype inline highlighting across prose + KaTeX math (`fechamento de $\mathbb{Q}$`),
 * opting out of user/code surfaces, hover preview vs click pin in Teaching,
 * spoiler guard in Practice/Probe, SelectionToolbar "Add to glossary",
 * Side Panel Glossary tab, and Home Global Glossary panel.
 */
import React, { act } from "react";
import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import {
	buildGlossaryMatcher,
	type GlossaryResolvedEntry,
} from "../src/core/index.ts";
import { MessageResponse } from "../components/ai-elements/message.tsx";
import {
	GlossarySurfaceContext,
	type GlossaryController,
	type GlossarySurfaceValue,
} from "../components/glossary/glossary-context.tsx";
import { SessionGlossaryTab } from "../components/glossary/session-glossary-tab.tsx";
import { GlobalGlossaryPanel } from "../components/glossary/global-glossary-panel.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { readFileSync } from "node:fs";
import { createGlossarySelectionAction } from "../components/glossary/selection-action.ts";
import { CLOSED_SIDE_PANEL, sidePanelReducer } from "../components/side-panel-state.ts";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";

const FECHAMENTO: GlossaryResolvedEntry = {
	id: "g_fechamento",
	term: "Fechamento de $\\mathbb{Q}$",
	aliases: ["fechamento de Q"],
	intuition: "Operar dentro dos racionais nunca te tira dos racionais.",
	definition: "Se $a, b \\in \\mathbb{Q}$, então $a + b \\in \\mathbb{Q}$ e $a - b \\in \\mathbb{Q}$.",
	example: "$\\frac{1}{2} + \\frac{1}{3} = \\frac{5}{6} \\in \\mathbb{Q}$.",
	domain: "Matemática",
	origin: "tutor",
	chatId: "chat_1",
	chatTitle: "Racionais e Irracionais",
	sourceMessageId: "m_1",
	createdAt: "2026-11-30T10:00:00.000Z",
	updatedAt: "2026-11-30T10:00:00.000Z",
	scope: "session",
	lookupCount: 1,
	muted: false,
	linkedNodeId: "n_fech",
};

function makeSurface(over: Partial<GlossarySurfaceValue> = {}): GlossarySurfaceValue {
	const entries = over.entries ?? [FECHAMENTO];
	return {
		enabled: true,
		entries,
		byId: new Map(entries.map((item) => [item.id, item])),
		matcher: buildGlossaryMatcher(entries.filter((item) => !item.muted)),
		chatId: "chat_1",
		phase: "teach",
		spoilerGuard: false,
		ankiEnabled: true,
		...over,
	};
}

describe("glossary inline markdown rendering with KaTeX", () => {
	it("marks mixed prose + inline math terms without breaking KaTeX and skips code blocks", () => {
		const surface = makeSurface();
		const html = renderToStaticMarkup(
			<GlossarySurfaceContext.Provider value={surface}>
				<MessageResponse mode="static">
					{"Pelo **fechamento de $\\mathbb{Q}$**, $s - 0,3$ é racional. No código `fechamento de Q` não marca."}
				</MessageResponse>
			</GlossarySurfaceContext.Provider>,
		);
		const doc = parseHTML(`<html><body>${html}</body></html>`).document;
		const marks = doc.querySelectorAll("[data-glossary-term='g_fechamento']");
		assert.equal(marks.length, 1);
		assert.ok(marks[0]!.querySelector(".katex"), "KaTeX renders inside the glossary term span");
		assert.equal(marks[0]!.getAttribute("role"), null, "must not use role=button so text selection works");
		// Code span must not contain a glossary mark.
		const codes = Array.from(doc.querySelectorAll("code"));
		assert.ok(codes.some((code) => code.textContent?.includes("fechamento de Q") && !code.closest("[data-glossary-term]")));
	});

	it("does not mark text when surface context is null or disabled", () => {
		const html = renderToStaticMarkup(
			<GlossarySurfaceContext.Provider value={null}>
				<MessageResponse mode="static">{"Pelo fechamento de $\\mathbb{Q}$."}</MessageResponse>
			</GlossarySurfaceContext.Provider>,
		);
		assert.ok(!html.includes("data-glossary-term"));
	});
});

describe("glossary interactive popover and spoiler guard", () => {
	let prevWindow: unknown;
	let prevDocument: unknown;
	let prevNode: unknown;
	let prevElement: unknown;
	let prevHTMLElement: unknown;
	let prevEvent: unknown;
	let prevCustomEvent: unknown;
	let root: Root | null = null;
	let host: HTMLElement | null = null;

	before(() => {
		(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
		const dom = parseHTML("<!doctype html><html><body></body></html>");
		prevWindow = globalThis.window;
		prevDocument = globalThis.document;
		prevNode = globalThis.Node;
		prevElement = globalThis.Element;
		prevHTMLElement = globalThis.HTMLElement;
		prevEvent = globalThis.Event;
		prevCustomEvent = globalThis.CustomEvent;
		Object.assign(globalThis, {
			window: dom.window,
			document: dom.document,
			Node: dom.Node,
			Element: dom.Element,
			HTMLElement: dom.HTMLElement,
			Event: dom.window.Event,
			CustomEvent: dom.window.CustomEvent,
		});
		if (!dom.window.getSelection) {
			(dom.window as unknown as { getSelection: () => null }).getSelection = () => null;
		}
		if (!dom.window.requestAnimationFrame) {
			(dom.window as unknown as { requestAnimationFrame: (cb: FrameRequestCallback) => number }).requestAnimationFrame =
				(cb) => setTimeout(() => cb(0), 0) as unknown as number;
			(dom.window as unknown as { cancelAnimationFrame: (id: number) => void }).cancelAnimationFrame = (id) => clearTimeout(id);
		}
	});

	afterEach(async () => {
		if (root) {
			await act(async () => {
				root!.unmount();
			});
			root = null;
		}
		host?.remove();
		host = null;
	});

	after(() => {
		Object.assign(globalThis, {
			window: prevWindow,
			document: prevDocument,
			Node: prevNode,
			Element: prevElement,
			HTMLElement: prevHTMLElement,
			Event: prevEvent,
			CustomEvent: prevCustomEvent,
		});
	});

	it("reveals definition on click in Practice/Probe spoilerGuard mode and logs revealed=true", async () => {
		const lookups: Array<{ id: string; revealed: boolean }> = [];
		const surface = makeSurface({
			phase: "practice",
			spoilerGuard: true,
			onLookup: (id, revealed) => lookups.push({ id, revealed }),
		});
		host = document.createElement("div");
		document.body.appendChild(host);
		root = createRoot(host);

		await act(async () => {
			root!.render(
				<InteractionLayersProvider>
					<GlossarySurfaceContext.Provider value={surface}>
						<MessageResponse mode="static">{"Use o fechamento de Q."}</MessageResponse>
					</GlossarySurfaceContext.Provider>
				</InteractionLayersProvider>,
			);
		});

		const mark = host.querySelector<HTMLElement>("[data-glossary-term='g_fechamento']");
		assert.ok(mark);
		assert.equal(document.querySelector("[data-testid='glossary-popover']"), null);

		await act(async () => {
			mark.click();
		});

		const popover = document.querySelector("[data-testid='glossary-popover']");
		assert.ok(popover, "clicking reveals the definition popover");
		assert.match(popover.textContent ?? "", /Operar dentro dos racionais/);
		assert.deepEqual(lookups, [{ id: "g_fechamento", revealed: true }]);
	});

	it("marks already-mounted messages once the glossary loads asynchronously and updates when terms change", async () => {
		host = document.createElement("div");
		document.body.appendChild(host);
		root = createRoot(host);

		const DECOMPOSICAO: GlossaryResolvedEntry = {
			...FECHAMENTO,
			id: "g_decomp",
			term: "decomposição polinomial",
			aliases: ["decomposição decimal"],
		};

		const emptySurface = makeSurface({ entries: [] });
		const loadedSurface = makeSurface({ entries: [FECHAMENTO] });
		const twoTermsSurface = makeSurface({ entries: [FECHAMENTO, DECOMPOSICAO] });
		const mutedSurface = makeSurface({ entries: [{ ...FECHAMENTO, muted: true }] });
		const disabledSurface = makeSurface({ enabled: false, entries: [FECHAMENTO] });

		const renderWith = (surface: GlossarySurfaceValue) => (
			<InteractionLayersProvider>
				<GlossarySurfaceContext.Provider value={surface}>
					<div data-testid="streaming-msg">
						<MessageResponse>{"Use o fechamento de Q e a decomposição decimal aqui."}</MessageResponse>
					</div>
					<div data-testid="static-msg">
						<MessageResponse mode="static">{"Aplique o fechamento de Q e a decomposição decimal."}</MessageResponse>
					</div>
				</GlossarySurfaceContext.Provider>
			</InteractionLayersProvider>
		);

		// 1. Initial mount before /api/glossary resolves: no marks yet.
		await act(async () => {
			root!.render(renderWith(emptySurface));
		});
		assert.equal(host.querySelectorAll("[data-glossary-term]").length, 0);

		// 2. Glossary loads asynchronously: both streaming and static messages must mark the term.
		await act(async () => {
			root!.render(renderWith(loadedSurface));
		});
		assert.equal(host.querySelectorAll("[data-testid='streaming-msg'] [data-glossary-term='g_fechamento']").length, 1);
		assert.equal(host.querySelectorAll("[data-testid='static-msg'] [data-glossary-term='g_fechamento']").length, 1);
		assert.equal(host.querySelectorAll("[data-glossary-term='g_decomp']").length, 0);

		// 3. Adding another term later highlights it in already-mounted messages too.
		await act(async () => {
			root!.render(renderWith(twoTermsSurface));
		});
		assert.equal(host.querySelectorAll("[data-testid='streaming-msg'] [data-glossary-term='g_decomp']").length, 1);
		assert.equal(host.querySelectorAll("[data-testid='static-msg'] [data-glossary-term='g_decomp']").length, 1);

		// 4. Muting the term removes the marks from already-mounted messages.
		await act(async () => {
			root!.render(renderWith(mutedSurface));
		});
		assert.equal(host.querySelectorAll("[data-glossary-term]").length, 0);

		// 5. Unmuting restores the marks.
		await act(async () => {
			root!.render(renderWith(loadedSurface));
		});
		assert.equal(host.querySelectorAll("[data-glossary-term='g_fechamento']").length, 2);

		// 6. Disabling the glossary removes the marks.
		await act(async () => {
			root!.render(renderWith(disabledSurface));
		});
		assert.equal(host.querySelectorAll("[data-glossary-term]").length, 0);
	});

	it("renders SessionGlossaryTab with search, filters, and extract action", async () => {
		let extracted = 0;
		const controller: GlossaryController = {
			loading: false,
			error: null,
			settings: { enabled: true, backgroundExtractor: true },
			entries: [FECHAMENTO],
			byId: new Map([[FECHAMENTO.id, FECHAMENTO]]),
			matcher: buildGlossaryMatcher([FECHAMENTO]),
			extractor: { running: false, queued: false },
			ankiEnabled: true,
			refresh: async () => {},
			createEntry: async () => {},
			editEntry: async () => {},
			deleteEntry: async () => {},
			muteEntry: async () => {},
			sendToAnki: async () => ({ cardId: "a_1", status: "queued" }),
			extractNow: async () => { extracted++; },
			recordLookup: () => {},
		};
		const html = renderToStaticMarkup(<SessionGlossaryTab glossary={controller} />);
		assert.match(html, /glossary-search/);
		assert.match(html, /Fechamento de/);
		assert.match(html, /Extract/);

		// Verify side-panel reducer accepts glossary tab cleanly.
		const opened = sidePanelReducer(CLOSED_SIDE_PANEL, { type: "open", fallbackId: null });
		const onGlossary = sidePanelReducer(opened, { type: "tab", tab: "glossary" });
		assert.equal(onGlossary.tab, "glossary");

		// Verify selection action builds the expected request.
		let captured: unknown = null;
		const action = createGlossarySelectionAction({ enabled: true, onDefine: (req) => { captured = req; } });
		assert.equal(
			action.onSelect({
				messageId: "m_1",
				range: {} as Range,
				selector: { text: "fechamento de $\\mathbb{Q}$", start: 5, end: 30, prefix: "pelo ", suffix: " temos" },
			}),
			true,
		);
		assert.deepEqual(captured, {
			selection: "fechamento de $\\mathbb{Q}$",
			passage: "pelo fechamento de $\\mathbb{Q}$ temos",
			sourceMessageId: "m_1",
		});
		assert.equal(extracted, 0);
	});
});

describe("Home Global Glossary panel header", () => {
	it("shares the home's top band: drags the window and clears the native window buttons", () => {
		const html = renderToStaticMarkup(
			<ServerEventsProvider>
				<GlobalGlossaryPanel onClose={() => {}} />
			</ServerEventsProvider>,
		);
		const { document } = parseHTML(`<html><body>${html}</body></html>`);
		const header = document.querySelector('[data-testid="global-glossary-header"]')!;
		for (const token of ["lh-drag", "lh-wco-gutter", "select-none", "h-13"]) {
			assert.ok(header.classList.contains(token), `the header has ${token}`);
		}
		for (const testid of ["global-glossary-add", "global-glossary-close"]) {
			const button = document.querySelector(`[data-testid="${testid}"]`)!;
			assert.ok(button.parentElement?.classList.contains("lh-no-drag"), `${testid} is clickable over the drag band`);
		}
		// Electron's drag mask resolves by DOM order: the resize handle comes
		// after the header so the band never re-covers it.
		const handle = document.querySelector('[data-testid="global-glossary-resize"]')!;
		assert.ok(handle.classList.contains("lh-no-drag"));
		const children = [...header.parentElement!.children];
		assert.ok(children.indexOf(handle) > children.indexOf(header));
	});

	it("the subject filter has room for its default text", () => {
		const source = readFileSync(new URL("../components/glossary/global-glossary-panel.tsx", import.meta.url), "utf8");
		assert.match(source, /data-testid="global-glossary-domain"\s+className="h-7 max-w-44 /);
	});
});
