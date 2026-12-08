// Fork: notebook (docs/notebook.md). Undo, Redo and Clear disable themselves
// once there is nothing left to do, which drops their focus to the page; the
// sketch moves it to the sheet then, and its Ctrl/Cmd+Z / Ctrl/Cmd+Y
// shortcuts work from the whole sketch, toolbar included (drawing pad parity,
// #1030 / #1115).
import React, { act, useState } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_NOTEBOOK_PREFS, type NotebookStroke } from "../src/core/index.ts";
import { NotebookSketch } from "../components/notebook/notebook-sketch.tsx";

const stroke = (id: string): NotebookStroke => ({ id, kind: "pen", color: "auto", size: "medium", points: [[0, 0, 0.5], [10, 10, 0.5]] });

interface Calls { undo: number; redo: number; clear: number; focused: string[] }

describe("notebook sketch shortcuts after Undo, Redo or Clear", async () => {
	const { parseHTML } = await import("linkedom");
	const { createRoot } = await import("react-dom/client");

	async function withSketch(initial: { strokes: NotebookStroke[]; history: NotebookStroke[][] }, run: (host: HTMLElement, calls: Calls) => Promise<void>) {
		const dom = parseHTML("<html><body></body></html>");
		const calls: Calls = { undo: 0, redo: 0, clear: 0, focused: [] };
		// linkedom has no focus model: record which element asked for focus.
		dom.window.HTMLElement.prototype.focus = function (this: HTMLElement) { calls.focused.push(this.getAttribute("data-testid") ?? this.tagName); };
		const previous = new Map<string, PropertyDescriptor | undefined>();
		for (const [key, value] of Object.entries({
			window: dom.window,
			document: dom.document,
			HTMLElement: dom.window.HTMLElement,
			Node: dom.window.Node,
			IS_REACT_ACT_ENVIRONMENT: true,
		})) {
			previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
			Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
		}
		function Harness() {
			const [strokes, setStrokes] = useState(initial.strokes);
			const [undo, setUndo] = useState(initial.history);
			const [redo, setRedo] = useState<NotebookStroke[][]>([]);
			return (
				<NotebookSketch
					pageId="page_1"
					strokes={strokes}
					pan={{ x: 0, y: 0 }}
					prefs={DEFAULT_NOTEBOOK_PREFS}
					canUndo={undo.length > 0}
					canRedo={redo.length > 0}
					onPrefs={() => {}}
					onPan={() => {}}
					onCommit={(next) => { setUndo([...undo, strokes]); setRedo([]); setStrokes(next); }}
					onUndo={() => {
						calls.undo++;
						if (!undo.length) return;
						setRedo([...redo, strokes]);
						setStrokes(undo.at(-1)!);
						setUndo(undo.slice(0, -1));
					}}
					onRedo={() => {
						calls.redo++;
						if (!redo.length) return;
						setUndo([...undo, strokes]);
						setStrokes(redo.at(-1)!);
						setRedo(redo.slice(0, -1));
					}}
					onClear={() => { calls.clear++; setUndo([...undo, strokes]); setRedo([]); setStrokes([]); }}
				/>
			);
		}
		const host = dom.document.createElement("div");
		dom.document.body.append(host);
		const root = createRoot(host);
		try {
			await act(async () => root.render(<Harness />));
			await run(host, calls);
		} finally {
			await act(async () => root.unmount());
			for (const [key, descriptor] of previous) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else delete (globalThis as Record<string, unknown>)[key];
			}
		}
	}

	const button = (host: HTMLElement, id: string) => host.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!;
	const click = async (host: HTMLElement, id: string) => { await act(async () => { button(host, id).click(); }); };
	const press = async (target: Element, key: string, extra: { shiftKey?: boolean } = {}) => {
		const event = Object.assign(new (window as unknown as typeof globalThis).Event("keydown", { bubbles: true, cancelable: true }), { key, ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, ...extra });
		await act(async () => { target.dispatchEvent(event); });
		return event;
	};

	it("Clear hands focus to the sheet, where Ctrl+Z undoes it", async () => {
		await withSketch({ strokes: [stroke("s1")], history: [] }, async (host, calls) => {
			assert.equal(button(host, "notebook-undo").disabled, true);
			await click(host, "notebook-clear");
			assert.equal(calls.clear, 1);
			assert.equal(button(host, "notebook-clear").disabled, true);
			assert.deepEqual(calls.focused, ["notebook-canvas"]);

			const event = await press(host.querySelector('[data-testid="notebook-canvas"]')!, "z");
			assert.equal(calls.undo, 1);
			assert.equal(event.defaultPrevented, true);
			assert.equal(button(host, "notebook-clear").disabled, false, "the cleared stroke is back");
		});
	});

	it("Undo and Redo keep their focus while they stay enabled and hand it over once disabled", async () => {
		await withSketch({ strokes: [stroke("s1"), stroke("s2")], history: [[], [stroke("s1")]] }, async (host, calls) => {
			await click(host, "notebook-undo");
			assert.equal(button(host, "notebook-undo").disabled, false);
			assert.deepEqual(calls.focused, [], "an enabled Undo keeps its focus");

			await click(host, "notebook-undo");
			assert.equal(button(host, "notebook-undo").disabled, true);
			assert.deepEqual(calls.focused, ["notebook-canvas"]);

			await click(host, "notebook-redo");
			assert.equal(button(host, "notebook-redo").disabled, false);
			assert.deepEqual(calls.focused, ["notebook-canvas"]);
			await click(host, "notebook-redo");
			assert.equal(button(host, "notebook-redo").disabled, true);
			assert.deepEqual(calls.focused, ["notebook-canvas", "notebook-canvas"]);
		});
	});

	it("the shortcuts work from the toolbar's buttons but leave the paper picker alone", async () => {
		await withSketch({ strokes: [stroke("s1")], history: [[]] }, async (host, calls) => {
			await press(button(host, "notebook-clear"), "z");
			assert.equal(calls.undo, 1);
			await press(button(host, "notebook-tool-pen"), "z", { shiftKey: true });
			assert.equal(calls.redo, 1);
			await press(host.querySelector('[data-testid="notebook-canvas"]')!, "y");
			assert.equal(calls.redo, 2);

			const picker = await press(host.querySelector('[data-testid="notebook-paper"]')!, "z");
			assert.equal(calls.undo, 1);
			assert.equal(picker.defaultPrevented, false);
		});
	});
});
