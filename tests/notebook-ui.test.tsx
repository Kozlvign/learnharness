// Fork: notebook (docs/notebook.md). Static render pins for the dock button
// beside Dictate, the drawer's views, pages, peek strip and send target.
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderWithInteractionLayers as render } from "./interaction-layer-render.tsx";
import { DEFAULT_NOTEBOOK_PREFS, emptyNotebookDocument, type NotebookDocument, type NotebookPrefs } from "../src/core/index.ts";
import { StatsBar } from "../components/stats-bar.tsx";
import { NotebookButton } from "../components/notebook/notebook-button.tsx";
import { NotebookDrawer, notebookPeekLine, type NotebookPeek, type NotebookSendTarget } from "../components/notebook/notebook-drawer.tsx";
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

	it("never reveals a check still waiting behind its invitation", async () => {
		const store = await loadedStore();
		const waiting = drawer(store, { kind: "waiting" });
		assert.match(waiting, /data-testid="notebook-peek-waiting"/);
		assert.match(waiting, /A check is waiting below\./);
		const question = drawer(store, { kind: "question", text: "What is **the limit** of $1/x$?" });
		assert.match(question, /data-testid="notebook-peek"/);
		assert.match(question, />Question</);
		assert.match(question, /What is the limit of \$1\/x\$\?/);
		const practice = drawer(store, { kind: "practice", text: "Prove it." });
		assert.match(practice, />Problem</);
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
});
