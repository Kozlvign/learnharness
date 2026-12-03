import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup as renderMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { PreSubmitChecklist, PRE_SUBMIT_CHECKLIST_ITEMS } from "../components/reading/pre-submit-checklist.tsx";
import { ReadingSettingsView } from "../components/reading/reading-settings.tsx";
import { NotebookSketch } from "../components/notebook/notebook-sketch.tsx";
import { notebookQuestionPageTitle } from "../components/notebook/notebook-drawer.tsx";
import { DEFAULT_NOTEBOOK_PREFS, sanitizeReadingPrefs, type ReadingPrefsPatch } from "../src/core/index.ts";

describe("ADHD UI executive aids — PreSubmitChecklist, Notebook calculation blocks, Settings toggles", () => {
	let prevWindow: unknown;
	let prevDocument: unknown;
	let prevHTMLElement: unknown;

	before(() => {
		const dom = parseHTML("<!doctype html><html><body></body></html>");
		prevWindow = (globalThis as Record<string, unknown>).window;
		prevDocument = (globalThis as Record<string, unknown>).document;
		prevHTMLElement = (globalThis as Record<string, unknown>).HTMLElement;
		(globalThis as Record<string, unknown>).window = dom.window;
		(globalThis as Record<string, unknown>).document = dom.document;
		(globalThis as Record<string, unknown>).HTMLElement = dom.HTMLElement;
		(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
	});

	after(() => {
		(globalThis as Record<string, unknown>).window = prevWindow;
		(globalThis as Record<string, unknown>).document = prevDocument;
		(globalThis as Record<string, unknown>).HTMLElement = prevHTMLElement;
	});

	it("PreSubmitChecklist renders 3 non-blocking checkboxes, toggles independently, and resets on questionId change", async () => {
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);

		await act(async () => {
			root.render(<PreSubmitChecklist questionId="q_1" />);
		});

		const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="checkbox"]'));
		assert.equal(buttons.length, PRE_SUBMIT_CHECKLIST_ITEMS.length);
		assert.ok(buttons.every((b) => b.getAttribute("type") === "button" && b.getAttribute("aria-checked") === "false"));

		await act(async () => {
			buttons[0]!.click();
		});
		assert.equal(buttons[0]!.getAttribute("aria-checked"), "true");
		assert.equal(buttons[1]!.getAttribute("aria-checked"), "false");

		// Switching questionId resets all checkboxes
		await act(async () => {
			root.render(<PreSubmitChecklist questionId="q_2" />);
		});
		const resetButtons = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="checkbox"]'));
		assert.ok(resetButtons.every((b) => b.getAttribute("aria-checked") === "false"));

		await act(async () => {
			root.unmount();
		});
		container.remove();
	});

	it("NotebookSketch renders Calculation blocks guide when enabled and hides it when disabled", () => {
		const enabledHtml = renderMarkup(
			<InteractionLayersProvider>
				<NotebookSketch
					pageId="p1"
					strokes={[]}
					pan={{ x: 12, y: -8 }}
					prefs={{ ...DEFAULT_NOTEBOOK_PREFS, paper: "blocks" }}
					canUndo={false}
					canRedo={false}
					calcBlocksGuide={true}
					onPrefs={() => {}}
					onPan={() => {}}
					onCommit={() => {}}
					onUndo={() => {}}
					onRedo={() => {}}
					onClear={() => {}}
				/>
			</InteractionLayersProvider>,
		);
		assert.ok(enabledHtml.includes('data-testid="notebook-blocks-guide"'));
		assert.ok(enabledHtml.includes("translate(12px, -8px)"));
		assert.ok(enabledHtml.includes("Calculation blocks"));

		const disabledHtml = renderMarkup(
			<InteractionLayersProvider>
				<NotebookSketch
					pageId="p1"
					strokes={[]}
					pan={{ x: 0, y: 0 }}
					prefs={{ ...DEFAULT_NOTEBOOK_PREFS, paper: "blocks" }}
					canUndo={false}
					canRedo={false}
					calcBlocksGuide={false}
					onPrefs={() => {}}
					onPan={() => {}}
					onCommit={() => {}}
					onUndo={() => {}}
					onRedo={() => {}}
					onClear={() => {}}
				/>
			</InteractionLayersProvider>,
		);
		assert.ok(!disabledHtml.includes('data-testid="notebook-blocks-guide"'));
		assert.ok(!disabledHtml.includes("Calculation blocks"));
	});

	it("notebookQuestionPageTitle builds a compact, readable page title from question stems", () => {
		assert.equal(notebookQuestionPageTitle("Calcule $\\frac{1}{2} + 3$"), "Q · Calcule \\frac{1}{2} + 3");
		assert.equal(notebookQuestionPageTitle("   "), "Question");
		const longTitle = notebookQuestionPageTitle("Determine o valor exato da expressão numérica completa com potências e frações mistas");
		assert.ok(longTitle.startsWith("Q · ") && longTitle.endsWith("…") && longTitle.length <= 42);
	});

	it("ReadingSettingsView renders both Focus & calculation toggles and patches them on click", async () => {
		const patches: ReadingPrefsPatch[] = [];
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);

		await act(async () => {
			root.render(
				<ReadingSettingsView
					prefs={sanitizeReadingPrefs(undefined)}
					onPatch={(p) => patches.push(p)}
					speechAvailable={false}
					voices={[]}
					locale="pt-BR"
					testing={false}
					onTestVoice={() => {}}
				/>,
			);
		});

		const checklistToggle = container.querySelector<HTMLButtonElement>('button[aria-label="Pre-submit checklist"]');
		const blocksToggle = container.querySelector<HTMLButtonElement>('button[aria-label="Notebook calculation guides"]');
		assert.ok(checklistToggle, "Pre-submit checklist toggle rendered");
		assert.ok(blocksToggle, "Notebook calculation guides toggle rendered");

		await act(async () => {
			checklistToggle!.click();
			blocksToggle!.click();
		});
		assert.deepEqual(patches, [{ preSubmitChecklist: false }, { calcBlocksGuide: false }]);

		await act(async () => {
			root.unmount();
		});
		container.remove();
	});
});
