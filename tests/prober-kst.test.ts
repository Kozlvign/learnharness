/**
 * KST probing — the pure engine (fork, Wave 2 — docs/deep-rigor.md).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	binaryEntropy,
	computeKstState,
	enumerateDownSets,
	entropyReductionPct,
	expectedInfoGain,
	EXACT_STATE_CAP,
	kstConfigFor,
	kstGraphProblems,
	kstLikelihood,
	kstPriorFromMastery,
	KST_DEFAULT_CONFIG,
	type KstEdge,
	type KstNode,
	type KstObservation,
} from "../src/core/prober/kst.ts";
import type { MasteryTagView } from "../src/core/mastery/tags.ts";

const chain = (n: number): { nodes: KstNode[]; edges: KstEdge[] } => {
	const nodes = Array.from({ length: n }, (_, i) => ({ id: `c${i}`, title: `Concept ${i}` }));
	return { nodes, edges: nodes.slice(1).map((node, i) => ({ from: `c${i}`, to: node.id })) };
};

const obs = (nodeId: string, outcome: KstObservation["outcome"], patch: Partial<KstObservation> = {}): KstObservation =>
	({ nodeId, outcome, format: "mcq", ...patch });

const view = (patch: Partial<MasteryTagView>): MasteryTagView => ({
	stage: "familiar",
	peakStage: "familiar",
	freshness: null,
	openGaps: [],
	overconfidentMissAt: null,
	regressedAt: null,
	bridgedAlertAt: null,
	leechCount: 0,
	...patch,
} as MasteryTagView);

const fresh = { state: "fresh", retrievability: 0.95, stabilityDays: 20, elapsedDays: 2 } as unknown as MasteryTagView["freshness"];
const due = { state: "due", retrievability: 0.6, stabilityDays: 3, elapsedDays: 9 } as unknown as MasteryTagView["freshness"];

describe("KST graph validation", () => {
	it("accepts a DAG and names cycles, unknown endpoints, self-loops and size bounds", () => {
		const { nodes, edges } = chain(6);
		assert.deepEqual(kstGraphProblems(nodes, edges), []);
		const cyclic = kstGraphProblems(nodes, [...edges, { from: "c5", to: "c2" }]);
		assert.equal(cyclic.length, 1);
		assert.match(cyclic[0]!, /cycle through: c2, c3, c4, c5/);
		assert.ok(kstGraphProblems(nodes, [{ from: "c0", to: "zz" }]).some((p) => p.includes('unknown dependent "zz"')));
		assert.ok(kstGraphProblems(nodes, [{ from: "c1", to: "c1" }]).some((p) => p.includes("cannot require itself")));
		assert.ok(kstGraphProblems(nodes.slice(0, 3), []).some((p) => p.includes("between 6 and 60")));
		assert.ok(kstGraphProblems([...nodes, { id: "c0", title: "Again" }], edges).some((p) => p.includes('duplicate node id "c0"')));
	});

	it("enumerates exactly the down-sets and gives up above the cap", () => {
		// A chain of n has n + 1 down-sets; an antichain of n has 2^n.
		assert.equal(enumerateDownSets([[], [0], [1], [2]], EXACT_STATE_CAP)!.length, 5);
		assert.equal(enumerateDownSets([[], [], [], []], EXACT_STATE_CAP)!.length, 16);
		// A diamond a → b, a → c, (b, c) → d: {}, {a}, {a,b}, {a,c}, {a,b,c}, {a,b,c,d}.
		assert.equal(enumerateDownSets([[], [0], [0], [1, 2]], EXACT_STATE_CAP)!.length, 6);
		assert.equal(enumerateDownSets(Array.from({ length: 13 }, () => []), EXACT_STATE_CAP), null, "2^13 > 4096");
	});
});

describe("KST priors from the Mastery Ledger", () => {
	it("maps stage, freshness and fragility to the documented priors", () => {
		assert.equal(kstPriorFromMastery(undefined), 0.5);
		assert.equal(kstPriorFromMastery(view({ stage: "mastered", freshness: fresh })), 0.92);
		assert.equal(kstPriorFromMastery(view({ stage: "mastered", freshness: due })), 0.6);
		assert.equal(kstPriorFromMastery(view({ stage: "proficient", freshness: fresh })), 0.78);
		assert.equal(kstPriorFromMastery(view({ stage: "proficient", freshness: due })), 0.55);
		assert.equal(kstPriorFromMastery(view({ stage: "familiar" })), 0.5);
		assert.equal(kstPriorFromMastery(view({ stage: "attempted" })), 0.25);
		assert.equal(kstPriorFromMastery(view({ stage: "mastered", freshness: fresh, openGaps: ["sign"] })), 0.25, "a gap outranks the stage");
		assert.equal(kstPriorFromMastery(view({ stage: "mastered", freshness: fresh, leechCount: 3 })), 0.25);
		assert.equal(kstPriorFromMastery(view({ stage: "proficient", regressedAt: "2026-12-01T00:00:00Z" })), 0.25);
	});
});

describe("KST likelihood and information", () => {
	it("weighs confidence and don't-know as documented", () => {
		assert.deepEqual(kstLikelihood(obs("a", "correct")), [0.9, 0.2]);
		assert.deepEqual(kstLikelihood(obs("a", "correct", { format: "recall" })), [0.9, 0.05]);
		assert.deepEqual(kstLikelihood(obs("a", "correct", { confidence: 30 })), [0.9, 0.5], "a declared coin flip");
		assert.deepEqual(kstLikelihood(obs("a", "incorrect")), [0.1, 0.8]);
		assert.deepEqual(kstLikelihood(obs("a", "incorrect", { confidence: 90 })), [0.04, 0.8], "a confident miss");
		assert.deepEqual(kstLikelihood(obs("a", "dontKnow")), [0.1, 1], "no guess noise");
		assert.deepEqual(kstLikelihood(obs("a", "partial")), [0.55, 0.45]);
	});

	it("information peaks near an even split and vanishes at certainty", () => {
		assert.equal(binaryEntropy(0.5), 1);
		const at = (p: number) => expectedInfoGain(p, KST_DEFAULT_CONFIG.slip, KST_DEFAULT_CONFIG.guessMcq);
		assert.ok(at(0.5) > at(0.2) && at(0.5) > at(0.9));
		assert.ok(at(0) < 1e-9 && at(1) < 1e-9);
	});
});

describe("KST belief and recommendation", () => {
	it("a uniform prior over a chain asks the middle first (a binary search)", () => {
		const { nodes, edges } = chain(8);
		const s = computeKstState(nodes, edges, []);
		assert.equal(s.inferenceMode, "exact");
		assert.ok(Math.abs(s.initialEntropyBits - Math.log2(9)) < 1e-9, "9 equally likely states");
		assert.ok(["c3", "c4"].includes(s.recommendedNext[0]!.nodeId));
		// Marginals decrease along the chain: holding a node implies its prerequisites.
		for (let i = 1; i < 8; i++) assert.ok(s.posteriors[i]!.probability <= s.posteriors[i - 1]!.probability + 1e-12);
	});

	it("truthful answers locate the frontier within the budget and stop", () => {
		const { nodes, edges } = chain(8);
		const holds = (id: string) => Number(id.slice(1)) <= 4;
		const answers: KstObservation[] = [];
		let s = computeKstState(nodes, edges, answers);
		while (!s.shouldStop) {
			const next = s.recommendedNext[0]!.nodeId;
			answers.push(obs(next, holds(next) ? "correct" : "incorrect", { confidence: 70 }));
			s = computeKstState(nodes, edges, answers);
		}
		assert.equal(s.stopReason, "frontier-confident");
		assert.ok(answers.length <= KST_DEFAULT_CONFIG.maxQuestions);
		assert.deepEqual(s.held, ["c0", "c1", "c2", "c3", "c4"]);
		assert.deepEqual(s.outerFringe, ["c5"]);
		assert.deepEqual(s.unverified, []);
		assert.deepEqual(s.notHeld, ["c6", "c7"]);
		assert.ok(entropyReductionPct(s) > 50);
		assert.deepEqual(s.recommendedNext, [], "nothing to ask once stopped");
	});

	it("ledger priors shift the belief, and evidence propagates along the DAG", () => {
		const { nodes, edges } = chain(6);
		const seeded = nodes.map((n, i) => ({ ...n, prior: i < 2 ? 0.92 : 0.5 }));
		const s = computeKstState(seeded, edges, []);
		const plain = computeKstState(nodes, edges, []);
		assert.ok(s.posteriors[0]!.probability > plain.posteriors[0]!.probability);
		// A correct answer deep in the chain lifts every prerequisite above it.
		const deep = computeKstState(nodes, edges, [obs("c4", "correct", { format: "recall" })]);
		assert.ok(deep.posteriors[1]!.probability > plain.posteriors[1]!.probability);
		// A don't-know at the root pulls the whole chain down.
		const root = computeKstState(nodes, edges, [obs("c0", "dontKnow")]);
		assert.ok(root.posteriors[3]!.probability < plain.posteriors[3]!.probability);
	});

	it("statuses: held, outer fringe (all prerequisites held), unverified, not held", () => {
		// a → b → d, a → c; a known, b missed, c uncertain.
		const nodes = ["a", "b", "c", "d", "e", "f"].map((id) => ({ id, title: id.toUpperCase() }));
		const edges = [{ from: "a", to: "b" }, { from: "b", to: "d" }, { from: "a", to: "c" }, { from: "e", to: "f" }];
		const s = computeKstState(nodes, edges, [
			obs("a", "correct", { format: "recall" }), obs("a", "correct", { format: "recall" }),
			obs("b", "dontKnow"), obs("b", "incorrect", { confidence: 90 }),
		]);
		const status = Object.fromEntries(s.posteriors.map((p) => [p.nodeId, p.status]));
		assert.equal(status.a, "held");
		assert.equal(status.b, "outer_fringe");
		assert.equal(status.c, "unverified");
		assert.equal(status.d, "not_held");
		assert.equal(s.inferenceMode, "component-exact", "{a,b,c,d} and {e,f} are independent");
		assert.ok(!s.recommendedNext.some((r) => r.nodeId === "a" || r.nodeId === "b"), "resolved nodes are not re-asked");
	});

	it("a node answered twice is not recommended again; the budget stops the probe", () => {
		const nodes = Array.from({ length: 6 }, (_, i) => ({ id: `n${i}`, title: `N${i}` }));
		const partials = [obs("n0", "partial"), obs("n0", "partial")];
		const s = computeKstState(nodes, [], partials);
		assert.ok(!s.recommendedNext.some((r) => r.nodeId === "n0"));
		const budget = kstConfigFor(4);
		const spent = computeKstState(nodes, [], ["n1", "n2", "n3", "n4"].map((id) => obs(id, "partial")), budget);
		assert.equal(spent.stopReason, "max-questions");
		assert.equal(kstConfigFor(99).maxQuestions, 14);
		assert.equal(kstConfigFor(1).maxQuestions, 4);
	});

	it("everything held ends as all-resolved", () => {
		const { nodes, edges } = chain(6);
		const known = nodes.map((n) => ({ ...n, prior: 0.95 }));
		const s = computeKstState(known, edges, nodes.flatMap((n) => [obs(n.id, "correct", { format: "recall" })]), kstConfigFor(14));
		assert.equal(s.stopReason, "all-resolved");
		assert.equal(s.held.length, 6);
	});

	it("is deterministic and ignores observations on unknown nodes", () => {
		const { nodes, edges } = chain(7);
		const answers = [obs("c3", "correct"), obs("zz", "incorrect"), obs("c5", "incorrect")];
		const a = computeKstState(nodes, edges, answers);
		const b = computeKstState(nodes, edges, answers);
		assert.deepEqual(a, b);
		assert.equal(a.observations.length, 2);
	});
});

describe("KST particle belief (large, parallel components)", () => {
	// One root with 59 dependents: 2^59 + 1 down-sets — far above the cap.
	const star = () => {
		const nodes = [{ id: "root", title: "Root" }, ...Array.from({ length: 59 }, (_, i) => ({ id: `w${i}`, title: `W${i}` }))];
		return { nodes, edges: nodes.slice(1).map((n) => ({ from: "root", to: n.id })) };
	};

	it("falls back to deterministic particles and stays close to the exact answer", () => {
		const { nodes, edges } = star();
		const answers = [obs("root", "correct", { format: "recall" }), obs("w0", "incorrect")];
		const t0 = performance.now();
		const a = computeKstState(nodes, edges, answers);
		const elapsed = performance.now() - t0;
		assert.equal(a.inferenceMode, "particle-belief");
		assert.deepEqual(computeKstState(nodes, edges, answers), a, "fixed seed — reproducible");
		// Exact reference: given the root, the leaves are independent with the
		// root's posterior close to 1 (recall guess 0.05) and leaf priors 0.5.
		const root = a.posteriors.find((p) => p.nodeId === "root")!.probability;
		assert.ok(root > 0.9, `root ≈ 0.95, got ${root}`);
		const leaf = a.posteriors.find((p) => p.nodeId === "w5")!.probability;
		assert.ok(Math.abs(leaf - 0.5 * root) < 0.08, `an untouched leaf ≈ 0.5·P(root), got ${leaf}`);
		const missed = a.posteriors.find((p) => p.nodeId === "w0")!.probability;
		assert.ok(missed < 0.25, `the missed leaf drops, got ${missed}`);
		assert.ok(elapsed < 1000, `60 nodes in ${elapsed.toFixed(1)}ms`);
	});
});
