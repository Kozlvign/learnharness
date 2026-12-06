/**
 * Empty-graph chrome pins (empty-graph chrome wave, owner 2026-09-25):
 * Import Notes renders ALWAYS — the one action that works on an empty
 * graph, the entry point itself; search + settings render only when the
 * snapshot has nodes (dead controls are lies — the honesty principle).
 * GraphChromeRow is the pure seam (the DeleteNodeBody pattern): SSR of
 * both states pins the ruling. Fetches don't run under renderToStaticMarkup
 * (effects never fire), so these pins exercise the component directly.
 */

import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { renderWithInteractionLayers as renderToStaticMarkup } from "./interaction-layer-render.tsx";
import {
	fitGraphChrome,
	GRAPH_CHROME_SEARCH_FLOOR_REM,
	GraphChromeRow,
	GraphView,
	NodeCardText,
	observeNodeCardPosition,
} from "../components/graph-view.tsx";
import type { GraphRenderSettings } from "../components/graph-canvas.ts";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { installModalDom } from "./modal-dom.ts";

/** Ref doubles — the SSR harness never attaches them. */
const ref = { current: null };

const PROPS = {
	query: "",
	onQuery: () => {},
	noMatch: false,
	importing: false,
	searchInputRef: ref,
	onImportFiles: () => {},
	settings: {} as GraphRenderSettings,
	changeSettings: () => {},
	onOpenChains: () => {},
};

describe("GraphChromeRow — the empty-graph ruling (owner, 2026-09-25)", () => {
	it("EMPTY graph: Import and source inventory render; canvas search/settings stay absent", () => {
		const html = renderToStaticMarkup(createElement(GraphChromeRow, { ...PROPS, isEmpty: true }));
		assert.ok(html.includes('data-testid="import-notes"'));
		assert.ok(html.includes("Extract files…"));
		assert.ok(html.includes("lucide-waypoints"));
		assert.ok(!html.includes("lucide-upload"));
		assert.ok(!html.includes("Search nodes…"), "search is a lie on an empty graph");
		// the settings gear is the lucide-settings svg (tooltip wave: its old
		// native title is gone — the styled tooltip carries the label now)
		assert.ok(!html.includes("lucide-settings"), "settings is a lie on an empty graph");
		assert.ok(html.includes('data-testid="open-chain-table"'), "source inventory includes chats/files without graph nodes");
		assert.equal(html.split("graph-chrome-fade-in").length - 1, 1, "only the inventory button has the appearance animation");
	});

	it("empty graph uses the same session-first lead and secondary material guidance as home", () => {
		const html = renderToStaticMarkup(createElement(ServerEventsProvider, { children: createElement(GraphView, {}) }));
		assert.ok(html.includes("<p>Start a session to begin learning.</p>"));
		assert.ok(html.includes("Attach your material with the paperclip or drag and drop.</p>"));
		assert.ok(!html.includes("import notes to build"));
	});

	it("POPULATED graph: all four render, the gated trio carries the fade", () => {
		const html = renderToStaticMarkup(createElement(GraphChromeRow, { ...PROPS, isEmpty: false }));
		assert.ok(html.includes('data-testid="import-notes"'));
		assert.ok(html.includes("Search nodes…"));
		assert.ok(html.includes("lucide-settings"), "the settings gear renders");
		assert.ok(html.includes('data-testid="open-chain-table"'), "the chains entry renders");
		// the appear-once fade rides exactly the three gated controls, never Import Notes
		assert.equal(html.split("graph-chrome-fade-in").length - 1, 3, "three fade carriers: search + chains + settings");
	});

	it("the no-match note renders only when the wrapper says so (its truth stays upstream)", () => {
		const html = renderToStaticMarkup(
			createElement(GraphChromeRow, { ...PROPS, isEmpty: false, query: "zzz", noMatch: true }),
		);
		assert.ok(html.includes("No matching nodes."));
		const quiet = renderToStaticMarkup(
			createElement(GraphChromeRow, { ...PROPS, isEmpty: false, query: "zzz", noMatch: false }),
		);
		assert.ok(!quiet.includes("No matching nodes."));
	});
});

/** How the row fits its room (owner, 2026-12-06): one row always; the
 *  search shrinks to a 9rem floor first, then the buttons drop their text
 *  (still their accessible name, the tooltip naming them), then the icons
 *  move into a "⋯" menu one by one from the right, and only then may the
 *  search shrink past its floor. */
describe("GraphChromeRow — fitting its room (owner, 2026-12-06)", () => {
	const SHEETS = { missing: 3, pending: 0, onGenerate: () => {} };
	const HEATMAP = { on: false, onToggle: () => {} };
	const row = (fit: { compact: boolean; visible: number }) => parseHTML(`<html><body>${renderToStaticMarkup(
		createElement(GraphChromeRow, { ...PROPS, isEmpty: false, fit, studySheets: SHEETS, heatmap: HEATMAP }),
	)}</body></html>`).document;
	const ALL = Number.POSITIVE_INFINITY;

	it("full: every button shows its text and the search keeps its 9rem floor", () => {
		const document = row({ compact: false, visible: ALL });
		const labels = [...document.querySelectorAll("[data-graph-chrome-label]")];
		assert.deepEqual(labels.map((label) => label.textContent), ["Chains", "Memory heatmap", "Generate missing sheets (3)", "Extract files…"]);
		for (const label of labels) assert.ok(!label.classList.contains("sr-only"), `${label.textContent} is visible`);
		const search = document.querySelector("[data-graph-chrome-search]")!;
		assert.ok(search.classList.contains("w-56") && search.classList.contains("min-w-36"), "14rem, never under 9rem");
		assert.equal(document.querySelector('[data-testid="graph-chrome-more"]'), null, "no ⋯ while everything fits");
	});

	it("icon-only: the text turns sr-only — still the buttons' names — and the search keeps its floor", () => {
		const document = row({ compact: true, visible: ALL });
		const labels = [...document.querySelectorAll("[data-graph-chrome-label]")];
		assert.equal(labels.length, 4);
		for (const label of labels) assert.ok(label.classList.contains("sr-only"), `${label.textContent} is hidden but still named`);
		assert.equal(document.querySelector('[data-testid="open-chain-table"]')?.textContent, "Chains");
		assert.equal(document.querySelector('[data-testid="import-notes"]')?.textContent, "Extract files…");
		assert.ok(document.querySelector("[data-graph-chrome-search]")!.classList.contains("min-w-36"));
		assert.ok(document.querySelector('[data-testid="graph-memory-heatmap"] .lucide-thermometer'), "the icon stays");
	});

	it("the icons leave from the right into the ⋯ pill, the gear keeps the corner", () => {
		const document = row({ compact: true, visible: 2 });
		const actions = [...document.querySelectorAll("[data-graph-chrome-action]")].map((pill) => pill.getAttribute("data-graph-chrome-action"));
		assert.deepEqual(actions, ["chains", "heatmap"]);
		assert.equal(document.querySelector('[data-testid="generate-missing-sheets"]'), null);
		assert.equal(document.querySelector('[data-testid="import-notes"]'), null);
		const items = [...document.body.children].filter((item) => !item.hasAttribute("data-graph-chrome-probes"));
		const more = items.findIndex((item) => item.hasAttribute("data-graph-chrome-more"));
		assert.equal(more, items.length - 2, "⋯ sits just before the gear");
		assert.ok(items.at(-1)!.querySelector(".lucide-settings"));
		assert.equal(document.querySelectorAll('[data-graph-chrome-more] input[type="file"]').length, 2, "the Extract pickers move with it");
		assert.ok(document.querySelector("[data-graph-chrome-search]")!.classList.contains("min-w-36"), "the floor holds while icons can still leave");
	});

	it("with every action in the menu the search may shrink past its floor", () => {
		const document = row({ compact: true, visible: 0 });
		assert.equal(document.querySelectorAll("[data-graph-chrome-action]").length, 0);
		assert.ok(document.querySelector('[data-testid="graph-chrome-more"]'));
		const search = document.querySelector("[data-graph-chrome-search]")!;
		assert.ok(search.classList.contains("min-w-0") && !search.classList.contains("min-w-36"));
	});

	it("off-flow probes measure every action with its text plus one icon-only pill, whatever the state", () => {
		for (const fit of [{ compact: false, visible: ALL }, { compact: true, visible: 0 }]) {
			const probes = row(fit).querySelector("[data-graph-chrome-probes]")!;
			assert.equal(probes.getAttribute("aria-hidden"), "true");
			for (const token of ["invisible", "pointer-events-none", "fixed", "w-max"]) assert.ok(probes.classList.contains(token));
			assert.deepEqual([...probes.querySelectorAll("[data-probe-full]")].map((probe) => probe.textContent), ["Chains", "Memory heatmap", "Generate missing sheets (3)", "Extract files…"]);
			assert.equal(probes.querySelectorAll("[data-probe-icon]").length, 1);
			assert.equal(probes.querySelector("button, input, [tabindex]"), null, "nothing focusable");
		}
	});

	it("the tooltips name the buttons only in the icon-only mode", () => {
		const source = readFileSync(new URL("../components/graph-view.tsx", import.meta.url), "utf8");
		assert.match(source, /label=\{compact \? "Chains" : "Every reasoning chain"\}/);
		assert.match(source, /label=\{compact \? "Memory heatmap" : heatmap\.on/);
		assert.match(source, /label=\{compact\s+\? sheetsLabel\(studySheets\)/);
		const notes = readFileSync(new URL("../components/notes-import.tsx", import.meta.url), "utf8");
		assert.match(notes, /label=\{compact \? \(importing \? "Extracting…" : "Extract files…"\) : "Extract files into the graph"\}/);
	});
});

describe("GraphChromeRow — the ⋯ menu", () => {
	it("offers the hidden actions in row order and Extract as a section with its hint and pickers", async () => {
		const dom = parseHTML("<!doctype html><html><head></head><body><div id='root'></div></body></html>");
		const saved = new Map(["window", "document", "HTMLElement", "Element", "IS_REACT_ACT_ENVIRONMENT"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
		Object.assign(globalThis, {
			window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element,
			IS_REACT_ACT_ENVIRONMENT: true,
		});
		const restoreModalDom = installModalDom(dom);
		dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
			return { top: 8, bottom: 44, left: 600, right: 642, width: 42, height: 36, x: 600, y: 8, toJSON() {} };
		};
		const calls: string[] = [];
		const root = createRoot(dom.document.querySelector("#root")!);
		const click = async (element: Element | null) => {
			assert.ok(element, "the element exists");
			await act(async () => { element.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
		};
		const menu = () => dom.document.querySelector('[data-testid="graph-chrome-more-menu"]');
		try {
			await act(async () => {
				root.render(createElement(InteractionLayersProvider, null, createElement(GraphChromeRow, {
					...PROPS,
					isEmpty: false,
					onOpenChains: () => calls.push("chains"),
					heatmap: { on: true, onToggle: () => calls.push("heatmap") },
					studySheets: { missing: 3, pending: 0, onGenerate: () => calls.push("sheets") },
					fit: { compact: true, visible: 1 },
				})));
			});
			const trigger = dom.document.querySelector('[data-testid="graph-chrome-more"]');
			assert.equal(trigger?.getAttribute("aria-label"), "More graph actions");
			assert.equal(trigger?.getAttribute("aria-haspopup"), "menu");
			await click(trigger);
			assert.equal(trigger?.getAttribute("aria-expanded"), "true");
			const list = menu()?.querySelector('[role="menu"][aria-label="More graph actions"]');
			assert.ok(list, "the menu opens");
			assert.equal(list!.querySelector('[data-testid="graph-chrome-more-chains"]'), null, "Chains still fits the row");
			const heatmap = list!.querySelector('[data-testid="graph-chrome-more-heatmap"]')!;
			assert.equal(heatmap.getAttribute("role"), "menuitemcheckbox");
			assert.equal(heatmap.getAttribute("aria-checked"), "true");
			assert.equal(list!.querySelector('[data-testid="graph-chrome-more-sheets"]')?.textContent, "Generate missing sheets (3)");
			assert.ok(list!.querySelector('[role="separator"]'), "Extract is its own section");
			assert.ok(list!.textContent!.includes("Extract files…"));
			assert.ok(list!.textContent!.includes("For lessons, attach material to a session instead."));
			const order = [...list!.querySelectorAll('[role^="menuitem"]')].map((item) => item.textContent);
			assert.deepEqual(order, ["Memory heatmap", "Generate missing sheets (3)", "Files", "Folder"]);

			await click(heatmap);
			assert.deepEqual(calls, ["heatmap"]);
			assert.equal(menu(), null, "choosing closes the menu");

			await click(trigger);
			const picked: string[] = [];
			for (const input of dom.document.querySelectorAll<HTMLInputElement>('[data-graph-chrome-more] input[type="file"]')) {
				input.click = () => { picked.push(input.hasAttribute("webkitdirectory") ? "folder" : "files"); };
			}
			await click(menu()!.querySelector('[data-testid="graph-chrome-more-extract-folder"]'));
			assert.deepEqual(picked, ["folder"], "Folder opens the folder picker, which outlives the menu");
			assert.equal(menu(), null);
		} finally {
			await act(async () => { root.unmount(); });
			await new Promise((resolve) => setTimeout(resolve, 5));
			restoreModalDom();
			for (const [key, descriptor] of saved) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else Reflect.deleteProperty(globalThis, key);
			}
		}
	});
});

describe("fitGraphChrome", () => {
	// Text pills: Chains 92, heatmap 200, sheets 230, extract 150; icon pill 42;
	// gear 36; gap 8; search floor 144.
	const BASE = { fullWidths: [92, 200, 230, 150], iconWidth: 42, fixedWidths: [36], gap: 8, searchFloor: 144 };
	// 672 + 36 + 144 + 5 gaps (40) = 892.
	const FULL = 892;
	// 4 icons (168) + 36 + 144 + 5 gaps = 388.
	const ICONS = 388;
	// 3 icons + ⋯ (168) + 36 + 144 + 5 gaps = 388 as well; 2 icons + ⋯ + 4 gaps = 338.
	it("keeps the text while the row fits with the search at its floor", () => {
		assert.deepEqual(fitGraphChrome({ ...BASE, available: FULL }), { compact: false, visible: 4 });
		assert.deepEqual(fitGraphChrome({ ...BASE, available: 2000 }), { compact: false, visible: 4 });
	});

	it("drops the text once even the floor leaves the row too wide", () => {
		assert.deepEqual(fitGraphChrome({ ...BASE, available: FULL - 1 }), { compact: true, visible: 4 });
		assert.deepEqual(fitGraphChrome({ ...BASE, available: ICONS }), { compact: true, visible: 4 });
	});

	it("then moves the icons into ⋯ one by one from the right, the floor still held", () => {
		// One icon out → its slot goes to ⋯: no room is won, so two leave.
		assert.deepEqual(fitGraphChrome({ ...BASE, available: ICONS - 1 }), { compact: true, visible: 2 });
		assert.deepEqual(fitGraphChrome({ ...BASE, available: 338 }), { compact: true, visible: 2 });
		assert.deepEqual(fitGraphChrome({ ...BASE, available: 337 }), { compact: true, visible: 1 });
		// 1 icon + ⋯ + gear + floor + 3 gaps = 84 + 36 + 144 + 24 = 288.
		assert.deepEqual(fitGraphChrome({ ...BASE, available: 288 }), { compact: true, visible: 1 });
		assert.deepEqual(fitGraphChrome({ ...BASE, available: 287 }), { compact: true, visible: 0 });
	});

	it("with nothing left to hide, everything is in the menu", () => {
		assert.deepEqual(fitGraphChrome({ ...BASE, available: 131 }), { compact: true, visible: 0 });
		assert.deepEqual(fitGraphChrome({ ...BASE, available: 0 }), { compact: true, visible: 0 });
	});

	it("an empty graph has no search: no floor and one gap fewer", () => {
		const empty = { fullWidths: [92, 150], iconWidth: 42, fixedWidths: [], gap: 8, searchFloor: null };
		// 92 + 150 + 1 gap = 250.
		assert.deepEqual(fitGraphChrome({ ...empty, available: 250 }), { compact: false, visible: 2 });
		assert.deepEqual(fitGraphChrome({ ...empty, available: 249 }), { compact: true, visible: 2 });
		// 2 icons + 1 gap = 92; 1 icon + ⋯ = 92 too; ⋯ alone = 42.
		assert.deepEqual(fitGraphChrome({ ...empty, available: 91 }), { compact: true, visible: 0 });
	});

	it("the floor is 9rem", () => {
		assert.equal(GRAPH_CHROME_SEARCH_FLOOR_REM, 9);
	});
});

/** The floating rows reserve the home header's left cluster and, beside a
 *  side panel, drop the native-window-button gutter (home.tsx). */
describe("home top band reservations", () => {
	const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
	const graph = readFileSync(new URL("../components/graph-view.tsx", import.meta.url), "utf8");
	const minimal = readFileSync(new URL("../components/minimal-home.tsx", import.meta.url), "utf8");
	const home = readFileSync(new URL("../components/home.tsx", import.meta.url), "utf8");

	it("the Electron cap subtracts the left cluster and the right gutter", () => {
		assert.match(css, /\.lh-electron \.lh-wco-floating \{\s*right: calc\(0\.5rem \+ var\(--lh-wco-right, 0px\)\);\s*max-width: max\(0px, calc\(100% - 0\.5rem - var\(--lh-home-left-chrome, 5rem\) - var\(--lh-wco-right, 0px\)\)\);\s*\}/);
	});

	it("both floating rows carry the same cap in the browser, and the ruler spans exactly that room", () => {
		const cap = "max-w-[calc(100%_-_0.5rem_-_var(--lh-home-left-chrome,5rem))]";
		assert.ok(graph.includes(`lh-no-drag lh-wco-floating absolute right-2 top-2 z-10 flex ${cap}`));
		assert.ok(minimal.includes(`lh-no-drag lh-wco-floating absolute right-2 top-2 z-10 flex ${cap}`));
		assert.ok(!graph.includes("max-w-[calc(100%-5.5rem)]") && !minimal.includes("max-w-[calc(100%-5.5rem)]"));
		assert.match(graph, /style=\{\{ left: "var\(--lh-home-left-chrome, 5rem\)" \}\}\s+className="lh-wco-floating pointer-events-none invisible absolute right-2 top-2 h-0"/);
		// Held to the cap, so the search really shrinks whatever the
		// Chromium's flex intrinsic sizing; an overflow goes left, never over
		// a side panel.
		assert.ok(graph.includes('className="relative z-20 flex min-w-0 max-w-full items-start justify-end gap-2"'));
	});

	it("home publishes the left cluster's end and zeroes the gutter while a side panel is open", () => {
		assert.match(home, /column\.style\.setProperty\("--lh-home-left-chrome"/);
		assert.match(home, /const sidePanelOpen = sheetOpen \|\| globalGlossaryOpen;/);
		assert.match(home, /style=\{sidePanelOpen \? \(\{ "--lh-wco-right": "0px" \} as CSSProperties\) : undefined\}/);
		assert.match(home, /<header ref=\{headerRef\}/);
	});
});

/** The node detail card renders its name and statement like other tool
 *  content, so math no longer shows as raw dollars. NodeCardText is the
 *  seam: the card itself only mounts from GraphView's click state. */
describe("node detail card text", () => {
	const render = (name: string, statement: string) => renderToStaticMarkup(createElement(NodeCardText, { name, statement }));
	const formulas = (html: string) => html.split('class="katex"').length - 1;

	it("renders math in the name and in the statement", () => {
		const html = render(String.raw`Euler's formula $e^{ix}$`, String.raw`For real $x$, $e^{ix}=\cos x+i\sin x$.`);
		assert.equal(formulas(html), 3);
		assert.ok(!html.includes("$"), "no raw dollar delimiters remain");
		assert.ok(html.includes("For real"), "the surrounding prose survives");
	});

	it("renders a display block in the statement as display math", () => {
		const html = render("Gaussian integral", "Over the real line:\n\n$$\n" + String.raw`\int_{-\infty}^{\infty}e^{-x^2}\,dx=\sqrt{\pi}` + "\n$$");
		assert.equal(formulas(html), 1);
		assert.ok(html.includes("katex-display"));
	});

	it("leaves plain text as plain text", () => {
		const statement = "The maximum ratio of broad money a bank can create from each unit of base money.";
		const html = render("Money multiplier", statement);
		assert.equal(formulas(html), 0);
		assert.ok(html.includes("Money multiplier") && html.includes(statement));
	});

	it("uses the shared Markdown and image-safety policy without changing the source fields", () => {
		const source = {
			name: "**Meaning** $x$",
			statement: "A [reference](https://example.invalid/) and `literal` code.\n\n| Value | Meaning |\n| --- | --- |\n| $x$ | Variable |\n\n![untrusted](https://example.invalid/image.png)",
		};
		const before = structuredClone(source);
		const html = render(source.name, source.statement);
		const { document } = parseHTML(html);
		assert.equal(document.querySelector("strong")?.textContent, "Meaning");
		assert.equal(document.querySelector('[data-streamdown="inline-code"]')?.textContent, "literal");
		assert.ok(document.querySelector("table"), "ordinary Markdown tables use the shared renderer");
		assert.equal(document.querySelector("img"), null, "node content cannot load a remote image");
		assert.ok(html.includes("[Image blocked: untrusted]"));
		assert.deepEqual(source, before);
	});

	it("lets inline code inherit each card line's size and colour without changing its monospace surface", () => {
		const { document } = parseHTML(render("Name `x`", "Statement `x`"));
		const lines = [...document.querySelectorAll(".lh-prose")];
		assert.equal(lines.length, 2);
		for (const line of lines) {
			assert.ok(line.classList.contains("[&_[data-streamdown=inline-code]]:[font-size:inherit]"));
			assert.ok(line.classList.contains("[&_[data-streamdown=inline-code]]:[color:inherit]"));
			const code = line.querySelector('[data-streamdown="inline-code"]')!;
			for (const token of ["font-mono", "px-1.5", "py-0.5"]) assert.ok(code.classList.contains(token));
		}
	});

	it("reads in the reading font at the card's own sizes, its statement a proposition prose", () => {
		const html = render("Name", "Statement $10^{a+p}$");
		assert.ok(!html.includes("[--font-prose:var(--font-ui)]"), "neither line switches to the UI font");
		const [name, statement] = [...parseHTML(`<html><body>${html}</body></html>`).document.querySelectorAll(".lh-prose")];
		for (const token of ["font-semibold", "[--lh-prose-size:var(--text-lg)]", "[--lh-prose-leading:1.35]"]) {
			assert.ok(name!.classList.contains(token), `the name has ${token}`);
		}
		for (const token of ["lh-proposition-prose", "text-foreground/80", "[--lh-prose-size:var(--text-base)]", "[--lh-prose-leading:1.6]"]) {
			assert.ok(statement!.classList.contains(token), `the statement has ${token}`);
		}
		assert.ok(statement!.querySelector(".katex"), "the statement's formula renders through KaTeX");
	});

	it("is a wider card marked for the no-wrap math rules", () => {
		// The card mounts only on a canvas click, so its markup is pinned at
		// the source (globals.css scopes the rules to [data-graph-node-card]).
		const source = readFileSync(new URL("../components/graph-view.tsx", import.meta.url), "utf8");
		assert.match(source, /data-graph-node-card=""\s+className="lh-no-drag absolute z-10 w-96 max-w-\[calc\(100%-1rem\)\]/);
	});
});

describe("node detail card placement", () => {
	it("remeasures late content and container changes, then disconnects on cleanup", () => {
		const previous = globalThis.ResizeObserver;
		const observed: Element[] = [];
		let notify: () => void = () => { throw new Error("observer not created"); };
		let disconnected = false;
		globalThis.ResizeObserver = class {
			constructor(callback: () => void) { notify = callback; }
			observe(element: Element) { observed.push(element); }
			disconnect() { disconnected = true; }
		} as unknown as typeof ResizeObserver;
		try {
			const card = { offsetWidth: 320, offsetHeight: 164, style: { left: "", top: "", visibility: "hidden" } };
			const container = { clientWidth: 600, clientHeight: 560 };
			const cleanup = observeNodeCardPosition(card as HTMLDivElement, container as HTMLDivElement, { x: 300, y: 500 });
			assert.deepEqual(observed, [card, container]);
			assert.deepEqual(card.style, { left: "140px", top: "324px", visibility: "visible" });
			// A diagram/plugin can finish after the initial layout effect. Keep
			// the same 12px node gap instead of leaving its bottom off-screen.
			card.offsetHeight = 308;
			notify();
			assert.equal(card.style.top, "180px");
			assert.equal(Number.parseInt(card.style.top) + card.offsetHeight, 488);
			container.clientWidth = 360;
			notify();
			assert.equal(card.style.left, "32px", "container resize retains the existing horizontal clamp");
			container.clientHeight = 900;
			notify();
			assert.equal(card.style.top, "512px", "a taller container has room below the node again");
			cleanup();
			assert.equal(disconnected, true, "selection changes/unmount release both observations");
		} finally {
			if (previous === undefined) Reflect.deleteProperty(globalThis, "ResizeObserver");
			else globalThis.ResizeObserver = previous;
		}
	});

	it("retains initial below-node placement and edge clamps without an observer", () => {
		const previous = globalThis.ResizeObserver;
		Reflect.deleteProperty(globalThis, "ResizeObserver");
		try {
			const card = { offsetWidth: 320, offsetHeight: 100, style: { left: "", top: "", visibility: "hidden" } };
			const container = { clientWidth: 600, clientHeight: 560 };
			const cleanup = observeNodeCardPosition(card as HTMLDivElement, container as HTMLDivElement, { x: 10, y: 30 });
			assert.deepEqual(card.style, { left: "8px", top: "42px", visibility: "visible" });
			cleanup();
			card.offsetHeight = 700;
			observeNodeCardPosition(card as HTMLDivElement, container as HTMLDivElement, { x: 590, y: 500 })();
			assert.equal(card.style.left, "272px");
			assert.equal(card.style.top, "8px", "oversized content keeps the existing top-margin clamp");
		} finally {
			if (previous === undefined) Reflect.deleteProperty(globalThis, "ResizeObserver");
			else globalThis.ResizeObserver = previous;
		}
	});
});
