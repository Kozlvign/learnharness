/**
 * Wave 1 performance layer (fork, docs/performance.md): the read caches stay
 * correct across every kind of write, the incremental mastery replay equals
 * a full replay, the question bank's runs live apart from its questions,
 * the system prompt stays byte-identical while the tutor state changes,
 * and notification bursts coalesce into one refetch.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall, type TranscriptContext } from "@earendil-works/pi-ai";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";
import type { ChatRecord } from "../src/core/contracts/chat.ts";
import type { MasteryEvent } from "../src/core/mastery/contract.ts";

assert.equal(process.env.NODE_ENV, "test");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-perf-wave1-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const DATA = process.env.LH_DATA_DIR!;
const GOLDEN = new URL("./fixtures/golden-data/", import.meta.url);
const TEACH_ID = "chat_mv27rrra_feff23b6";

const { chatStore, clearChatStoreCacheForTests } = await import("../src/store/chats.ts");
const { graphStore, clearGraphStoreCacheForTests } = await import("../src/store/graph.ts");
const { getGraph } = await import("../src/core/graph.ts");
const { replayMastery, extendMasteryReplay } = await import("../src/core/mastery/engine.ts");
const { buildMasteryDag } = await import("../src/core/mastery/dag.ts");
const questions = await import("../src/server/questions/store.ts");
const { createTeacherAgent, createPracticeAgent } = await import("../src/agent/teacher-agent.ts");
const { withTutorState, TUTOR_STATE_TYPE } = await import("../src/core/tutor-state.ts");
const { toLlmMessages } = await import("../src/core/native-messages.ts");
const { createCoalescer } = await import("../components/use-coalesced-refresh.ts");

const golden = () => JSON.parse(fs.readFileSync(new URL(`chats/${TEACH_ID}.json`, GOLDEN), "utf8")) as ChatRecord;

function writeChatFile(record: ChatRecord): void {
	fs.mkdirSync(path.join(DATA, "chats"), { recursive: true });
	fs.writeFileSync(path.join(DATA, "chats", `${record.id}.json`), JSON.stringify(record, null, "\t"));
}

// ─── the chat store ─────────────────────────────────────────────────────────

describe("chat store read caches", () => {
	beforeEach(() => {
		fs.rmSync(path.join(DATA, "chats"), { recursive: true, force: true });
		clearChatStoreCacheForTests();
	});

	it("getChat serves one cached record until a write, and the record is read-only", () => {
		const chat = chatStore.createChat("Cache check");
		const first = chatStore.getChat(chat.id)!;
		assert.equal(chatStore.getChat(chat.id), first, "a second read is the cached record");
		assert.throws(() => {
			(first as { title: string }).title = "changed in place";
		}, TypeError, "cached records are frozen under tests");
		chatStore.renameChat(chat.id, "Renamed");
		const second = chatStore.getChat(chat.id)!;
		assert.notEqual(second, first);
		assert.equal(second.title, "Renamed");
		assert.equal(first.title, "Cache check", "the old object never changed");
	});

	it("sees a write made behind its back (another process)", () => {
		const chat = chatStore.createChat("Outside writer");
		assert.equal(chatStore.getChat(chat.id)!.title, "Outside writer");
		const record = { ...chatStore.getChat(chat.id)!, title: "Changed outside, much longer title" };
		writeChatFile(record);
		assert.equal(chatStore.getChat(chat.id)!.title, "Changed outside, much longer title");
		assert.equal(chatStore.listChats()[0]!.title, "Changed outside, much longer title");
	});

	it("listChats re-reads only changed files and follows create, rename, save and delete", () => {
		const a = chatStore.createChat("A");
		const b = chatStore.createChat("B", "practice");
		assert.deepEqual(chatStore.listChats().map((s) => s.title).sort(), ["A", "B"]);
		chatStore.renameChat(a.id, "A2");
		chatStore.saveMessages(b.id, [{ role: "user", content: "hi", timestamp: 1, id: "u1" } as never]);
		const listed = chatStore.listChats();
		assert.deepEqual(listed.map((s) => s.title).sort(), ["A2", "B"]);
		assert.equal(listed.find((s) => s.id === b.id)!.messageCount, 1);
		assert.equal(listed.find((s) => s.id === b.id)!.kind, "practice");
		chatStore.deleteChat(a.id);
		assert.deepEqual(chatStore.listChats().map((s) => s.id), [b.id]);
		assert.equal(chatStore.getChat(a.id), null);
	});

	it("a cached list is several times faster than a cold one on large sessions", () => {
		const base = golden();
		for (let i = 0; i < 40; i++) writeChatFile({ ...base, id: `chat_perf_${i.toString().padStart(3, "0")}` });
		const cold = time(() => {
			clearChatStoreCacheForTests();
			chatStore.listChats();
		});
		chatStore.listChats();
		const warm = time(() => chatStore.listChats());
		assert.equal(chatStore.listChats().length, 40);
		assert.ok(warm * 3 < cold, `warm ${warm.toFixed(1)}ms vs cold ${cold.toFixed(1)}ms`);
	});
});

function time(run: () => void, rounds = 5): number {
	let best = Infinity;
	for (let i = 0; i < rounds; i++) {
		const start = performance.now();
		run();
		best = Math.min(best, performance.now() - start);
	}
	return best;
}

// ─── the graph store ────────────────────────────────────────────────────────

describe("graph store read caches", () => {
	beforeEach(() => {
		fs.rmSync(path.join(DATA, "graph"), { recursive: true, force: true });
		clearGraphStoreCacheForTests();
	});

	const node = (id: string, chatId = "c1") => ({
		id,
		name: id,
		statement: `${id} holds`,
		aliases: [],
		createdAt: "2026-12-01T00:00:00.000Z",
		provenance: [{ chatId, messageId: "m1" }],
	});

	it("an append extends the cached ledger, a rewrite replaces it, getGraph follows both", () => {
		for (let i = 0; i < 300; i++) graphStore.appendNode(node(`n${i}`));
		const first = getGraph(graphStore);
		assert.equal(first.nodes.length, 300);
		const again = getGraph(graphStore);
		assert.notEqual(again.nodes, first.nodes, "callers get fresh arrays");
		assert.equal(again.nodes[0], first.nodes[0], "over the same cached nodes");
		graphStore.appendNode(node("n0", "c2")); // a link-append: provenance merges
		graphStore.appendChain({ id: "arg_1", premises: ["n1"], conclusion: "n2", provenance: [{ chatId: "c1", messageId: "m1" }], createdAt: "2026-12-01T00:00:00.000Z" });
		const merged = getGraph(graphStore);
		assert.equal(merged.nodes.find((n) => n.id === "n0")!.provenance.length, 2);
		assert.equal(merged.chains.length, 1);
		clearGraphStoreCacheForTests();
		assert.deepEqual(getGraph(graphStore), merged, "a cold read gives the same graph");
		graphStore.rewriteLedgers({ nodes: [node("only")], chains: [] });
		assert.deepEqual(getGraph(graphStore).nodes.map((n) => n.id), ["only"]);
	});
});

// ─── the mastery replay ─────────────────────────────────────────────────────

describe("incremental mastery replay", () => {
	/** A deterministic pseudo-random ledger over a small DAG. */
	function ledger(count: number): { events: MasteryEvent[]; prerequisitesOf: (key: string) => readonly string[] } {
		let seed = 42;
		const rand = () => {
			seed = (seed * 1103515245 + 12345) % 2147483648;
			return seed / 2147483648;
		};
		const keys = Array.from({ length: 40 }, (_, i) => (i % 3 === 0 ? `graph:p${i}` : `plan:chat_${i % 4}:n${i}`));
		const dag = buildMasteryDag(keys.slice(1).map((key, i) => ({ from: keys[Math.floor(rand() * (i + 1))]!, to: key })));
		const outcomes = ["correct", "correct", "correct", "partial", "incorrect", "ungraded"] as const;
		const formats = ["tf", "mcq", "open"] as const;
		const classes = ["cue", "structural", "careless", "execution", "discrimination"] as const;
		const sources = ["teach", "practice", "questions", "flashcards"] as const;
		const start = Date.parse("2026-01-01T08:00:00.000Z");
		const events: MasteryEvent[] = [];
		for (let i = 0; i < count; i++) {
			const at = new Date(start + i * 37 * 60_000 + Math.floor(rand() * 600_000)).toISOString();
			const outcome = outcomes[Math.floor(rand() * outcomes.length)]!;
			const primary = keys[Math.floor(rand() * keys.length)]!;
			const secondary = rand() < 0.2 ? [keys[Math.floor(rand() * keys.length)]!] : [];
			events.push({
				id: `e${i.toString().padStart(5, "0")}`,
				dedupeKey: `k${i}`,
				at,
				recordedAt: at,
				source: sources[Math.floor(rand() * sources.length)]!,
				entityKeys: [...new Set([primary, ...secondary])],
				outcome,
				mixedContext: rand() < 0.4,
				rung: 1 + Math.floor(rand() * 6),
				format: formats[Math.floor(rand() * formats.length)]!,
				...(rand() < 0.5 ? { confidence: Math.floor(rand() * 101) } : {}),
				...(outcome !== "correct" && rand() < 0.7 ? { missClass: classes[Math.floor(rand() * classes.length)]! } : {}),
				...(rand() < 0.1 ? { intent: rand() < 0.5 ? "repair" : "review", gap: `gap-${Math.floor(rand() * 5)}` } : {}),
				...(rand() < 0.3 ? { ref: { questionId: `q${Math.floor(rand() * 200)}` } } : {}),
			});
		}
		return { events, prerequisitesOf: (key) => dag.prerequisites.get(key) ?? [] };
	}

	it("extending a replay equals replaying everything (5,000 events)", () => {
		const { events, prerequisitesOf } = ledger(5000);
		const options = { prerequisitesOf };
		const full = replayMastery(events, options);
		let replay = replayMastery(events.slice(0, 3000), options);
		for (let at = 3000; at < events.length; at += 250) {
			const next = extendMasteryReplay(replay, events.slice(at, at + 250), options);
			assert.ok(next, `chunk at ${at} extends`);
			replay = next;
		}
		assert.deepEqual(replay.states, full.states);
		assert.deepEqual(replay.transitions, full.transitions);
		assert.deepEqual(replay.retests, full.retests);
	});

	it("refuses an event older than the replay, and never changes the base", () => {
		const { events, prerequisitesOf } = ledger(200);
		const base = replayMastery(events.slice(0, 150), { prerequisitesOf });
		const before = structuredClone([...base.states.entries()]);
		assert.equal(extendMasteryReplay(base, [events[10]!], { prerequisitesOf }), null);
		const extended = extendMasteryReplay(base, events.slice(150), { prerequisitesOf });
		assert.ok(extended);
		assert.deepEqual([...base.states.entries()], before, "the base replay is untouched");
	});

	it("one more answer is applied in well under a millisecond on a large ledger", () => {
		const { events, prerequisitesOf } = ledger(5000);
		const base = replayMastery(events.slice(0, 4999), { prerequisitesOf });
		const extend = time(() => void extendMasteryReplay(base, events.slice(4999), { prerequisitesOf }), 20);
		const full = time(() => void replayMastery(events, { prerequisitesOf }), 3);
		assert.ok(extend * 10 < full, `extend ${extend.toFixed(2)}ms vs full ${full.toFixed(2)}ms`);
	});
});

// ─── the question bank's runs ───────────────────────────────────────────────

describe("question bank runs file", () => {
	beforeEach(() => questions.clearQuestionsForTests());

	const dir = () => path.join(DATA, "questions");
	const run = (id: string) => ({ id, mode: "drill", title: id, questionIds: ["q1"], feedback: "immediate", mixedContext: false, createdAt: "2026-12-01T00:00:00.000Z" });

	it("reads legacy runs from store.json and moves them to runs.json on the first run write", () => {
		fs.mkdirSync(dir(), { recursive: true });
		fs.writeFileSync(path.join(dir(), "store.json"), JSON.stringify({ version: 1, questions: [], topics: [], notebooks: [], runs: [run("r_legacy")] }));
		assert.deepEqual(questions.readBank().runs.map((r) => r.id), ["r_legacy"]);
		questions.mutateRuns((runs) => void runs.push(run("r_new") as never));
		const runsFile = JSON.parse(fs.readFileSync(path.join(dir(), "runs.json"), "utf8")) as { runs: Array<{ id: string }> };
		assert.deepEqual(runsFile.runs.map((r) => r.id), ["r_legacy", "r_new"]);
		const storeFile = JSON.parse(fs.readFileSync(path.join(dir(), "store.json"), "utf8")) as { runs?: unknown };
		assert.equal(storeFile.runs, undefined, "store.json no longer carries runs");
		questions.clearQuestionsCacheForTests();
		assert.deepEqual(questions.readBank().runs.map((r) => r.id), ["r_legacy", "r_new"]);
	});

	it("a bank write before any run write keeps the legacy runs", () => {
		fs.mkdirSync(dir(), { recursive: true });
		fs.writeFileSync(path.join(dir(), "store.json"), JSON.stringify({ version: 1, questions: [], topics: [], notebooks: [], runs: [run("r_legacy")] }));
		questions.mutateBank((bank) => void bank.topics.push({ id: "t1", name: "Limits", parentId: null, createdAt: "x", updatedAt: "x" }));
		questions.clearQuestionsCacheForTests();
		assert.deepEqual(questions.readBank().runs.map((r) => r.id), ["r_legacy"]);
		assert.deepEqual(questions.readBank().topics.map((t) => t.id), ["t1"]);
	});

	it("changing a run never rewrites store.json", () => {
		questions.mutateBank((bank) => void bank.topics.push({ id: "t1", name: "Limits", parentId: null, createdAt: "x", updatedAt: "x" }));
		questions.mutateRuns((runs) => void runs.push(run("r1") as never));
		const before = fs.statSync(path.join(dir(), "store.json"));
		const bytes = fs.readFileSync(path.join(dir(), "store.json"), "utf8");
		for (let i = 0; i < 5; i++) questions.mutateRuns((runs) => void (runs[0]!.drafts = { [`q${i}`]: { at: "x" } as never }));
		const afterStat = fs.statSync(path.join(dir(), "store.json"));
		assert.equal(afterStat.mtimeMs, before.mtimeMs);
		assert.equal(fs.readFileSync(path.join(dir(), "store.json"), "utf8"), bytes);
		assert.deepEqual(Object.keys(questions.readBank().runs[0]!.drafts ?? {}), ["q4"]);
	});
});

// ─── the prompt cache ───────────────────────────────────────────────────────

describe("prompt cache: a stable system prompt and a pinned tutor state", () => {
	function fakeChatStore(record: ChatRecord) {
		return { getChat: (id: string) => (id === record.id ? record : null) } as never;
	}
	const faux = createFauxCore({});
	const engine = { model: faux.getModel(), streamFn: faux.streamSimple };

	it("the teacher's system prompt is byte-identical while the Atlas cursor and mastery digest change", async () => {
		const { createAtlas } = await import("../src/core/atlas.ts");
		const atlas = createAtlas({
			title: "Calculus",
			overview: "Limits then derivatives.",
			activePlanId: "limits",
			plans: [
				{ id: "limits", title: "Limits", kind: "spine", goal: "Compute limits." },
				{ id: "derivatives", title: "Derivatives", kind: "spine", goal: "Differentiate." },
			],
		});
		const base = { id: "chat_cache", title: "Cálculo", titleSource: "agent", createdAt: "x", updatedAt: "x", messages: [] } as unknown as ChatRecord;
		const ctx = (record: ChatRecord) => ({ chatId: record.id, chatStore: fakeChatStore(record), jobStore: {} as never, spawn: () => {} }) as never;
		const one = createTeacherAgent(ctx({ ...base, atlas }), { engine, masteryNote: "<learner_mastery>\nA\n</learner_mastery>" });
		const other = createTeacherAgent(ctx({ ...base, atlas: { ...atlas, title: "Calculus II" } }), { engine, masteryNote: "<learner_mastery>\nB\n</learner_mastery>" });
		assert.equal(one.state.systemPrompt, other.state.systemPrompt);
		// The doctrine names the tags; the notes themselves are not there.
		assert.ok(!one.state.systemPrompt.includes("Atlas: Calculus"));
		assert.ok(!one.state.systemPrompt.includes("<learner_mastery>\nA"));
	});

	it("practice keeps the mastery digest out of its system prompt", () => {
		const record = { id: "chat_practice", title: "Practice", titleSource: "agent", kind: "practice", createdAt: "x", updatedAt: "x", messages: [] } as unknown as ChatRecord;
		const ctx = { chatId: record.id, chatStore: fakeChatStore(record), graphNodes: () => [], jobs: { chatId: record.id, jobStore: {} as never, spawn: () => {}, searchAvailable: false } } as never;
		const a = createPracticeAgent(ctx, { engine, masteryNote: "<learner_mastery>\nA\n</learner_mastery>" });
		const b = createPracticeAgent(ctx, { engine, masteryNote: "<learner_mastery>\nB\n</learner_mastery>" });
		assert.equal(a.state.systemPrompt, b.state.systemPrompt);
	});

	it("the state block sits after the starting transcript on every request of a run", async () => {
		const core = createFauxCore({});
		core.setResponses([
			fauxAssistantMessage([fauxToolCall("noop", {}, { id: "call-1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxText("Done.")]),
		]);
		const requests: TranscriptContext[] = [];
		const scripted = {
			model: core.getModel(),
			streamFn: ((model, context, options) => {
				requests.push(structuredClone(context));
				return core.streamSimple(model, context, options);
			}) as typeof core.streamSimple,
		};
		const noop: AgentTool<ReturnType<typeof Type.Object>> = {
			name: "noop",
			label: "noop",
			description: "Does nothing.",
			parameters: Type.Object({}),
			execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }),
		};
		const agent = createTeacherAgent(undefined, {
			engine: scripted,
			tools: { noop },
			tutorState: "<course_atlas>\nSTATE\n</course_atlas>",
			messages: [{ role: "user", content: "Teach me limits.", timestamp: 1, id: "u1" } as never],
		});
		await agent.continue();
		assert.equal(requests.length, 2);
		const visible = (context: TranscriptContext) => context.messages.filter((m) => m.role !== "system").map((m) => JSON.stringify({ role: m.role, content: m.content }));
		const first = visible(requests[0]!);
		const second = visible(requests[1]!);
		assert.ok(first[1]!.includes("STATE"), "the state follows the learner's message");
		assert.deepEqual(second.slice(0, first.length), first, "the second request extends the first");
		assert.equal(agent.state.messages.some((m) => (m as { customType?: string }).customType === TUTOR_STATE_TYPE), false, "the state is never saved");
	});

	it("withTutorState pins the block after the anchor even as messages grow", () => {
		const initial = [{ role: "user", content: "a", timestamp: 1, id: "u1" }] as never[];
		const insert = withTutorState(initial, "STATE");
		const grown = [...initial, { role: "assistant", content: [{ type: "text", text: "b" }], timestamp: 2, id: "a1" }] as never[];
		const out = toLlmMessages(insert(grown));
		assert.equal(out.length, 3);
		assert.deepEqual((out[1]!.content as Array<{ text: string }>)[0]!.text, "STATE");
		assert.equal(out[2]!.role, "assistant");
	});
});

// ─── notification bursts ────────────────────────────────────────────────────

describe("coalesced refetches", () => {
	function fakeTimers() {
		let now = 0;
		const pending = new Map<number, { at: number; cb: () => void }>();
		let next = 1;
		return {
			timers: {
				setTimeout: (cb: () => void, ms: number) => {
					const id = next++;
					pending.set(id, { at: now + ms, cb });
					return id;
				},
				clearTimeout: (id: unknown) => void pending.delete(id as number),
			},
			advance(ms: number) {
				now += ms;
				for (const [id, timer] of [...pending]) {
					if (timer.at <= now) {
						pending.delete(id);
						timer.cb();
					}
				}
			},
		};
	}

	it("a burst runs one refetch after the quiet time", () => {
		const clock = fakeTimers();
		let runs = 0;
		const coalescer = createCoalescer(() => void runs++, 150, clock.timers);
		coalescer.trigger();
		clock.advance(100);
		coalescer.trigger();
		coalescer.trigger();
		clock.advance(100);
		assert.equal(runs, 0);
		clock.advance(60);
		assert.equal(runs, 1);
	});

	it("notifications during a refetch queue exactly one more", async () => {
		const clock = fakeTimers();
		let runs = 0;
		let release!: () => void;
		const coalescer = createCoalescer(() => {
			runs++;
			return new Promise<void>((resolve) => (release = resolve));
		}, 150, clock.timers);
		coalescer.trigger();
		clock.advance(150);
		assert.equal(runs, 1);
		coalescer.trigger();
		coalescer.trigger();
		coalescer.trigger();
		release();
		await new Promise((resolve) => setImmediate(resolve));
		clock.advance(150);
		assert.equal(runs, 2);
		release();
		await new Promise((resolve) => setImmediate(resolve));
		clock.advance(1000);
		assert.equal(runs, 2);
	});

	it("a cancelled coalescer never runs", () => {
		const clock = fakeTimers();
		let runs = 0;
		const coalescer = createCoalescer(() => void runs++, 150, clock.timers);
		coalescer.trigger();
		coalescer.cancel();
		clock.advance(500);
		assert.equal(runs, 0);
	});
});
