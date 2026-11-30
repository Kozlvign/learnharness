/**
 * Study sheets (fork feature, docs/study-sheets.md): the panel and the
 * sheet as the learner sees them — rendered statically for each state, and
 * mounted for the worked example's step reveal, the notes' autosave, the
 * open-time generation of a missing sheet and a server announcement.
 */
import React, { act } from "react";
import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import type { GraphNode, StudySheetView } from "../src/core/index.ts";
import { STUDY_SHEET_HEADER } from "../src/core/index.ts";
import { StudySheetBody } from "../components/study-sheets/study-sheet-body.tsx";
import { StudySheetPanel } from "../components/study-sheets/study-sheet-panel.tsx";
import { CLOSED_STUDY_SHEET_PANEL, type SheetChainView } from "../components/study-sheets/study-sheet-state.ts";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { KEYBOARD_ACTIONS } from "../src/core/keyboard.ts";

const NODE: GraphNode = {
	id: "n_form",
	name: "Forma ponto-inclinação",
	statement: "A reta de inclinação $m$ por $(x_1, y_1)$ é $y - y_1 = m(x - x_1)$.",
	aliases: [],
	createdAt: "2026-11-29T10:00:00.000Z",
	provenance: [{ chatId: "c1", messageId: "t2" }],
};
const CHAINS: SheetChainView = {
	derivedFrom: [[{ id: "n_var", name: "Variação" }, { id: "n_inc", name: "Inclinação" }]],
	leadsTo: [{ id: "n_eq", name: "Equação reduzida", together: [] }],
};
const SOURCES = [{ id: "c1", label: "Retas", href: "/chat/c1#message-t2" }, { id: "src_1", label: "notas/retas.md" }];

function view(over: Partial<StudySheetView> = {}, content: Record<string, unknown> = {}): StudySheetView {
	return {
		nodeId: NODE.id,
		status: "ready",
		sheet: {
			version: 1,
			nodeId: NODE.id,
			status: "ready",
			generatedAt: "2026-11-29T10:00:00.000Z",
			model: "faux:m",
			content: {
				explanation: "A forma ponto-inclinação escreve a reta a partir de **um ponto** e da inclinação.",
				workedExample: {
					title: "A reta por (2, 3)",
					problem: "Ache a reta por $(2, 3)$ com $m = -\\tfrac12$.",
					steps: [
						{ label: "Substitua o ponto", detail: "$y - 3 = m(x - 2)$, porque o ponto é $(x_1, y_1)$." },
						{ label: "Substitua a inclinação", detail: "$y - 3 = -\\tfrac12(x - 2)$." },
					],
					takeaway: "O ponto entra com sinal trocado.",
				},
				pitfalls: ["Somar $x_1$ em vez de subtrair."],
				...content,
			} as never,
		},
		note: null,
		materials: [],
		...over,
	};
}

const render = (element: React.ReactElement) => parseHTML(`<html><body>${renderToStaticMarkup(element)}</body></html>`).document;
const q = (doc: { querySelector(s: string): Element | null }, id: string) => doc.querySelector(`[data-testid="${id}"]`);

function body(v: StudySheetView | null, over: Partial<React.ComponentProps<typeof StudySheetBody>> = {}) {
	return render(<StudySheetBody node={NODE} sources={SOURCES} chains={CHAINS} view={v} loadError={null} busy={false}
		onGenerate={() => {}} onOpenNode={() => {}} onPractice={() => {}} {...over} />);
}

describe("the study sheet, rendered", () => {
	it("shows the generated sections, the live connections, practice and notes", () => {
		const doc = body(view());
		assert.match(q(doc, "study-sheet")!.textContent!, /Forma ponto-inclinação/);
		assert.ok(doc.querySelector('[data-testid="study-sheet"] header [data-lh-i18n="off"]'), "the node's own text is never translated");
		assert.match(q(doc, "study-sheet-explanation")!.textContent!, /um ponto/);
		assert.equal(doc.querySelectorAll('[data-testid="study-sheet-example"] [data-testid="worked-example-step"]').length, 2, "every step shows by default");
		assert.ok(q(doc, "worked-example-hide-steps"));
		assert.equal(q(doc, "worked-example-progress")!.textContent, "2 / 2 steps");
		assert.match(q(doc, "worked-example-takeaway")!.textContent!, /sinal trocado/);
		assert.match(q(doc, "study-sheet-pitfalls")!.textContent!, /Somar/);
		assert.equal(q(doc, "study-sheet-variation"), null, "a section the writer left out is not shown");
		assert.deepEqual([...doc.querySelectorAll('[data-testid="study-sheet-link"]')].map((a) => a.getAttribute("data-node-id")), ["n_var", "n_inc", "n_eq"]);
		assert.ok(q(doc, "study-sheet-practice-button"));
		assert.ok(q(doc, "study-sheet-notes-input"));
		assert.equal(q(doc, "study-sheet-outside-note"), null);
		const sources = q(doc, "study-sheet-sources")!;
		assert.equal(sources.querySelector("a")!.getAttribute("href"), "/chat/c1#message-t2", "a session is a link to its passage");
		assert.match(sources.textContent!, /notas\/retas\.md/);
	});

	it("reads at the app's reading size, with the header a step above it", () => {
		const doc = body(view());
		const sheet = q(doc, "study-sheet")!;
		assert.ok(sheet.hasAttribute("data-study-sheet-surface"), "the sheet takes the no-wrap math rules");
		const prose = [...sheet.querySelectorAll(".lh-prose")];
		assert.ok(prose.length > 5);
		for (const node of prose) {
			assert.ok(![...node.classList].some((c) => c.startsWith("[--lh-prose-size:")), `no prose overrides the reading size: ${node.className}`);
		}
		assert.ok(sheet.querySelector("header .lh-sheet-title.font-semibold"), "the name is the sheet's title");
		const statement = sheet.querySelector("header .lh-sheet-statement")!;
		assert.ok(statement.classList.contains("text-foreground/80"));
		assert.ok(statement.querySelector(".katex"), "the statement's formulas render through KaTeX");
	});

	it("keeps each step's label and detail in their own column, never stretched over the next step", () => {
		const doc = body(view());
		const steps = [...doc.querySelectorAll('[data-testid="study-sheet-example"] [data-testid="worked-example-step"]')];
		assert.equal(steps.length, 2);
		for (const step of steps) {
			const column = step.children[1]!;
			for (const token of ["flex", "flex-col", "min-w-0", "flex-1"]) assert.ok(column.classList.contains(token), `the step's text column has ${token}`);
			const [label, detail] = [...column.children];
			assert.ok(label!.classList.contains("lh-prose") && detail!.classList.contains("lh-prose"));
			for (const block of [label!, detail!]) {
				assert.ok(!block.classList.contains("size-full") && !block.classList.contains("h-full"), "a step's prose never takes its step's whole height");
				assert.ok(block.classList.contains("w-full"));
			}
		}
		assert.ok(doc.querySelector('[data-testid="study-sheet-example"] ol')!.classList.contains("[--lh-prose-leading:1.65]"), "the step numbers centre on the sheet's line");
	});

	it("says when part of the sheet goes beyond the session", () => {
		assert.ok(q(body(view({}, { outsideSessionNote: true })), "study-sheet-outside-note"));
	});

	it("keeps the previous sheet visible, dimmed, while a new one is written", () => {
		const doc = body(view({ status: "generating" }));
		assert.match(q(doc, "study-sheet-pending")!.textContent!, /Generating study sheet…/);
		assert.match(q(doc, "study-sheet-explanation")!.parentElement!.getAttribute("class")!, /opacity-60/);
		assert.match(q(body(view({ status: "queued" })), "study-sheet-pending")!.textContent!, /Queued…/);
	});

	it("offers a retry when the sheet could not be written, and keeps an older sheet", () => {
		const failed = body(view({ status: "error", sheet: { version: 1, nodeId: NODE.id, status: "error", generatedAt: "", model: "", error: "No model is set up for study sheets." } }));
		assert.match(q(failed, "study-sheet-error")!.textContent!, /could not be written[\s\S]*No model is set up/);
		assert.ok(q(failed, "study-sheet-retry"));
		assert.equal(q(failed, "study-sheet-explanation"), null);
		const kept = view();
		kept.sheet!.error = "The study sheet could not be written: timeout";
		const doc = body(kept);
		assert.match(q(doc, "study-sheet-error")!.textContent!, /previous sheet/);
		assert.ok(q(doc, "study-sheet-explanation"));
	});

	it("explains a node without a sheet, and loading", () => {
		const missing = body(view({ status: "missing", sheet: null }));
		assert.match(q(missing, "study-sheet-missing")!.textContent!, /No study sheet yet/);
		assert.ok(q(missing, "study-sheet-generate"));
		assert.match(body(null).body.textContent!, /Loading…/);
		assert.equal(q(body(null), "study-sheet-notes"), null, "notes wait for the saved text");
	});

	it("hides the practice button when the home cannot start practice", () => {
		assert.equal(q(body(view(), { onPractice: undefined }), "study-sheet-practice-button"), null);
	});
});

describe("Ctrl+E", () => {
	it("is listed with the global shortcuts: the graph's study sheet answers it too", () => {
		assert.equal(KEYBOARD_ACTIONS.find((a) => a.id === "toggle-side-panel")!.scope, "global");
	});
});

// ─── mounted ────────────────────────────────────────────────────────────────

describe("the study sheet, mounted", () => {
	const original = { fetch: globalThis.fetch };
	const saved = new Map<string, unknown>();
	const GLOBALS = ["window", "document", "Element", "HTMLElement", "Node", "CustomEvent", "IS_REACT_ACT_ENVIRONMENT"] as const;
	let root: Root | undefined;
	let host: HTMLElement | undefined;
	let page: Document;
	let requests: Array<{ method: string; url: string; body: unknown; header: string | null }> = [];

	before(() => {
		const { window, document } = parseHTML("<!doctype html><html><body></body></html>");
		page = document as unknown as Document;
		const next: Record<string, unknown> = {
			window, document, Element: window.Element, HTMLElement: window.HTMLElement, Node: window.Node, CustomEvent: window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
		};
		for (const name of GLOBALS) {
			saved.set(name, (globalThis as Record<string, unknown>)[name]);
			(globalThis as Record<string, unknown>)[name] = next[name];
		}
	});
	after(() => {
		for (const name of GLOBALS) (globalThis as Record<string, unknown>)[name] = saved.get(name);
	});
	afterEach(async () => {
		await act(async () => root?.unmount());
		host?.remove();
		root = undefined;
		host = undefined;
		requests = [];
		globalThis.fetch = original.fetch;
	});

	const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
	const click = async (element: Element | null) => {
		assert.ok(element);
		await act(async () => (element as HTMLElement).click());
		await settle();
	};
	/** Types into a controlled field: React DOM loaded before this DOM, so it
	 *  never hears an input event; the field's own onChange is called. */
	const type = async (element: Element | null, value: string) => {
		assert.ok(element);
		const key = Object.keys(element).find((name) => name.startsWith("__reactProps$"));
		assert.ok(key, "a React-rendered field");
		const props = (element as unknown as Record<string, { onChange?: (event: unknown) => void }>)[key]!;
		await act(async () => props.onChange?.({ target: { value }, currentTarget: { value } }));
	};

	/** Answers the sheet API; `sheet` is what GET /api/study-sheets/<id> serves. */
	function stubFetch(sheet: () => StudySheetView) {
		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const method = init?.method ?? "GET";
			const headers = new Headers(init?.headers);
			requests.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined, header: headers.get(STUDY_SHEET_HEADER) });
			if (url.startsWith("/api/study-sheets/") && url.endsWith("/note")) return Response.json({ note: { text: "x", updatedAt: "" } });
			if (url.startsWith("/api/study-sheets/")) return Response.json(sheet());
			return Response.json({});
		}) as typeof fetch;
	}

	function fakeEvents() {
		const handlers = new Map<string, (raw: string) => void>();
		const source: NotifySource = { close() {}, onOpen() {}, onEvent: (name, cb) => { handlers.set(name, cb); } };
		return {
			connect: () => source,
			async fire(name: string, payload: unknown) {
				await act(async () => handlers.get(name)?.(JSON.stringify(payload)));
			},
		};
	}

	async function mount(element: React.ReactElement) {
		host = page.createElement("div") as unknown as HTMLElement;
		page.body.append(host);
		root = createRoot(host);
		await act(async () => root!.render(element));
		await settle();
	}

	it("hides the steps and reveals them one at a time, with a hint first when asked", async () => {
		stubFetch(() => view());
		await mount(<StudySheetBody node={NODE} sources={[]} chains={CHAINS} view={view()} loadError={null} busy={false} onGenerate={() => {}} onOpenNode={() => {}} />);
		const steps = () => page.querySelectorAll('[data-testid="worked-example-step"]').length;
		assert.equal(steps(), 2);
		await click(q(page, "worked-example-hide-steps"));
		assert.equal(steps(), 0);
		assert.equal(q(page, "worked-example-progress")!.textContent, "0 / 2 steps");
		assert.equal(q(page, "worked-example-takeaway"), null, "the takeaway waits for the last step");
		await click(q(page, "worked-example-hint"));
		assert.equal(steps(), 0, "a hint is not the step");
		assert.match(q(page, "worked-example-step-hint")!.textContent!, /Substitua o ponto/);
		assert.doesNotMatch(q(page, "worked-example-step-hint")!.textContent!, /porque/, "the hint shows the label alone");
		assert.equal(q(page, "worked-example-hint"), null, "the hint is open");
		await click(q(page, "worked-example-reveal-next"));
		assert.equal(steps(), 1);
		assert.equal(q(page, "worked-example-step-hint"), null);
		assert.ok(q(page, "worked-example-hint"), "the next step has its own hint");
		await click(q(page, "worked-example-reveal-next"));
		assert.equal(steps(), 2);
		assert.ok(q(page, "worked-example-takeaway"));
		assert.equal(q(page, "worked-example-reveal-row"), null);
		await click(q(page, "worked-example-hide-steps"));
		await click(q(page, "worked-example-show-all"));
		assert.equal(steps(), 2);
	});

	it("opens a linked node and starts practice", async () => {
		stubFetch(() => view());
		const opened: string[] = [];
		let practiced = 0;
		await mount(<StudySheetBody node={NODE} sources={[]} chains={CHAINS} view={view()} loadError={null} busy={false}
			onGenerate={() => {}} onOpenNode={(id) => opened.push(id)} onPractice={() => { practiced += 1; }} />);
		await click(page.querySelector('[data-node-id="n_inc"]'));
		await click(q(page, "study-sheet-practice-button"));
		assert.deepEqual(opened, ["n_inc"]);
		assert.equal(practiced, 1);
	});

	it("saves the notes a moment after typing stops", async () => {
		stubFetch(() => view());
		await mount(<StudySheetBody node={NODE} sources={[]} chains={CHAINS} view={view()} loadError={null} busy={false} onGenerate={() => {}} onOpenNode={() => {}} />);
		await type(q(page, "study-sheet-notes-input"), "Em minhas palavras");
		assert.equal(requests.filter((r) => r.method === "PUT").length, 0, "nothing is saved while typing");
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 700)); });
		await settle();
		const put = requests.find((r) => r.method === "PUT");
		assert.ok(put, "the notes were saved");
		assert.equal(put.url, "/api/study-sheets/n_form/note");
		assert.deepEqual(put.body, { text: "Em minhas palavras" });
		assert.equal(put.header, "1");
		assert.match(q(page, "study-sheet-notes")!.textContent!, /Saved/);
	});

	function panel(over: Partial<React.ComponentProps<typeof StudySheetPanel>> = {}) {
		return (
			<StudySheetPanel state={{ ...CLOSED_STUDY_SHEET_PANEL, open: true, nodeId: NODE.id }} width={480} node={NODE} sources={[]} chains={CHAINS}
				overview={{ statuses: {}, missingCount: 3, activeNodeId: null, queuedNodeIds: [] }}
				onResize={() => {}} onCommitWidth={() => {}} onBack={() => {}} onForward={() => {}} onClose={() => {}} onOpenNode={() => {}} onGenerateMissing={() => {}} {...over} />
		);
	}

	it("queues a node without a sheet as soon as it opens, once", async () => {
		let current = view({ status: "missing", sheet: null });
		stubFetch(() => current);
		const events = fakeEvents();
		await mount(<InteractionLayersProvider><ServerEventsProvider connect={events.connect}>{panel()}</ServerEventsProvider></InteractionLayersProvider>);
		const generates = () => requests.filter((r) => r.method === "POST" && r.url === "/api/study-sheets/n_form/generate");
		assert.equal(generates().length, 1);
		assert.deepEqual(generates()[0]!.body, {});
		// The server announces the sheet: the panel re-reads it.
		current = view();
		await events.fire("study-sheets-changed", { nodeId: "n_form" });
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 200)); });
		await settle();
		assert.ok(q(page, "study-sheet-explanation"));
		assert.equal(generates().length, 1, "a sheet is requested once per node");
	});

	it("regenerates with the learner's request", async () => {
		stubFetch(() => view());
		const events = fakeEvents();
		await mount(<InteractionLayersProvider><ServerEventsProvider connect={events.connect}>{panel()}</ServerEventsProvider></InteractionLayersProvider>);
		await click(q(page, "study-sheet-regenerate"));
		await type(q(page, "study-sheet-instruction"), "outro exemplo");
		await click(q(page, "study-sheet-regenerate-confirm"));
		const post = requests.find((r) => r.method === "POST");
		assert.ok(post);
		assert.deepEqual(post.body, { force: true, instruction: "outro exemplo" });
	});

	it("shows the empty state, the history buttons and Generate missing sheets", async () => {
		stubFetch(() => view());
		const events = fakeEvents();
		let missing = 0;
		await mount(<InteractionLayersProvider><ServerEventsProvider connect={events.connect}>{panel({ node: null, onGenerateMissing: () => { missing += 1; } })}</ServerEventsProvider></InteractionLayersProvider>);
		assert.match(q(page, "study-sheet-empty")!.textContent!, /Click a node/);
		assert.ok((q(page, "study-sheet-back") as HTMLButtonElement).hasAttribute("disabled"));
		await click(q(page, "study-sheet-generate-missing"));
		assert.equal(missing, 1);
	});
});
