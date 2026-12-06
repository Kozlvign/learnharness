/**
 * Wave 1 — FIRe, knockout, centrality R targets and exam deadlines (fork
 * feature, docs/questions-and-mastery.md, "Implicit repetition and
 * centrality" and "Exam deadlines"): weighted multi-hop credit with a
 * noisy-OR cap, the stability bonus, knockout alerts and their clearing,
 * the incremental replay matching the full one, the tiers' bands, the
 * deadline projections, the challenge's prerequisite-alert category and
 * exam sprint, and the tutor's context line.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { masteryContextNote } from "../src/core/mastery/context.ts";
import {
	parseMasteryDeadline,
	parseMasterySettings,
	type MasteryDeadline,
	type MasteryEntity,
	type MasteryEntityState,
	type MasteryEvent,
} from "../src/core/mastery/contract.ts";
import { buildMasteryDag } from "../src/core/mastery/dag.ts";
import {
	DEADLINE_CENTRALITY_WEIGHT,
	deadlinePriorities,
	deadlineTargetMs,
	projectDeadline,
	projectEntityForDeadline,
} from "../src/core/mastery/deadline.ts";
import { emptyMasteryState, extendMasteryReplay, replayMastery, type MasteryEngineOptions } from "../src/core/mastery/engine.ts";
import {
	applyFireImplicitCredit,
	applyKnockout,
	centralityProfileOf,
	clearPrereqAlert,
	computeFireWeights,
	FIRE_MAX_COMBINED_WEIGHT,
	fireEdgeWeight,
	fireGraphOf,
	knockoutTargets,
	knockoutTriggered,
	retrievabilityTargetsOf,
} from "../src/core/mastery/fire.ts";
import { computeFreshness } from "../src/core/mastery/freshness.ts";
import { DEFAULT_FSRS_CALIBRATION, intervalForRetrievability } from "../src/core/mastery/fsrs.ts";
import { masteryEntityView } from "../src/core/mastery/views.ts";
import { buildMasteryChallenge } from "../src/core/questions/challenge.ts";
import type { QuestionRecord } from "../src/core/questions/contract.ts";
import { deadlineScopeKeys } from "../src/server/mastery/deadlines.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T0 = Date.parse("2026-11-02T10:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();
/** A study day per calendar day in UTC, independent of the machine's zone. */
const dayKeyOf = (ms: number) => new Date(ms - 4 * HOUR).toISOString().slice(0, 10);
const options: MasteryEngineOptions = { dayKeyOf };

let seq = 0;
function ev(entityKeys: string[], atMs: number, overrides: Partial<MasteryEvent> = {}): MasteryEvent {
	seq += 1;
	return {
		id: `me_${String(seq).padStart(4, "0")}`,
		dedupeKey: `fire:${seq}`,
		at: iso(atMs),
		recordedAt: iso(atMs),
		source: "teach",
		entityKeys,
		outcome: "correct",
		mixedContext: false,
		format: "open",
		reasoning: true,
		rung: 4,
		confidence: 90,
		...overrides,
	};
}

/** A state with a memory: `stage`, stability `S` days, anchored at `anchorMs`. */
function memory(key: string, stage: MasteryEntityState["stage"], stabilityDays: number, anchorMs: number, patch: Partial<MasteryEntityState> = {}): MasteryEntityState {
	return {
		...emptyMasteryState(key),
		stage,
		peakStage: stage,
		freshnessAnchorAt: iso(anchorMs),
		stabilityDays,
		halfLifeDays: stabilityDays,
		lastGradedAt: iso(anchorMs),
		...patch,
	};
}

// ─── FIRe ───────────────────────────────────────────────────────────────────

describe("FIRe weights", () => {
	it("weighs each edge by its kind and multiplies along a path", () => {
		const dag = buildMasteryDag([
			{ from: "p1", to: "x", kind: "plan-tree" },
			{ from: "p2", to: "p1", kind: "graph-chain" },
			{ from: "p3", to: "x", kind: "atlas-requires" },
			{ from: "p4", to: "x" },
		]);
		assert.equal(fireEdgeWeight(dag, "p1", "x"), 0.55);
		assert.equal(fireEdgeWeight(dag, "p3", "x"), 0.35);
		assert.equal(fireEdgeWeight(dag, "p4", "x"), 0.5, "an edge with no kind carries the default");
		const credits = computeFireWeights(["x"], fireGraphOf(dag));
		assert.deepEqual(Object.fromEntries([...credits].map(([key, credit]) => [key, credit.weight])), { p1: 0.55, p2: 0.275, p3: 0.35, p4: 0.5 });
		assert.equal(credits.get("p2")?.depth, 2);
	});

	it("combines the paths to one prerequisite as a noisy-OR, capped", () => {
		const diamond = buildMasteryDag([
			{ from: "a", to: "x" },
			{ from: "b", to: "x" },
			{ from: "r", to: "a" },
			{ from: "r", to: "b" },
		]);
		const credit = computeFireWeights(["x"], fireGraphOf(diamond)).get("r");
		assert.deepEqual(credit, { weight: 0.4375, depth: 2, paths: 2 }, "1 − (1 − 0.25)²");
		// Heavy edges: the cap holds, for a single edge and for combined paths.
		const heavy = computeFireWeights(["x"], { prerequisitesOf: (key) => diamond.prerequisites.get(key) ?? [], edgeWeightOf: () => 0.9 });
		assert.equal(heavy.get("a")?.weight, FIRE_MAX_COMBINED_WEIGHT);
		assert.equal(heavy.get("r")?.weight, FIRE_MAX_COMBINED_WEIGHT);
	});

	it("stops four levels up and drops paths under 5%, survives cycles and never credits a start", () => {
		const chain = buildMasteryDag([
			{ from: "l1", to: "x" },
			{ from: "l2", to: "l1" },
			{ from: "l3", to: "l2" },
			{ from: "l4", to: "l3" },
			{ from: "l5", to: "l4" },
		]);
		const full = computeFireWeights(["x"], { prerequisitesOf: (key) => chain.prerequisites.get(key) ?? [], edgeWeightOf: () => 1 });
		assert.deepEqual([...full.keys()].sort(), ["l1", "l2", "l3", "l4"]);
		const light = computeFireWeights(["x"], { prerequisitesOf: (key) => chain.prerequisites.get(key) ?? [], edgeWeightOf: () => 0.2 });
		assert.deepEqual([...light.keys()], ["l1"], "0.2 × 0.2 = 0.04 is under 5%");
		const cycle = computeFireWeights(["a"], { prerequisitesOf: (key) => (key === "a" ? ["b"] : ["a"]) });
		assert.deepEqual([...cycle.keys()], ["b"]);
		assert.equal(computeFireWeights(["x", "l1"], fireGraphOf(chain)).has("l1"), false);
	});
});

describe("FIRe credit", () => {
	it("moves the anchor by weight × stability, never past the success, and keeps the stage", () => {
		const familiar = memory("p", "familiar", 10, T0);
		const credited = applyFireImplicitCredit(familiar, iso(T0 + 5 * DAY), 0.3, { dayKeyOf })!;
		assert.equal(credited.freshnessAnchorAt, iso(T0 + 3 * DAY));
		assert.equal(credited.implicitRefreshAt, iso(T0 + 5 * DAY));
		assert.equal(credited.stage, "familiar");
		assert.equal(credited.stabilityDays, 10, "a familiar memory gets no stability bonus");
		const capped = applyFireImplicitCredit(familiar, iso(T0 + DAY), 0.5, { dayKeyOf })!;
		assert.equal(capped.freshnessAnchorAt, iso(T0 + DAY), "never past the success");
	});

	it("grows a proficient memory's stability after real spacing, by at most 20% × weight", () => {
		const proficient = memory("p", "proficient", 10, T0);
		const spaced = applyFireImplicitCredit(proficient, iso(T0 + 5 * DAY), 0.5, { dayKeyOf })!;
		// maturity = 5 / 10 → S × (1 + 0.2 × 0.5 × 0.5)
		assert.equal(spaced.stabilityDays, 10.5);
		assert.equal(spaced.halfLifeDays, 10.5);
		assert.equal(spaced.stage, "proficient");
		const sameDay = applyFireImplicitCredit(proficient, iso(T0 + 2 * HOUR), 0.5, { dayKeyOf })!;
		assert.equal(sameDay.stabilityDays, 10, "no bonus without spacing");
	});

	it("skips memories below familiar, with an open gap or a regression", () => {
		assert.equal(applyFireImplicitCredit(memory("p", "attempted", 10, T0), iso(T0 + DAY), 0.5), null);
		assert.equal(applyFireImplicitCredit(memory("p", "proficient", 10, T0, { openGaps: ["g1"] }), iso(T0 + DAY), 0.5), null);
		assert.equal(applyFireImplicitCredit(memory("p", "familiar", 10, T0, { regressedAt: iso(T0) }), iso(T0 + DAY), 0.5), null);
		assert.equal(applyFireImplicitCredit(memory("p", "familiar", 10, T0), iso(T0), 0.5), null);
	});

	it("in the replay: a plan-tree prerequisite is credited at 0.55 and grows when spaced", () => {
		const pre = "plan:c:pre";
		const node = "plan:c:node";
		const dag = buildMasteryDag([{ from: pre, to: node, kind: "plan-tree" }]);
		const graph = fireGraphOf(dag);
		const engine: MasteryEngineOptions = { ...options, prerequisitesOf: graph.prerequisitesOf, edgeWeightOf: graph.edgeWeightOf };
		const p1 = ev([pre], T0);
		const p2 = ev([pre], T0 + 10 * 60_000);
		const before = replayMastery([p1, p2], engine).states.get(pre)!;
		assert.equal(before.stage, "proficient");
		const stability = before.stabilityDays!;
		const later = ev([node], T0 + 4 * DAY, { rung: 5 });
		const after = replayMastery([p1, p2, later], engine).states.get(pre)!;
		assert.equal(after.stage, "proficient");
		assert.equal(after.freshnessAnchorAt, iso(T0 + 10 * 60_000 + 0.55 * stability * DAY));
		assert.ok(after.stabilityDays! > stability && after.stabilityDays! <= stability * (1 + 0.2 * 0.55));
	});
});

// ─── knockout ───────────────────────────────────────────────────────────────

describe("knockout", () => {
	it("triggers on a structural miss, a regression from proficient or a new gap", () => {
		const familiar = { stage: "familiar" as const, openGaps: [] };
		assert.equal(knockoutTriggered({ outcome: "incorrect", missClass: "structural" }, familiar, familiar), true);
		assert.equal(knockoutTriggered({ outcome: "incorrect", missClass: "careless" }, familiar, familiar), false);
		assert.equal(knockoutTriggered({ outcome: "incorrect" }, { stage: "proficient", openGaps: [] }, familiar), true);
		assert.equal(knockoutTriggered({ outcome: "partial" }, familiar, { stage: "familiar", openGaps: ["g"] }), true);
	});

	it("reaches two levels down, alerts and caps the stability without moving a stage", () => {
		const dependents = new Map([["p", ["d1"]], ["d1", ["d2"]], ["d2", ["d3"]]]);
		assert.deepEqual([...knockoutTargets("p", (key) => dependents.get(key) ?? [])], [["d1", 1], ["d2", 2]]);
		const near = applyKnockout(memory("d1", "proficient", 30, T0), iso(T0 + DAY), "p", 1)!;
		assert.equal(near.stage, "proficient");
		assert.equal(near.stabilityDays, 5);
		assert.equal(near.prereqAlertAt, iso(T0 + DAY));
		assert.equal(near.prereqAlertSource, "p");
		assert.equal(near.prereqAlertDepth, 1);
		assert.equal(applyKnockout(memory("d2", "mastered", 30, T0), iso(T0), "p", 2)!.stabilityDays, 10);
		assert.equal(applyKnockout(emptyMasteryState("d"), iso(T0), "p", 1), null, "nothing to warn before it starts");
		assert.equal(clearPrereqAlert(near, "other"), null, "only the prerequisite that raised it clears it");
		assert.equal(clearPrereqAlert(near, "p")?.prereqAlertAt, null);
	});

	it("in the replay: a structural miss alerts the dependents; a calibrated success there clears it", () => {
		const pre = "plan:c:pre";
		const dep = "plan:c:dep";
		const dag = buildMasteryDag([{ from: pre, to: dep, kind: "plan-tree" }]);
		const graph = fireGraphOf(dag);
		const engine: MasteryEngineOptions = {
			...options,
			prerequisitesOf: graph.prerequisitesOf,
			edgeWeightOf: graph.edgeWeightOf,
			dependentsOf: (key) => dag.dependents.get(key) ?? [],
		};
		const events = [
			ev([pre], T0),
			ev([pre], T0 + 10 * 60_000),
			ev([dep], T0 + 20 * 60_000),
			ev([dep], T0 + 30 * 60_000),
			ev([pre], T0 + 2 * DAY, { outcome: "incorrect", missClass: "structural" }),
		];
		const knocked = replayMastery(events, engine).states.get(dep)!;
		assert.equal(knocked.prereqAlertAt, events[4]!.at);
		assert.equal(knocked.prereqAlertSource, pre);
		assert.equal(knocked.stage, "proficient");
		assert.ok((knocked.stabilityDays ?? 0) <= 5);
		const cleared = replayMastery([...events, ev([dep], T0 + 3 * DAY, { rung: 4 })], engine).states.get(dep)!;
		assert.equal(cleared.prereqAlertAt, null);
		// The incremental replay matches the full one.
		const all = [...events, ev([dep], T0 + 3 * DAY, { rung: 5 }), ev([pre], T0 + 4 * DAY, { rung: 4 })];
		const full = replayMastery(all, engine);
		const extended = extendMasteryReplay(replayMastery(all.slice(0, 3), engine), all.slice(3), engine)!;
		assert.deepEqual([...extended.states], [...full.states]);
		assert.deepEqual(extended.transitions, full.transitions);
	});
});

// ─── centrality ─────────────────────────────────────────────────────────────

describe("centrality R targets", () => {
	// f → a → c, f → b: f fundamental, a intermediate, b and c leaves.
	const dag = buildMasteryDag([
		{ from: "f", to: "a" },
		{ from: "f", to: "b" },
		{ from: "a", to: "c" },
	]);

	it("sets each tier's bands; an entity outside the DAG keeps the defaults", () => {
		assert.deepEqual(retrievabilityTargetsOf(dag, "f"), { tier: "fundamental", freshMin: 0.94, dueBelow: 0.86 });
		assert.deepEqual(retrievabilityTargetsOf(dag, "a"), { tier: "intermediate", freshMin: 0.9, dueBelow: 0.78 });
		assert.deepEqual(retrievabilityTargetsOf(dag, "c"), { tier: "leaf", freshMin: 0.85, dueBelow: 0.72 });
		assert.deepEqual(retrievabilityTargetsOf(dag, "lonely"), { tier: null, freshMin: 0.9, dueBelow: 0.78 });
		assert.deepEqual(retrievabilityTargetsOf(null, "f"), { tier: null, freshMin: 0.9, dueBelow: 0.78 });
		assert.equal(centralityProfileOf(dag, "f").transitiveDependents, 3);
	});

	it("the same R is due on a fundamental and still fine on a leaf", () => {
		const stability = 10;
		const at = (r: number) => T0 + intervalForRetrievability(stability, r) * DAY;
		const state = memory("x", "proficient", stability, T0);
		const read = (nowMs: number, key: string) => computeFreshness(state, nowMs, null, retrievabilityTargetsOf(dag, key))!;
		assert.equal(read(at(0.8), "f").state, "due");
		assert.equal(read(at(0.8), "a").state, "aging");
		assert.equal(read(at(0.8), "c").state, "aging");
		assert.equal(read(at(0.875), "c").state, "fresh");
		assert.equal(read(at(0.875), "f").state, "aging");
		// The recheck date follows the tier's due band.
		assert.ok(Date.parse(read(T0, "f").dueAt) < Date.parse(read(T0, "a").dueAt));
		assert.ok(Date.parse(read(T0, "a").dueAt) < Date.parse(read(T0, "c").dueAt));
		assert.equal(read(T0, "f").targetDueBelow, 0.86);
		assert.equal(computeFreshness(state, T0)?.targetDueBelow, undefined, "no targets, no echo");
	});

	it("the entity view carries its tier and bands", () => {
		const entity: MasteryEntity = { key: "f", kind: "graph", title: "F", firstSeenAt: iso(T0), updatedAt: iso(T0) };
		const view = masteryEntityView(entity, memory("f", "proficient", 10, T0), T0, dayKeyOf, { dag });
		assert.deepEqual(view.centrality, { directDependents: 2, transitiveDependents: 3, tier: "fundamental", rTargetFresh: 0.94, rTargetDue: 0.86 });
		assert.equal(view.freshness?.centralityTier, "fundamental");
	});
});

// ─── deadlines ──────────────────────────────────────────────────────────────

const deadline = (patch: Partial<MasteryDeadline> = {}): MasteryDeadline => ({
	id: "exam_1",
	scopeKind: "chat",
	scopeId: "c",
	title: "Midterm",
	targetDate: "2026-11-30",
	...patch,
});

describe("exam deadlines", () => {
	it("parses and validates deadlines in the settings", () => {
		assert.deepEqual(parseMasteryDeadline(deadline({ targetR: 0.925 })), { ...deadline(), targetR: 0.93 });
		assert.equal(parseMasteryDeadline(deadline({ targetDate: "2026-02-30" })), null);
		assert.equal(parseMasteryDeadline(deadline({ targetR: 0.5 })), null);
		assert.equal(parseMasteryDeadline(deadline({ title: "x".repeat(121) })), null);
		assert.equal(parseMasteryDeadline({ ...deadline(), scopeKind: "graph" }), null);
		assert.deepEqual(parseMasterySettings({ enabled: true, deadlines: [deadline(), deadline({ title: "Duplicate" })] }).deadlines, [deadline()]);
		assert.equal("deadlines" in parseMasterySettings({ enabled: true, deadlines: [] }), false);
	});

	it("puts the exam at 09:00 local time", () => {
		const at = new Date(deadlineTargetMs(deadline()));
		assert.deepEqual([at.getFullYear(), at.getMonth() + 1, at.getDate(), at.getHours(), at.getMinutes()], [2026, 11, 30, 9, 0]);
	});

	it("projects R on the day and the gain of a review now, weighted by centrality", () => {
		const nowMs = T0;
		const targetMs = T0 + 20 * DAY;
		const state = memory("k", "proficient", 5, T0 - 2 * DAY);
		const leaf = projectEntityForDeadline("k", state, { nowMs, targetMs, targetR: 0.9, tier: "leaf" })!;
		const fundamental = projectEntityForDeadline("k", state, { nowMs, targetMs, targetR: 0.9, tier: "fundamental" })!;
		assert.ok(leaf.rAtExam < leaf.rNow);
		assert.ok(leaf.rAtExamIfReviewed > leaf.rAtExam);
		assert.equal(leaf.belowTarget, true);
		assert.ok(Math.abs(fundamental.priority / leaf.priority - DEADLINE_CENTRALITY_WEIGHT.fundamental / DEADLINE_CENTRALITY_WEIGHT.leaf) < 0.01);
		const safe = projectEntityForDeadline("k", memory("k", "mastered", 365, T0), { nowMs, targetMs, targetR: 0.9 })!;
		assert.equal(safe.belowTarget, false);
		assert.equal(safe.priority, 0);
		assert.equal(projectEntityForDeadline("k", emptyMasteryState("k"), { nowMs, targetMs, targetR: 0.9 }), null);
	});

	it("summarizes a deadline: tracked, unlearned, mean R on the day and the reviews worth the most", () => {
		const dag = buildMasteryDag([
			{ from: "plan:c:f", to: "plan:c:a" },
			{ from: "plan:c:f", to: "plan:c:b" },
		]);
		const states = new Map<string, MasteryEntityState>([
			["plan:c:f", memory("plan:c:f", "proficient", 4, T0 - DAY)],
			["plan:c:a", memory("plan:c:a", "proficient", 4, T0 - DAY)],
			["plan:c:b", memory("plan:c:b", "mastered", 365, T0)],
			["plan:c:new", { ...emptyMasteryState("plan:c:new"), stage: "attempted" }],
		]);
		const nowMs = deadlineTargetMs(deadline()) - 10 * DAY;
		const projection = projectDeadline({ deadline: deadline(), keys: [...states.keys(), "plan:c:unseen"], states, nowMs, dag });
		assert.equal(projection.daysLeft, 10);
		assert.equal(projection.active, true);
		assert.equal(projection.entities, 5);
		assert.equal(projection.tracked, 3);
		assert.equal(projection.unlearned, 2);
		assert.equal(projection.belowTarget, 2);
		assert.deepEqual(projection.top.map((item) => item.key), ["plan:c:f", "plan:c:a"], "the fundamental first; what reaches the exam above target is left alone");
		assert.ok(projection.expectedR !== null && projection.expectedR > 0 && projection.expectedR < 1);
		const past = projectDeadline({ deadline: deadline(), keys: states.keys(), states, nowMs: deadlineTargetMs(deadline()) + 2 * DAY, dag });
		assert.equal(past.active, false);
		assert.equal(past.daysLeft, -2);
		assert.equal(deadlinePriorities([deadline()], () => states.keys(), { states, nowMs: deadlineTargetMs(deadline()) + DAY, dag }).size, 0);
	});

	it("resolves a course deadline to its plan nodes and a topic deadline to the topic and its subtopics", () => {
		const ledger = {
			entities: {
				"plan:c:a": { key: "plan:c:a", kind: "plan", title: "A", chatId: "c", firstSeenAt: iso(T0), updatedAt: iso(T0) },
				"plan:other:a": { key: "plan:other:a", kind: "plan", title: "A", chatId: "other", firstSeenAt: iso(T0), updatedAt: iso(T0) },
			} as Record<string, MasteryEntity>,
			states: new Map([["plan:c:b", emptyMasteryState("plan:c:b")]]),
		};
		assert.deepEqual([...deadlineScopeKeys(deadline(), ledger, [])].sort(), ["plan:c:a", "plan:c:b"]);
		const topics = [
			{ id: "t", parentId: null },
			{ id: "t_child", parentId: "t" },
			{ id: "u", parentId: null },
		];
		assert.deepEqual([...deadlineScopeKeys(deadline({ scopeKind: "topic", scopeId: "t" }), ledger, topics)].sort(), ["topic:t", "topic:t_child"]);
	});
});

// ─── challenge and context ──────────────────────────────────────────────────

function question(id: string, topicId: string): QuestionRecord {
	return {
		id,
		kind: "tf",
		origin: "manual",
		stem: id,
		tf: { answer: true },
		hints: [],
		links: [],
		tags: [],
		flagged: false,
		archived: false,
		topicId,
		createdAt: iso(T0 - 100 * HOUR),
		updatedAt: iso(T0 - 100 * HOUR),
	};
}

describe("challenge under Wave 1", () => {
	it("serves a knocked-out prerequisite's dependents after linked misses and before fragile topics", () => {
		const states = new Map<string, MasteryEntityState>([
			["topic:fragile", memory("topic:fragile", "familiar", 10, T0 - HOUR)],
			["topic:alerted", memory("topic:alerted", "proficient", 10, T0 - HOUR, { prereqAlertAt: iso(T0 - HOUR), prereqAlertSource: "topic:base", prereqAlertDepth: 1 })],
		]);
		const result = buildMasteryChallenge({
			questions: [question("q-fragile", "fragile"), question("q-alerted", "alerted")],
			stats: new Map(),
			states,
			nowMs: T0,
			dayKeyOf,
		});
		assert.deepEqual(result.picks.map((pick) => [pick.questionId, pick.category]), [["q-alerted", "prereq-alert"], ["q-fragile", "fragile"]]);
	});

	it("an exam sprint keeps to its scope and serves the biggest gain on the exam day first", () => {
		const nowMs = deadlineTargetMs(deadline()) - 20 * DAY;
		const states = new Map<string, MasteryEntityState>([
			// Fresh today, forgotten by the exam: only the deadline brings it.
			["topic:soon-forgotten", memory("topic:soon-forgotten", "mastered", 3, nowMs - 2 * HOUR, { proficientAt: iso(nowMs - 2 * HOUR) })],
			// Aging now, by R alone.
			["topic:aging", memory("topic:aging", "mastered", 2, nowMs - 3 * DAY, { proficientAt: iso(nowMs - 30 * DAY) })],
			["topic:elsewhere", memory("topic:elsewhere", "mastered", 2, nowMs - 3 * DAY, { proficientAt: iso(nowMs - 30 * DAY) })],
		]);
		const exam = deadline({ scopeKind: "topic", scopeId: "soon-forgotten" });
		const scope = (d: MasteryDeadline) => (d.id === exam.id ? ["topic:soon-forgotten", "topic:aging"] : []);
		const questions = [question("q-soon", "soon-forgotten"), question("q-aging", "aging"), question("q-elsewhere", "elsewhere")];
		const base = { questions, stats: new Map(), states, nowMs, dayKeyOf };
		const plain = buildMasteryChallenge(base);
		assert.deepEqual(plain.picks.map((pick) => pick.questionId).sort(), ["q-aging", "q-elsewhere"], "without a deadline the fresh topic waits");
		const sprint = buildMasteryChallenge({ ...base, deadlines: [exam], deadlineScopeOf: scope, deadlineId: exam.id });
		const priorities = deadlinePriorities([exam], scope, { states, nowMs });
		const byGain = ["topic:soon-forgotten", "topic:aging"].sort((a, b) => priorities.get(b)! - priorities.get(a)!);
		assert.deepEqual(
			sprint.picks.map((pick) => pick.questionId),
			byGain.map((key) => (key === "topic:aging" ? "q-aging" : "q-soon")),
			"the fresh topic joins, the one outside the scope does not",
		);
		assert.ok(sprint.picks.every((pick) => pick.category === "aging"));
	});

	it("tells the tutor which topics rest on a knocked-out prerequisite", () => {
		const entity = (key: string, title: string): MasteryEntity => ({ key, kind: "plan", title, chatId: "c", nodeId: key.split(":")[2], firstSeenAt: iso(T0), updatedAt: iso(T0) });
		const views = [
			masteryEntityView(entity("plan:c:base", "Limits"), memory("plan:c:base", "familiar", 3, T0), T0, dayKeyOf),
			masteryEntityView(
				entity("plan:c:top", "Derivatives"),
				memory("plan:c:top", "proficient", 5, T0, { prereqAlertAt: iso(T0), prereqAlertSource: "plan:c:base", prereqAlertDepth: 2 }),
				T0,
				dayKeyOf,
			),
		];
		const note = masteryContextNote(
			{
				generatedAt: iso(T0),
				eventCount: 2,
				counts: {
					plan: { not_started: 0, attempted: 0, familiar: 1, proficient: 1, mastered: 0 },
					graph: { not_started: 0, attempted: 0, familiar: 0, proficient: 0, mastered: 0 },
					topic: { not_started: 0, attempted: 0, familiar: 0, proficient: 0, mastered: 0 },
				},
				freshness: { fresh: 2, aging: 0, due: 0 },
				entities: views,
				rootCauses: [],
				calibration: DEFAULT_FSRS_CALIBRATION,
			},
			{ mode: "teach", chatId: "c" },
		);
		assert.ok(note?.includes("A prerequisite they build on was knocked out"), note);
		assert.ok(note?.includes("- Derivatives [node: top]: rests on Limits (two levels up), knocked out 2026-11-02"), note);
	});
});
