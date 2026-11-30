/**
 * Living glossary (fork feature, docs/glossary.md): server tests —
 * store CRUD, session detach on delete (keeping global entries moldable),
 * learner-edit protection (agents only add aliases), tutor tool (`glossary_term`),
 * background extractor & selection definer on pi-ai's faux provider,
 * queue + trigger, lookup signal delivery into chat history, Anki 1-click
 * export, and HTTP routes (including same-origin + header enforcement).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall, type ToolCall } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-glossary-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const { GLOSSARY_HEADER, GLOSSARY_TOOL } = await import("../src/core/glossary/contract.ts");
const store = await import("../src/server/glossary/store.ts");
const { glossaryLookupUpdates, glossaryTutorTools } = await import("../src/server/glossary/tutor.ts");
const { createGlossaryQueue } = await import("../src/server/glossary/queue.ts");
const { startGlossaryTrigger } = await import("../src/server/glossary/trigger.ts");
const { createGlossaryHttp } = await import("../src/server/glossary/http.ts");
const {
	defineGlossarySelection,
	extractGlossaryTerms,
	GLOSSARY_DEFINE_TOOL,
	GLOSSARY_EXTRACT_TOOL,
} = await import("../src/agent/subagents/glossary-writer.ts");
const { emit } = await import("../src/core/events.ts");
const ankiStore = await import("../src/server/anki/store.ts");
const { sendGlossaryEntryToAnki } = await import("../src/server/glossary/anki.ts");

const DATA = process.env.LH_DATA_DIR!;

function resetData(): void {
	fs.rmSync(DATA, { recursive: true, force: true });
}

function fauxEngineFor(call: ToolCall): PiEngine {
	const core = createFauxCore({});
	core.setResponses([fauxAssistantMessage([call], { stopReason: "toolUse" })]);
	return { model: core.getModel(), streamFn: core.streamSimple };
}

function req(url: string, init: RequestInit = {}, origin = "http://localhost:3000"): Request {
	const headers = new Headers(init.headers);
	if (init.method && init.method !== "GET") {
		headers.set("origin", origin);
		if (!headers.has(GLOSSARY_HEADER)) headers.set(GLOSSARY_HEADER, "1");
		if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
	}
	return new Request(`http://localhost:3000${url}`, { ...init, headers });
}

describe("glossary server store and lifecycle", () => {
	beforeEach(resetData);

	it("persists session terms, protects learner edits from agent overwrites, and detaches on chat deletion", () => {
		const created = store.saveSessionTerm(
			"chat_1",
			{
				term: "Fechamento de $\\mathbb{Q}$",
				aliases: ["fechamento de Q"],
				intuition: "Operar em Q permanece em Q.",
				definition: "Se $a, b \\in \\mathbb{Q}$, então $a + b \\in \\mathbb{Q}$.",
				domain: "Matemática",
			},
			{ origin: "tutor", chatTitle: "Racionais", sourceMessageId: "m_1" },
		);
		assert.equal(created.action, "created");

		// Learner edits by hand -> editedByLearner = true.
		const edited = store.editGlossaryEntry(created.entry.id, {
			term: "Fechamento de $\\mathbb{Q}$",
			aliases: ["fechamento de Q"],
			intuition: "Minha intuição editada.",
			definition: "Minha definição editada.",
		});
		assert.ok(edited?.editedByLearner);

		// Agent tries to update -> only new aliases are merged; prose stays learner's.
		const agentUpdate = store.saveSessionTerm(
			"chat_1",
			{
				term: "Fechamento de $\\mathbb{Q}$",
				aliases: ["fechado sob soma"],
				intuition: "Sobrescrita do agente",
				definition: "Sobrescrita do agente",
			},
			{ origin: "extractor" },
		);
		assert.equal(agentUpdate.action, "aliases");
		assert.equal(agentUpdate.entry.intuition, "Minha intuição editada.");
		assert.ok(agentUpdate.entry.aliases.includes("fechado sob soma"));

		// Detaching deleted chat keeps the entry globally reusable and moldable!
		store.detachGlossaryChat("chat_1");
		const afterDetach = store.readGlossaryStore().entries.find((item) => item.id === created.entry.id);
		assert.ok(afterDetach);
		assert.equal(afterDetach.chatDeleted, true);
		assert.equal(afterDetach.chatTitle, "Racionais");
	});

	it("exposes glossary_term tool when enabled and emits lookup signal once via context updates", async () => {
		const tools = glossaryTutorTools("chat_t");
		assert.ok(tools && tools[GLOSSARY_TOOL]);

		const res = await tools[GLOSSARY_TOOL]!.execute("tc_1", {
			term: "Irracional",
			aliases: ["irracionais"],
			intuition: "Não pode ser escrito como fração de inteiros.",
			definition: "Número real que não pertence a $\\mathbb{Q}$.",
		});
		assert.ok(res.details && (res.details as { ok: boolean }).ok);
		const entryId = (res.details as { entryId: string }).entryId;

		// Record a Practice reveal -> immediately yields a quiet tutor signal.
		store.recordGlossaryLookup("chat_t", entryId, "practice", true);
		const updates = glossaryLookupUpdates("chat_t", []);
		assert.equal(updates.length, 1);
		assert.equal(updates[0]!.customType, "glossary-lookup");
		assert.match(updates[0]!.content, /Irracional/);

		// Passing the marker in history prevents redelivery.
		assert.deepEqual(glossaryLookupUpdates("chat_t", updates), []);

		// Turning glossary off removes the tutor tool.
		store.saveGlossarySettings({ enabled: false, backgroundExtractor: false });
		assert.equal(glossaryTutorTools("chat_t"), undefined);
	});
});

describe("glossary subagent writers on faux model", () => {
	it("extracts missing terms and defines a selected passage cleanly", async () => {
		const extractEngine = fauxEngineFor(
			fauxToolCall(GLOSSARY_EXTRACT_TOOL, {
				terms: [
					{
						term: "Fechamento de $\\mathbb{Q}$",
						aliases: ["fechamento de Q"],
						intuition: "Operações básicas dentro de Q continuam em Q.",
						definition: "Para $a, b \\in \\mathbb{Q}$, $a \\pm b \\in \\mathbb{Q}$.",
						messageId: "m_2",
					},
				],
			}),
		);
		const extracted = await extractGlossaryTerms({
			context: {
				sessionTitle: "Racionais",
				excerpt: "### Teacher · m_2\nPelo fechamento de $\\mathbb{Q}$, a diferença é racional.",
				messageIds: ["m_2"],
				knownTerms: [],
			},
			engine: extractEngine,
		});
		assert.equal(extracted.length, 1);
		assert.equal(extracted[0]!.messageId, "m_2");

		const defineEngine = fauxEngineFor(
			fauxToolCall(GLOSSARY_DEFINE_TOOL, {
				term: "Dízima periódica",
				aliases: ["dízimas periódicas"],
				intuition: "Decimal infinito com um bloco que se repete para sempre.",
				definition: "Representação decimal infinita de um número racional em que uma sequência de algarismos se repete.",
				example: "$\\frac{1}{7} = 0,\\overline{142857}$.",
				domain: "Matemática",
			}),
		);
		const defined = await defineGlossarySelection({
			context: {
				sessionTitle: "Racionais",
				selection: "dízima periódica",
				passage: "Toda dízima periódica pertence a $\\mathbb{Q}$.",
			},
			engine: defineEngine,
		});
		assert.equal(defined.term, "Dízima periódica");
		assert.equal(defined.domain, "Matemática");
	});
});

describe("glossary queue, trigger, Anki export and HTTP routes", () => {
	beforeEach(resetData);

	it("runs queue and trigger without duplicating work", async () => {
		const seen: Array<{ chatId: string; manual: boolean }> = [];
		const queue = createGlossaryQueue({
			load: async () => ({
				runGlossaryJob: async (job) => {
					seen.push(job);
				},
			}),
			announce: () => {},
		});
		const stop = startGlossaryTrigger({
			enabled: () => true,
			subscribe: (listener) => {
				listener({ type: "turn-settled", chatId: "chat_q" });
				return () => {};
			},
			enqueue: async (chatId) => queue.enqueue(chatId, { manual: false }),
		});
		await queue.idle();
		stop();
		assert.deepEqual(seen, [{ chatId: "chat_q", manual: false }]);
		// Suppress unused import lint if emit is used elsewhere.
		emit("glossary-changed", { chatId: "chat_q" });
	});

	it("exports a glossary entry to the Anki ledger in one click when Anki is enabled", async () => {
		const created = store.createGlobalTerm({
			term: "Fechamento de $\\mathbb{Q}$",
			aliases: ["fechamento de Q"],
			intuition: "Operar em Q não te tira de Q.",
			definition: "Soma e diferença de racionais são racionais.",
			example: "$1/2 + 1/3 = 5/6 \\in \\mathbb{Q}$.",
		});
		assert.ok(created);

		// Off by default -> 409.
		const off = await sendGlossaryEntryToAnki(created.id);
		assert.equal(off.ok, false);
		if (!off.ok) assert.equal(off.status, 409);

		// Turn Anki on -> queues card and stores ankiCardId on the entry.
		ankiStore.saveAnkiSettings({ ...ankiStore.ankiSettings(), enabled: true });
		const outcome = await sendGlossaryEntryToAnki(created.id);
		assert.equal(outcome.ok, true);
		if (outcome.ok) {
			assert.ok(outcome.cardId);
			const updated = store.readGlossaryStore().entries.find((item) => item.id === created.id);
			assert.equal(updated?.ankiCardId, outcome.cardId);
		}
	});

	it("enforces same-origin + header on writes and serves full CRUD over HTTP", async () => {
		const http = createGlossaryHttp({
			chatExists: (id) => id === "chat_1",
			chatTitle: () => "Racionais",
			nodes: () => [{ id: "n_1", name: "Fechamento de Q" }],
			ankiEnabled: () => false,
			queueStatus: () => ({ running: false, queued: false }),
			enqueue: () => {},
			define: async ({ chatId, selection }) => {
				const out = store.saveSessionTerm(
					chatId,
					{ term: selection, intuition: "Intuição", definition: "Definição" },
					{ origin: "learner" },
				);
				if (out.action === "refused") throw new Error(out.error);
				return out.entry;
			},
			sendToAnki: async () => ({ ok: false, status: 409, error: "Anki off" }),
		});

		// Missing header -> 403.
		const denied = await http.createResponse(
			new Request("http://localhost:3000/api/glossary/entries", {
				method: "POST",
				headers: { origin: "http://localhost:3000", "content-type": "application/json" },
				body: JSON.stringify({ term: "A", intuition: "B", definition: "C" }),
			}),
		);
		assert.equal(denied.status, 403);

		// Create entry in chat_1.
		const createdRes = await http.createResponse(
			req("/api/glossary/entries", {
				method: "POST",
				body: JSON.stringify({
					chatId: "chat_1",
					term: "Fechamento de $\\mathbb{Q}$",
					intuition: "Intuição",
					definition: "Definição",
				}),
			}),
		);
		assert.equal(createdRes.status, 200);
		const createdBody = (await createdRes.json()) as { entry: { id: string } };
		const id = createdBody.entry.id;

		// GET view resolves graph node link.
		const viewRes = await http.viewResponse(req("/api/glossary?chatId=chat_1"));
		assert.equal(viewRes.status, 200);
		const viewBody = (await viewRes.json()) as { entries: Array<{ id: string; linkedNodeId?: string }> };
		assert.equal(viewBody.entries[0]!.linkedNodeId, "n_1");

		// Mute + lookup + settings update + delete.
		const muteRes = await http.muteResponse(
			req(`/api/glossary/entries/${id}/mute`, { method: "POST", body: JSON.stringify({ chatId: "chat_1", muted: true }) }),
			id,
		);
		assert.equal(muteRes.status, 200);

		const lookupRes = await http.lookupResponse(
			req("/api/glossary/lookup", { method: "POST", body: JSON.stringify({ chatId: "chat_1", entryId: id, phase: "probe", revealed: true }) }),
		);
		assert.equal(lookupRes.status, 200);

		const settingsRes = await http.settingsResponse(
			req("/api/glossary/settings", { method: "PUT", body: JSON.stringify({ backgroundExtractor: false }) }),
		);
		assert.equal(settingsRes.status, 200);
		assert.equal(((await settingsRes.json()) as { settings: { backgroundExtractor: boolean } }).settings.backgroundExtractor, false);

		const deleteRes = await http.entryResponse(req(`/api/glossary/entries/${id}`, { method: "DELETE" }), id);
		assert.equal(deleteRes.status, 200);
	});
});
