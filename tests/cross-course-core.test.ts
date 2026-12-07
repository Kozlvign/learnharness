/**
 * Cross-course synthesis core tests (fork, Wave 3 — Pillar 3.2,
 * docs/wave3-synthesis-and-transfer.md): zero-token eligibility, token-cap
 * trimming, inverted mapping grader, chimera leak guard, capstone rubric
 * scoring, and oral-defense provider mapping.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CourseAtlas } from "../src/core/contracts/atlas.ts";
import type { GraphNode } from "../src/core/contracts/graph.ts";
import type { ProtegeSessionRecord } from "../src/core/protege/contract.ts";
import {
	bridgeView,
	capstoneOutcome,
	capstoneOverallPass,
	capstoneWeightedScore,
	chimeraLeakTerms,
	chimeraLeaks,
	parseCrossCourseBridge,
	type CrossCourseBridge,
} from "../src/core/cross-course/contract.ts";
import {
	buildCourseMaterials,
	eligibleCapstoneCourses,
	eligibleCrossCoursePairs,
	spineProgress,
	trimScanMaterial,
} from "../src/core/cross-course/eligibility.ts";
import { bridgeBreakDraft, bridgePairDrafts, gradeBridgeMapping, newBridgeBOrder } from "../src/core/cross-course/mapping-grader.ts";
import { evidenceWeightOf } from "../src/core/mastery/engine.ts";
import { parseMasteryEvent } from "../src/core/mastery/contract.ts";
import { capstoneDefenseFromSessions, capstoneOralDefenses } from "../src/server/cross-course/oral-hook.ts";

function prop(id: string, name: string, chatId: string): GraphNode {
	return {
		id,
		name,
		statement: `${name} statement`,
		aliases: [],
		createdAt: "2026-12-01T00:00:00.000Z",
		provenance: [{ chatId, messageId: "m1" }],
	};
}

describe("cross-course eligibility (0 tokens)", () => {
	it("identifies unscanned eligible course pairs and skips scanned signatures", () => {
		const propositions: GraphNode[] = [
			prop("n_a1", "Eigenvectors", "chat_la"),
			prop("n_a2", "Spectral theorem", "chat_la"),
			prop("n_a3", "Diagonalization", "chat_la"),
			prop("n_a4", "Quadratic forms", "chat_la"),
			prop("n_b1", "Normal modes", "chat_ph"),
			prop("n_b2", "Coupled oscillators", "chat_ph"),
			prop("n_b3", "Resonance", "chat_ph"),
			prop("n_b4", "Energy decoupling", "chat_ph"),
			prop("n_c1", "Solo idea", "chat_tiny"),
		];
		const materials = buildCourseMaterials({
			propositions,
			chains: [],
			sessions: { chat_la: "Linear Algebra", chat_ph: "Waves & Mechanics", chat_tiny: "Tiny" },
			fileSources: {},
			chats: [],
			stageOf: () => "familiar",
		});
		assert.equal(materials.length, 3);
		const pairs = eligibleCrossCoursePairs(materials, []);
		assert.equal(pairs.length, 1);
		assert.deepEqual([pairs[0]!.a.id, pairs[0]!.b.id].sort(), ["chat_la", "chat_ph"]);

		const la = materials.find((m) => m.course.id === "chat_la")!;
		const ph = materials.find((m) => m.course.id === "chat_ph")!;
		const afterScan = eligibleCrossCoursePairs(materials, [
			{
				id: "sc_12345678",
				courseA: la.course,
				courseB: ph.course,
				signatureA: la.signature,
				signatureB: ph.signature,
				at: "2026-12-02T00:00:00.000Z",
				bridgeIds: [],
				inputTokensEst: 1000,
			},
		]);
		assert.equal(afterScan.length, 0);
	});

	it("trims scan material down to fit the token cap without dropping below the floor", () => {
		const makeMat = (id: string, count: number) => ({
			course: { id, title: id, kind: "chat" as const },
			items: Array.from({ length: count }, (_, i) => ({
				key: `graph:${id}_${i}`,
				name: `Idea ${i}`,
				statement: `Statement ${i}`,
				stage: "familiar" as const,
				centrality: count - i,
			})),
			goals: ["Goal 1", "Goal 2"],
			familiarCount: count,
			signature: `${count}:abc`,
		});
		const trimmed = trimScanMaterial(makeMat("a", 10), makeMat("b", 10), (l, r) => l.items.length + r.items.length <= 10);
		assert.ok(trimmed);
		assert.equal(trimmed.a.items.length + trimmed.b.items.length, 10);
		assert.equal(trimmed.dropped, 10);
		assert.equal(trimScanMaterial(makeMat("a", 4), makeMat("b", 4), () => false), null);
	});

	it("marks Atlases >= 80% spine complete and bridged Atlas pairs as capstone-eligible", () => {
		const atlas = (title: string, status: "consolidated" | "active"): CourseAtlas => ({
			title,
			overview: "Overview",
			activePlanId: "p1",
			plans: [
				{
					id: "p1",
					title: "Core 1",
					kind: "spine",
					depth: "standard",
					status,
					goal: "Hold core 1",
					tree: {
						nodes: [
							{ id: "n1", title: "N1" },
							{ id: "n2", title: "N2" },
						],
						edges: [],
						version: 1,
					},
					createdAt: "2026-12-01T00:00:00.000Z",
					updatedAt: "2026-12-01T00:00:00.000Z",
				},
			],
			edges: [],
			version: 1,
			updatedAt: "2026-12-01T00:00:00.000Z",
		});

		const a1 = atlas("Linear Algebra", "consolidated");
		const a2 = atlas("Physics", "active");
		assert.equal(spineProgress(a1, new Map()), 1);
		assert.equal(spineProgress(a2, new Map([["p1", { visitedNodes: 1, totalNodes: 2 }]])), 0.5);

		const eligible = eligibleCapstoneCourses(
			[
				{ chatId: "c1", title: "Linear Algebra", atlas: a1, progress: new Map() },
				{ chatId: "c2", title: "Physics", atlas: a2, progress: new Map([["p1", { visitedNodes: 1, totalNodes: 2 }]]) },
			],
			[
				{
					id: "br_12345678",
					status: "accepted",
					courseA: { id: "c1", title: "Linear Algebra", kind: "chat" },
					courseB: { id: "c2", title: "Physics", kind: "chat" },
				},
			],
		);
		assert.equal(eligible.length, 2);
		assert.equal(eligible[0]!.reason, "atlas_complete");
		assert.equal(eligible[1]!.reason, "bridged_atlases");
		assert.equal(eligible[1]!.bridgeId, "br_12345678");
	});
});

describe("bridge contract, inverted mapping grader and chimera leak check", () => {
	const bridge: CrossCourseBridge = {
		id: "br_12345678",
		scanId: "sc_12345678",
		title: "Eigenvectors ↔ Normal modes",
		abstractPattern: "Decoupling linear operators via invariant directions",
		courseA: { id: "chat_la", title: "Linear Algebra", kind: "chat" },
		courseB: { id: "chat_ph", title: "Coupled Oscillators", kind: "chat" },
		pairs: [
			{ id: "p1", domainALabel: "Eigenvector", domainAEntityKey: "graph:n_a1", domainBLabel: "Normal mode", domainBEntityKey: "graph:n_b1", structuralRole: "Invariant direction" },
			{ id: "p2", domainALabel: "Eigenvalue", domainAEntityKey: "graph:n_a2", domainBLabel: "Squared frequency", domainBEntityKey: "graph:n_b2", structuralRole: "Scaling factor" },
			{ id: "p3", domainALabel: "Change of basis", domainAEntityKey: "graph:n_a3", domainBLabel: "Modal coordinates", domainBEntityKey: "graph:n_b3", structuralRole: "Decoupling transform" },
		],
		knownBreaks: ["Nonlinear springs break superposition and destroy invariant modal coordinates."],
		bOrder: ["p2", "p3", "p1"],
		status: "accepted",
		createdAt: "2026-12-01T00:00:00.000Z",
		updatedAt: "2026-12-01T00:00:00.000Z",
	};

	it("rejects bridges without knownBreaks and hides answers before mapping", () => {
		assert.equal(parseCrossCourseBridge({ ...bridge, knownBreaks: [] }), null);
		assert.ok(parseCrossCourseBridge(bridge));
		const view = bridgeView(bridge);
		assert.equal(view.reveal, undefined);
		assert.deepEqual(
			view.card.bItems.map((i) => i.id),
			["b1", "b2", "b3"],
		);
		const shuffled = newBridgeBOrder(["p1", "p2", "p3"], () => 0.1);
		assert.equal(shuffled.length, 3);
	});

	it("grades 1-to-1 pair mappings and produces synthesis mastery drafts", () => {
		// bOrder is [p2 -> b1, p3 -> b2, p1 -> b3]
		const graded = gradeBridgeMapping(bridge, { p1: "b3", p2: "b1", p3: "b1" });
		assert.deepEqual(graded.correctPairIds, ["p1", "p2"]);
		assert.equal(graded.score, 2 / 3);
		const attempt = {
			at: "2026-12-02T00:00:00.000Z",
			mapping: { p1: "b3", p2: "b1", p3: "b1" },
			correctPairIds: graded.correctPairIds,
			score: graded.score,
			learnerBreakStatement: "Nonlinear restoring forces break linearity.",
		};
		const pairDrafts = bridgePairDrafts(bridge, attempt);
		assert.equal(pairDrafts.length, 3);
		assert.equal(pairDrafts[0]!.source, "synthesis");
		assert.equal(pairDrafts[0]!.outcome, "correct");
		assert.equal(pairDrafts[2]!.outcome, "incorrect");

		const breakDraft = bridgeBreakDraft(bridge, { namesBreak: true, at: "2026-12-02T00:05:00.000Z" });
		assert.ok(breakDraft);
		assert.equal(breakDraft.outcome, "correct");
		assert.equal(breakDraft.rung, 5);
		const breakEvent = parseMasteryEvent({ ...breakDraft, id: "me_synth_1", recordedAt: breakDraft.at });
		assert.ok(breakEvent);
		assert.equal(evidenceWeightOf(breakEvent, undefined, "none").independentWeight, 1.6);
	});

	it("detects leaked Course A vocabulary in chimera stems", () => {
		const terms = chimeraLeakTerms(bridge);
		assert.ok(terms.includes("linear algebra"));
		assert.ok(terms.includes("eigenvector"));
		assert.deepEqual(chimeraLeaks("Find the normal modes of two masses linked by identical springs.", terms), []);
		assert.deepEqual(chimeraLeaks("Use an eigenvector to decouple the springs.", terms), ["eigenvector"]);
	});
});

describe("capstone rubric scoring and oral defense hook", () => {
	it("computes weighted scores, strict pass criteria and mastery outcomes", () => {
		const solid = [
			{ weight: 2, score: 3 as const },
			{ weight: 1, score: 2 as const },
		];
		assert.equal(capstoneWeightedScore(solid), 88.9);
		assert.equal(capstoneOverallPass(solid, []), true);
		assert.equal(capstoneOverallPass(solid, ["Sign error in boundary derivation"]), false);
		assert.equal(capstoneOutcome({ overallPass: true, fatalFlaws: [] }), "correct");
		assert.equal(capstoneOutcome({ overallPass: false, fatalFlaws: [] }), "partial");
		assert.equal(capstoneOutcome({ overallPass: false, fatalFlaws: ["Fatal"] }), "incorrect");
	});

	it("reports unavailable without provider and maps Wave 2 capstone sessions when registered", () => {
		const none = capstoneOralDefenses(["cp_12345678"], null);
		assert.deepEqual(none.get("cp_12345678"), { available: false });

		const session = {
			id: "prot_1",
			target: { kind: "capstone", capstoneId: "cp_12345678", title: "T", rubricContext: "R", entityKeys: [] },
			status: "completed",
			rubric: { verdict: "passed" },
		} as unknown as ProtegeSessionRecord;
		const mapped = capstoneDefenseFromSessions([session]);
		assert.deepEqual(mapped.get("cp_12345678"), { defenseSessionId: "prot_1", verdict: "passed" });
		const withProvider = capstoneOralDefenses(["cp_12345678"], { defenses: () => mapped });
		assert.deepEqual(withProvider.get("cp_12345678"), { available: true, defenseSessionId: "prot_1", verdict: "passed" });
	});
});
