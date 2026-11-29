// Fork: notebook (docs/notebook.md). Disk storage under <data>/notebooks/,
// scope isolation, damaged files, and the HTTP routes' same-origin rules.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-notebook-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const { NOTEBOOK_HEADER, emptyNotebookDocument } = await import("../src/core/notebook.ts");
const store = await import("../src/server/notebook/store.ts");
const http = await import("../src/server/notebook/http.ts");

const ORIGIN = "http://localhost:3000";

function req(urlPath: string, opts: { method?: string; body?: unknown; header?: boolean; origin?: string | null } = {}): Request {
	const method = opts.method ?? "GET";
	const headers = new Headers();
	if (opts.origin !== null) headers.set("origin", opts.origin ?? ORIGIN);
	if (opts.header !== false && method !== "GET") headers.set(NOTEBOOK_HEADER, "1");
	if (opts.body !== undefined) headers.set("content-type", "application/json");
	return new Request(`${ORIGIN}${urlPath}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
}

function noteDoc(text: string) {
	const doc = emptyNotebookDocument();
	doc.pages[0]!.text = text;
	return doc;
}

describe("notebook disk storage", () => {
	beforeEach(() => fs.rmSync(store.notebookDir(), { recursive: true, force: true }));

	it("writes sessions, the global notebook and the preferences in their own files", () => {
		store.saveNotebook("session", "chat_one", noteDoc("one"));
		store.saveNotebook("global", undefined, noteDoc("everyone"));
		assert.ok(fs.existsSync(path.join(store.notebookDir(), "sessions", "chat_one.json")));
		assert.ok(fs.existsSync(path.join(store.notebookDir(), "global.json")));
		assert.equal(store.readNotebook("session", "chat_one")!.pages[0]!.text, "one");
		assert.equal(store.readNotebook("global")!.pages[0]!.text, "everyone");
		assert.equal(store.readNotebook("session", "chat_two"), null);
		assert.equal(store.hasSessionNotebookContent("chat_one"), true);
		assert.equal(store.hasSessionNotebookContent("chat_two"), false);
		assert.equal(store.saveNotebookPrefs({ mode: "split" }).mode, "split");
		assert.equal(store.saveNotebookPrefs({ paper: "ruled" }).mode, "split", "updates merge over the saved preferences");
	});

	it("never builds a path from a bad session id", () => {
		assert.throws(() => store.notebookFile("session", "../../etc"), store.NotebookIdError);
	});

	it("moves a damaged notebook aside instead of overwriting it", () => {
		const file = store.notebookFile("session", "chat_bad");
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, "{ not json");
		assert.equal(store.readNotebook("session", "chat_bad"), null);
		const kept = fs.readdirSync(path.dirname(file)).filter((name) => name.startsWith("chat_bad.json.corrupt-"));
		assert.equal(kept.length, 1);
	});
});

describe("notebook HTTP routes", () => {
	beforeEach(() => fs.rmSync(store.notebookDir(), { recursive: true, force: true }));

	it("answers null before the first save, then the stored notebook", async () => {
		const empty = await http.notebookResponse(req("/api/notebook?scope=session&chatId=chat_x"));
		assert.equal(empty.status, 200);
		assert.deepEqual(await empty.json(), { document: null });
		const put = await http.notebookResponse(req("/api/notebook", { method: "PUT", body: { scope: "session", chatId: "chat_x", document: noteDoc("saved") } }));
		assert.equal(put.status, 200);
		assert.equal(((await put.json()) as { document: { pages: { text: string }[] } }).document.pages[0]!.text, "saved");
		const read = await http.notebookResponse(req("/api/notebook?scope=session&chatId=chat_x"));
		assert.equal(((await read.json()) as { document: { pages: { text: string }[] } }).document.pages[0]!.text, "saved");
		const summary = await http.notebookResponse(req("/api/notebook?scope=session&chatId=chat_x&summary=1"));
		assert.deepEqual(await summary.json(), { hasContent: true });
		assert.equal(read.headers.get("cache-control"), "no-store");
	});

	it("keeps the global notebook apart from the sessions", async () => {
		await http.notebookResponse(req("/api/notebook", { method: "PUT", body: { scope: "global", document: noteDoc("shared") } }));
		const global = await http.notebookResponse(req("/api/notebook?scope=global"));
		assert.equal(((await global.json()) as { document: { pages: { text: string }[] } }).document.pages[0]!.text, "shared");
		const session = await http.notebookResponse(req("/api/notebook?scope=session&chatId=chat_x"));
		assert.deepEqual(await session.json(), { document: null });
	});

	it("refuses cross-origin requests and writes without the header", async () => {
		assert.equal((await http.notebookResponse(req("/api/notebook?scope=global", { origin: "http://evil.test" }))).status, 403);
		assert.equal((await http.notebookResponse(req("/api/notebook", { method: "PUT", header: false, body: { scope: "global", document: noteDoc("x") } }))).status, 403);
		assert.equal((await http.notebookResponse(req("/api/notebook", { method: "PUT", origin: null, body: { scope: "global", document: noteDoc("x") } }))).status, 403);
		assert.equal((await http.notebookPrefsResponse(req("/api/notebook/prefs", { method: "PUT", header: false, body: { mode: "split" } }))).status, 403);
		assert.equal(fs.existsSync(path.join(store.notebookDir(), "global.json")), false);
	});

	it("rejects bad scopes, bad ids, bad bodies and other methods", async () => {
		assert.equal((await http.notebookResponse(req("/api/notebook?scope=elsewhere"))).status, 400);
		assert.equal((await http.notebookResponse(req("/api/notebook?scope=session&chatId=../x"))).status, 400);
		assert.equal((await http.notebookResponse(req("/api/notebook", { method: "PUT", body: { scope: "session", chatId: "../x", document: noteDoc("x") } }))).status, 400);
		assert.equal((await http.notebookResponse(req("/api/notebook", { method: "PUT", body: { scope: "global", document: "nope" } }))).status, 400);
		assert.equal((await http.notebookResponse(req("/api/notebook", { method: "DELETE" }))).status, 405);
		const text = new Request(`${ORIGIN}/api/notebook`, { method: "PUT", headers: { origin: ORIGIN, [NOTEBOOK_HEADER]: "1", "content-type": "text/plain" }, body: "{}" });
		assert.equal((await http.notebookResponse(text)).status, 415);
	});

	it("reads and merges the preferences", async () => {
		const initial = await http.notebookPrefsResponse(req("/api/notebook/prefs"));
		assert.equal(((await initial.json()) as { prefs: { mode: string } }).prefs.mode, "notes");
		const put = await http.notebookPrefsResponse(req("/api/notebook/prefs", { method: "PUT", body: { mode: "sketch", height: 420 } }));
		assert.equal(put.status, 200);
		const read = await http.notebookPrefsResponse(req("/api/notebook/prefs"));
		const prefs = ((await read.json()) as { prefs: { mode: string; height: number } }).prefs;
		assert.equal(prefs.mode, "sketch");
		assert.equal(prefs.height, 420);
	});
});
