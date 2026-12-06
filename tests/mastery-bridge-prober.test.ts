/**
 * The canonical bridge (fork, docs/questions-and-mastery.md, "Linked
 * concepts"): plan ↔ graph links from provenance, topic links from the
 * bank's questions, the engine's asymmetric propagation, the root-cause
 * radar across universes, the store's links and digest, and the prober's
 * tagged map.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { ChatRecord, ChatSummary } from "../src/core/contracts/chat.ts";
import type { GraphChain, GraphNode } from "../src/core/contracts/graph.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { ChatStore, GraphStore, JobStore } from "../src/core/ports.ts";
import type { MasteryEntityState, MasteryEvent } from "../src/core/mastery/contract.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-bridge-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const bridge = await import("../src/core/mastery/bridge.ts");
const engine = await import("../src/core/mastery/engine.ts");
const dag = await import("../src/core/mastery/dag.ts");
const views = await import("../src/core/mastery/views.ts");
const tags = await import("../src/core/mastery/tags.ts");
const store = await import("../src/server/mastery/store.ts");
const { createProberTools } = await import("../src/agent/tools.ts");

const DATA = process.env.LH_DATA_DIR!;

// ─── fixtures ────────────────────────────────────────────────────────────────

let seq = 0;
const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
function user(id: string, text: string, timestamp: number): LhMessage {
	return { id, role: "user", content: [{ type: "text", text }], timestamp } as unknown as LhMessage;
}
function said(id: string, text: string, timestamp: number): LhMessage {
	return { id, role: "assistant", content: [{ type: "text", text }], api: "faux", provider: "faux", model: "faux", usage, stopReason: "stop", timestamp } as unknown as LhMessage;
}
function check(id: string, nodeId: string, timestamp: number, extra: Record<string, unknown> = {}): LhMessage {
	return {
		id,
		role: "assistant",
		content: [{ type: "text", text: "Now a check." }, { type: "toolCall", id: `call_${++seq}`, name: "quiz", arguments: { type: "check", nodeId, question: "Q?", ...extra } }],
		api: "faux",
		provider: "faux",
		model: "faux",
		usage,
		stopReason: "toolUse",
		timestamp,
	} as unknown as LhMessage;
}
function teachRecord(id: string, nodes: Array<[string, string]>, messages: LhMessage[]): ChatRecord {
	return {
		id,
		title: `Session ${id}`,
		createdAt: "2026-11-01T00:00:00.000Z",
		updatedAt: "2026-11-01T00:00:00.000Z",
		messages,
		tree: { nodes: nodes.map(([nodeId, title]) => ({ id: nodeId, title })), edges: nodes.slice(1).map(([to], index) => ({ from: nodes[index]![0], to })), version: 1 },
	} as unknown as ChatRecord;
}
function graphNode(id: string, name: string, provenance: Array<[string, string]>, aliases: string[] = []): GraphNode {
	return { id, name, statement: `statement of ${name}`, aliases, createdAt: "2026-11-01T00:00:00.000Z", provenance: provenance.map(([chatId, messageId]) => ({ chatId, messageId })) };
}

const T0 = Date.parse("2026-11-10T12:00:00.000Z");
const H = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

let eventSeq = 0;
function ev(entityKeys: string[], at: number, partial: Partial<MasteryEvent> = {}): MasteryEvent {
	eventSeq += 1;
	return {
		id: `e${String(eventSeq).padStart(4, "0")}`,
		dedupeKey: `d${eventSeq}`,
		at: iso(at),
		recordedAt: iso(at),
		source: "questions",
		entityKeys,
		outcome: "correct",
		mixedContext: false,
		ref: { questionId: `q${eventSeq}` },
		...partial,
	};
}
/** A strong independent success: open, R4, certain. */
const strong = (keys: string[], at: number, partial: Partial<MasteryEvent> = {}) => ev(keys, at, { format: "open", rung: 4, confidence: 90, ...partial });
const conceptualMiss = (keys: string[], at: number) => ev(keys, at, { outcome: "incorrect", format: "open", rung: 3, missClass: "cue", confidence: 60 });

// ─── links ───────────────────────────────────────────────────────────────────

describe("plan ↔ graph links from provenance", () => {
	const messages = [
		user("u1", "Teach me", T0),
		said("a1", "First, the idea of n1.", T0 + 1), // same turn as the n1 check → n1
		check("c1", "n1", T0 + 2), // the check's own message → n1
		user("u2", "my answer", T0 + 3),
		said("a2", "More about it.", T0 + 4), // no check in this turn → the cursor (n1)
		user("u3", "next", T0 + 5),
		said("a3", "Now n2.", T0 + 6),
		check("c2", "n2", T0 + 7),
		user("u4", "answer", T0 + 8),
		check("c3", "n1", T0 + 9, { intent: "review" }), // a review of n1 never moves the cursor
		user("u5", "answer", T0 + 10),
		said("a4", "Back to n2.", T0 + 11), // the cursor is still n2
	];
	const record = teachRecord("chat1", [["n1", "Limits"], ["n2", "Derivatives"], ["n3", "Chain rule"]], messages);

	it("places each message in the lesson: its check, the next check in the turn, or the cursor", () => {
		const nodes = [
			graphNode("p1", "Epsilon delta", [["chat1", "a1"]]),
			graphNode("p2", "Squeeze", [["chat1", "c1"], ["chat1", "a2"]]),
			graphNode("p3", "Slope", [["chat1", "a3"]]),
			graphNode("p4", "Tangent", [["chat1", "a4"]]),
			graphNode("p5", "Elsewhere", [["chat2", "a1"]]),
		];
		const links = bridge.planGraphBridgesOfChat(record, nodes);
		const pairs = links.map((link) => `${link.a}>${link.b}:${link.origin}:${link.weight}`);
		assert.deepEqual(pairs, [
			"plan:chat1:n1>graph:p1:provenance:1",
			"plan:chat1:n1>graph:p2:provenance:2",
			"plan:chat1:n2>graph:p3:provenance:1",
			"plan:chat1:n2>graph:p4:provenance:1",
		]);
	});

	it("falls back to a unique title match for a point without a message, never an ambiguous one", () => {
		const nodes = [
			graphNode("p6", "chain RULE", [["chat1", ""]]),
			graphNode("p7", "Something", [["chat1", "missing-message"]], ["Derivatives"]),
			graphNode("p8", "Nothing alike", [["chat1", ""]]),
		];
		const links = bridge.planGraphBridgesOfChat(record, nodes);
		assert.deepEqual(
			links.map((link) => `${link.a}>${link.b}:${link.origin}`),
			["plan:chat1:n2>graph:p7:title", "plan:chat1:n3>graph:p6:title"],
		);
		const twins = teachRecord("chat9", [["x1", "Same"], ["x2", "Same"]], []);
		assert.deepEqual(bridge.planGraphBridgesOfChat(twins, [graphNode("p9", "Same", [["chat9", ""]])]), []);
	});

	it("fingerprints each session's provenance so only changed sessions are re-linked", () => {
		const nodes = [graphNode("p1", "A", [["chat1", "a1"]]), graphNode("p2", "B", [["chat2", "x"]])];
		const before = bridge.provenanceIndex(nodes);
		const after = bridge.provenanceIndex([graphNode("p1", "A", [["chat1", "a1"]]), graphNode("p2", "B", [["chat2", "x"], ["chat2", "y"]])]);
		assert.equal(before.get("chat1")!.fingerprint, after.get("chat1")!.fingerprint);
		assert.notEqual(before.get("chat2")!.fingerprint, after.get("chat2")!.fingerprint);
		assert.deepEqual(before.get("chat1")!.nodes.map((node) => node.id), ["p1"]);
	});
});

describe("topic links from the bank's questions", () => {
	it("links a topic to an entity at least 2 of its questions, or half of them, link", () => {
		const links = bridge.topicBridgesOfQuestions([
			{ topicId: "t1", links: ["plan:c:n1"] },
			{ topicId: "t1", links: ["plan:c:n1", "graph:p1"] },
			{ topicId: "t1", links: [] },
			{ topicId: "t1", links: [] },
			{ topicId: "t1", links: [] },
			{ topicId: "t2", links: ["graph:p2"] },
			{ topicId: "t2", links: [] },
			{ links: ["graph:p3"] },
		]);
		assert.deepEqual(
			links.map((link) => `${link.a}>${link.b}:${link.weight}`),
			["topic:t1>plan:c:n1:2", "topic:t2>graph:p2:1"],
		);
	});

	it("indexes links symmetrically, strongest origin first, never within one universe", () => {
		const index = bridge.buildMasteryBridgeIndex([
			{ a: "plan:c:n1", b: "graph:p1", origin: "title", weight: 1 },
			{ a: "graph:p1", b: "plan:c:n1", origin: "provenance", weight: 3 },
			{ a: "graph:p1", b: "graph:p2", origin: "provenance", weight: 1 },
		]);
		assert.deepEqual(index.equivalents.get("plan:c:n1"), [{ key: "graph:p1", origin: "provenance", weight: 3 }]);
		assert.deepEqual(index.equivalents.get("graph:p1"), [{ key: "plan:c:n1", origin: "provenance", weight: 3 }]);
		assert.equal(index.equivalents.has("graph:p2"), false);
	});
});

// ─── the engine ──────────────────────────────────────────────────────────────

const A = "topic:limits";
const B = "plan:calc:n3";
const linkedAB = (key: string): string[] => (key === A ? [B] : key === B ? [A] : []);
const replay = (events: MasteryEvent[]) => engine.replayMastery(events, { equivalentsOf: linkedAB, dayKeyOf: (ms) => new Date(ms).toISOString().slice(0, 10) });

describe("asymmetric propagation", () => {
	it("a strong success credits the linked entity at half weight, up to proficient", () => {
		const events = [0, 1, 2, 3].map((i) => strong([A], T0 + i * H));
		const result = replay(events);
		const b = result.states.get(B)!;
		// 1.4 (open R4, certain) × 0.5 per success.
		assert.equal(b.familiarEvidence, 2.8);
		assert.equal(b.proficientCredit, 2.8);
		assert.equal(b.stage, "proficient");
		assert.equal(b.challengePassed, true);
		assert.ok(b.proficientDistinctItems.every((item) => item.startsWith("bridge:")));
		// Its own history is untouched: it answered nothing.
		assert.equal(b.counts.events, 0);
		assert.deepEqual(b.recentGraded, []);
		const bridged = result.transitions.filter((t) => t.entityKey === B);
		assert.deepEqual(bridged.map((t) => `${t.from}>${t.to}:${t.reason}`), ["not_started>familiar:bridged", "familiar>proficient:bridged"]);
	});

	it("never counts toward mastered", () => {
		const events = [0, 1, 2, 3].map((i) => strong([A], T0 + i * H));
		for (let day = 2; day < 8; day++) events.push(strong([A], T0 + day * 24 * H, { mixedContext: true }));
		const b = replay(events).states.get(B)!;
		assert.equal(b.stage, "proficient");
		assert.deepEqual(b.masteredSpacedItems, []);
	});

	it("weak, guessed, helped or repeated successes do not propagate", () => {
		const events = [
			ev([A], T0, { format: "mcq", rung: 2, confidence: 90 }), // not transfer
			ev([A], T0 + H, { format: "open", rung: 4, confidence: 10 }), // a guess
			ev([A], T0 + 2 * H, { format: "open", rung: 4, confidence: 60 }), // unsure
			ev([A], T0 + 3 * H, { format: "open", rung: 4, confidence: 90, hintsRevealed: 1 }), // helped
		];
		assert.equal(replay(events).states.has(B), false);
		const first = strong([A], T0, { ref: { questionId: "same" } });
		const again = strong([A], T0 + H, { ref: { questionId: "same" } });
		assert.equal(replay([first, again]).states.get(B)!.familiarEvidence, 0.7);
	});

	it("an event naming both entities counts once for each, never through the link", () => {
		const result = replay([strong([A, B], T0)]);
		assert.equal(result.states.get(B)!.counts.events, 1);
		assert.ok(result.states.get(B)!.proficientDistinctItems.every((item) => !item.startsWith("bridge:")));
	});

	it("a conceptual or confident miss raises an alert and shortens the half-life; a direct success clears it", () => {
		const base = [strong([B], T0), strong([B], T0 + H)];
		let result = replay([...base, conceptualMiss([A], T0 + 30 * H)]);
		let b = result.states.get(B)!;
		assert.equal(b.stage, "proficient", "the stage is left alone");
		assert.equal(b.bridgedAlertAt, iso(T0 + 30 * H));
		assert.equal(b.bridgedAlertSource, A);
		assert.ok(b.halfLifeDays! <= 3);

		result = replay([...base, ev([A], T0 + 30 * H, { outcome: "incorrect", format: "mcq", rung: 2, confidence: 95 })]);
		assert.equal(result.states.get(B)!.bridgedAlertAt, iso(T0 + 30 * H), "a confident miss alerts too");

		result = replay([...base, ev([A], T0 + 30 * H, { outcome: "incorrect", format: "mcq", rung: 2, missClass: "careless", confidence: 95 })]);
		assert.equal(result.states.get(B)!.bridgedAlertAt, null, "a careless slip does not");

		result = replay([...base, conceptualMiss([A], T0 + 30 * H), strong([B], T0 + 40 * H)]);
		b = result.states.get(B)!;
		assert.equal(b.bridgedAlertAt, null);
		assert.equal(b.bridgedAlertSource, null);
	});

	it("an alert never touches an entity not started yet", () => {
		assert.equal(replay([conceptualMiss([A], T0)]).states.has(B), false);
	});

	it("extending a replay gives the same result as replaying everything", () => {
		const events: MasteryEvent[] = [];
		for (let i = 0; i < 60; i++) {
			const key = i % 3 === 0 ? B : A;
			events.push(i % 7 === 0 ? conceptualMiss([key], T0 + i * 5 * H) : strong([key], T0 + i * 5 * H, { mixedContext: i % 2 === 0 }));
		}
		const options = { equivalentsOf: linkedAB, dayKeyOf: (ms: number) => new Date(ms).toISOString().slice(0, 10) };
		const full = engine.replayMastery(events, options);
		const extended = engine.extendMasteryReplay(engine.replayMastery(events.slice(0, 31), options), events.slice(31), options)!;
		assert.deepEqual([...extended.states.entries()], [...full.states.entries()]);
		assert.deepEqual(extended.transitions, full.transitions);
	});
});

// ─── the root-cause radar across universes ──────────────────────────────────

describe("root causes across universes", () => {
	it("a missed bank topic reaches its lesson node's prerequisites and their linked propositions", () => {
		const states = new Map<string, MasteryEntityState>();
		const put = (key: string, patch: Partial<MasteryEntityState>) => states.set(key, { ...engine.emptyMasteryState(key), ...patch });
		put("topic:limits", {
			stage: "attempted",
			recentGraded: [{ eventId: "x", at: iso(T0), outcome: "incorrect", missClass: "structural" }],
		});
		put("plan:calc:n2", { stage: "familiar" });
		put("graph:factoring", { stage: "attempted" });
		const index = bridge.buildMasteryBridgeIndex([
			{ a: "topic:limits", b: "plan:calc:n3", origin: "question-link", weight: 2 },
			{ a: "plan:calc:n2", b: "graph:factoring", origin: "provenance", weight: 1 },
			{ a: "plan:calc:n2", b: "graph:never-studied", origin: "provenance", weight: 1 },
		]);
		const graph = dag.buildMasteryDag([{ from: "plan:calc:n2", to: "plan:calc:n3" }], index);
		const reports = dag.findRootCauseSuspects(states, graph, T0 + H);
		assert.equal(reports.length, 1);
		assert.equal(reports[0]!.entityKey, "topic:limits");
		assert.deepEqual(
			reports[0]!.suspects.map((s) => `${s.key}@${s.distance}:${s.reasons.join("+")}`),
			["graph:factoring@1:fragile", "plan:calc:n2@1:familiar-only"],
		);
		// The topic's own linked lesson node is the same idea, not a suspect.
		assert.ok(!reports[0]!.suspects.some((s) => s.key === "plan:calc:n3"));
	});
});

// ─── the store ───────────────────────────────────────────────────────────────

function fakeSources(chats: ChatRecord[], nodes: GraphNode[], questions: Array<{ topicId?: string; links: string[] }> = []) {
	const sources: import("../src/server/mastery/store.ts").MasterySources = {
		listChatFiles: () => chats.map((rec) => ({ id: rec.id, signature: "1" })),
		getChat: (id) => chats.find((rec) => rec.id === id) ?? null,
		readGraph: () => ({ nodes, chains: [] as GraphChain[] }),
		graphSignature: () => "g1",
		dayStartHour: () => 4,
		questionLinks: () => ({ signature: `q${questions.length}`, questions }),
	};
	return sources;
}

describe("the store's links", () => {
	beforeEach(() => {
		store.clearMasteryForTests();
		fs.rmSync(DATA, { recursive: true, force: true });
	});

	const record = teachRecord("chat1", [["n1", "Limits"], ["n2", "Derivatives"]], [
		user("u1", "Teach me", T0),
		said("a1", "Limits first.", T0 + 1),
		check("c1", "n1", T0 + 2),
		user("u2", "next", T0 + 3),
		check("c2", "n2", T0 + 4),
	]);
	const nodes = [graphNode("p1", "Epsilon delta", [["chat1", "a1"]]), graphNode("p2", "Slope", [["chat1", "c2"]])];

	it("links on sync, snapshots the linked propositions, and propagates in the replay", () => {
		const sources = fakeSources([record], nodes, [
			{ topicId: "t1", links: ["plan:chat1:n2"] },
			{ topicId: "t1", links: ["plan:chat1:n2"] },
		]);
		store.upsertMasteryEntities([{ key: "topic:t1", kind: "topic", title: "Rates", topicId: "t1" }], { announce: false });
		store.syncMastery({ manual: true, announce: false }, sources);
		const saved = JSON.parse(fs.readFileSync(path.join(DATA, "mastery", "entities.json"), "utf8"));
		assert.deepEqual(saved.bridges.plan.chat1.links, [
			["plan:chat1:n1", "graph:p1", "provenance", 1],
			["plan:chat1:n2", "graph:p2", "provenance", 1],
		]);
		assert.deepEqual(saved.bridges.topic.links, [["topic:t1", "plan:chat1:n2", 2]]);
		assert.equal(saved.entities["graph:p1"].title, "Epsilon delta");

		store.recordMasteryEvents([strong(["graph:p1"], T0 + 10 * H), strong(["graph:p1"], T0 + 11 * H)].map(({ id: _id, recordedAt: _r, ...draft }) => draft), { announce: false });
		const view = store.masterySnapshot(sources);
		assert.equal(view.states.get("plan:chat1:n1")!.stage, "familiar");
		assert.deepEqual(store.masteryScopeOf(["graph:p1"]).chatIds, ["chat1"]);

		const detail = views.buildMasteryEntityDetail(view, "plan:chat1:n2", T0 + 12 * H)!;
		assert.deepEqual(detail.linked.map((l) => `${l.key}:${l.origin}`).sort(), ["graph:p2:provenance", "topic:t1:question-link"]);
	});

	it("puts a linked concept's miss in the session's <learner_mastery>", () => {
		const sources = fakeSources([record], nodes);
		store.syncMastery({ manual: true, announce: false }, sources);
		const at = Date.now() - 5 * 24 * H;
		store.recordMasteryEvents(
			[strong(["plan:chat1:n1"], at), strong(["plan:chat1:n1"], at + H), conceptualMiss(["graph:p1"], at + 2 * H)].map(({ id: _id, recordedAt: _r, ...draft }) => draft),
			{ announce: false },
		);
		const note = store.readMasteryContextNote(record, sources);
		assert.ok(note, "a note");
		assert.match(note!, /The same idea failed elsewhere/);
		assert.match(note!, /Limits \[node: n1\]: missed as Epsilon delta/);
		const probe = store.readMasteryContextNote(record, sources, "probe");
		assert.match(probe!, /Aim the probe at these/);
	});

	it("re-links nothing when nothing changed, and drops a session's links when its provenance is gone", () => {
		const sources = fakeSources([record], nodes);
		store.syncMastery({ manual: true, announce: false }, sources);
		const file = path.join(DATA, "mastery", "entities.json");
		const before = fs.readFileSync(file, "utf8");
		store.syncMastery({ manual: true, announce: false }, sources);
		assert.equal(fs.readFileSync(file, "utf8"), before);

		const bare = fakeSources([record], []);
		(bare as { graphSignature: () => string }).graphSignature = () => "g2";
		store.syncMastery({ manual: true, announce: false }, bare);
		assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).bridges.plan.chat1, undefined);
	});
});

// ─── the prober's tagged map ─────────────────────────────────────────────────

describe("the prober reads the record", () => {
	it("tags propositions with stage, freshness and flags", () => {
		const view = {
			stage: "familiar" as const,
			peakStage: "proficient" as const,
			freshness: { state: "due" as const, elapsedDays: 21.4, halfLifeDays: 7, dueAt: iso(T0), retrievability: 0.6, stabilityDays: 7, difficulty: 5, calibrated: false },
			openGaps: ["sign-flip", "domain"],
			overconfidentMissAt: iso(T0),
			regressedAt: iso(T0),
			bridgedAlertAt: iso(T0),
			leechCount: 3,
		};
		assert.equal(tags.masteryTagOf(view), "[familiar · due 21d · slipped from proficient · confident miss · open gap: sign-flip +1 · missed elsewhere · leech ×3]");
		assert.equal(tags.masteryTagOf(undefined), "[not_started]");
		assert.equal(
			tags.masteryHealthOf([view, { ...view, stage: "mastered", peakStage: "mastered", freshness: null, openGaps: [], overconfidentMissAt: null, regressedAt: null, bridgedAlertAt: undefined, leechCount: undefined }, undefined]),
			"2 tracked, 1 mastered, 1 due, 1 fragile",
		);
	});

	it("list_sessions and list_propositions carry the tags when the record is passed", async () => {
		const graphNodes = [graphNode("p1", "Water cycle", [["c1", "m1"]]), graphNode("p2", "Evaporation", [["c1", "m2"]])];
		const graphStore = {
			readNodes: () => graphNodes,
			readChains: () => [],
			readSources: () => [],
		} as unknown as GraphStore;
		const chatStore = {
			listChats: () => [{ id: "c1", title: "First lesson", createdAt: "2026-09-20T10:00:00.000Z", updatedAt: "2026-09-21T10:00:00.000Z", messageCount: 0 } as unknown as ChatSummary],
			getChat: () => undefined,
		} as unknown as ChatStore;
		const mastery = new Map([["p1", { stage: "mastered" as const, peakStage: "mastered" as const, freshness: { state: "fresh" as const, elapsedDays: 2, halfLifeDays: 14, dueAt: iso(T0), retrievability: 0.96, stabilityDays: 14, difficulty: 5, calibrated: false }, openGaps: [], overconfidentMissAt: null, regressedAt: null }]]);
		const tools = createProberTools({
			chatId: "c9",
			chatStore,
			deliver: () => {},
			jobStore: {} as JobStore,
			spawn: () => {},
			graphStore,
			graphMastery: () => mastery,
		});
		const sessions = (await tools.list_sessions!.execute!("tc", {})).details as string;
		assert.match(sessions, /First lesson \(chat, 2 propositions, born [^)]+\) · 1 tracked, 1 mastered — id: c1/);
		const props = (await tools.list_propositions!.execute!("tc", { session: "c1" })).details as string;
		assert.match(props, /- Water cycle \[mastered · fresh 2d\]/);
		assert.match(props, /- Evaporation \[not_started\]/);
		assert.ok(!props.includes("statement of"));
		assert.match(String(tools.list_propositions!.description), /learner's record/);
	});
});
