// Fork: notebook (docs/notebook.md). The record sanitizer, the stroke
// geometry, the drawer's height rules, the client store and the shortcut.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	DEFAULT_NOTEBOOK_PREFS,
	NOTEBOOK_EXPORT_MAX_SIDE,
	NOTEBOOK_LIMITS,
	clampNotebookHeight,
	emptyNotebookDocument,
	isNotebookChatId,
	notebookExportGeometry,
	notebookHasContent,
	notebookHeightBounds,
	notebookInkBounds,
	notebookStrokesTouched,
	sanitizeNotebookDocument,
	sanitizeNotebookPrefs,
	shouldDismissNotebookDrag,
	toggledNotebookHeight,
	type NotebookDocument,
	type NotebookStroke,
} from "../src/core/notebook.ts";
import { KEYBOARD_ACTIONS, actionForBinding, eventBinding } from "../src/core/keyboard.ts";
import { NotebookStore, joinNotebookText } from "../components/notebook/notebook-store.ts";
import type { NotebookTransport } from "../components/notebook/api.ts";

const stroke = (id: string, points: [number, number, number][], over: Partial<NotebookStroke> = {}): NotebookStroke =>
	({ id, kind: "pen", color: "auto", size: "medium", points, ...over });

describe("notebook record sanitizer", () => {
	it("rejects non-objects and gives an empty notebook one page", () => {
		assert.equal(sanitizeNotebookDocument(null), null);
		assert.equal(sanitizeNotebookDocument([]), null);
		const doc = sanitizeNotebookDocument({})!;
		assert.equal(doc.pages.length, 1);
		assert.equal(doc.activePageId, doc.pages[0]!.id);
		assert.equal(doc.version, 1);
	});

	it("keeps good values, drops bad ones and defaults unknown fields", () => {
		const doc = sanitizeNotebookDocument({
			activePageId: "missing",
			pages: [
				{ id: "p1", title: "  Limits   and   series ", text: "hello", strokes: [
					{ id: "s1", kind: "marker", color: "purple", size: "huge", points: [[1.234, 2.26, 3], ["x", 1], [Infinity, 2], [5, 6]] },
					{ id: "s2", points: [] },
				], extra: true },
				{ id: "p1", text: 42 },
				"junk",
			],
		})!;
		assert.equal(doc.pages.length, 2);
		const [first, second] = doc.pages;
		assert.equal(first!.title, "Limits and series");
		assert.equal(first!.strokes.length, 1);
		assert.deepEqual(first!.strokes[0], { id: "s1", kind: "pen", color: "auto", size: "medium", points: [[1.2, 2.3, 1], [5, 6, 0.5]] });
		assert.notEqual(second!.id, "p1", "duplicate page ids are replaced");
		assert.equal(second!.text, "");
		assert.equal(doc.activePageId, "p1", "an unknown active page falls back to the first");
		assert.equal("extra" in first!, false);
	});

	it("caps pages, text and the total number of points", () => {
		const pages = Array.from({ length: NOTEBOOK_LIMITS.pages + 5 }, (_, i) => ({ id: `p${i}`, text: "x" }));
		assert.equal(sanitizeNotebookDocument({ pages })!.pages.length, NOTEBOOK_LIMITS.pages);
		const long = sanitizeNotebookDocument({ pages: [{ id: "p", text: "y".repeat(NOTEBOOK_LIMITS.text + 10) }] })!;
		assert.equal(long.pages[0]!.text.length, NOTEBOOK_LIMITS.text);
		const points = Array.from({ length: NOTEBOOK_LIMITS.pointsPerStroke + 10 }, (_, i) => [i, i, 0.5]);
		const dense = sanitizeNotebookDocument({ pages: [{ id: "p", strokes: [{ id: "s", points }] }] })!;
		assert.equal(dense.pages[0]!.strokes[0]!.points.length, NOTEBOOK_LIMITS.pointsPerStroke);
	});

	it("keeps where a page's sketch was moved, inside the coordinate cap", () => {
		assert.deepEqual(emptyNotebookDocument().pages[0]!.pan, { x: 0, y: 0 });
		const pan = (value: unknown) => sanitizeNotebookDocument({ pages: [{ id: "p", pan: value }] })!.pages[0]!.pan;
		assert.deepEqual(pan({ x: -880.26, y: 40 }), { x: -880.3, y: 40 });
		assert.deepEqual(pan({ x: 5e9, y: -5e9 }), { x: NOTEBOOK_LIMITS.coordinate, y: -NOTEBOOK_LIMITS.coordinate });
		assert.deepEqual(pan({ x: -0.04, y: 0 }), { x: 0, y: 0 }, "never a negative zero");
		assert.deepEqual(pan(undefined), { x: 0, y: 0 }, "a page saved before positions were kept opens at the origin");
		assert.deepEqual(pan({ x: "1", y: 2 }), { x: 0, y: 0 });
		assert.deepEqual(pan({ x: Infinity, y: 2 }), { x: 0, y: 0 });
		assert.deepEqual(pan([1, 2]), { x: 0, y: 0 });
	});

	it("tells whether a notebook holds anything", () => {
		assert.equal(notebookHasContent(null), false);
		assert.equal(notebookHasContent(emptyNotebookDocument()), false);
		const doc = emptyNotebookDocument();
		doc.pages[0]!.text = "  \n ";
		assert.equal(notebookHasContent(doc), false);
		doc.pages[0]!.strokes = [stroke("s", [[0, 0, 0.5]])];
		assert.equal(notebookHasContent(doc), true);
	});

	it("only accepts chat-store ids as session file names", () => {
		assert.equal(isNotebookChatId("chat_m1abc_1234abcd"), true);
		assert.equal(isNotebookChatId("../escape"), false);
		assert.equal(isNotebookChatId(""), false);
		assert.equal(isNotebookChatId(undefined), false);
	});
});

describe("notebook preferences", () => {
	it("defaults unknown values and clamps the height", () => {
		assert.deepEqual(sanitizeNotebookPrefs(undefined), DEFAULT_NOTEBOOK_PREFS);
		const prefs = sanitizeNotebookPrefs({ mode: "split", paper: "lined", tool: "hand", ink: "blue", size: "bold", scope: "global", height: 12 });
		assert.equal(prefs.mode, "split");
		assert.equal(prefs.paper, DEFAULT_NOTEBOOK_PREFS.paper);
		assert.equal(prefs.tool, "hand");
		assert.equal(prefs.ink, "blue");
		assert.equal(prefs.size, "bold");
		assert.equal(prefs.scope, "global");
		assert.equal(prefs.height, 200);
		assert.equal(sanitizeNotebookPrefs({ height: null }, { ...prefs, height: 400 }).height, null);
		assert.equal(sanitizeNotebookPrefs({}, { ...prefs, height: 400 }).height, 400, "a partial update keeps the base");
	});
});

describe("notebook strokes", () => {
	it("measures ink with the stroke's half width", () => {
		const bounds = notebookInkBounds([stroke("a", [[10, 10, 0.5], [30, 10, 0.5]])])!;
		assert.ok(bounds.x < 10 && bounds.x > 8);
		assert.ok(bounds.width > 20 && bounds.width < 24);
		assert.equal(notebookInkBounds([]), null);
	});

	it("erases whole strokes the eraser's path touches", () => {
		const strokes = [stroke("near", [[0, 0, 0.5], [100, 0, 0.5]]), stroke("far", [[0, 500, 0.5], [100, 500, 0.5]])];
		const touched = notebookStrokesTouched(strokes, [{ x: 50, y: -40 }, { x: 50, y: 40 }]);
		assert.deepEqual([...touched], ["near"]);
		assert.equal(notebookStrokesTouched(strokes, [{ x: 50, y: 250 }]).size, 0);
	});

	it("crops the export to the ink and never passes the longest-side cap", () => {
		assert.equal(notebookExportGeometry([]), null);
		const small = notebookExportGeometry([stroke("a", [[100, 100, 0.5], [200, 150, 0.5]])])!;
		assert.ok(small.bounds.x <= 100 - 24 && small.bounds.y <= 100 - 24);
		assert.equal(small.scale, 2);
		const wide = notebookExportGeometry([stroke("a", [[0, 0, 0.5], [5000, 10, 0.5]])])!;
		assert.ok(wide.width <= NOTEBOOK_EXPORT_MAX_SIDE && wide.height <= NOTEBOOK_EXPORT_MAX_SIDE);
		assert.equal(wide.width, NOTEBOOK_EXPORT_MAX_SIDE);
	});
});

describe("notebook drawer height", () => {
	it("starts comfortable and stays inside the column's range", () => {
		assert.equal(clampNotebookHeight(null, 900), 340);
		assert.equal(clampNotebookHeight(10, 900), 200);
		assert.equal(clampNotebookHeight(5000, 900), Math.floor(900 * 0.78));
		const tiny = notebookHeightBounds(200);
		assert.ok(tiny.min <= tiny.max);
	});

	it("toggles comfortable and tall, and dismisses low drags", () => {
		const tall = toggledNotebookHeight(340, 1000);
		assert.equal(tall, 720);
		assert.equal(toggledNotebookHeight(tall, 1000), 340);
		assert.equal(shouldDismissNotebookDrag(90), true);
		assert.equal(shouldDismissNotebookDrag(150), false);
	});
});

describe("notebook text join", () => {
	it("appends after a space, or at a new line's start", () => {
		assert.equal(joinNotebookText("", " hello "), "hello");
		assert.equal(joinNotebookText("first", "second"), "first second");
		assert.equal(joinNotebookText("first\n", "second"), "first\nsecond");
		assert.equal(joinNotebookText("first", "  "), "first");
	});
});

function fakeTransport(initial: Partial<Record<"session" | "global", NotebookDocument | null>> = {}) {
	const saved: { scope: string; document: NotebookDocument }[] = [];
	const prefsSaved: unknown[] = [];
	const transport: NotebookTransport = {
		fetchNotebook: async (scope) => initial[scope] ?? null,
		fetchNotebookSummary: async () => false,
		putNotebook: async (scope, _chatId, document) => { saved.push({ scope, document }); },
		fetchNotebookPrefs: async () => ({ ...DEFAULT_NOTEBOOK_PREFS }),
		putNotebookPrefs: async (prefs) => { prefsSaved.push(prefs); },
	};
	return { transport, saved, prefsSaved };
}

describe("notebook store", () => {
	it("loads an empty notebook, edits locally and saves on flush", async () => {
		const { transport, saved } = fakeTransport();
		const store = new NotebookStore("chat_a", transport);
		await store.ensureLoaded();
		assert.equal(store.getSnapshot().status, "ready");
		assert.equal(store.getSnapshot().hasSessionContent, false);
		store.setText("my idea");
		assert.equal(store.getSnapshot().page!.text, "my idea");
		assert.equal(store.getSnapshot().hasSessionContent, true);
		assert.equal(store.appendText("spoken"), true);
		assert.equal(store.getSnapshot().page!.text, "my idea spoken");
		await store.flush();
		assert.equal(saved.length, 1);
		assert.equal(saved[0]!.scope, "session");
		assert.equal(saved[0]!.document.pages[0]!.text, "my idea spoken");
		assert.equal(store.getSnapshot().save, "saved");
	});

	it("undoes and redoes sketch steps per page", async () => {
		const { transport } = fakeTransport();
		const store = new NotebookStore("chat_a", transport);
		await store.ensureLoaded();
		const a = stroke("a", [[0, 0, 0.5]]);
		store.commitStrokes([a]);
		store.commitStrokes([a, stroke("b", [[5, 5, 0.5]])]);
		assert.equal(store.getSnapshot().page!.strokes.length, 2);
		store.undo();
		assert.deepEqual(store.getSnapshot().page!.strokes.map((s) => s.id), ["a"]);
		assert.equal(store.getSnapshot().canRedo, true);
		store.redo();
		assert.equal(store.getSnapshot().page!.strokes.length, 2);
		store.clearSketch();
		assert.equal(store.getSnapshot().page!.strokes.length, 0);
		store.undo();
		assert.equal(store.getSnapshot().page!.strokes.length, 2, "clearing is one undoable step");
		await store.flush();
	});

	it("saves where each page's sketch was moved, with no undo step", async () => {
		const { transport, saved } = fakeTransport();
		const store = new NotebookStore("chat_a", transport);
		await store.ensureLoaded();
		const first = store.getSnapshot().page!;
		store.setPan({ x: -880, y: 40 });
		assert.deepEqual(store.getSnapshot().page!.pan, { x: -880, y: 40 });
		assert.equal(store.getSnapshot().canUndo, false, "moving the page is not an undo step");
		assert.equal(store.getSnapshot().page!.updatedAt, first.updatedAt, "a position is not content");
		assert.equal(store.getSnapshot().hasSessionContent, false);
		await store.flush();
		assert.equal(saved.length, 1);
		assert.deepEqual(saved[0]!.document.pages[0]!.pan, { x: -880, y: 40 });
		store.setPan({ x: -880, y: 40 });
		await store.flush();
		assert.equal(saved.length, 1, "the same position saves nothing");
		store.addPage();
		assert.deepEqual(store.getSnapshot().page!.pan, { x: 0, y: 0 }, "a new page starts at its origin");
		store.selectPage(first.id);
		assert.deepEqual(store.getSnapshot().page!.pan, { x: -880, y: 40 });
		store.setPan({ x: 0, y: 0 });
		await store.flush();
		assert.deepEqual(saved.at(-1)!.document.pages[0]!.pan, { x: 0, y: 0 }, "Back to start saves the origin");
	});

	it("adds, renames, deletes and restores pages, never the last one", async () => {
		const { transport } = fakeTransport();
		const store = new NotebookStore("chat_a", transport);
		await store.ensureLoaded();
		const first = store.getSnapshot().page!.id;
		assert.equal(store.deletePage(first), null, "the last page stays");
		store.addPage();
		const second = store.getSnapshot().page!.id;
		assert.notEqual(second, first);
		store.renamePage(second, "  Derivatives  ");
		assert.equal(store.getSnapshot().page!.title, "Derivatives");
		const removed = store.deletePage(second)!;
		assert.equal(store.getSnapshot().doc!.pages.length, 1);
		assert.equal(store.getSnapshot().page!.id, first);
		store.restorePage(removed);
		assert.equal(store.getSnapshot().doc!.pages.length, 2);
		assert.equal(store.getSnapshot().page!.id, second);
		await store.flush();
	});

	it("keeps the session and global notebooks apart", async () => {
		const global = emptyNotebookDocument();
		global.pages[0]!.text = "formulas";
		const { transport, saved, prefsSaved } = fakeTransport({ global });
		const store = new NotebookStore("chat_a", transport);
		await store.ensureLoaded();
		store.setText("session note");
		store.setPrefs({ scope: "global" });
		await store.ensureLoaded();
		assert.equal(store.getSnapshot().page!.text, "formulas");
		assert.equal(store.getSnapshot().hasSessionContent, true);
		await store.flush();
		assert.ok(saved.some((entry) => entry.scope === "session" && entry.document.pages[0]!.text === "session note"));
		assert.ok(prefsSaved.some((prefs) => (prefs as { scope: string }).scope === "global"));
	});

	it("keeps a failed save to try again", async () => {
		const { transport } = fakeTransport();
		let fail = true;
		const calls: string[] = [];
		transport.putNotebook = async (_scope, _chatId, document) => {
			calls.push(document.pages[0]!.text);
			if (fail) throw new Error("disk full");
		};
		const store = new NotebookStore("chat_a", transport);
		await store.ensureLoaded();
		store.setText("keep me");
		await store.flush();
		assert.equal(store.getSnapshot().save, "error");
		assert.equal(store.getSnapshot().saveError, "disk full");
		fail = false;
		await store.flush();
		assert.equal(store.getSnapshot().save, "saved");
		assert.deepEqual(calls, ["keep me", "keep me"]);
	});
});

describe("notebook shortcut", () => {
	it("binds Ctrl+. (⌘. on macOS) in the chat scope", () => {
		const def = KEYBOARD_ACTIONS.find((action) => action.id === "toggle-notebook");
		assert.ok(def);
		assert.equal(def.binding, "mod+.");
		assert.equal(def.scope, "chat");
		const event = { key: ".", code: "Period", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false } as KeyboardEvent;
		assert.equal(actionForBinding(eventBinding(event)), "toggle-notebook");
	});
});
