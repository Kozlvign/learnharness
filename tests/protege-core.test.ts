/**
 * Wave 2, milestone 2D core & persistence tests:
 *  - Living Glossary automatic Taboo selection & real-time scanner (accents,
 *    aliases, PT/EN inflections, LaTeX)
 *  - Protégé & Viva Voce contract parsers + Wave 3 Capstone soft hook
 *  - Mastery Ledger Rung 5–6 event generation + quiet `protege-signal`
 *  - Disk persistence in an isolated temp dataDir + VV1 audit section
 * No real model or ONNX binaries needed.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
	PROTEGE_INVITE_TOOL,
	PROTEGE_SIGNAL_CUSTOM_TYPE,
	buildProtegeSignal,
	parseMasteryEvent,
	parseProtegeRubric,
	parseProtegeTarget,
	protegeMasteryEventDraft,
	selectTabooTerms,
	tabooScanText,
	type GlossaryResolvedEntry,
	type LhMessage,
	type ProtegeRubric,
	type ProtegeTarget,
} from "../src/core/index.ts";
import { auditChat, renderAuditMarkdown } from "../src/core/teaching-audit.ts";
import {
	appendProtegeTurn,
	completeProtegeSession,
	createProtegeSession,
	deleteProtegeSession,
	listProtegeSessions,
	protegeSignalUpdates,
	readProtegeSession,
} from "../src/server/protege/store.ts";

function glossaryEntry(id: string, term: string, aliases: string[] = [], scope: "session" | "global" = "session"): GlossaryResolvedEntry {
	return {
		id,
		term,
		aliases,
		intuition: `Intuition for ${term}`,
		definition: `Definition of ${term}`,
		origin: "tutor",
		scope,
		lookupCount: 0,
		muted: false,
		createdAt: "2026-12-01T00:00:00.000Z",
		updatedAt: "2026-12-01T00:00:00.000Z",
	};
}

const sampleRubric: ProtegeRubric = {
	verdict: "passed",
	creditedRung: 6,
	scores: { causalClarity: 4, hypothesisArmor: 4, originalExample: 4, jargonIndependence: 3 },
	solidPoints: ["Explained why zero denominator breaks cancellation", "Built minimal counterexample x=0"],
	exposedGaps: ["Check one-sided continuity at endpoints"],
	summary: "Strong causal defense with an original counterexample; watch endpoint continuity.",
};

describe("Protégé Taboo Mode (Living Glossary)", () => {
	it("selects 3–5 relevant terms from the Living Glossary and falls back when glossary is empty", () => {
		const target: ProtegeTarget = {
			kind: "plan-node",
			chatId: "chat_1",
			nodeId: "chain-rule",
			title: "Regra da Cadeia e Taxas Encadeadas",
			summary: "Como a composição de funções multiplica taxas locais de variação.",
			entityKeys: ["plan:chat_1:chain-rule"],
		};
		const glossary: GlossaryResolvedEntry[] = [
			glossaryEntry("g1", "Derivada", ["taxa instantânea"]),
			glossaryEntry("g2", "Composição", ["função composta"]),
			glossaryEntry("g3", "Gradiente"),
			glossaryEntry("g4", "Regra da Cadeia"),
			glossaryEntry("g5", "Irrelevante Global", [], "global"),
		];
		const terms = selectTabooTerms({ target, glossary });
		assert.ok(terms.length >= 3 && terms.length <= 5);
		assert.ok(terms.some((t) => t.term === "Derivada"));
		assert.ok(!terms.some((t) => t.term === "Irrelevante Global"), "unrelated global glossary entry is excluded");

		const fallback = selectTabooTerms({ target, glossary: [] });
		assert.ok(fallback.length >= 2, "extracts fallback concept keywords when glossary is empty");
	});

	it("scans typed and spoken text in real time (accents, aliases, plurals)", () => {
		const terms = [
			{ id: "t1", term: "derivada", aliases: ["taxa instantânea"], source: "glossary" as const },
			{ id: "t2", term: "composição", aliases: [], source: "glossary" as const },
		];
		const clean = tabooScanText("Quando o bloco interno dobra de velocidade, o resultado externo dobra junto.", terms);
		assert.equal(clean.totalCount, 0);

		const hit = tabooScanText("As derivadas de composições usam a taxa instantanea no ponto.", terms);
		assert.equal(hit.totalCount, 3);
		assert.equal(hit.violations.find((v) => v.termId === "t1")?.count, 2);
		assert.equal(hit.violations.find((v) => v.termId === "t2")?.count, 1);
	});
});

describe("Protégé contracts, Wave 3 Capstone hook, persistence & audit VV1", () => {
	it("supports the Wave 3 Capstone soft hook target and rubric validation", () => {
		const cap = parseProtegeTarget({
			kind: "capstone",
			capstoneId: "cap_physics_ml",
			title: "Cross-course Hamiltonian & Backprop Capstone",
			rubricContext: "Defend the adjoint method connection across physics and deep learning.",
			entityKeys: ["graph:prop_adjoint"],
			customTabooTerms: ["adjoint", "backpropagation", "lagrangiano"],
		});
		assert.ok(cap && cap.kind === "capstone");
		assert.deepEqual(cap.customTabooTerms, ["adjoint", "backpropagation", "lagrangiano"]);

		const parsedRubric = parseProtegeRubric(sampleRubric);
		assert.ok(parsedRubric);
		assert.equal(parsedRubric.creditedRung, 6);
		assert.equal(parseProtegeRubric({ verdict: "passed", scores: { causalClarity: 9 } }), null);
	});

	it("persists sessions, emits Rung 5–6 mastery evidence, quiet protege-signal, and VV1 audit", () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-protege-test-"));
		try {
			const created = createProtegeSession({
				mode: "viva-voce",
				target: {
					kind: "atlas-plan",
					chatId: "chat_vv",
					planId: "limits",
					title: "Limits and Continuity",
					goal: "Prove limits and catch silent discontinuities.",
					entityKeys: ["plan:chat_vv:eps-delta"],
				},
				tabooTerms: [{ id: "t1", term: "limite", aliases: [], source: "glossary" }],
				dataDir: tmpDir,
			});
			assert.equal(readProtegeSession(created.id, tmpDir)?.id, created.id);
			assert.equal(listProtegeSessions({ chatId: "chat_vv", dataDir: tmpDir }).length, 1);

			appendProtegeTurn(
				created.id,
				{
					role: "learner",
					phase: "free-explanation",
					text: "Podemos prender a saída tão perto quanto quisermos controlando a entrada.",
					inputChannel: "voice",
					tabooViolations: [{ termId: "t1", term: "limite", count: 1 }],
				},
				tmpDir,
			);
			const completed = completeProtegeSession(created.id, sampleRubric, { dataDir: tmpDir, recordMastery: false });
			assert.ok(completed);
			assert.equal(completed.status, "completed");

			const draft = protegeMasteryEventDraft(completed);
			assert.ok(draft);
			assert.equal(draft.format, "open");
			assert.equal(draft.rung, 6);
			assert.equal(draft.activityTag, "viva_voce");
			assert.equal(draft.mixedContext, true);

			const ev = parseMasteryEvent({ ...draft, id: "ev_vv", recordedAt: completed.completedAt! });
			assert.ok(ev);
			assert.equal(ev.activityTag, "viva_voce");

			const sig = buildProtegeSignal([completed], new Set());
			assert.ok(sig);
			assert.ok(sig.text.includes("<learner_protege_signal>"));
			assert.equal(sig.details.entries[0]?.tabooViolations, 1);

			// Quiet signal updates deliver once and dedupe on subsequent turns
			const updates1 = protegeSignalUpdates("chat_vv", [], tmpDir);
			assert.equal(updates1.length, 1);
			assert.equal(updates1[0]?.customType, PROTEGE_SIGNAL_CUSTOM_TYPE);
			const updates2 = protegeSignalUpdates("chat_vv", updates1, tmpDir);
			assert.equal(updates2.length, 0);

			// Audit VV1 picks up both protege_invite and protege-signal
			const messages: LhMessage[] = [
				{
					id: "m1",
					role: "assistant",
					timestamp: 1_700_000_000_000,
					content: [{ type: "toolCall", id: "call_inv", name: PROTEGE_INVITE_TOOL, arguments: { mode: "viva-voce", title: "Limits", reason: "Close plan" } }],
				} as unknown as LhMessage,
				{
					id: "m2",
					role: "toolResult",
					toolCallId: "call_inv",
					toolName: PROTEGE_INVITE_TOOL,
					isError: false,
					timestamp: 1_700_000_001_000,
					content: [{ type: "text", text: "Shown" }],
					details: { ok: true },
				} as unknown as LhMessage,
				updates1[0]!,
			];
			const auditRec = { id: "chat_vv", title: "Calculus", messages };
			const report = auditChat(auditRec);
			assert.equal(report.protege?.invites, 1);
			assert.equal(report.protege?.completed, 1);
			assert.equal(report.protege?.passed, 1);
			assert.equal(report.protege?.totalTabooViolations, 1);
			const md = renderAuditMarkdown(report, auditRec, { transcript: false });
			assert.ok(md.includes("Protégé & Defesa Oral (VV1)"));

			assert.equal(deleteProtegeSession(created.id, tmpDir), true);
			assert.equal(readProtegeSession(created.id, tmpDir), null);
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});
});
