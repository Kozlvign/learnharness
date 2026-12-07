/**
 * Mastery ledger (fork feature, docs/questions-and-mastery.md): server
 * tests — the backfill of the golden sessions, idempotent re-syncs, the
 * session signature watermark, an ungraded answer graded later, deleted
 * sessions, nodes and propositions, reset and rebuild, the off switch,
 * recorded (bank) evidence and regrades, torn lines, the replay cache, the
 * HTTP routes (same-origin + header) and the trigger.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { ChatRecord } from "../src/core/contracts/chat.ts";
import type { GraphChain, GraphNode } from "../src/core/contracts/graph.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { ServerEvent } from "../src/core/events.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-mastery-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const store = await import("../src/server/mastery/store.ts");
const { createMasteryHttp } = await import("../src/server/mastery/http.ts");
const { debouncedRunner, startMasteryTrigger } = await import("../src/server/mastery/trigger.ts");
const { MASTERY_HEADER } = await import("../src/core/mastery/contract.ts");
const { subscribe } = await import("../src/core/events.ts");

const DATA = process.env.LH_DATA_DIR!;
const GOLDEN = new URL("./fixtures/golden-data/", import.meta.url);
const TEACH_ID = "chat_mv27rrra_feff23b6";
const PRACTICE_ID = "chat_mv293wv5_10656952";

const golden = (id: string) => JSON.parse(fs.readFileSync(new URL(`chats/${id}.json`, GOLDEN), "utf8")) as ChatRecord;
const goldenNodes = (): GraphNode[] =>
	fs
		.readFileSync(new URL("graph/nodes.jsonl", GOLDEN), "utf8")
		.split("\n")
		.filter((line) => line.trim())
		.map((line) => JSON.parse(line) as GraphNode);

function resetData(): void {
	store.clearMasteryForTests();
	fs.rmSync(DATA, { recursive: true, force: true });
}

/** In-memory sources: sessions with signatures, and a graph. */
function fakeSources(chats: ChatRecord[] = [], nodes: GraphNode[] = [], chains: GraphChain[] = []) {
	const files = new Map(chats.map((rec) => [rec.id, { rec, sig: "1" }]));
	const graph = { nodes, chains, sig: "g1" };
	const sources: import("../src/server/mastery/store.ts").MasterySources = {
		listChatFiles: () => [...files].map(([id, entry]) => ({ id, signature: entry.sig })),
		getChat: (id) => files.get(id)?.rec ?? null,
		readGraph: () => ({ nodes: graph.nodes, chains: graph.chains }),
		graphSignature: () => graph.sig,
		dayStartHour: () => 4,
	};
	return {
		sources,
		files,
		graph,
		/** Replace a session's record and bump its signature. */
		put(rec: ChatRecord) {
			const prior = files.get(rec.id);
			files.set(rec.id, { rec, sig: String(Number(prior?.sig ?? "0") + 1) });
		},
	};
}

/** Collect `mastery-changed` announcements while `fn` runs. */
function announcements(fn: () => void): number {
	let count = 0;
	const stop = subscribe((event: ServerEvent) => {
		if (event.type === "mastery-changed") count += 1;
	});
	try {
		fn();
	} finally {
		stop();
	}
	return count;
}

// ── a small synthetic teach session ─────────────────────────────────────────

let seq = 0;
function assistantCall(id: string, name: string, args: Record<string, unknown>, timestamp: number): LhMessage {
	return {
		id: `msg_${++seq}`,
		role: "assistant",
		content: [{ type: "toolCall", id, name, arguments: args }],
		api: "faux",
		provider: "faux",
		model: "faux",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason: "toolUse",
		timestamp,
	} as unknown as LhMessage;
}
function toolResult(id: string, name: string, details: unknown, timestamp: number): LhMessage {
	return { id: `msg_${++seq}`, role: "toolResult", toolCallId: id, toolName: name, content: [{ type: "text", text: "ok" }], details, isError: false, timestamp } as unknown as LhMessage;
}
function answered(id: string, nodeId: string, details: unknown, timestamp: number, name = "quiz"): LhMessage[] {
	return [assistantCall(id, name, { type: "check", nodeId, question: `Q ${id}` }, timestamp), toolResult(id, name, details, timestamp + 1000)];
}
function teachRecord(id: string, nodeIds: string[], messages: LhMessage[], createdAt = "2026-11-01T00:00:00.000Z"): ChatRecord {
	return {
		id,
		title: `Session ${id}`,
		createdAt,
		updatedAt: createdAt,
		messages,
		tree: { nodes: nodeIds.map((node) => ({ id: node, title: node.toUpperCase() })), edges: nodeIds.slice(1).map((to, index) => ({ from: nodeIds[index]!, to })), version: 1 },
	} as unknown as ChatRecord;
}

const T = Date.parse("2026-11-10T12:00:00.000Z");

// ── the store ────────────────────────────────────────────────────────────────

describe("mastery store: backfill and sync", () => {
	beforeEach(resetData);

	it("backfills the golden sessions: three events, the whole plan and the proposition", () => {
		const fake = fakeSources([golden(TEACH_ID), golden(PRACTICE_ID)], goldenNodes());
		let result: ReturnType<typeof store.syncMastery> | undefined;
		const announced = announcements(() => {
			result = store.syncMastery({}, fake.sources);
		});
		assert.deepEqual(result, { added: 3, replaced: 0, folded: 2, changed: true });
		assert.equal(announced, 1);
		assert.equal(store.readMasteryEvents().length, 3);

		const view = store.masterySnapshot(fake.sources);
		assert.equal(view.states.get(`plan:${TEACH_ID}:transition`)?.stage, "attempted");
		assert.equal(view.states.get(`plan:${TEACH_ID}:four`)?.stage, "not_started", "an ungraded answer only counts");
		assert.equal(view.states.get(`plan:${TEACH_ID}:four`)?.counts.ungraded, 1);
		assert.equal(view.states.get("graph:n_9b19474daaf7")?.stage, "attempted", "one recall problem (0.75 points) stays short of familiar (1.0)");
		assert.equal(Object.values(view.entities).filter((entity) => entity.kind === "plan").length, golden(TEACH_ID).tree!.nodes.length);
		assert.equal(view.entities["graph:n_9b19474daaf7"]?.kind, "graph");
		assert.ok(view.dag.prerequisites.size > 0, "the plan's edges reach the DAG");

		const info = store.readMasterySyncInfo();
		assert.ok(info.backfilledAt && info.lastSyncAt);
		assert.equal(info.ingestSince, null);
	});

	it("re-syncing is idempotent; only changed sessions are folded again", () => {
		const fake = fakeSources([golden(TEACH_ID), golden(PRACTICE_ID)], goldenNodes());
		store.syncMastery({}, fake.sources);
		const lines = () => fs.readFileSync(path.join(DATA, "mastery", "events.jsonl"), "utf8").split("\n").filter(Boolean).length;
		assert.equal(lines(), 3);

		let again: ReturnType<typeof store.syncMastery> | undefined;
		assert.equal(announcements(() => (again = store.syncMastery({}, fake.sources))), 0);
		assert.deepEqual(again, { added: 0, replaced: 0, folded: 0, changed: false });

		assert.deepEqual(store.syncMastery({ force: true }, fake.sources), { added: 0, replaced: 0, folded: 2, changed: false });
		fake.put(golden(TEACH_ID));
		assert.equal(store.syncMastery({}, fake.sources).folded, 1, "a new signature folds that session only");
		assert.equal(lines(), 3, "nothing appended");
	});

	it("an ungraded answer graded later replaces its evidence; graded evidence is final", () => {
		const fake = fakeSources([teachRecord("chat_g", ["a", "b"], answered("x", "a", { text: "recall" }, T, "explain"))]);
		store.syncMastery({}, fake.sources);
		assert.equal(store.readMasteryEvents()[0]?.outcome, "ungraded");

		fake.put(teachRecord("chat_g", ["a", "b"], answered("x", "a", { correct: true }, T, "explain")));
		assert.deepEqual(store.syncMastery({}, fake.sources), { added: 0, replaced: 1, folded: 1, changed: true });
		assert.deepEqual(store.readMasteryEvents().map((event) => event.outcome), ["correct"]);

		fake.put(teachRecord("chat_g", ["a", "b"], answered("x", "a", { correct: false }, T, "explain")));
		assert.equal(store.syncMastery({}, fake.sources).replaced, 0);
		assert.deepEqual(store.readMasteryEvents().map((event) => event.outcome), ["correct"]);
	});

	it("record_check_verdict replaces an earlier ungraded explain event with zero duplicates", () => {
		const initial = answered("exp_1", "a", { text: "my answer" }, T, "explain");
		const fake = fakeSources([teachRecord("chat_v", ["a"], initial)]);
		store.syncMastery({}, fake.sources);
		assert.equal(store.readMasteryEvents().length, 1);
		assert.equal(store.readMasteryEvents()[0]?.outcome, "ungraded");

		const withVerdict = [
			...initial,
			{
				role: "toolResult",
				toolCallId: "v_1",
				toolName: "record_check_verdict",
				content: [{ type: "text", text: "Recorded verdict" }],
				details: { ok: true, toolCallId: "exp_1", verdict: "correct" },
				isError: false,
				timestamp: T + 5000,
			},
		] as unknown as ChatRecord["messages"];
		fake.put(teachRecord("chat_v", ["a"], withVerdict));
		const syncRes = store.syncMastery({}, fake.sources);
		assert.equal(syncRes.added, 0);
		assert.equal(syncRes.replaced, 1);
		assert.equal(store.readMasteryEvents().length, 1, "no duplicate ungraded event left behind");
		assert.equal(store.readMasteryEvents()[0]?.outcome, "correct");
	});

	it("heals legacy :verdict lines on disk by collapsing them onto the ungraded event key", () => {
		const eventsPath = path.join(DATA, "mastery", "events.jsonl");
		fs.mkdirSync(path.dirname(eventsPath), { recursive: true });
		const at = new Date(T).toISOString();
		const lines = [
			JSON.stringify({
				id: "me_old_1",
				dedupeKey: "teach:chat_legacy:call_1",
				at,
				recordedAt: at,
				source: "teach",
				entityKeys: ["plan:chat_legacy:a"],
				outcome: "ungraded",
				mixedContext: false,
			}),
			JSON.stringify({
				id: "me_old_2",
				dedupeKey: "teach:chat_legacy:call_1:verdict",
				at,
				recordedAt: at,
				source: "teach",
				entityKeys: ["plan:chat_legacy:a"],
				outcome: "correct",
				mixedContext: false,
				rung: 4,
			}),
		];
		fs.writeFileSync(eventsPath, `${lines.join("\n")}\n`, "utf8");
		store.clearMasteryCacheForTests();
		const events = store.readMasteryEvents();
		assert.equal(events.length, 1, "legacy :verdict replaces its ungraded twin");
		assert.equal(events[0]?.dedupeKey, "teach:chat_legacy:call_1");
		assert.equal(events[0]?.outcome, "correct");
	});

	it("a session that cannot be read is retried on the next sync", () => {
		const fake = fakeSources([teachRecord("chat_r", ["a"], answered("x", "a", { correct: true }, T))]);
		const getChat = fake.sources.getChat;
		fake.sources.getChat = () => {
			throw new Error("locked");
		};
		const original = console.error;
		console.error = () => {};
		try {
			assert.equal(store.syncMastery({}, fake.sources).folded, 0);
		} finally {
			console.error = original;
		}
		fake.sources.getChat = getChat;
		assert.equal(store.syncMastery({}, fake.sources).added, 1);
	});

	it("a deleted session keeps its history; its untouched nodes go", () => {
		const fake = fakeSources([teachRecord("chat_d", ["a", "b", "c"], answered("x", "b", { correct: false }, T))]);
		store.syncMastery({}, fake.sources);
		fake.files.delete("chat_d");
		assert.equal(store.syncMastery({}, fake.sources).changed, true);
		const view = store.masterySnapshot(fake.sources);
		assert.deepEqual(Object.keys(view.entities), ["plan:chat_d:b"]);
		assert.equal(view.entities["plan:chat_d:b"]?.missing, "chat-deleted");
		assert.equal(view.entities["plan:chat_d:b"]?.title, "B", "the title survives");
		assert.equal(view.events.length, 1);
		assert.equal(view.states.get("plan:chat_d:b")?.stage, "attempted");
	});

	it("a node removed from the plan keeps its history; an untouched one goes; a returning one is restored", () => {
		const fake = fakeSources([teachRecord("chat_n", ["a", "b", "c"], answered("x", "b", { correct: true }, T))]);
		store.syncMastery({}, fake.sources);
		fake.put(teachRecord("chat_n", ["a"], answered("x", "b", { correct: true }, T)));
		store.syncMastery({}, fake.sources);
		let entities = store.masterySnapshot(fake.sources).entities;
		assert.deepEqual(Object.keys(entities).sort(), ["plan:chat_n:a", "plan:chat_n:b"]);
		assert.equal(entities["plan:chat_n:b"]?.missing, "node-removed");
		fake.put(teachRecord("chat_n", ["a", "b"], answered("x", "b", { correct: true }, T)));
		store.syncMastery({}, fake.sources);
		entities = store.masterySnapshot(fake.sources).entities;
		assert.equal(entities["plan:chat_n:b"]?.missing, undefined);
	});

	it("a proposition renamed is refreshed; a deleted one keeps its history", () => {
		const practice = golden(PRACTICE_ID);
		const nodes = goldenNodes();
		const fake = fakeSources([practice], nodes);
		store.syncMastery({}, fake.sources);
		fake.graph.nodes = nodes.map((node) => (node.id === "n_9b19474daaf7" ? { ...node, name: "Renamed" } : node));
		fake.graph.sig = "g2";
		store.syncMastery({}, fake.sources);
		assert.equal(store.masterySnapshot(fake.sources).entities["graph:n_9b19474daaf7"]?.title, "Renamed");
		fake.graph.nodes = nodes.filter((node) => node.id !== "n_9b19474daaf7");
		fake.graph.sig = "g3";
		store.syncMastery({}, fake.sources);
		const entity = store.masterySnapshot(fake.sources).entities["graph:n_9b19474daaf7"];
		assert.equal(entity?.missing, "proposition-deleted");
		assert.equal(entity?.title, "Renamed");
	});

	it("turned off, only a manual sync folds", () => {
		const fake = fakeSources([teachRecord("chat_o", ["a"], answered("x", "a", { correct: true }, T))]);
		store.saveMasterySettings({ enabled: false });
		assert.deepEqual(store.syncMastery({}, fake.sources), { added: 0, replaced: 0, folded: 0, changed: false });
		assert.equal(store.syncMastery({ manual: true }, fake.sources).added, 1);
	});
});

describe("mastery store: reset", () => {
	beforeEach(resetData);

	it("a reset clears the ledger and imports only work done after it", () => {
		const fake = fakeSources([teachRecord("chat_z", ["a", "b"], answered("x", "a", { correct: true }, T))]);
		store.syncMastery({}, fake.sources);
		assert.equal(store.readMasteryEvents().length, 1);
		store.resetMastery({}, fake.sources);
		assert.equal(store.readMasteryEvents().length, 0, "old evidence is not imported again");
		assert.ok(store.readMasterySyncInfo().ingestSince);
		assert.equal(Object.keys(store.masterySnapshot(fake.sources).entities).length, 2, "the plan's nodes are still listed");

		const later = Date.now() + 60_000;
		fake.put(teachRecord("chat_z", ["a", "b"], [...answered("x", "a", { correct: true }, T), ...answered("y", "b", { correct: true }, later)]));
		store.syncMastery({}, fake.sources);
		assert.deepEqual(store.readMasteryEvents().map((event) => event.ref?.callId), ["y"]);
	});

	it("a rebuild re-imports every live session", () => {
		const fake = fakeSources([teachRecord("chat_z", ["a"], answered("x", "a", { correct: true }, T))]);
		store.syncMastery({}, fake.sources);
		let announced = 0;
		announced = announcements(() => store.resetMastery({ rebuild: true }, fake.sources));
		assert.equal(announced, 1);
		assert.equal(store.readMasteryEvents().length, 1);
		assert.equal(store.readMasterySyncInfo().ingestSince, null);
	});
});

describe("mastery store: recorded evidence and the replay", () => {
	beforeEach(resetData);

	const draft = (outcome: "correct" | "incorrect", at = "2026-11-10T10:00:00.000Z") => ({
		dedupeKey: "questions:q1:attempt1",
		at,
		source: "questions" as const,
		entityKeys: ["graph:n_a"],
		outcome,
		mixedContext: true,
	});

	it("records bank evidence; the same dedupe key regrades it; invalid drafts are dropped", () => {
		const announced = announcements(() => {
			assert.equal(store.recordMasteryEvents([draft("incorrect")]).length, 1);
		});
		assert.equal(announced, 1);
		store.recordMasteryEvents([draft("correct"), { ...draft("correct"), dedupeKey: "", entityKeys: ["bad key"] }]);
		assert.deepEqual(store.readMasteryEvents().map((event) => event.outcome), ["correct"]);
		const fresh = (store.recordMasteryEvents([], { announce: false }));
		assert.deepEqual(fresh, []);
	});

	it("skips a torn line, and the next append starts on a line of its own", () => {
		store.recordMasteryEvents([draft("incorrect")]);
		// A write cut off mid-line (a crash): no trailing newline.
		fs.appendFileSync(path.join(DATA, "mastery", "events.jsonl"), '{"id":"torn",');
		assert.equal(store.readMasteryEvents().length, 1);
		store.recordMasteryEvents([{ ...draft("correct"), dedupeKey: "questions:q2:attempt1" }]);
		assert.equal(store.readMasteryEvents().length, 2);
		store.clearMasteryCacheForTests();
		assert.deepEqual(store.readMasteryEvents().map((event) => event.dedupeKey), ["questions:q1:attempt1", "questions:q2:attempt1"]);
	});

	it("caches the replay until the ledger changes, and saves it", async () => {
		const fake = fakeSources();
		store.recordMasteryEvents([draft("correct")]);
		const first = store.masterySnapshot(fake.sources);
		assert.equal(store.masterySnapshot(fake.sources), first);
		store.recordMasteryEvents([{ ...draft("correct", "2026-11-11T10:00:00.000Z"), dedupeKey: "questions:q2:attempt1" }]);
		const second = store.masterySnapshot(fake.sources);
		assert.notEqual(second, first);
		assert.equal(second.events.length, 2);
		// snapshot.json is written off the request path; flush it now.
		await store.flushMasterySnapshot();
		const saved = JSON.parse(fs.readFileSync(path.join(DATA, "mastery", "snapshot.json"), "utf8")) as { eventCount: number };
		assert.equal(saved.eventCount, 2);
	});

	it("reads the golden data dir through the default sources", () => {
		fs.mkdirSync(DATA, { recursive: true });
		fs.cpSync(new URL("chats/", GOLDEN), path.join(DATA, "chats"), { recursive: true });
		fs.cpSync(new URL("graph/", GOLDEN), path.join(DATA, "graph"), { recursive: true });
		const result = store.syncMastery();
		assert.equal(result.added, 3);
		assert.equal(store.masterySnapshot().states.get("graph:n_9b19474daaf7")?.stage, "attempted");
	});

	it("passes DAG centrality and calibration into readPlanNodeMastery", () => {
		const fake = fakeSources([golden(TEACH_ID)], goldenNodes());
		store.syncMastery({}, fake.sources);
		const byNode = store.readPlanNodeMastery(TEACH_ID, fake.sources);
		assert.ok(byNode.size > 0);
		for (const view of byNode.values()) {
			assert.ok(view.centrality, `expected centrality on ${view.key}`);
		}
	});
});

// ── HTTP ─────────────────────────────────────────────────────────────────────

function req(url: string, init: RequestInit = {}, origin = "http://localhost:3000"): Request {
	const headers = new Headers(init.headers);
	if (init.method && init.method !== "GET") {
		headers.set("origin", origin);
		if (!headers.has(MASTERY_HEADER)) headers.set(MASTERY_HEADER, "1");
		if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
	}
	return new Request(`http://localhost:3000${url}`, { ...init, headers });
}

describe("mastery HTTP", () => {
	beforeEach(resetData);

	const NOW = Date.parse("2026-11-12T12:00:00.000Z");
	const setup = () => {
		const fake = fakeSources([golden(TEACH_ID), golden(PRACTICE_ID)], goldenNodes());
		const http = createMasteryHttp({
			sync: () => store.syncMastery({}, fake.sources),
			snapshot: () => store.masterySnapshot(fake.sources),
			now: () => NOW,
			backfill: ({ force }) => store.syncMastery({ manual: true, force }, fake.sources),
			reset: ({ rebuild }) => store.resetMastery({ rebuild }, fake.sources),
		});
		return { fake, http };
	};

	it("the overview backfills on first read and filters by kind and session", async () => {
		const { http } = setup();
		const response = await http.overviewResponse(req("/api/mastery/overview"));
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("cache-control"), "no-store");
		const body = (await response.json()) as { settings: { enabled: boolean }; eventCount: number; entities: Array<{ key: string; stage: string }>; counts: Record<string, Record<string, number>> };
		assert.equal(body.settings.enabled, true);
		assert.equal(body.eventCount, 3);
		assert.equal(body.counts.graph?.attempted, 1);
		assert.equal(body.entities.find((entity) => entity.key === `plan:${TEACH_ID}:transition`)?.stage, "attempted");

		const graphOnly = (await (await http.overviewResponse(req("/api/mastery/overview?kind=graph"))).json()) as { entities: unknown[] };
		assert.equal(graphOnly.entities.length, 1);
		const session = (await (await http.overviewResponse(req(`/api/mastery/overview?chatId=${TEACH_ID}`))).json()) as { entities: Array<{ chatId?: string }> };
		assert.ok(session.entities.every((entity) => entity.chatId === TEACH_ID));
		assert.equal((await http.overviewResponse(req("/api/mastery/overview?kind=nope"))).status, 400);
		assert.equal((await http.overviewResponse(req("/api/mastery/overview?chatId=../x"))).status, 400);
	});

	it("reads refuse other origins", async () => {
		const { http } = setup();
		assert.equal((await http.overviewResponse(req("/api/mastery/overview", { headers: { origin: "http://evil.test" } }))).status, 403);
		assert.equal((await http.timelineResponse(req("/api/mastery/timeline", { headers: { "sec-fetch-site": "cross-site" } }))).status, 403);
	});

	it("one entity's history, by its encoded key", async () => {
		const { http } = setup();
		const key = `plan:${TEACH_ID}:transition`;
		const response = await http.entityResponse(req(`/api/mastery/entity/${encodeURIComponent(key)}`), encodeURIComponent(key));
		assert.equal(response.status, 200);
		const body = (await response.json()) as { entity: { stage: string; title: string }; events: Array<{ outcome: string }>; transitions: unknown[]; prerequisites: unknown[]; dependents: unknown[] };
		assert.equal(body.entity.stage, "attempted");
		assert.deepEqual(body.events.map((event) => event.outcome), ["incorrect"]);
		assert.equal(body.transitions.length, 1);
		assert.ok(body.prerequisites.length + body.dependents.length > 0);
		assert.equal((await http.entityResponse(req("/api/mastery/entity/x"), "plan:chat_nope:zzz")).status, 404);
		assert.equal((await http.entityResponse(req("/api/mastery/entity/x"), "nonsense")).status, 400);
		assert.equal((await http.entityResponse(req("/api/mastery/entity/x"), "%E0%A4%A")).status, 400);
		assert.equal((await http.entityResponse(req(`/api/mastery/entity/x?limit=0`), encodeURIComponent(key))).status, 400);
	});

	it("the timeline lists transitions and validates its query", async () => {
		const { http } = setup();
		const body = (await (await http.timelineResponse(req("/api/mastery/timeline?days=3650"))).json()) as {
			transitions: Array<{ entityKey: string; direction: string; title: string; label?: string }>;
			series: unknown[];
			calibration: unknown;
		};
		assert.deepEqual(body.transitions.map((transition) => transition.direction).sort(), ["up", "up"]);
		assert.ok(body.transitions.every((transition) => transition.title && transition.label));
		assert.equal(body.series.length, 12);
		const down = (await (await http.timelineResponse(req("/api/mastery/timeline?days=3650&direction=down"))).json()) as { transitions: unknown[] };
		assert.equal(down.transitions.length, 0);
		for (const query of ["direction=sideways", "days=0", "weeks=200", "limit=x"]) {
			assert.equal((await http.timelineResponse(req(`/api/mastery/timeline?${query}`))).status, 400, query);
		}
	});

	it("writes need the header and the same origin", async () => {
		const { http } = setup();
		assert.equal((await http.backfillResponse(req("/api/mastery/backfill", { method: "POST", headers: { [MASTERY_HEADER]: "0" } }))).status, 403);
		assert.equal((await http.backfillResponse(req("/api/mastery/backfill", { method: "POST" }, "http://evil.test"))).status, 403);
		assert.equal((await http.resetResponse(req("/api/mastery/reset", { method: "DELETE", headers: { [MASTERY_HEADER]: "0" } }))).status, 403);
		assert.equal((await http.settingsResponse(req("/api/mastery/settings", { method: "PATCH", body: "{}" }, "http://evil.test"))).status, 403);
	});

	it("backfill folds now; a rebuild starts over; off, it is refused", async () => {
		const { http } = setup();
		const response = await http.backfillResponse(req("/api/mastery/backfill", { method: "POST" }));
		assert.equal(response.status, 200);
		const body = (await response.json()) as { result: { added: number }; eventCount: number };
		assert.equal(body.result.added, 3);
		assert.equal(body.eventCount, 3);
		const rebuilt = (await (await http.backfillResponse(req("/api/mastery/backfill", { method: "POST", body: JSON.stringify({ rebuild: true }) }))).json()) as { result: { added: number } };
		assert.equal(rebuilt.result.added, 3);
		assert.equal((await http.backfillResponse(req("/api/mastery/backfill", { method: "POST", body: "[1]" }))).status, 400);
		assert.equal((await http.backfillResponse(req("/api/mastery/backfill", { method: "POST", body: "x", headers: { "content-type": "text/plain" } }))).status, 415);
		store.saveMasterySettings({ enabled: false });
		assert.equal((await http.backfillResponse(req("/api/mastery/backfill", { method: "POST" }))).status, 409);
	});

	it("settings read and save; reset clears the ledger", async () => {
		const { http } = setup();
		assert.deepEqual(await (await http.settingsResponse(req("/api/mastery/settings"))).json(), { settings: { enabled: true } });
		assert.equal((await http.settingsResponse(req("/api/mastery/settings", { method: "PATCH", body: JSON.stringify({ enabled: "no" }) }))).status, 400);
		let saved: unknown;
		const announced = await (async () => {
			let count = 0;
			const stop = subscribe((event: ServerEvent) => {
				if (event.type === "mastery-changed") count += 1;
			});
			saved = await (await http.settingsResponse(req("/api/mastery/settings", { method: "PATCH", body: JSON.stringify({ enabled: false }) }))).json();
			stop();
			return count;
		})();
		assert.deepEqual(saved, { settings: { enabled: false } });
		assert.equal(announced, 1);
		assert.equal(store.readMasterySettings().enabled, false);

		store.saveMasterySettings({ enabled: true });
		await http.overviewResponse(req("/api/mastery/overview"));
		assert.equal(store.readMasteryEvents().length, 3);
		const reset = await http.resetResponse(req("/api/mastery/reset", { method: "DELETE" }));
		assert.equal(reset.status, 200);
		const body = (await reset.json()) as { ok: boolean; sync: { ingestSince: string | null } };
		assert.equal(body.ok, true);
		assert.ok(body.sync.ingestSince);
		assert.equal(store.readMasteryEvents().length, 0);
	});
});

// ── the trigger ──────────────────────────────────────────────────────────────

describe("mastery trigger", () => {
	it("schedules a sync after turns, record writes and session-list changes, while on", () => {
		let listener: ((event: ServerEvent) => void) | null = null;
		let enabled = true;
		let scheduled = 0;
		const stop = startMasteryTrigger({
			subscribe: (fn) => {
				listener = fn;
				return () => {
					listener = null;
				};
			},
			enabled: () => enabled,
			schedule: () => {
				scheduled += 1;
			},
		});
		const fire = (type: string) => listener?.({ type, chatId: "chat_1" } as unknown as ServerEvent);
		fire("turn-settled");
		fire("record-changed");
		fire("chats-changed");
		fire("mastery-changed");
		fire("glossary-changed");
		assert.equal(scheduled, 3);
		enabled = false;
		fire("turn-settled");
		assert.equal(scheduled, 3);
		stop();
		assert.equal(listener, null);
	});

	it("a debounced runner runs once after a burst", async () => {
		let runs = 0;
		const runner = debouncedRunner(() => {
			runs += 1;
		}, 20);
		runner.schedule();
		runner.schedule();
		runner.schedule();
		await new Promise((resolve) => setTimeout(resolve, 80));
		assert.equal(runs, 1);
		runner.schedule();
		runner.cancel();
		await new Promise((resolve) => setTimeout(resolve, 50));
		assert.equal(runs, 1);
	});
});
