/**
 * Study sheets (fork feature, docs/study-sheets.md): the server side — the
 * store (sheets, notes kept apart, settings, the usage log, pruning after a
 * deletion), the writer's context (the session around the node's passage,
 * its chains and materials), the queue, the trigger and the HTTP routes.
 * Everything runs in a scratch data folder; no model is called (the queue
 * runs a stub writer).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-study-sheets-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const { STUDY_SHEET_HEADER } = await import("../src/core/study-sheets/contract.ts");
const store = await import("../src/server/study-sheets/store.ts");
const { buildStudySheetContext, sessionExcerpt, sessionMaterialChoices, sessionWorkedExamples } = await import("../src/server/study-sheets/context.ts");
const { createStudySheetQueue } = await import("../src/server/study-sheets/queue.ts");
const { startStudySheetsTrigger } = await import("../src/server/study-sheets/trigger.ts");
const { createStudySheetsHttp } = await import("../src/server/study-sheets/http.ts");
const { emit, subscribe } = await import("../src/core/events.ts");
type GraphNode = import("../src/core/contracts/graph.ts").GraphNode;
type ChatRecord = import("../src/core/contracts/chat.ts").ChatRecord;
type LhMessage = import("../src/core/native-messages.ts").LhMessage;
type StudySheetJob = import("../src/server/study-sheets/queue.ts").StudySheetJob;

const DATA = process.env.LH_DATA_DIR!;
const GRAPH = path.join(DATA, "graph");

function node(id: string, name: string, provenance: GraphNode["provenance"] = []): GraphNode {
	return { id, name, statement: `${name}, stated precisely.`, aliases: [], createdAt: "2026-11-29T10:00:00.000Z", provenance };
}

function writeGraph(nodes: GraphNode[]): void {
	fs.mkdirSync(GRAPH, { recursive: true });
	fs.writeFileSync(path.join(GRAPH, "nodes.jsonl"), nodes.map((n) => JSON.stringify(n)).join("\n") + (nodes.length ? "\n" : ""));
}

function teacher(id: string, text: string): LhMessage {
	return { id, role: "assistant", content: [{ type: "text", text }] } as unknown as LhMessage;
}

function learner(id: string, text: string): LhMessage {
	return { id, role: "user", content: [{ type: "text", text }] } as unknown as LhMessage;
}

function chat(id: string, messages: LhMessage[]): ChatRecord {
	return { id, title: "Retas", createdAt: "2026-11-29T09:00:00.000Z", updatedAt: "2026-11-29T09:30:00.000Z", messages } as ChatRecord;
}

const ready = (nodeId: string, explanation = "An explanation long enough to keep.") => ({
	version: 1 as const, nodeId, status: "ready" as const, generatedAt: "2026-11-29T10:00:00.000Z", model: "faux:m", content: { explanation },
});

function resetData(): void {
	fs.rmSync(DATA, { recursive: true, force: true });
}

describe("the study sheet store", () => {
	beforeEach(resetData);

	it("keeps sheets and notes apart, so a new sheet never touches the notes", () => {
		store.writeStudySheet(ready("n_aa"));
		store.saveStudySheetNote("n_aa", "Meu resumo");
		store.writeStudySheet(ready("n_aa", "A regenerated explanation, also long."));
		assert.equal(store.readStudySheet("n_aa")!.content!.explanation, "A regenerated explanation, also long.");
		assert.equal(store.readStudySheetNote("n_aa")!.text, "Meu resumo");
		assert.ok(fs.existsSync(path.join(DATA, "study-sheets", "n_aa.json")));
		assert.ok(fs.existsSync(path.join(DATA, "study-sheets", "notes", "n_aa.json")));
		assert.deepEqual(store.listStudySheetIds(), ["n_aa"]);
	});

	it("removes the notes file when they are emptied", () => {
		store.saveStudySheetNote("n_aa", "x");
		assert.equal(store.saveStudySheetNote("n_aa", "   "), null);
		assert.equal(store.readStudySheetNote("n_aa"), null);
	});

	it("refuses ids that are not node ids", () => {
		assert.throws(() => store.saveStudySheetNote("../escape", "x"));
		assert.equal(store.readStudySheet("../escape"), null);
	});

	it("stores the settings parsed and the usage log line by line", () => {
		assert.deepEqual(store.saveStudySheetSettings({ model: { provider: "p", id: "m" }, thinkingLevel: "low" }), { model: { provider: "p", id: "m" }, thinkingLevel: "low" });
		assert.deepEqual(store.readStudySheetSettings(), { model: { provider: "p", id: "m" }, thinkingLevel: "low" });
		store.appendStudySheetUsage({ startedAt: 1, at: "x", durationMs: 2, nodeId: "n_aa", nodeName: "A", model: "faux:m", steps: [], ok: true });
		fs.appendFileSync(path.join(DATA, "study-sheets", "usage.jsonl"), "not json\n");
		assert.equal(store.readStudySheetUsage().length, 1);
	});

	it("prunes the sheets and notes of deleted nodes, cancels their jobs, and announces it", () => {
		store.writeStudySheet(ready("n_aa"));
		store.writeStudySheet(ready("n_bb"));
		store.saveStudySheetNote("n_cc", "orphan note");
		const cancelled: string[] = [];
		store.registerStudySheetCancel((isGone) => { for (const id of ["n_aa", "n_bb", "n_cc", "n_queued"]) if (isGone(id)) cancelled.push(id); });
		const events: unknown[] = [];
		const off = subscribe((event) => { if (event.type === "study-sheets-changed") events.push(event); });
		store.pruneStudySheets({ readNodes: () => [node("n_aa", "A")] });
		off();
		assert.deepEqual(store.listStudySheetIds(), ["n_aa"]);
		assert.equal(store.readStudySheetNote("n_cc"), null);
		assert.deepEqual(cancelled, ["n_bb", "n_cc", "n_queued"]);
		assert.equal(events.length, 1);
		store.registerStudySheetCancel(() => {});
	});
});

describe("the writer's context", () => {
	const messages = [
		learner("u1", "O que é inclinação?"),
		teacher("t1", "Primeiro, a variação."),
		teacher("t2", "A inclinação é $m = \\Delta y / \\Delta x$."),
		teacher("t3", "Exemplo: de (1, 2) a (3, 6), m = 2."),
		teacher("t4", "```mermaid\ngraph LR; A-->B\n```\nO diagrama resume."),
	];

	it("centers the excerpt on the anchor passage, marks it, and keeps the order", () => {
		const excerpt = sessionExcerpt(chat("c1", messages), "t2");
		assert.equal(excerpt.split("\n\n")[0], "Primeiro, a variação.");
		assert.match(excerpt, /⟶ A inclinação é/);
		assert.ok(excerpt.indexOf("⟶") < excerpt.indexOf("Exemplo"));
		assert.doesNotMatch(excerpt, /O que é inclinação/, "the learner's messages stay out, like the extractor's view");
	});

	it("takes more after the passage than before it when the budget is short", () => {
		const long = [teacher("a", "A".repeat(40)), teacher("b", "B".repeat(40)), teacher("anchor", "X".repeat(40)), teacher("c", "C".repeat(40)), teacher("d", "D".repeat(40))];
		const excerpt = sessionExcerpt(chat("c1", long), "anchor", 130);
		assert.match(excerpt, /⟶ X+/);
		assert.match(excerpt, /C{40}/);
		assert.match(excerpt, /D{40}/);
		assert.doesNotMatch(excerpt, /B{40}/);
	});

	it("gathers the node, its chains, its session and the session's diagrams", () => {
		const record = chat("c1", messages);
		const built = buildStudySheetContext("n_inc", {
			readNodes: () => [
				node("n_var", "Variação"),
				node("n_inc", "Inclinação", [{ chatId: "gone", messageId: "x" }, { chatId: "c1", messageId: "t2" }]),
				node("n_form", "Forma ponto-inclinação"),
			],
			readChains: () => [
				{ id: "arg_1", premises: ["n_var"], conclusion: "n_inc", provenance: [], createdAt: "" },
				{ id: "arg_2", premises: ["n_inc", "n_var"], conclusion: "n_form", provenance: [], createdAt: "" },
			],
			readSources: () => [],
			getChat: (id) => (id === "c1" ? record : null),
		}, " mais simples ")!;
		assert.equal(built.sourceChatId, "c1", "the first session that still exists");
		assert.equal(built.sourceMessageId, "t2");
		assert.deepEqual(built.context.derivedFrom.map((g) => g.map((p) => p.name)), [["Variação"]]);
		assert.deepEqual(built.context.leadsTo.map((l) => [l.conclusion.name, l.together.map((p) => p.name)]), [["Forma ponto-inclinação", ["Variação"]]]);
		assert.match(built.context.session!.excerpt, /⟶ A inclinação/);
		assert.equal(built.context.instruction, "mais simples");
		assert.deepEqual(built.context.materials.map((m) => [m.localId, m.kind, m.position]), [["M1", "diagram", "2 messages after the passage"]]);
		assert.match(built.context.materials[0]!.about!, /graph LR/);
		assert.deepEqual(built.context.workedExamples, [], "a session without worked examples offers none");
	});

	it("offers the session's worked examples whole, the nearest to the passage first, at most three", () => {
		const shown = (id: string, problem: string, source?: string): LhMessage[] => {
			const example = { problem, steps: [{ label: "Substitua", detail: "Porque sim." }], ...(source ? { source } : {}) };
			return [
				{ id: `a_${id}`, role: "assistant", content: [{ type: "toolCall", id, name: "worked_example", arguments: example }] } as unknown as LhMessage,
				{ id: `r_${id}`, role: "toolResult", toolCallId: id, toolName: "worked_example", content: [{ type: "text", text: "Shown" }], details: example, isError: false } as unknown as LhMessage,
			];
		};
		const record = chat("c1", [
			...shown("w1", "P1"), teacher("t1", "Primeiro."), ...shown("w2", "P2"), teacher("anchor", "A passagem."),
			...shown("w3", "P3", "Stewart 1.1, Example 2"), teacher("t2", "Depois."), ...shown("w4", "P4"), ...shown("w5", "P5"),
		]);
		const examples = sessionWorkedExamples(record, "anchor");
		assert.deepEqual(examples.map((e) => [e.example.problem, e.position]), [
			["P3", "1 message after the passage"],
			["P2", "2 messages before the passage"],
			["P4", "4 messages after the passage"],
		]);
		assert.equal(examples[0]!.example.source, "Stewart 1.1, Example 2");
		assert.deepEqual(sessionWorkedExamples(chat("c1", messages), "t2"), []);
	});

	it("writes a node from imported notes without a session", () => {
		const built = buildStudySheetContext("n_note", {
			readNodes: () => [node("n_note", "Fator comum", [{ chatId: "src_1", messageId: "" }])],
			readChains: () => [],
			readSources: () => [{ id: "src_1", filePath: "notas/algebra.md", importedAt: "" }],
			getChat: () => null,
		})!;
		assert.equal(built.context.session, null);
		assert.equal(built.context.notesFile, "notas/algebra.md");
		assert.equal(built.sourceChatId, undefined);
		assert.equal(buildStudySheetContext("n_missing", { readNodes: () => [], readChains: () => [], readSources: () => [], getChat: () => null }), null);
	});

	it("offers no materials for a session without any", () => {
		assert.deepEqual(sessionMaterialChoices(chat("c1", messages.slice(0, 3)), "t2"), []);
	});
});

describe("the study sheet queue", () => {
	function harness(readyIds: string[] = []) {
		const ran: StudySheetJob[] = [];
		const gates: Array<() => void> = [];
		const signals: AbortSignal[] = [];
		const announced: Array<string | undefined> = [];
		const queue = createStudySheetQueue({
			load: async () => ({
				generateStudySheet: (job, signal) => {
					ran.push(job);
					signals.push(signal);
					return new Promise<void>((resolve) => gates.push(resolve));
				},
			}),
			hasReadySheet: (id) => readyIds.includes(id),
			announce: (id) => announced.push(id),
		});
		const release = async () => {
			await new Promise((resolve) => setImmediate(resolve));
			gates.shift()?.();
			await new Promise((resolve) => setImmediate(resolve));
		};
		return { queue, ran, signals, announced, release };
	}

	it("writes one sheet at a time, in order, skipping nodes that have one", async () => {
		const h = harness(["n_done"]);
		h.queue.enqueue(["n_a", "n_b", "n_done", "n_a"]);
		await new Promise((resolve) => setImmediate(resolve));
		assert.deepEqual(h.queue.state(), { activeNodeId: "n_a", queuedNodeIds: ["n_b"] });
		assert.equal(h.queue.statusOf("n_a"), "generating");
		assert.equal(h.queue.statusOf("n_b"), "queued");
		assert.equal(h.queue.statusOf("n_done"), null);
		await h.release();
		assert.deepEqual(h.queue.state(), { activeNodeId: "n_b", queuedNodeIds: [] });
		await h.release();
		await h.queue.idle();
		assert.deepEqual(h.ran.map((job) => job.nodeId), ["n_a", "n_b"]);
	});

	it("puts an opened node or a regeneration first, with its request", async () => {
		const h = harness(["n_done"]);
		h.queue.enqueue(["n_a", "n_b", "n_c"]);
		await new Promise((resolve) => setImmediate(resolve));
		h.queue.enqueue(["n_c"], { priority: true });
		h.queue.enqueue(["n_done"], { priority: true, force: true, instruction: "mais simples" });
		assert.deepEqual(h.queue.state().queuedNodeIds, ["n_done", "n_c", "n_b"]);
		await h.release();
		await h.release();
		await h.release();
		await h.release();
		await h.queue.idle();
		assert.deepEqual(h.ran.map((job) => [job.nodeId, job.force, job.instruction]), [
			["n_a", false, undefined], ["n_done", true, "mais simples"], ["n_c", false, undefined], ["n_b", false, undefined],
		]);
	});

	it("cancels the jobs of deleted nodes and aborts the running one", async () => {
		const h = harness();
		h.queue.enqueue(["n_a", "n_b", "n_c"]);
		await new Promise((resolve) => setImmediate(resolve));
		h.queue.cancel((id) => id === "n_a" || id === "n_b");
		assert.equal(h.signals[0]!.aborted, true);
		assert.deepEqual(h.queue.state().queuedNodeIds, ["n_c"]);
		await h.release();
		await h.release();
		await h.queue.idle();
		assert.deepEqual(h.ran.map((job) => job.nodeId), ["n_a", "n_c"]);
	});
});

describe("the study sheet trigger", () => {
	it("queues the nodes a session's extraction created, and nothing else", async () => {
		const queued: string[][] = [];
		const off = startStudySheetsTrigger({ subscribe, enqueue: async (ids) => { queued.push(ids); } });
		emit("graph-nodes-created", { chatId: "c1", nodeIds: ["n_a", "n_b"] });
		emit("turn-settled", { chatId: "c1" });
		emit("graph-nodes-created", { chatId: "c1", nodeIds: [] });
		off();
		emit("graph-nodes-created", { chatId: "c1", nodeIds: ["n_late"] });
		assert.deepEqual(queued, [["n_a", "n_b"]]);
	});
});

describe("the study sheets API", () => {
	beforeEach(() => {
		resetData();
		writeGraph([node("n_aa", "A"), node("n_bb", "B"), node("n_cc", "C")]);
	});

	function api() {
		const calls: Array<{ ids: readonly string[]; options: unknown }> = [];
		const queue = createStudySheetQueue({ load: () => new Promise(() => {}), hasReadySheet: (id) => store.readStudySheet(id)?.status === "ready", announce: () => {} });
		const enqueue = queue.enqueue;
		queue.enqueue = (ids, options) => { calls.push({ ids, options }); enqueue(ids, options); };
		return { http: createStudySheetsHttp({ queue: () => queue, getChat: () => null }), calls, queue };
	}

	function req(urlPath: string, opts: { method?: string; body?: unknown; header?: boolean; origin?: string | null } = {}): Request {
		const method = opts.method ?? "GET";
		const headers = new Headers();
		if (opts.origin !== null) headers.set("origin", opts.origin ?? "http://localhost:3000");
		if (opts.header !== false && method !== "GET") headers.set(STUDY_SHEET_HEADER, "1");
		if (opts.body !== undefined) headers.set("content-type", "application/json");
		return new Request(`http://localhost:3000${urlPath}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
	}

	it("refuses writes without the fork header or from another origin", async () => {
		const { http } = api();
		assert.equal((await http.generateResponse(req("/api/study-sheets/n_aa/generate", { method: "POST", body: {}, header: false }), "n_aa")).status, 403);
		assert.equal((await http.noteResponse(req("/api/study-sheets/n_aa/note", { method: "PUT", body: { text: "x" }, origin: "http://evil.test" }), "n_aa")).status, 403);
	});

	it("answers 404 for a node that is not in the graph", async () => {
		const { http } = api();
		assert.equal((await http.sheetResponse(req("/api/study-sheets/n_zz"), "n_zz")).status, 404);
		assert.equal((await http.sheetResponse(req("/api/study-sheets/settings"), "settings")).status, 404);
	});

	it("reports every node's status and counts the missing ones", async () => {
		store.writeStudySheet(ready("n_aa"));
		store.writeStudySheet({ ...ready("n_bb"), status: "error", content: undefined, error: "No model" } as never);
		const { http } = api();
		const body = await (await http.overviewResponse(req("/api/study-sheets"))).json();
		assert.deepEqual(body.statuses, { n_aa: "ready", n_bb: "error", n_cc: "missing" });
		assert.equal(body.missingCount, 2);
	});

	it("queues a sheet first, with a trimmed request; generate-missing queues the rest", async () => {
		const { http, calls } = api();
		const view = await (await http.generateResponse(req("/api/study-sheets/n_aa/generate", { method: "POST", body: { force: true, instruction: "  outro exemplo  " } }), "n_aa")).json();
		assert.deepEqual(calls[0], { ids: ["n_aa"], options: { priority: true, force: true, instruction: "outro exemplo" } });
		assert.equal(view.nodeId, "n_aa");
		await (await http.generateMissingResponse(req("/api/study-sheets/generate-missing", { method: "POST", body: {} }))).json();
		assert.deepEqual(calls[1]!.ids, ["n_bb", "n_cc"], "the node already queued is not counted as missing");
		assert.equal((await http.generateResponse(req("/api/study-sheets/n_aa/generate", { method: "POST", body: { force: "yes" } }), "n_aa")).status, 400);
	});

	it("saves the learner's notes and serves them with the sheet", async () => {
		store.writeStudySheet(ready("n_aa"));
		const { http } = api();
		const saved = await (await http.noteResponse(req("/api/study-sheets/n_aa/note", { method: "PUT", body: { text: "Em minhas palavras" } }), "n_aa")).json();
		assert.equal(saved.note.text, "Em minhas palavras");
		const view = await (await http.sheetResponse(req("/api/study-sheets/n_aa"), "n_aa")).json();
		assert.equal(view.status, "ready");
		assert.equal(view.note.text, "Em minhas palavras");
		assert.equal(view.sheet.content.explanation, "An explanation long enough to keep.");
		assert.deepEqual(view.materials, []);
	});

	it("reads and replaces the model override", async () => {
		const { http } = api();
		const put = await (await http.settingsResponse(req("/api/study-sheets/settings", { method: "PUT", body: { model: { provider: "anthropic", id: "claude-x" } } }))).json();
		assert.deepEqual(put.settings, { model: { provider: "anthropic", id: "claude-x" } });
		const cleared = await (await http.settingsResponse(req("/api/study-sheets/settings", { method: "PUT", body: { thinkingLevel: "high" } }))).json();
		assert.deepEqual(cleared.settings, { thinkingLevel: "high" });
		const got = await (await http.settingsResponse(req("/api/study-sheets/settings"))).json();
		assert.deepEqual(got.settings, { thinkingLevel: "high" });
	});
});
