import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	evaluateWildEligibility,
	isWildEligibleStage,
	namesMissingPremise,
	WILD_BANK_TAG,
	wildModeTutorNote,
} from "../src/core/wild-mode/index.ts";
import { TUTOR_STATE_TYPE, withTutorState } from "../src/core/tutor-state.ts";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ChatRecord } from "../src/core/contracts/chat.ts";
import { wildModeTutorNoteForChat } from "../src/server/wild-mode/service.ts";
import { parseSettingsBody } from "../src/server/settings-body.ts";
import { validateGeneratedBatch } from "../src/agent/subagents/question-worker.ts";
import { auditChat, renderAuditMarkdown } from "../src/core/teaching-audit.ts";
import type { LhMessage } from "../src/core/native-messages.ts";

function makeChat(overrides: Partial<ChatRecord> = {}): ChatRecord {
	return {
		id: "chat_wild_1",
		title: "Linear Algebra",
		createdAt: "2026-12-01T00:00:00.000Z",
		updatedAt: "2026-12-01T00:00:00.000Z",
		messages: [],
		...overrides,
	};
}

describe("Wild Mode core & gate (Pillar 3.4a)", () => {
	it("unlocks only at proficient or mastered", () => {
		assert.equal(isWildEligibleStage("not_started"), false);
		assert.equal(isWildEligibleStage("attempted"), false);
		assert.equal(isWildEligibleStage("familiar"), false);
		assert.equal(isWildEligibleStage("proficient"), true);
		assert.equal(isWildEligibleStage("mastered"), true);
		assert.equal(isWildEligibleStage(undefined), false);

		const summary = evaluateWildEligibility([
			{ key: "graph:a", title: "Eigenvalues", stage: "proficient" },
			{ key: "graph:b", title: "SVD", stage: "familiar" },
			{ key: "graph:c", title: "Orthogonality", stage: "mastered" },
		]);
		assert.equal(summary.eligible, true);
		assert.deepEqual(summary.eligibleTitles, ["Eigenvalues", "Orthogonality"]);
		assert.deepEqual(summary.blockedTitles, ["SVD"]);
	});

	it("emits cache-safe <wild_mode> note only when opted in and proficient+", () => {
		assert.equal(wildModeTutorNote({ mode: "teach", eligibleTitles: [] }), undefined);

		const off = wildModeTutorNoteForChat("chat_wild_1", {
			getChat: () => makeChat({ settings: {} }),
			stageForKeys: () => [{ title: "Eigenvalues", stage: "proficient" }],
		});
		assert.equal(off, undefined);

		const blocked = wildModeTutorNoteForChat("chat_wild_1", {
			getChat: () => makeChat({ settings: { wildMode: true } }),
			stageForKeys: () => [{ title: "Eigenvalues", stage: "familiar" }],
		});
		assert.equal(blocked, undefined);

		const active = wildModeTutorNoteForChat("chat_wild_1", {
			getChat: () => makeChat({ kind: "practice", settings: { wildMode: true } }),
			stageForKeys: () => [
				{ title: "Eigenvalues", stage: "proficient" },
				{ title: "SVD", stage: "attempted" },
			],
		});
		assert.ok(active);
		assert.match(active, /<wild_mode mode="practice">/);
		assert.match(active, /Eigenvalues/);
		assert.doesNotMatch(active, /SVD/);

		// Rides tutor-state cleanly, keeping system prompts untouched.
		const initial = [{ role: "user", id: "u1", content: "Check me on spectral decomposition.", timestamp: 1 }] as unknown as AgentMessage[];
		const transform = withTutorState(initial, active);
		const out = transform(initial);
		assert.equal(out.length, 2);
		const marker = out[1] as unknown as { customType: string; content: string };
		assert.equal(marker.customType, TUTOR_STATE_TYPE);
		assert.match(marker.content, /<wild_mode mode="practice">/);
	});

	it("parses wildMode in chat settings body strictly", () => {
		assert.deepEqual(parseSettingsBody({ wildMode: true }), { ok: true, settings: { wildMode: true } });
		assert.deepEqual(parseSettingsBody({ wildMode: false }), { ok: true, settings: {} });
		const bad = parseSettingsBody({ wildMode: "yes" });
		assert.equal(bad.ok, false);
	});
});

describe("Wild Mode Commit & Check validation", () => {
	const baseInput = {
		count: 1,
		kinds: ["open"] as const,
		rungMin: 4,
		rungMax: 6,
		title: "Spectral theorem",
		contextBody: "Spectral theorem for symmetric matrices",
		links: ["graph:n1"],
		tags: [],
	};

	it("rejects missing_premise items that silently omit naming the missing condition (W1)", () => {
		assert.equal(namesMissingPremise("Assume the matrix is symmetric and compute λ = 3."), false);
		assert.equal(namesMissingPremise("Missing premise: we need to know whether A is symmetric before applying the spectral theorem."), true);

		const bad = validateGeneratedBatch(
			{
				questions: [
					{
						kind: "open",
						stem: "Find an orthonormal eigenbasis for a 2x2 real matrix A with eigenvalues 1 and 2.",
						answer: "Compute the two eigenvectors and normalize them.",
						commentary: "Normalize each eigenvector to get an orthonormal basis.",
						hints: ["Check orthogonality."],
						rung: 5,
						wildKind: "missing_premise",
						commitProof: "Compute eigenvectors v1 and v2 and normalize.",
						shortcutCheck: "No trivial shortcut bypasses eigenbasis computation.",
						uniquenessCheck: "Single grading rubric for orthonormal basis.",
					},
				],
			},
			{ ...baseInput, wildMode: { enabled: true, subtype: "missing_premise" } },
		);
		assert.equal(bad.ok, false);
		if (!bad.ok) assert.match(bad.error, /missing_premise/);
	});

	it("stamps wildKind and wild-mode tags on valid generated drafts", () => {
		const good = validateGeneratedBatch(
			{
				questions: [
					{
						kind: "open",
						stem: "A 2x2 real matrix A has eigenvalues 1 and 2. Construct an orthonormal eigenbasis or state what is missing.",
						answer: "Insufficient information: the missing premise is whether A is symmetric (normal). Without symmetry, eigenvectors for distinct eigenvalues need not be orthogonal.",
						commentary: "Identify the omitted symmetry hypothesis first; if A is symmetric, the spectral theorem guarantees orthogonal eigenspaces.",
						hints: ["Does every matrix with distinct eigenvalues have orthogonal eigenvectors?"],
						rung: 5,
						wildKind: "missing_premise",
						commitProof: "Counterexample: [[1,1],[0,2]] has distinct eigenvalues 1,2 but non-orthogonal eigenvectors (1,0) and (1,1). Symmetry is missing.",
						shortcutCheck: "Requires checking the hypothesis of the spectral theorem, not mechanical diagonalization.",
						uniquenessCheck: "Unambiguous: must name symmetry/normality as the missing premise.",
					},
				],
			},
			{ ...baseInput, wildMode: { enabled: true, subtype: "missing_premise" } },
		);
		assert.equal(good.ok, true);
		if (good.ok) {
			assert.equal(good.drafts[0]!.wildKind, "missing_premise");
			assert.ok(good.drafts[0]!.tags.includes(WILD_BANK_TAG));
			assert.ok(good.drafts[0]!.tags.includes("missing_premise"));
		}
	});
});

describe("Teaching audit rule W1 (Wild Mode missing_premise)", () => {
	it("flags missing_premise checks when the tutor grades without demanding the missing condition", () => {
		const messages = [
			{
				role: "assistant",
				content: [
					{
						type: "toolCall",
						id: "call_w1",
						name: "explain",
						arguments: {
							question: "A matrix A has eigenvalues 1 and 2. Construct an orthonormal eigenbasis or state what is missing.",
							wildKind: "missing_premise",
						},
					},
				],
				timestamp: 1,
			},
			{
				role: "toolResult",
				toolCallId: "call_w1",
				toolName: "explain",
				content: [{ type: "text", text: "Just normalize both eigenvectors." }],
				isError: false,
				timestamp: 2,
			},
			{
				role: "assistant",
				content: [{ type: "text", text: "Great job! Normalizing both eigenvectors gives the orthonormal basis." }],
				timestamp: 3,
			},
		] as unknown as LhMessage[];

		const record = {
			id: "chat_w1",
			title: "Spectral Wild",
			settings: { wildMode: true },
			messages,
		};
		const report = auditChat(record);
		assert.equal(report.wildMode?.enabled, true);
		assert.equal(report.wildMode?.missingPremiseChecks, 1);
		assert.equal(report.wildMode?.missingPremiseViolations, 1);
		assert.ok(report.flags.some((f) => f.rule === "W1"));
		const md = renderAuditMarkdown(report, record);
		assert.match(md, /Wild Mode ativo/);
	});
});
