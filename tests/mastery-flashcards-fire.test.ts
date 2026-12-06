/**
 * Flashcards ↔ the mastery ledger (fork, docs/questions-and-mastery.md,
 * "Flashcards"): reviews as evidence, leeches, the multi-level implicit
 * credit sent back to the plugin, and the store's and trigger's part.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { GraphChain, GraphNode } from "../src/core/contracts/graph.ts";
import type { MasteryEvent, MasteryEventDraft } from "../src/core/mastery/contract.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-flashcards-fire-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const fire = await import("../src/server/mastery/flashcards-bridge.ts");
const engine = await import("../src/core/mastery/engine.ts");
const dag = await import("../src/core/mastery/dag.ts");
const bridge = await import("../src/core/mastery/bridge.ts");
const views = await import("../src/core/mastery/views.ts");
const store = await import("../src/server/mastery/store.ts");
const { startMasteryTrigger } = await import("../src/server/mastery/trigger.ts");

const DATA = process.env.LH_DATA_DIR!;
const T0 = Date.parse("2026-11-10T12:00:00.000Z");
const H = 3_600_000;
const D = 24 * H;
const iso = (ms: number) => new Date(ms).toISOString();

let seq = 0;
function ev(entityKeys: string[], at: number, partial: Partial<MasteryEvent> = {}): MasteryEvent {
	seq += 1;
	return {
		id: `e${String(seq).padStart(4, "0")}`,
		dedupeKey: `d${seq}`,
		at: iso(at),
		recordedAt: iso(at),
		source: "questions",
		entityKeys,
		outcome: "correct",
		mixedContext: false,
		ref: { questionId: `q${seq}` },
		...partial,
	};
}
const strong = (keys: string[], at: number, partial: Partial<MasteryEvent> = {}) => ev(keys, at, { format: "open", rung: 4, confidence: 90, ...partial });
const card = (key: string, at: number, outcome: MasteryEvent["outcome"], cueId = "cue1") =>
	ev([key], at, { source: "flashcards", outcome, mixedContext: true, ref: { cueId }, ...(outcome === "incorrect" ? { missClass: "cue" as const } : {}) });
const draftOf = ({ id: _id, recordedAt: _r, ...draft }: MasteryEvent): MasteryEventDraft => draft;

// ─── reviews → evidence ─────────────────────────────────────────────────────

describe("flashcard reviews as evidence", () => {
	const data = fire.parseFlashcardsData(
		{
			reviews: [
				{ id: "r1", propositionId: "p1", cueId: "c1", rating: 1, at: T0 },
				{ id: "r2", propositionId: "p1", cueId: "c1", rating: 2, at: T0 + H },
				{ id: "r3", propositionId: "p1", rating: 3, at: T0 + 2 * H },
				{ id: "r4", propositionId: "p1", rating: 4, at: T0 + 3 * H },
				{ id: "r5", propositionId: "file:abc", rating: 4, at: T0 },
				{ id: "r6", propositionId: "p2", rating: 9, at: T0 },
				{ id: "", propositionId: "p1", rating: 3, at: T0 },
				{ id: "r7", propositionId: "p1", rating: 3, at: "yesterday" },
				null,
			],
			propositions: { p1: { origin: "graph", name: "Chain rule" }, "file:abc": { origin: "file", name: "From a file" }, p2: { origin: "graph" } },
		},
		"sig",
	);

	it("reads the well-formed reviews only", () => {
		assert.deepEqual(data.reviews.map((r) => r.id), ["r1", "r2", "r3", "r4", "r5", "r6"]);
		assert.equal(fire.parseFlashcardsData("nonsense", "x").reviews.length, 0);
	});

	it("maps Again to a cue miss, Hard to a partial, Good and Easy to a success, graph cards only", () => {
		const drafts = fire.flashcardMasteryEvents(data);
		assert.deepEqual(
			drafts.map((d) => `${d.dedupeKey}:${d.outcome}:${d.missClass ?? "-"}:${d.ref?.cueId ?? "-"}`),
			["flashcard:r1:incorrect:cue:c1", "flashcard:r2:partial:-:c1", "flashcard:r3:correct:-:-", "flashcard:r4:correct:-:-"],
		);
		for (const d of drafts) {
			assert.equal(d.source, "flashcards");
			assert.equal(d.mixedContext, true);
			assert.deepEqual(d.entityKeys, ["graph:p1"]);
			assert.equal(d.label, "Chain rule");
		}
		assert.equal(drafts[0]!.at, iso(T0));
	});
});

// ─── leeches ─────────────────────────────────────────────────────────────────

describe("leeches", () => {
	const key = "graph:p1";

	it("two Again in a row on one cue make a leech; another rating breaks the run", () => {
		const broken = engine.replayMastery([card(key, T0, "incorrect"), card(key, T0 + D, "partial"), card(key, T0 + 2 * D, "incorrect")]).states.get(key)!;
		assert.equal(broken.leechAt, null);
		const state = engine.replayMastery([card(key, T0, "incorrect"), card(key, T0 + D, "incorrect")]).states.get(key)!;
		assert.equal(state.leechAt, iso(T0 + D));
		assert.equal(state.leechCount, 2);
	});

	it("three Again within 14 days, on any cues, make a leech; older lapses fall out", () => {
		const spread = engine.replayMastery([card(key, T0, "incorrect", "a"), card(key, T0 + 20 * D, "incorrect", "b"), card(key, T0 + 21 * D, "incorrect", "c")]).states.get(key)!;
		assert.equal(spread.leechAt, null, "the first lapse is outside the window");
		const close = engine.replayMastery([card(key, T0, "incorrect", "a"), card(key, T0 + 3 * D, "incorrect", "b"), card(key, T0 + 6 * D, "incorrect", "c")]).states.get(key)!;
		assert.equal(close.leechCount, 3);
	});

	it("two independent successes elsewhere, or two spaced Good, clear it", () => {
		const leech = [card(key, T0, "incorrect"), card(key, T0 + H, "incorrect")];
		const elsewhere = engine.replayMastery([...leech, strong([key], T0 + D), strong([key], T0 + 2 * D)]).states.get(key)!;
		assert.equal(elsewhere.leechAt, null);
		const sameDay = engine.replayMastery([...leech, card(key, T0 + D, "correct"), card(key, T0 + D + H, "correct")]).states.get(key)!;
		assert.ok(sameDay.leechAt, "two Good on one day are not spaced");
		const spaced = engine.replayMastery([...leech, card(key, T0 + D, "correct"), card(key, T0 + 3 * D, "correct")]).states.get(key)!;
		assert.equal(spaced.leechAt, null);
	});
});

// ─── evidence → cards ────────────────────────────────────────────────────────

describe("implicit credit requests", () => {
	it("earn: an independent, non-guessed R3+ success outside flashcards", () => {
		assert.equal(fire.earnsImplicitCredit(strong(["graph:p1"], T0)), true);
		assert.equal(fire.earnsImplicitCredit(strong(["graph:p1"], T0, { rung: 2 })), false);
		assert.equal(fire.earnsImplicitCredit(strong(["graph:p1"], T0, { format: "tf" })), false);
		assert.equal(fire.earnsImplicitCredit(strong(["graph:p1"], T0, { outcome: "partial" })), false);
		assert.equal(fire.earnsImplicitCredit(strong(["graph:p1"], T0, { hintsRevealed: 1 })), false);
		assert.equal(fire.earnsImplicitCredit(strong(["graph:p1"], T0, { confidence: 10 })), false);
		assert.equal(fire.earnsImplicitCredit(card("graph:p1", T0, "correct")), false);
		assert.equal(fire.earnsImplicitCredit(ev(["graph:p1"], T0, { source: "practice", practiceMode: "composition" })), true);
		assert.equal(fire.earnsImplicitCredit(ev(["graph:p1"], T0, { source: "practice", practiceMode: "recall" })), false);
	});

	it("credits the proposition and linked ones at 1, prerequisites by FIRe path weight (0.50, 0.25, 0.13, 0.06)", () => {
		// graph:p5 ← graph:p4 ← graph:p3 ← graph:p2 ← plan:c:n1 (the success) ↔ graph:p1; graph:p6 is five levels up.
		const links = bridge.buildMasteryBridgeIndex([{ a: "plan:c:n1", b: "graph:p1", origin: "provenance", weight: 1 }]);
		const graph = dag.buildMasteryDag(
			[
				{ from: "graph:p2", to: "plan:c:n1" },
				{ from: "graph:p3", to: "graph:p2" },
				{ from: "graph:p4", to: "graph:p3" },
				{ from: "graph:p5", to: "graph:p4" },
				{ from: "graph:p6", to: "graph:p5" },
				{ from: "topic:t", to: "plan:c:n1" },
			],
			links,
		);
		const event = strong(["plan:c:n1"], T0);
		const requests = fire.implicitCreditRequests([event, card("graph:p1", T0, "correct")], { dag: graph, bridges: links });
		assert.equal(requests.length, 1);
		assert.equal(requests[0]!.eventId, event.dedupeKey);
		assert.equal(requests[0]!.at, T0);
		assert.deepEqual(
			Object.fromEntries(requests[0]!.credits.map((c) => [c.propositionId, c.weight])),
			{ p1: 1, p2: 0.5, p3: 0.25, p4: 0.13, p5: 0.06 },
		);
	});
});

// ─── the store and the trigger ──────────────────────────────────────────────

function graphNode(id: string, name: string): GraphNode {
	return { id, name, statement: `statement of ${name}`, aliases: [], createdAt: "2026-11-01T00:00:00.000Z", provenance: [] };
}

function fakeSources(reviews: () => { signature: string; reviews: unknown[] }, credited: unknown[][]) {
	const nodes = [graphNode("p1", "Chain rule"), graphNode("p2", "Product rule")];
	const sources: import("../src/server/mastery/store.ts").MasterySources = {
		listChatFiles: () => [],
		getChat: () => null,
		readGraph: () => ({ nodes, chains: [] as GraphChain[] }),
		graphSignature: () => "g1",
		dayStartHour: () => 4,
		flashcards() {
			const raw = reviews();
			const data = fire.parseFlashcardsData({ reviews: raw.reviews, propositions: { p1: { origin: "graph", name: "Chain rule" } } }, raw.signature);
			return { signature: data.signature, events: fire.flashcardMasteryEvents(data) };
		},
		creditFlashcards: (requests) => {
			credited.push(requests);
		},
	};
	return sources;
}
const tick = () => new Promise((resolve) => setImmediate(resolve));

describe("the store folds flashcard reviews", () => {
	beforeEach(() => {
		store.clearMasteryForTests();
		fs.rmSync(DATA, { recursive: true, force: true });
	});

	it("folds new reviews when the file changed, once, and snapshots the reviewed propositions", async () => {
		const at = Date.now() - 3 * D;
		let file = { signature: "s1", reviews: [{ id: "r1", propositionId: "p1", cueId: "c", rating: 1, at }] as unknown[] };
		const credited: unknown[][] = [];
		const sources = fakeSources(() => file, credited);
		const first = store.syncMastery({ manual: true, announce: false }, sources);
		assert.equal(first.added, 1);
		const entities = JSON.parse(fs.readFileSync(path.join(DATA, "mastery", "entities.json"), "utf8"));
		assert.equal(entities.entities["graph:p1"].title, "Chain rule");
		assert.equal(JSON.parse(fs.readFileSync(path.join(DATA, "mastery", "sync.json"), "utf8")).flashcardsSignature, "s1");

		assert.equal(store.syncMastery({ manual: true, announce: false }, sources).added, 0, "same signature: not read");
		file = { signature: "s2", reviews: [...file.reviews, { id: "r2", propositionId: "p1", cueId: "c", rating: 1, at: at + H }] };
		assert.equal(store.syncMastery({ manual: true, announce: false }, sources).added, 1, "only the new review");
		const state = store.masterySnapshot(sources).states.get("graph:p1")!;
		assert.ok(state.leechAt, "two Again in a row on one cue");
		await tick();
		assert.deepEqual(credited, [], "flashcard evidence never credits the flashcards");

		const note = store.readMasteryContextNote({ id: "probe", kind: "probe", messages: [] } as never, sources, "probe");
		assert.match(note ?? "", /Flashcard leeches/);
		assert.match(note ?? "", /Chain rule.*2 lapses/);
		const detail = views.buildMasteryEntityDetail(store.masterySnapshot(sources), "graph:p1", Date.now())!;
		assert.equal(detail.entity.leechCount, 2);
	});

	it("asks the plugin for credit after new successes, never on the first backfill", async () => {
		const credited: unknown[][] = [];
		const sources = fakeSources(() => ({ signature: "s1", reviews: [] }), credited);
		store.recordMasteryEvents([draftOf(strong(["graph:p2"], Date.now() - 2 * D))], { announce: false, sources });
		await tick();
		assert.equal(credited.length, 1);
		assert.deepEqual((credited[0] as Array<{ credits: unknown }>)[0]!.credits, [{ propositionId: "p2", weight: 1 }]);

		const hinted = store.recordMasteryEvents([draftOf(strong(["graph:p2"], Date.now() - D, { hintsRevealed: 2 }))], { announce: false, sources });
		assert.equal(hinted.length, 1);
		await tick();
		assert.equal(credited.length, 1, "a hinted success earns nothing");
	});

	it("schedules a sync on a Flashcards change, not on other plugins' messages", () => {
		let listener: ((event: never) => void) | null = null;
		let scheduled = 0;
		startMasteryTrigger({
			subscribe: (l) => {
				listener = l as never;
				return () => {};
			},
			enabled: () => true,
			schedule: () => {
				scheduled += 1;
			},
		});
		const send = (event: unknown) => listener!(event as never);
		send({ type: "plugin-message", pluginId: "flashcards", topic: "changed" });
		send({ type: "plugin-message", pluginId: "flashcards", topic: "batch-changed" });
		send({ type: "plugin-message", pluginId: "other", topic: "changed" });
		assert.equal(scheduled, 1);
	});
});
