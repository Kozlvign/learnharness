/**
 * Neuro-pacing (fork, Wave 3 — Pillar 3.4b,
 * docs/wave3-synthesis-and-transfer.md): the passive fatigue detector
 * (sitting, latency drift, slips, help), the tutor note only when elevated
 * or saturated, the nightly replay's zero-token selection, the rest
 * cooldown, settings merge, the events and the HTTP guard.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { GraphChain, GraphNode } from "../src/core/contracts/graph.ts";
import type { MasteryTransition } from "../src/core/mastery/contract.ts";
import { computeFatigueSnapshot, fatigueLevelOf, latencyDrift, neuroPacingStateNote, type FatigueEvent } from "../src/core/neuro-pacing/fatigue.ts";
import { buildNightlyReplay } from "../src/core/neuro-pacing/nightly-replay.ts";
import { NEURO_PACING_HEADER, parseNeuroPacingEventInput, parseNeuroPacingSettings } from "../src/core/neuro-pacing/contract.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-neuro-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const service = await import("../src/server/neuro-pacing/service.ts");
const http = await import("../src/server/neuro-pacing/http.ts");
const store = await import("../src/server/neuro-pacing/store.ts");

const MIN = 60_000;
const NOW = new Date(2026, 11, 7, 21, 0, 0).getTime();
const iso = (ms: number) => new Date(ms).toISOString();

function answer(minutesAgo: number, extra: Partial<FatigueEvent> = {}): FatigueEvent {
	return { at: iso(NOW - minutesAgo * MIN), ...extra };
}

describe("fatigue detector", () => {
	it("maps scores to the four levels", () => {
		assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 9].map(fatigueLevelOf), ["fresh", "fresh", "warming_down", "warming_down", "elevated", "elevated", "saturated", "saturated"]);
	});

	it("a fresh sitting with clean answers is fresh", () => {
		const snapshot = computeFatigueSnapshot({ nowMs: NOW, sittingElapsedMs: 20 * MIN, events: [answer(5), answer(3)] });
		assert.equal(snapshot.level, "fresh");
		assert.equal(snapshot.score, 0);
		assert.deepEqual(snapshot.factors, []);
	});

	it("sitting weighs 1 from 50 minutes and 2 from 75", () => {
		assert.equal(computeFatigueSnapshot({ nowMs: NOW, sittingElapsedMs: 49 * MIN, events: [] }).score, 0);
		assert.equal(computeFatigueSnapshot({ nowMs: NOW, sittingElapsedMs: 50 * MIN, events: [] }).score, 1);
		const long = computeFatigueSnapshot({ nowMs: NOW, sittingElapsedMs: 80 * MIN, events: [] });
		assert.equal(long.score, 2);
		assert.equal(long.level, "warming_down");
		assert.match(long.summary, /80 min without a stop/);
		assert.equal(computeFatigueSnapshot({ nowMs: NOW, sittingElapsedMs: null, events: [] }).score, 0);
	});

	it("latency drift reads the learner's own recent median against their earlier one", () => {
		const history = Array.from({ length: 6 }, (_, i) => answer(120 + i * 10, { elapsedMs: 30_000 }));
		const slower = [answer(10, { elapsedMs: 66_000 }), answer(8, { elapsedMs: 66_000 }), answer(6, { elapsedMs: 66_000 })];
		assert.equal(latencyDrift([...history, ...slower], NOW - 45 * MIN), 2.2);
		const snapshot = computeFatigueSnapshot({ nowMs: NOW, sittingElapsedMs: 0, events: [...history, ...slower] });
		assert.deepEqual(
			snapshot.factors.map((factor) => [factor.signal, factor.weight]),
			[["latency_drift", 2]],
		);
		// Too few earlier answers: no baseline, no drift.
		assert.equal(latencyDrift([...history.slice(0, 3), ...slower], NOW - 45 * MIN), null);
	});

	it("a Wave 1 latency drift joins the learner's own (the larger counts); hypercorrection is not scored", () => {
		const snapshot = computeFatigueSnapshot({ nowMs: NOW, sittingElapsedMs: 0, events: [], extraSignals: { plmLatencyDrift: 1.7, hypercorrectionCount: 9 } });
		assert.deepEqual(
			snapshot.factors.map((factor) => [factor.signal, factor.weight]),
			[["latency_drift", 1]],
		);
	});

	it("two careless or execution slips in the last four answers weigh 2; older slips do not count", () => {
		const slips = computeFatigueSnapshot({
			nowMs: NOW,
			sittingElapsedMs: 0,
			events: [answer(12), answer(9, { missClass: "careless" }), answer(6), answer(3, { missClass: "execution" })],
		});
		assert.deepEqual(
			slips.factors.map((factor) => [factor.signal, factor.weight]),
			[["slips", 2]],
		);
		const stale = computeFatigueSnapshot({
			nowMs: NOW,
			sittingElapsedMs: 0,
			events: [answer(90, { missClass: "careless" }), answer(80, { missClass: "careless" }), answer(5)],
		});
		assert.equal(stale.score, 0);
		const conceptual = computeFatigueSnapshot({ nowMs: NOW, sittingElapsedMs: 0, events: [answer(5, { missClass: "structural" }), answer(3, { missClass: "structural" })] });
		assert.equal(conceptual.score, 0);
	});

	it("help on three of the last five answers weighs 1 (hints, or three glossary reveals)", () => {
		const helped = computeFatigueSnapshot({
			nowMs: NOW,
			sittingElapsedMs: 0,
			events: [answer(10, { hintsRevealed: 1 }), answer(8), answer(6, { hintsRevealed: 2 }), answer(4, { glossaryReveals: 3 }), answer(2)],
		});
		assert.deepEqual(
			helped.factors.map((factor) => [factor.signal, factor.weight]),
			[["assistance", 1]],
		);
		const light = computeFatigueSnapshot({ nowMs: NOW, sittingElapsedMs: 0, events: [answer(6, { hintsRevealed: 1 }), answer(4, { glossaryReveals: 2 }), answer(2)] });
		assert.equal(light.score, 0);
	});

	it("signals add up to saturated, and the tutor hears only elevated or saturated", () => {
		const saturated = computeFatigueSnapshot({
			nowMs: NOW,
			sittingElapsedMs: 90 * MIN,
			events: [answer(10, { hintsRevealed: 1 }), answer(8, { hintsRevealed: 1, missClass: "careless" }), answer(6, { hintsRevealed: 1 }), answer(4, { missClass: "execution" })],
		});
		assert.equal(saturated.score, 5);
		assert.equal(saturated.level, "elevated");
		const note = neuroPacingStateNote(saturated)!;
		assert.match(note, /^<neuro_pacing_state level="elevated">/);
		assert.match(note, /Fatigue is rising/);
		assert.match(note, /<\/neuro_pacing_state>$/);

		const worse = computeFatigueSnapshot({
			nowMs: NOW,
			sittingElapsedMs: 90 * MIN,
			events: [
				...Array.from({ length: 6 }, (_, i) => answer(120 + i * 10, { elapsedMs: 30_000 })),
				answer(10, { hintsRevealed: 1, elapsedMs: 60_000 }),
				answer(8, { hintsRevealed: 1, missClass: "careless", elapsedMs: 60_000 }),
				answer(6, { hintsRevealed: 1, elapsedMs: 60_000 }),
				answer(4, { missClass: "execution" }),
			],
		});
		assert.equal(worse.level, "saturated");
		assert.match(neuroPacingStateNote(worse)!, /likely saturated/);

		assert.equal(neuroPacingStateNote(computeFatigueSnapshot({ nowMs: NOW, sittingElapsedMs: 80 * MIN, events: [] })), undefined);
		assert.equal(neuroPacingStateNote(null), undefined);
	});
});

// ─── the nightly replay ─────────────────────────────────────────────────────

const DAY_START = new Date(2026, 11, 7, 4, 0, 0).getTime();
const DAY_END = new Date(2026, 11, 8, 4, 0, 0).getTime();
const TODAY = iso(new Date(2026, 11, 7, 10, 0, 0).getTime());
const YESTERDAY = iso(new Date(2026, 11, 6, 10, 0, 0).getTime());

function gnode(id: string, name: string, createdAt: string): GraphNode {
	return { id, name, statement: `${name} holds.`, aliases: [], createdAt, provenance: [] };
}

function chain(id: string, premises: string[], conclusion: string): GraphChain {
	return { id, premises, conclusion, provenance: [], createdAt: TODAY };
}

function transition(entityKey: string, direction: MasteryTransition["direction"], to: MasteryTransition["to"], at = TODAY): Pick<MasteryTransition, "at" | "entityKey" | "direction" | "to"> {
	return { at, entityKey, direction, to };
}

const NODES = [
	gnode("gen", "Generator lemma", TODAY),
	gnode("leaf", "Leaf fact", TODAY),
	gnode("old", "Old theorem", YESTERDAY),
	gnode("c1", "Consequence one", YESTERDAY),
	gnode("c2", "Consequence two", YESTERDAY),
];
const CHAINS = [chain("a1", ["gen"], "c1"), chain("a2", ["gen"], "c2"), chain("a3", ["old"], "c1")];
const ENTITIES = {
	"graph:old": { key: "graph:old", kind: "graph" as const, title: "Old theorem", detail: "Old theorem holds." },
	"plan:chat_1:deriv": { key: "plan:chat_1:deriv", kind: "plan" as const, title: "Derivative", detail: "Rates of change." },
	"plan:chat_1:limits": { key: "plan:chat_1:limits", kind: "plan" as const, title: "Limits", detail: "Approach." },
};

describe("nightly replay selection", () => {
	it("today's generators come first, then repaired, then progressed; yesterday's material is not tonight's", () => {
		const items = buildNightlyReplay({
			dayStartMs: DAY_START,
			dayEndMs: DAY_END,
			propositions: NODES,
			chains: CHAINS,
			transitions: [transition("graph:old", "recovered", "familiar"), transition("plan:chat_1:deriv", "up", "proficient"), transition("plan:chat_1:limits", "up", "familiar", YESTERDAY)],
			entities: ENTITIES,
			planDependents: (key) => (key === "plan:chat_1:deriv" ? ["Integrals"] : []),
		});
		assert.deepEqual(
			items.map((item) => [item.entityKey, item.reason]),
			[
				["graph:gen", "new"],
				["graph:old", "repaired"],
				["graph:leaf", "new"],
				["plan:chat_1:deriv", "progressed"],
			],
		);
		const gen = items[0]!;
		assert.equal(gen.kind, "graph");
		assert.equal(gen.reveal, "Generator lemma holds.");
		assert.deepEqual(gen.generates, ["Consequence one", "Consequence two"]);
		assert.match(gen.prompt, /Without your notes/);
		assert.deepEqual(items[3]!.generates, ["Integrals"]);
	});

	it("yesterday's \"review tomorrow\" marks lead, a clicked plan is lifted, and it caps at five", () => {
		const many = Array.from({ length: 8 }, (_, i) => gnode(`n${i}`, `Fresh ${i}`, TODAY));
		const input = {
			dayStartMs: DAY_START,
			dayEndMs: DAY_END,
			propositions: [...NODES, ...many],
			chains: CHAINS,
			transitions: [transition("plan:chat_1:deriv", "up", "proficient")],
			entities: ENTITIES,
			flagged: ["graph:c2", "graph:missing"],
		};
		const items = buildNightlyReplay({ ...input, clickedPlanKeys: new Set(["plan:chat_1:deriv"]) });
		assert.equal(items.length, 5);
		assert.deepEqual(items[0], { entityKey: "graph:c2", kind: "graph", title: "Consequence two", reveal: "Consequence two holds.", generates: [], reason: "flagged", prompt: items[0]!.prompt });
		assert.equal(items[1]!.entityKey, "graph:gen");
		// proficient (7) + clicks (4) outranks a fresh leaf proposition (10)…
		assert.equal(items[2]!.entityKey, "plan:chat_1:deriv");
		// …and without the clicks it does not make the five.
		assert.ok(!buildNightlyReplay(input).some((item) => item.entityKey === "plan:chat_1:deriv"));
	});

	it("an empty day replays nothing", () => {
		assert.deepEqual(buildNightlyReplay({ dayStartMs: DAY_START, dayEndMs: DAY_END, propositions: NODES.filter((node) => node.createdAt === YESTERDAY), chains: [], transitions: [], entities: {} }), []);
	});
});

// ─── server ─────────────────────────────────────────────────────────────────

describe("neuro-pacing contract", () => {
	it("settings clamp and default", () => {
		const settings = parseNeuroPacingSettings({ wakefulRestSeconds: 17, wakefulRestCooldownMinutes: 999, nightlyReminderHour: 30 });
		assert.equal(settings.wakefulRestSeconds, 20);
		assert.equal(settings.wakefulRestCooldownMinutes, 120);
		assert.equal(settings.wakefulRestEnabled, true);
		assert.equal(settings.nightlyReminderEnabled, false);
	});

	it("events parse strictly", () => {
		assert.equal(parseNeuroPacingEventInput({ kind: "nap" }), null);
		assert.deepEqual(parseNeuroPacingEventInput({ kind: "rest_completed", seconds: 500, boundary: "questions-run" }), { kind: "rest_completed", seconds: 120, boundary: "questions-run" });
		assert.deepEqual(parseNeuroPacingEventInput({ kind: "nightly_completed", marks: { "graph:a": "review", "graph:b": "maybe" }, dayKey: "2026-12-07" }), {
			kind: "nightly_completed",
			marks: { "graph:a": "review" },
			dayKey: "2026-12-07",
		});
	});
});

let clock = NOW;
let sitting: number | null = 0;
let ledgerEvents: FatigueEvent[] = [];

function deps(): import("../src/server/neuro-pacing/service.ts").NeuroPacingDeps {
	return {
		now: () => clock,
		sittingElapsedMs: async () => sitting,
		dayStartHour: () => 4,
		ledger: () => ({ events: ledgerEvents as never, transitions: [transition("graph:old", "recovered", "familiar")] as never, entities: ENTITIES as never }),
		graph: () => ({ nodes: NODES, chains: CHAINS }),
		listChats: () => [],
		getChat: () => null,
	};
}

beforeEach(() => {
	fs.rmSync(path.join(process.env.LH_DATA_DIR!, "neuro-pacing"), { recursive: true, force: true });
	store.clearNeuroPacingCacheForTests();
	clock = NOW;
	sitting = 0;
	ledgerEvents = [];
});

describe("neuro-pacing service", () => {
	it("a rest taken or skipped cools the invitation down for the configured minutes", async () => {
		assert.equal((await service.neuroPacingStatus(deps())).wakefulRestEligible, true);
		service.recordNeuroPacingEvent({ kind: "rest_skipped", boundary: "soft-goal" }, deps());
		const cooling = await service.neuroPacingStatus(deps());
		assert.equal(cooling.wakefulRestEligible, false);
		assert.equal(cooling.lastRestAt, iso(NOW));
		clock = NOW + 10 * MIN;
		assert.equal((await service.neuroPacingStatus(deps())).wakefulRestEligible, true);
		service.updateNeuroPacingSettings({ wakefulRestCooldownMinutes: 30 }, deps());
		assert.equal((await service.neuroPacingStatus(deps())).wakefulRestEligible, false);
		service.updateNeuroPacingSettings({ wakefulRestEnabled: false }, deps());
		clock = NOW + 60 * MIN;
		const off = await service.neuroPacingStatus(deps());
		assert.equal(off.wakefulRestEligible, false);
		// A patch merges: the cooldown survived the second patch.
		assert.equal(off.settings.wakefulRestCooldownMinutes, 30);
	});

	it("the status carries tonight's count, and a completed replay flags tomorrow's", async () => {
		const status = await service.neuroPacingStatus(deps());
		assert.equal(status.nightlyAvailableCount, 3);
		assert.equal(status.nightlyCompletedToday, false);
		const replay = service.nightlyReplayPackage(deps());
		assert.equal(replay.dayKey, "2026-12-07");
		const { event } = service.recordNeuroPacingEvent({ kind: "nightly_completed", marks: { "graph:leaf": "review", "graph:gen": "clear" } }, deps());
		assert.equal(event.dayKey, "2026-12-07");
		assert.equal((await service.neuroPacingStatus(deps())).nightlyCompletedToday, true);

		clock = new Date(2026, 11, 8, 21, 0, 0).getTime();
		const tomorrow = service.nightlyReplayPackage(deps());
		assert.equal(tomorrow.dayKey, "2026-12-08");
		assert.equal(tomorrow.completedToday, false);
		assert.deepEqual(
			tomorrow.items.map((item) => [item.entityKey, item.reason]),
			[["graph:leaf", "flagged"]],
		);
	});

	it("the fatigue read and the tutor note follow the detector setting", async () => {
		sitting = 90 * MIN;
		ledgerEvents = [answer(10, { hintsRevealed: 1 }), answer(8, { hintsRevealed: 1, missClass: "careless" }), answer(6, { hintsRevealed: 1 }), answer(4, { missClass: "execution" })];
		const status = await service.neuroPacingStatus(deps());
		assert.equal(status.fatigue?.level, "elevated");
		assert.match((await service.neuroPacingTutorNote(deps()))!, /<neuro_pacing_state level="elevated">/);
		sitting = 0;
		ledgerEvents = [];
		assert.equal(await service.neuroPacingTutorNote(deps()), undefined);
		sitting = 90 * MIN;
		ledgerEvents = [answer(10, { hintsRevealed: 1 }), answer(8, { hintsRevealed: 1, missClass: "careless" }), answer(6, { hintsRevealed: 1 }), answer(4, { missClass: "execution" })];
		service.updateNeuroPacingSettings({ fatigueDetectorEnabled: false }, deps());
		assert.equal((await service.neuroPacingStatus(deps())).fatigue, null);
		assert.equal(await service.neuroPacingTutorNote(deps()), undefined);
	});

	it("a bad event is a 400", () => {
		assert.throws(() => service.recordNeuroPacingEvent({ kind: "nap" }, deps()), (err: Error & { status?: number }) => err.status === 400);
	});
});

describe("neuro-pacing HTTP", () => {
	const ORIGIN = "http://localhost:3000";
	const write = (url: string, method: string, body: unknown, headers: Record<string, string> = { origin: ORIGIN, [NEURO_PACING_HEADER]: "1" }) =>
		new Request(`${ORIGIN}${url}`, { method, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

	it("writes need the same origin and the neuro-pacing header", async () => {
		assert.equal((await http.neuroPacingEventsResponse(write("/api/neuro-pacing/events", "POST", { kind: "rest_completed", seconds: 20 }, { origin: ORIGIN }), deps())).status, 403);
		assert.equal(
			(await http.neuroPacingEventsResponse(write("/api/neuro-pacing/events", "POST", { kind: "rest_completed", seconds: 20 }, { origin: "http://evil.test", [NEURO_PACING_HEADER]: "1" }), deps())).status,
			403,
		);
		const created = await http.neuroPacingEventsResponse(write("/api/neuro-pacing/events", "POST", { kind: "rest_completed", seconds: 20 }), deps());
		assert.equal(created.status, 201);
		assert.equal(((await created.json()) as { event: { kind: string } }).event.kind, "rest_completed");
		assert.equal((await http.neuroPacingEventsResponse(write("/api/neuro-pacing/events", "POST", { kind: "nap" }), deps())).status, 400);
		assert.equal((await http.neuroPacingEventsResponse(new Request(`${ORIGIN}/api/neuro-pacing/events`), deps())).status, 405);
	});

	it("settings read and patch; status and nightly read", async () => {
		const patched = await http.neuroPacingSettingsResponse(write("/api/neuro-pacing/settings", "PATCH", { wakefulRestSeconds: 30 }), deps());
		assert.equal(patched.status, 200);
		assert.equal(((await patched.json()) as { settings: { wakefulRestSeconds: number } }).settings.wakefulRestSeconds, 30);
		const read = await http.neuroPacingSettingsResponse(new Request(`${ORIGIN}/api/neuro-pacing/settings`), deps());
		assert.equal(((await read.json()) as { settings: { wakefulRestSeconds: number } }).settings.wakefulRestSeconds, 30);
		assert.equal((await http.neuroPacingStatusResponse(new Request(`${ORIGIN}/api/neuro-pacing/status`), deps())).status, 200);
		assert.equal((await http.neuroPacingStatusResponse(new Request(`${ORIGIN}/api/neuro-pacing/status`, { headers: { origin: "http://evil.test" } }), deps())).status, 403);
		const nightly = await http.neuroPacingNightlyResponse(new Request(`${ORIGIN}/api/neuro-pacing/nightly`), deps());
		assert.equal(((await nightly.json()) as { items: unknown[] }).items.length, 3);
	});
});
