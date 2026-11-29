// Fork: notebook (docs/notebook.md). The dictation claims stack: the open
// notebook outranks the docks' claims, "Send to …" reaches the field beneath
// it, and closing the notebook hands dictation back.
import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true });
const { createRoot } = await import("react-dom/client");
const { appendToPrimaryInput, appendToUnderlyingPrimaryInput, useDictationTarget, useOverlayDictationTarget } = await import("../components/dictation.tsx");

function FieldClaim({ append }: { append: (text: string) => void }) {
	useDictationTarget(append, true);
	return null;
}

function NotebookClaim({ append }: { append: (text: string) => void }) {
	useOverlayDictationTarget(append, true);
	return null;
}

test("the notebook's claim outranks the docks' and hands dictation back on close", async () => {
	const field: string[] = [];
	const notebook: string[] = [];
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	const toField = (text: string) => { field.push(text); };
	const toNotebook = (text: string) => { notebook.push(text); };

	await act(async () => { root.render(<><FieldClaim key="field" append={toField} /><NotebookClaim key="notebook" append={toNotebook} /></>); });
	assert.equal(appendToPrimaryInput("spoken"), true);
	assert.deepEqual(notebook, ["spoken"]);
	assert.equal(appendToUnderlyingPrimaryInput("sent"), true);
	assert.deepEqual(field, ["sent"]);

	// A dock claiming after the notebook opened still ranks below it.
	const later: string[] = [];
	await act(async () => { root.render(<><FieldClaim key="field" append={toField} /><NotebookClaim key="notebook" append={toNotebook} /><FieldClaim key="later" append={(text) => { later.push(text); }} /></>); });
	appendToPrimaryInput("again");
	assert.deepEqual(notebook, ["spoken", "again"]);

	// Closing the notebook restores the newest dock claim beneath it.
	await act(async () => { root.render(<><FieldClaim key="field" append={toField} /><FieldClaim key="later" append={(text) => { later.push(text); }} /></>); });
	appendToPrimaryInput("after");
	assert.deepEqual(later, ["after"]);
	await act(async () => { root.render(<FieldClaim key="field" append={toField} />); });
	appendToPrimaryInput("back");
	assert.deepEqual(field, ["sent", "back"]);

	await act(async () => { root.unmount(); });
	host.remove();
});
