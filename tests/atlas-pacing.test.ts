import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createAtlas, setAtlasPlanTree } from "../src/core/atlas.ts";
import { computeAtlasEtaForDailyMinutes, computeAtlasPacing, NODE_BUDGET_MINUTES } from "../src/core/atlas-pacing.ts";
import { createTree } from "../src/core/plan-tree.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { StudyBlockRecord } from "../src/core/study-time/contract.ts";

describe("Atlas pacing, per-node budget, and ETA engine", () => {
	const T0 = Date.parse("2026-12-01T10:00:00.000Z");
	const NOW = Date.parse("2026-12-05T18:00:00.000Z");

	function makeBlock(overrides: Partial<StudyBlockRecord>): StudyBlockRecord {
		const startedAt = overrides.startedAt ?? new Date(T0).toISOString();
		const durationMs = overrides.durationMs ?? 60 * 60_000;
		const endedAt = overrides.endedAt ?? new Date(Date.parse(startedAt) + durationMs).toISOString();
		return {
			id: `stb_${Math.random().toString(36).slice(2)}`,
			startedAt,
			endedAt,
			durationMs,
			kind: "teach",
			chatId: "chat_1",
			chatTitle: "Math",
			folderId: null,
			folderName: null,
			source: "timer",
			createdAt: endedAt,
			updatedAt: endedAt,
			...overrides,
		};
	}

	it("attributes native nodeId blocks and legacy timestamp-window blocks, detects over-budget nodes, and computes ETA", () => {
		let atlas = createAtlas({
			title: "Math Course",
			overview: "Full book",
			activePlanId: "p1",
			plans: [
				{ id: "p1", title: "Foundations", kind: "spine", depth: "standard", goal: "Core" },
				{ id: "p2", title: "Proportions", kind: "spine", depth: "rigorous", goal: "Deep", sources: ["Cap 2 (p. 1–26)"] },
				{ id: "p3", title: "Extra", kind: "satellite", depth: "standard", status: "optional", goal: "Bonus" },
			],
		});
		atlas = setAtlasPlanTree(
			atlas,
			"p1",
			createTree(
				[
					{ id: "n1", title: "Node 1" },
					{ id: "n2", title: "Node 2" },
					{ id: "n3", title: "Node 3" },
				],
				[{ from: "n1", to: "n2" }, { from: "n2", to: "n3" }],
			),
		);

		const messages: LhMessage[] = [
			{
				role: "assistant",
				timestamp: T0 + 10 * 60_000,
				content: [{ type: "toolCall", id: "c1", name: "explain", arguments: { nodeId: "n1", rung: 3, question: "Q1" } }],
			} as unknown as LhMessage,
			{
				role: "assistant",
				timestamp: T0 + 24 * 3600_000 + 10 * 60_000,
				content: [{ type: "toolCall", id: "c2", name: "explain", arguments: { nodeId: "n2", rung: 3, question: "Q2" } }],
			} as unknown as LhMessage,
		];

		const blocks: StudyBlockRecord[] = [
			// Legacy block without nodeId -> matched to n1 via timestamp intersection (150m > 120m standard budget!)
			makeBlock({ startedAt: new Date(T0).toISOString(), durationMs: 150 * 60_000 }),
			// Native block with planId/nodeId on n2 (60m)
			makeBlock({ startedAt: new Date(T0 + 24 * 3600_000).toISOString(), durationMs: 60 * 60_000, planId: "p1", nodeId: "n2" }),
			makeBlock({ startedAt: new Date(T0 + 48 * 3600_000).toISOString(), durationMs: 90 * 60_000, planId: "p1", nodeId: "n2" }),
		];

		const report = computeAtlasPacing({
			chatId: "chat_1",
			atlas,
			messages,
			blocks,
			nowMs: NOW,
		});

		assert.equal(report.totalSpentMinutes, 300);
		assert.equal(report.overBudgetCount, 2, "n1 (150m > 120m) and n2 (150m > 120m) are over standard budget");
		const p1 = report.plans.find((p) => p.planId === "p1")!;
		assert.equal(p1.nodes.find((n) => n.nodeId === "n1")?.spentMinutes, 150);
		assert.equal(p1.nodes.find((n) => n.nodeId === "n1")?.budgetMinutes, NODE_BUDGET_MINUTES.standard);
		assert.equal(p1.nodes.find((n) => n.nodeId === "n1")?.overBudget, true);
		assert.equal(p1.nodes.find((n) => n.nodeId === "n2")?.spentMinutes, 150);

		const p2 = report.plans.find((p) => p.planId === "p2")!;
		assert.equal(p2.crystallized, false);
		assert.equal(p2.estimatedNodes, 4);
		assert.ok(p2.estimatedRemainingMinutes > 0);
		assert.ok(report.optionalRemainingMinutes > 0);
		assert.ok(report.eta7d && report.eta7d.remainingDays > 0);
		assert.ok(report.eta14d && report.eta14d.remainingDays > 0);

		const manualEta = computeAtlasEtaForDailyMinutes(report.coreRemainingMinutes, 120, NOW);
		assert.ok(manualEta);
		assert.equal(manualEta.dailyMinutes, 120);
		assert.equal(manualEta.remainingDays, Math.ceil(report.coreRemainingMinutes / 120));
	});
});
