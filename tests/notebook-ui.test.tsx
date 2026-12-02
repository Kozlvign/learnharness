// Fork: notebook (docs/notebook.md). Static render pins for the dock button
// beside Dictate, the drawer's views, pages, peek strip and send target.
import React, { act, useState } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderWithInteractionLayers as render } from "./interaction-layer-render.tsx";
import { DEFAULT_NOTEBOOK_PREFS, emptyDockSelection, emptyNotebookDocument, toggleOption, type DockSelection, type NotebookDocument, type NotebookPrefs } from "../src/core/index.ts";
import { StatsBar } from "../components/stats-bar.tsx";
import { NotebookButton } from "../components/notebook/notebook-button.tsx";
import { NotebookDrawer, notebookOptionsLayout, notebookPeekLine, type NotebookPeek, type NotebookPeekOption, type NotebookSendTarget } from "../components/notebook/notebook-drawer.tsx";
import { NotebookStore } from "../components/notebook/notebook-store.ts";
import { notebookPaperStyle } from "../components/notebook/notebook-sketch.tsx";
import { notebookWordCount } from "../components/notebook/notebook-notes.tsx";
import type { NotebookTransport } from "../components/notebook/api.ts";

async function loadedStore(prefs: Partial<NotebookPrefs> = {}, doc: NotebookDocument = emptyNotebookDocument()) {
	const transport: NotebookTransport = {
		fetchNotebook: async () => doc,
		fetchNotebookSummary: async () => false,
		putNotebook: async () => {},
		fetchNotebookPrefs: async () => ({ ...DEFAULT_NOTEBOOK_PREFS, ...prefs }),
		putNotebookPrefs: async () => {},
	};
	const store = new NotebookStore("chat_ui", transport);
	await store.ensureLoaded();
	return store;
}

function drawer(store: NotebookStore, peek: NotebookPeek | null = null, sendTarget: NotebookSendTarget | null = { label: "Send to message", images: true }) {
	return render(<NotebookDrawer store={store} columnRef={{ current: null }} onClose={() => {}} peek={peek} sendTarget={sendTarget} />);
}

describe("notebook dock button", () => {
	it("sits beside Dictate in the stats row's middle", () => {
		const html = render(
			<StatsBar
				turns={[]}
				dictationSlot={<button data-testid="dictation-toggle">Dictate</button>}
				notebookSlot={<NotebookButton open={false} hasContent={false} onToggle={() => {}} />}
			/>,
		);
		const dictate = html.indexOf('data-testid="dictation-toggle"');
		const notebook = html.indexOf('data-testid="notebook-toggle"');
		assert.ok(dictate > 0 && notebook > dictate, "the notebook button follows Dictate");
	});

	it("keeps the stats row as before without a notebook", () => {
		const html = render(<StatsBar turns={[]} dictationSlot={<span data-testid="dictation-toggle" />} />);
		assert.ok(!html.includes("notebook-toggle"));
		assert.match(html, /class="flex min-w-0 flex-1 items-center justify-center"><span data-testid="dictation-toggle"/);
	});

	it("shows the saved-notes dot, the pressed state and the compact form", () => {
		const closed = render(<NotebookButton open={false} hasContent onToggle={() => {}} />);
		assert.match(closed, /data-testid="notebook-dot"/);
		assert.match(closed, /aria-pressed="false"/);
		assert.match(closed, />Notebook</);
		const open = render(<NotebookButton open hasContent onToggle={() => {}} />);
		assert.ok(!open.includes("notebook-dot"), "no dot while the notebook is open");
		assert.match(open, /aria-pressed="true"/);
		const compact = render(<NotebookButton open={false} hasContent={false} compact onToggle={() => {}} />);
		assert.ok(!compact.includes(">Notebook<"), "icon only while dictation records");
		assert.match(compact, /aria-label="Open the notebook"/);
	});
});

describe("notebook drawer", () => {
	it("opens on notes with pages and the send target", async () => {
		const html = drawer(await loadedStore());
		assert.match(html, /data-testid="notebook-drawer"/);
		assert.match(html, /data-notebook-mode="notes"/);
		assert.match(html, /data-testid="notebook-textarea"/);
		assert.match(html, /<span>0 words<\/span>.*<span>0 characters<\/span>/);
		assert.match(html, /data-testid="notebook-page-0"[^>]*>Page 1</);
		assert.match(html, /data-testid="notebook-add-page"/);
		assert.ok(!html.includes("notebook-delete-page"), "the only page cannot be deleted");
		assert.match(html, /data-testid="notebook-send"[^>]*>.*Send to message/);
		assert.match(html, /data-testid="notebook-handle"/);
		assert.match(html, /style="height:340px"/);
	});

	it("shows the sketch tools and both panes in split", async () => {
		const sketch = drawer(await loadedStore({ mode: "sketch", paper: "dotted" }));
		assert.match(sketch, /data-testid="notebook-sketch"/);
		assert.match(sketch, /data-testid="notebook-tool-highlighter"/);
		assert.match(sketch, /data-testid="notebook-ink-blue"/);
		assert.match(sketch, /data-testid="notebook-size-bold"/);
		assert.match(sketch, /<option value="dotted" selected="">Dotted<\/option>/);
		assert.ok(!sketch.includes("notebook-textarea"));
		const split = drawer(await loadedStore({ mode: "split" }));
		assert.match(split, /data-testid="notebook-split"/);
		assert.match(split, /data-testid="notebook-textarea"/);
		assert.match(split, /data-testid="notebook-canvas"/);
	});

	it("opens the sketch where the page was left", async () => {
		const moved = emptyNotebookDocument();
		moved.pages[0]!.pan = { x: -880, y: 40 };
		const html = drawer(await loadedStore({ mode: "sketch", paper: "grid" }, moved));
		assert.match(html, /data-testid="notebook-canvas"[^>]*style="[^"]*background-position:-880px 40px/);
		assert.match(html, /data-testid="notebook-recenter"/);
		const origin = drawer(await loadedStore({ mode: "sketch", paper: "grid" }));
		assert.match(origin, /background-position:0px 0px/);
		assert.ok(!origin.includes("notebook-recenter"));
	});

	it("names pages and never translates a learner's page name", async () => {
		const doc = emptyNotebookDocument();
		doc.pages[0]!.title = "Limits";
		doc.pages.push({ ...emptyNotebookDocument().pages[0]!, id: "page_two" });
		const html = drawer(await loadedStore({}, doc));
		assert.match(html, /<span data-lh-i18n="off">Limits<\/span>/);
		assert.match(html, /data-testid="notebook-page-1"[^>]*>Page 2</);
		assert.match(html, /data-testid="notebook-delete-page"/);
	});

	it("never reveals a check still waiting behind its invitation, and opens revealed questions expanded with options folded", async () => {
		const store = await loadedStore();
		const waiting = drawer(store, { kind: "waiting" });
		assert.match(waiting, /data-testid="notebook-peek-waiting"/);
		assert.match(waiting, /A check is waiting below\./);
		const question = drawer(store, {
			kind: "question",
			id: "q-1",
			label: "Prediction",
			text: "What is **the limit** of $1/x$?",
			details: "Note which step you did first.",
			options: {
				items: [
					{ id: "0", letter: "A", label: "$-34$", selected: true },
					{ id: "1", letter: "B", label: "$-10$", selected: false },
				],
				onToggle: () => {},
			},
		});
		assert.match(question, /data-testid="notebook-peek"/);
		assert.match(question, />Prediction</);
		assert.match(question, /data-testid="notebook-peek-body"/);
		assert.match(question, /the limit/);
		assert.match(question, /Note which step you did first\./);
		assert.match(question, /data-testid="notebook-peek-toggle"[^>]*aria-expanded="true"|aria-expanded="true"[^>]*data-testid="notebook-peek-toggle"/);
		assert.match(question, /data-testid="notebook-options-toggle"/);
		assert.match(question, /Options \(2\)/);
		assert.match(question, /data-testid="notebook-options-selected"[^>]*><span[^>]*>A<\/span>/);
		assert.ok(!question.includes('data-testid="notebook-options"'), "options start collapsed by default");
		const practice = drawer(store, { kind: "practice", text: "Prove it." });
		assert.match(practice, />Problem</);
		assert.ok(!practice.includes("notebook-options-toggle"));
	});

	it("hides the send button where no field takes the notes", async () => {
		const html = drawer(await loadedStore(), null, null);
		assert.ok(!html.includes("notebook-send"));
	});

	it("waits while the notebook loads", () => {
		const store = new NotebookStore("chat_ui", {
			fetchNotebook: () => new Promise(() => {}),
			fetchNotebookSummary: async () => false,
			putNotebook: async () => {},
			fetchNotebookPrefs: async () => ({ ...DEFAULT_NOTEBOOK_PREFS }),
			putNotebookPrefs: async () => {},
		});
		const html = drawer(store);
		assert.match(html, /Opening the notebook…/);
	});
});

describe("notebook helpers", () => {
	it("folds a question to one plain line", () => {
		assert.equal(notebookPeekLine("## Why\n\n**Because** `x`"), "Why Because x");
	});

	it("counts words", () => {
		assert.equal(notebookWordCount("  "), 0);
		assert.equal(notebookWordCount("one two\nthree"), 3);
	});

	it("draws each paper as a background that follows the page", () => {
		assert.deepEqual(notebookPaperStyle("plain", { x: 0, y: 0 }), {});
		assert.match(String(notebookPaperStyle("grid", { x: 5, y: 7 }).backgroundPosition), /5px 7px/);
		assert.match(String(notebookPaperStyle("ruled", { x: 5, y: 7 }).backgroundPosition), /0 7px/);
	});

	it("picks an adaptive options layout based on option length and drawer width", () => {
		const short: NotebookPeekOption[] = [
			{ id: "0", letter: "A", label: "$-34$", selected: false },
			{ id: "1", letter: "B", label: "$-10$", selected: false },
			{ id: "2", letter: "C", label: "$8$", selected: false },
			{ id: "3", letter: "D", label: "$-16$", selected: false },
		];
		assert.equal(notebookOptionsLayout(short, true), "grid-4");
		assert.equal(notebookOptionsLayout(short, false), "grid-2");

		const medium: NotebookPeekOption[] = [
			{ id: "0", letter: "A", label: "Power before unary minus", selected: false },
			{ id: "1", letter: "B", label: "Unary minus before power", selected: false },
		];
		assert.equal(notebookOptionsLayout(medium, true), "grid-2");

		const longOpt: NotebookPeekOption[] = [
			{ id: "0", letter: "A", label: "This option explains a long multi-clause statement that needs full width.", selected: false },
			{ id: "1", letter: "B", label: "Short", selected: false },
		];
		assert.equal(notebookOptionsLayout(longOpt, true), "stack");

		const withDescription: NotebookPeekOption[] = [
			{ id: "0", letter: "A", label: "Short", description: "Extra context", selected: false },
			{ id: "1", letter: "B", label: "Short 2", selected: false },
		];
		assert.equal(notebookOptionsLayout(withDescription, true), "stack");
	});
});

describe("notebook interactive question & options", async () => {
	const { parseHTML } = await import("linkedom");
	const { createRoot } = await import("react-dom/client");
	const { QuestionDock } = await import("../components/question-dock.tsx");

	async function withDom<T>(run: (host: HTMLElement, root: import("react-dom/client").Root) => Promise<T>): Promise<T> {
		const dom = parseHTML("<html><body></body></html>");
		const previous = new Map<string, PropertyDescriptor | undefined>();
		for (const [key, value] of Object.entries({
			window: dom.window,
			document: dom.document,
			HTMLElement: dom.window.HTMLElement,
			Node: dom.window.Node,
			IS_REACT_ACT_ENVIRONMENT: true,
			ResizeObserver: class { observe() {} disconnect() {} },
		})) {
			previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
			Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
		}
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);
		try {
			return await run(host, root);
		} finally {
			await act(async () => root.unmount());
			for (const [key, descriptor] of previous) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else delete (globalThis as Record<string, unknown>)[key];
			}
		}
	}

	it("syncs selection with QuestionDock, supports strikeout and don't know, and re-folds options on a new question", async () => {
		const store = await loadedStore();
		await withDom(async (host, root) => {
			let setQuestionId!: (id: string) => void;
			function Harness() {
				const [qid, setQid] = useState("q-a");
				setQuestionId = setQid;
				const [sel, setSel] = useState<DockSelection>(() => emptyDockSelection());
				const [eliminated, setEliminated] = useState<string[]>([]);
				const options = [
					{ label: "-34", value: "-34" },
					{ label: "-10", value: "-10" },
				];
				const onEliminate = (id: string) => {
					const striking = !eliminated.includes(id);
					setEliminated((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
					if (striking) {
						const idx = Number(id);
						setSel((prev) => {
							if (!prev.selected.has(idx)) return prev;
							const next = new Set(prev.selected);
							next.delete(idx);
							return { ...prev, selected: next };
						});
					}
				};
				return (
					<>
						<QuestionDock
							toolName="quiz"
							toolCallId={qid}
							input={{ type: "predict", question: "Value?", options, correctAnswer: "-34", explanation: "Because." } as never}
							expanded
							onExpand={() => {}}
							onSubmit={() => {}}
							dictationClaim={false}
							selection={sel}
							onSelectionChange={setSel}
						/>
						<NotebookDrawer
							store={store}
							columnRef={{ current: null }}
							onClose={() => {}}
							sendTarget={null}
							peek={{
								kind: "question",
								id: qid,
								label: "Prediction",
								text: qid === "q-a" ? "First stem" : "Second stem",
								options: {
									items: options.map((opt, idx) => ({
										id: String(idx),
										letter: idx === 0 ? "A" : "B",
										label: opt.label,
										selected: sel.selected.has(idx),
										eliminated: eliminated.includes(String(idx)),
									})),
									onToggle: (id) => setSel((prev) => toggleOption("single-select", prev, Number(id))),
									onEliminate,
									dontKnow: {
										selected: sel.dontKnow,
										onToggle: () => setSel((prev) => ({ ...prev, selected: new Set(), otherSelected: false, dontKnow: !prev.dontKnow })),
									},
								},
							}}
						/>
					</>
				);
			}
			await act(async () => root.render(<Harness />));

			// Question is expanded by default; options are collapsed by default.
			assert.ok(host.querySelector('[data-testid="notebook-peek-body"]'));
			assert.equal(host.querySelector('[data-testid="notebook-options"]'), null);

			// Expanding options shows them.
			await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="notebook-options-toggle"]')!.click(); });
			const optButtons = () => [...host.querySelectorAll<HTMLButtonElement>('[data-testid="notebook-option"]')];
			assert.equal(optButtons().length, 2);

			// Clicking option A selects it in both notebook and underlying QuestionDock (without submitting).
			await act(async () => { optButtons()[0]!.click(); });
			assert.equal(optButtons()[0]!.getAttribute("aria-checked"), "true");
			assert.equal(host.querySelector('[data-testid="notebook-options-selected"]')?.textContent, "A");
			const dockRadios = host.querySelectorAll('[data-testid="question-dock"] [role="radio"]');
			assert.equal(dockRadios[0]!.getAttribute("aria-checked"), "true");

			// Right-clicking option A strikes it out and clears its selection.
			await act(async () => {
				optButtons()[0]!.dispatchEvent(new window.Event("contextmenu", { bubbles: true, cancelable: true }));
			});
			assert.equal(optButtons()[0]!.getAttribute("data-eliminated"), "true");
			assert.equal(optButtons()[0]!.getAttribute("aria-checked"), "false");
			// Clicking a struck-out option does not select it.
			await act(async () => { optButtons()[0]!.click(); });
			assert.equal(optButtons()[0]!.getAttribute("aria-checked"), "false");

			// Toggling "I don't know" selects it without submitting.
			await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="notebook-option-dont-know"]')!.click(); });
			assert.equal(host.querySelector('[data-testid="notebook-options-selected"]')?.textContent, "I don't know");

			// Manually collapsing the question folds its body.
			await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="notebook-peek-toggle"]')!.click(); });
			assert.equal(host.querySelector('[data-testid="notebook-peek-body"]'), null);

			// Switching to a new question resets options to collapsed and question to expanded.
			await act(async () => { setQuestionId("q-b"); });
			assert.ok(host.querySelector('[data-testid="notebook-peek-body"]'));
			assert.equal(host.querySelector('[data-testid="notebook-options"]'), null);
		});
	});
});
