/**
 * Mastery ledger (fork feature, docs/questions-and-mastery.md): the
 * prerequisite DAG — plan trees and the Atlas's `requires` edges, graph
 * chains, ancestors through cycles, the implicit refresh, and the
 * root-cause radar.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { CourseAtlas } from "../src/core/contracts/atlas.ts";
import type { PlanTree } from "../src/core/contracts/plan.ts";
import {
	ancestorsOf,
	applyImplicitRefresh,
	buildMasteryDag,
	findRootCauseSuspects,
	graphDagEdges,
	planDagEdges,
} from "../src/core/mastery/dag.ts";
import { emptyMasteryState } from "../src/core/mastery/engine.ts";
import type { MasteryEntityState, MasteryStage } from "../src/core/mastery/contract.ts";

const DAY = 86_400_000;
const NOW = Date.parse("2026-11-20T12:00:00.000Z");

function tree(nodes: string[], edges: Array<[string, string]>): PlanTree {
	return { nodes: nodes.map((id) => ({ id, title: id.toUpperCase() })), edges: edges.map(([from, to]) => ({ from, to })), version: 1 };
}

function state(key: string, stage: MasteryStage, patch: Partial<MasteryEntityState> = {}): MasteryEntityState {
	return { ...emptyMasteryState(key), stage, ...patch };
}

describe("mastery DAG: edges", () => {
	it("dedupes edges and drops self-loops", () => {
		const dag = buildMasteryDag([
			{ from: "a", to: "b" },
			{ from: "a", to: "b" },
			{ from: "c", to: "c" },
			{ from: "c", to: "b" },
		]);
		assert.deepEqual(dag.prerequisites.get("b"), ["a", "c"]);
		assert.deepEqual(dag.dependents.get("a"), ["b"]);
		assert.equal(dag.prerequisites.has("c"), false);
	});

	it("a single-plan session gives its tree's edges", () => {
		const edges = planDagEdges("chat_1", { tree: tree(["a", "b", "c"], [["a", "b"], ["b", "c"], ["x", "c"]]) });
		assert.deepEqual(edges, [
			{ from: "plan:chat_1:a", to: "plan:chat_1:b", kind: "plan-tree" },
			{ from: "plan:chat_1:b", to: "plan:chat_1:c", kind: "plan-tree" },
		]);
	});

	it("an Atlas maps each requires edge from the last nodes of one plan to the first nodes of the next", () => {
		const atlas = {
			title: "Course",
			overview: "o",
			activePlanId: "p2",
			plans: [
				{ id: "p1", title: "P1", kind: "core", depth: "standard", status: "consolidated", goal: "g", tree: tree(["a", "b"], [["a", "b"]]), createdAt: "", updatedAt: "" },
				{ id: "p2", title: "P2", kind: "core", depth: "standard", status: "active", goal: "g", tree: tree(["c", "d", "e"], [["c", "e"], ["d", "e"]]), createdAt: "", updatedAt: "" },
				{ id: "p3", title: "P3", kind: "core", depth: "standard", status: "seed", goal: "g", createdAt: "", updatedAt: "" },
			],
			edges: [
				{ from: "p1", to: "p2", relation: "requires" },
				{ from: "p2", to: "p3", relation: "requires" },
				{ from: "p1", to: "p3", relation: "enriches" },
			],
			version: 1,
			updatedAt: "",
		} as unknown as CourseAtlas;
		const edges = planDagEdges("chat_9", { atlas, tree: tree(["zzz"], []) });
		assert.deepEqual(
			edges.map((edge) => `${edge.from}>${edge.to}`).sort(),
			[
				"plan:chat_9:a>plan:chat_9:b",
				"plan:chat_9:b>plan:chat_9:c",
				"plan:chat_9:b>plan:chat_9:d",
				"plan:chat_9:c>plan:chat_9:e",
				"plan:chat_9:d>plan:chat_9:e",
			],
		);
	});

	it("each chain's premises are prerequisites of its conclusion", () => {
		assert.deepEqual(graphDagEdges([{ premises: ["n_a", "n_b"], conclusion: "n_c" }, { premises: ["n_c"], conclusion: "n_c" }]), [
			{ from: "graph:n_a", to: "graph:n_c", kind: "graph-chain" },
			{ from: "graph:n_b", to: "graph:n_c", kind: "graph-chain" },
		]);
	});

	it("ancestors come nearest first, bounded, and survive cycles", () => {
		const dag = buildMasteryDag([
			{ from: "a", to: "b" },
			{ from: "b", to: "c" },
			{ from: "c", to: "a" },
			{ from: "x", to: "b" },
			{ from: "y", to: "x" },
		]);
		assert.deepEqual(ancestorsOf(dag, "c", 2), [
			{ key: "b", distance: 1 },
			{ key: "a", distance: 2 },
			{ key: "x", distance: 2 },
		]);
		assert.deepEqual(ancestorsOf(dag, "c", 5).map((item) => item.key), ["b", "a", "x", "y"]);
	});
});

describe("mastery DAG: implicit refresh", () => {
	it("extends a direct prerequisite's anchor by 40% of its half-life (20% and 10% further up), never past the success", () => {
		const anchor = "2026-11-01T00:00:00.000Z";
		const pre = state("a", "proficient", { freshnessAnchorAt: anchor, halfLifeDays: 10 });
		const refreshed = applyImplicitRefresh(pre, "2026-11-10T00:00:00.000Z");
		assert.equal(refreshed?.freshnessAnchorAt, new Date(Date.parse(anchor) + 4 * DAY).toISOString());
		assert.equal(applyImplicitRefresh(pre, "2026-11-10T00:00:00.000Z", 2)?.freshnessAnchorAt, new Date(Date.parse(anchor) + 2 * DAY).toISOString());
		assert.equal(applyImplicitRefresh(pre, "2026-11-10T00:00:00.000Z", 3)?.freshnessAnchorAt, new Date(Date.parse(anchor) + 1 * DAY).toISOString());
		assert.equal(applyImplicitRefresh(pre, "2026-11-10T00:00:00.000Z", 4), null);
		assert.equal(refreshed?.implicitRefreshAt, "2026-11-10T00:00:00.000Z");
		const soon = applyImplicitRefresh(pre, "2026-11-02T00:00:00.000Z");
		assert.equal(soon?.freshnessAnchorAt, "2026-11-02T00:00:00.000Z");
		assert.equal(soon?.stage, "proficient", "the stage never changes");
	});

	it("gives nothing below familiar, with an open gap or a regression, without an anchor, or before the anchor", () => {
		assert.ok(applyImplicitRefresh(state("a", "familiar", { freshnessAnchorAt: "2026-11-01T00:00:00.000Z", halfLifeDays: 3 }), "2026-11-05T00:00:00.000Z"));
		assert.equal(applyImplicitRefresh(state("a", "attempted", { freshnessAnchorAt: "2026-11-01T00:00:00.000Z", halfLifeDays: 3 }), "2026-11-05T00:00:00.000Z"), null);
		assert.equal(applyImplicitRefresh(state("a", "proficient", { freshnessAnchorAt: "2026-11-01T00:00:00.000Z", halfLifeDays: 7, openGaps: ["sign"] }), "2026-11-05T00:00:00.000Z"), null);
		assert.equal(applyImplicitRefresh(state("a", "familiar", { freshnessAnchorAt: "2026-11-01T00:00:00.000Z", halfLifeDays: 3, regressedAt: "2026-11-01T00:00:00.000Z" }), "2026-11-05T00:00:00.000Z"), null);
		assert.equal(applyImplicitRefresh(state("a", "mastered"), "2026-11-05T00:00:00.000Z"), null);
		assert.equal(applyImplicitRefresh(state("a", "mastered", { freshnessAnchorAt: "2026-11-06T00:00:00.000Z", halfLifeDays: 14 }), "2026-11-05T00:00:00.000Z"), null);
	});
});

describe("mastery DAG: root-cause radar", () => {
	const dag = buildMasteryDag([
		{ from: "pre-fragile", to: "mid" },
		{ from: "pre-solid", to: "mid" },
		{ from: "mid", to: "target" },
		{ from: "pre-due", to: "target" },
		{ from: "pre-gap", to: "target" },
		{ from: "pre-unknown", to: "target" },
	]);
	const miss = (at: number, missClass?: "structural" | "execution") => ({
		eventId: `e${at}`,
		at: new Date(at).toISOString(),
		outcome: "incorrect" as const,
		...(missClass ? { missClass } : {}),
	});
	const base = new Map<string, MasteryEntityState>([
		["pre-fragile", state("pre-fragile", "attempted")],
		["pre-solid", state("pre-solid", "mastered", { freshnessAnchorAt: new Date(NOW - DAY).toISOString(), halfLifeDays: 30 })],
		["mid", state("mid", "familiar")],
		["pre-due", state("pre-due", "proficient", { freshnessAnchorAt: new Date(NOW - 30 * DAY).toISOString(), halfLifeDays: 7 })],
		["pre-gap", state("pre-gap", "proficient", { freshnessAnchorAt: new Date(NOW - DAY).toISOString(), halfLifeDays: 7, openGaps: ["slug"] })],
	]);

	it("two recent misses point at the weak, stale, gapped and unverified prerequisites", () => {
		const states = new Map(base);
		states.set("target", state("target", "attempted", { recentGraded: [miss(NOW - 2 * DAY, "execution"), miss(NOW - DAY, "execution")] }));
		const [report, ...rest] = findRootCauseSuspects(states, dag, NOW);
		assert.equal(rest.length, 0);
		assert.equal(report?.entityKey, "target");
		assert.equal(report?.misses, 2);
		assert.equal(report?.conceptualMiss, false);
		const byKey = Object.fromEntries(report!.suspects.map((suspect) => [suspect.key, suspect]));
		assert.deepEqual(byKey["mid"]?.reasons, ["familiar-only"]);
		assert.deepEqual(byKey["pre-due"]?.reasons, ["due"]);
		assert.deepEqual(byKey["pre-gap"]?.reasons, ["open-gap"]);
		assert.deepEqual(byKey["pre-unknown"]?.reasons, ["unverified"]);
		assert.equal(byKey["pre-fragile"]?.distance, 2);
		assert.deepEqual(byKey["pre-fragile"]?.reasons, ["fragile"]);
		assert.equal(byKey["pre-solid"], undefined, "a fresh mastered prerequisite is not a suspect");
		assert.ok(report!.suspects.findIndex((s) => s.key === "pre-fragile") > report!.suspects.findIndex((s) => s.key === "mid"), "nearest first");
	});

	it("one structural miss is enough; one plain miss or old misses are not", () => {
		const conceptual = new Map(base);
		conceptual.set("target", state("target", "familiar", { recentGraded: [miss(NOW - DAY, "structural")] }));
		assert.equal(findRootCauseSuspects(conceptual, dag, NOW)[0]?.conceptualMiss, true);
		const single = new Map(base);
		single.set("target", state("target", "familiar", { recentGraded: [miss(NOW - DAY, "execution")] }));
		assert.equal(findRootCauseSuspects(single, dag, NOW).length, 0);
		const old = new Map(base);
		old.set("target", state("target", "familiar", { recentGraded: [miss(NOW - 60 * DAY), miss(NOW - 50 * DAY)] }));
		assert.equal(findRootCauseSuspects(old, dag, NOW).length, 0);
	});
});
