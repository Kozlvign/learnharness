/**
 * Cross-course synthesis server & HTTP integration tests (fork, Wave 3 —
 * Pillar 3.2, docs/wave3-synthesis-and-transfer.md): overview, scan preflight
 * & cap, bridge lifecycle + mastery events, chimeras + bank save, capstone
 * lifecycle + rubric evaluation + oral defense hook, and tutor note.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { PiEngine } from "../src/agent/models.ts";
import type { ChatRecord } from "../src/core/contracts/chat.ts";
import type { GraphNode } from "../src/core/contracts/graph.ts";
import type { MasteryEvent, MasteryEventDraft } from "../src/core/mastery/contract.ts";
import type { BankQuestionDraft, QuestionRecord } from "../src/core/questions/contract.ts";
import { SYNTHESIS_HEADER } from "../src/core/cross-course/contract.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-cross-course-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const service = await import("../src/server/cross-course/service.ts");
const http = await import("../src/server/cross-course/http.ts");
const DATA = process.env.LH_DATA_DIR!;

const FAKE_ENGINE = {} as PiEngine;

function prop(id: string, name: string, chatId: string): GraphNode {
	return {
		id,
		name,
		statement: `Full statement for ${name}`,
		aliases: [],
		createdAt: "2026-12-01T00:00:00.000Z",
		provenance: [{ chatId, messageId: "m1" }],
	};
}

function makeAtlasChat(id: string, title: string, consolidated = true): ChatRecord {
	return {
		id,
		title,
		createdAt: "2026-12-01T00:00:00.000Z",
		updatedAt: "2026-12-02T00:00:00.000Z",
		messages: [],
		atlas: {
			title,
			overview: `Overview of ${title}`,
			activePlanId: "p1",
			plans: [
				{
					id: "p1",
					title: "Core Spine",
					kind: "spine",
					depth: "standard",
					status: consolidated ? "consolidated" : "active",
					goal: `Master ${title}`,
					tree: {
						nodes: [
							{ id: "n1", title: `${title} Node 1` },
							{ id: "n2", title: `${title} Node 2` },
						],
						edges: [{ from: "n1", to: "n2" }],
						version: 1,
					},
					createdAt: "2026-12-01T00:00:00.000Z",
					updatedAt: "2026-12-01T00:00:00.000Z",
				},
			],
			edges: [],
			version: 1,
			updatedAt: "2026-12-01T00:00:00.000Z",
		},
	};
}

function makeDeps(recorded: MasteryEventDraft[], savedQuestions: Map<string, QuestionRecord>, oralAvailable = false) {
	const chatA = makeAtlasChat("chat_la", "Linear Algebra", true);
	const chatB = makeAtlasChat("chat_ph", "Coupled Oscillators", false);
	const chats = new Map<string, ChatRecord>([
		[chatA.id, chatA],
		[chatB.id, chatB],
	]);
	const propositions = [
		prop("n_a1", "Eigenvector", "chat_la"),
		prop("n_a2", "Eigenvalue", "chat_la"),
		prop("n_a3", "Diagonalization", "chat_la"),
		prop("n_a4", "Spectral theorem", "chat_la"),
		prop("n_b1", "Normal mode", "chat_ph"),
		prop("n_b2", "Modal frequency", "chat_ph"),
		prop("n_b3", "Modal coordinates", "chat_ph"),
		prop("n_b4", "Decoupled energy", "chat_ph"),
	];
	let tick = Date.parse("2026-12-06T12:00:00.000Z");
	let seq = 0;
	return {
		now: () => (tick += 1000),
		random: () => 0.42,
		engine: async () => FAKE_ENGINE,
		scan: async () => ({
			bridges: [
				{
					title: "Eigenvectors ↔ Normal modes",
					abstractPattern: "Invariant directions decouple linear dynamics",
					pairs: [
						{ aItem: "A1", aLabel: "Eigenvector", bItem: "B1", bLabel: "Normal mode", structuralRole: "Invariant basis" },
						{ aItem: "A2", aLabel: "Eigenvalue", bItem: "B2", bLabel: "Modal frequency", structuralRole: "Scaling constant" },
						{ aItem: "A3", aLabel: "Diagonalization", bItem: "B3", bLabel: "Modal coordinates", structuralRole: "Decoupling change" },
					],
					knownBreaks: ["Nonlinear springs destroy superposition and modal decoupling."],
				},
			],
			model: "test:model",
		}),
		gradeBreak: async () => ({ coveredBreaks: [0], feedback: "Spot-on nonlinearity break.", model: "test:model" }),
		chimeras: async () => ({
			chimeras: [
				{
					title: "Two coupled pendulums",
					stem: "Two identical pendulums are linked by a weak spring. Find coordinates that evolve independently.",
					generator: "Diagonalizing the symmetric stiffness matrix via eigenvectors.",
					solution: "Take symmetric and antisymmetric combinations.",
					answer: "q1 = x1 + x2, q2 = x1 - x2",
				},
			],
			model: "test:model",
		}),
		propose: async () => ({
			options: [
				{
					title: "Audit a modal analysis paper",
					kind: "audit_paper" as const,
					estimatedMinutes: 60,
					brief: "Audit assumptions of linearity and symmetry.",
					deliverableChecklist: ["Check matrix symmetry", "Identify breakdown regime"],
					rubric: [
						{ id: "rigor" as const, title: "Rigor", falsifiableCheck: "Passes if derivation has zero unstated leaps.", weight: 2 },
						{ id: "validity_limits" as const, title: "Validity limits", falsifiableCheck: "Passes if nonlinear regime is bounded.", weight: 2 },
						{ id: "transferability" as const, title: "Transferability", falsifiableCheck: "Passes if transfers to 3-mass system.", weight: 1 },
						{ id: "clarity" as const, title: "Clarity", falsifiableCheck: "Passes if self-contained.", weight: 1 },
					],
					targetEntityKeys: ["plan:chat_la:n1", "plan:chat_la:n2"],
				},
				{
					title: "Model a 3-node network",
					kind: "model_tradeoffs" as const,
					estimatedMinutes: 75,
					brief: "Model damping vs stiffness trade-offs.",
					deliverableChecklist: ["Write system equations"],
					rubric: [
						{ id: "rigor" as const, title: "Rigor", falsifiableCheck: "Passes if equations match physics.", weight: 2 },
						{ id: "validity_limits" as const, title: "Validity limits", falsifiableCheck: "Passes if small-angle bound is given.", weight: 2 },
						{ id: "transferability" as const, title: "Transferability", falsifiableCheck: "Passes if generalizes to N nodes.", weight: 1 },
						{ id: "clarity" as const, title: "Clarity", falsifiableCheck: "Passes if clear.", weight: 1 },
					],
					targetEntityKeys: ["plan:chat_la:n1"],
				},
			],
			model: "test:model",
		}),
		evaluate: async () => ({
			summary: "Strong derivation and clear nonlinear breakdown bounds.",
			fatalFlaws: [],
			criteria: [
				{ id: "rigor" as const, score: 3 as const, evidence: "Clean proof." },
				{ id: "validity_limits" as const, score: 2 as const, evidence: "Small-angle bound stated." },
				{ id: "transferability" as const, score: 2 as const, evidence: "Extended to N=3." },
				{ id: "clarity" as const, score: 3 as const, evidence: "Readable structure." },
			],
			model: "test:model",
		}),
		graph: () => ({
			propositions,
			chains: [],
			sessions: { chat_la: "Linear Algebra", chat_ph: "Coupled Oscillators" },
			fileSources: {},
		}),
		listChats: () => [...chats.values()].map((c) => ({ id: c.id, title: c.title })),
		getChat: (id: string) => chats.get(id) ?? null,
		mastery: () => ({
			states: new Map(
				propositions.map((p) => [`graph:${p.id}`, { stage: "familiar" as const }]),
			),
		}),
		masteryEnabled: () => true,
		recordEvents: (drafts: readonly MasteryEventDraft[]): MasteryEvent[] => {
			recorded.push(...drafts);
			return drafts.map((d) => ({ ...d, id: `me_${++seq}`, recordedAt: d.at }));
		},
		bankQuestionIds: () => new Set(savedQuestions.keys()),
		createQuestion: (draft: BankQuestionDraft): QuestionRecord => {
			const q: QuestionRecord = {
				...draft,
				id: `q_${++seq}`,
				createdAt: "2026-12-06T12:00:00.000Z",
				updatedAt: "2026-12-06T12:00:00.000Z",
			};
			savedQuestions.set(q.id, q);
			return q;
		},
		attachmentExists: () => true,
		oralDefense: () => (oralAvailable ? { defenses: () => new Map() } : null),
		dataDir: DATA,
	};
}

beforeEach(() => {
	fs.rmSync(path.join(DATA, "synthesis"), { recursive: true, force: true });
});

describe("cross-course server lifecycle", () => {
	it("runs scan preflight -> scan -> accept -> map -> self-check -> chimeras -> save to bank", async () => {
		const recorded: MasteryEventDraft[] = [];
		const bank = new Map<string, QuestionRecord>();
		const deps = makeDeps(recorded, bank, false);

		const before = service.synthesisOverview(deps);
		assert.equal(before.eligiblePairs.length, 1);
		assert.equal(before.oralDefenseAvailable, false);

		const pf = service.isomorphismPreflight({ courseA: "chat_la", courseB: "chat_ph" }, deps);
		assert.ok(pf.inputTokensEst > 0 && pf.inputTokensEst <= pf.cap);

		const { bridges } = await service.runIsomorphismScan({ courseA: "chat_la", courseB: "chat_ph" }, deps);
		assert.equal(bridges.length, 1);
		const bridgeId = bridges[0]!.id;
		assert.equal(bridges[0]!.reveal, undefined);

		// Accept and map
		const accepted = service.updateBridge(bridgeId, { action: "accept" }, deps);
		assert.equal(accepted.status, "accepted");
		assert.ok(service.crossCourseTutorNote("chat_la", deps)?.includes("<cross_course_context>"));

		const mapping = Object.fromEntries(accepted.card.aItems.map((item, idx) => [item.id, accepted.card.bItems[idx]!.id]));
		const mapped = (await service.bridgeAttempt(bridgeId, { action: "map", mapping, breakStatement: "Nonlinearity breaks superposition." }, deps)) as Awaited<ReturnType<typeof service.bridgeAttempt>>;
		assert.ok("reveal" in mapped && mapped.reveal);
		assert.equal(recorded.filter((e) => e.source === "synthesis").length, 3);

		const checked = (await service.bridgeAttempt(bridgeId, { action: "self-check", coveredBreaks: [0] }, deps)) as { status: string };
		assert.equal(checked.status, "completed");
		assert.equal(recorded.filter((e) => e.source === "synthesis").length, 4);

		// Chimeras
		const cPf = service.chimeraPreflight({ bridgeId, count: 1 }, deps);
		assert.ok(cPf.inputTokensEst > 0);
		const { chimeras } = await service.generateChimerasFor({ bridgeId, count: 1 }, deps);
		assert.equal(chimeras.length, 1);
		assert.equal(chimeras[0]!.reveal, undefined);

		const answered = service.chimeraAttempt(chimeras[0]!.id, { action: "answer", answer: "Symmetric and antisymmetric modes" }, deps);
		assert.ok(answered.reveal?.solution);
		service.chimeraAttempt(chimeras[0]!.id, { action: "grade", selfGrade: "correct" }, deps);
		assert.equal(recorded.filter((e) => e.source === "synthesis").length, 5);

		const saved1 = service.saveChimeraToBank(chimeras[0]!.id, deps);
		assert.equal(saved1.created, true);
		const saved2 = service.saveChimeraToBank(chimeras[0]!.id, deps);
		assert.equal(saved2.created, false);
		assert.equal(saved2.questionId, saved1.questionId);
		assert.ok(bank.get(saved1.questionId)?.tags.includes("chimera"));
	});

	it("runs capstone propose -> start -> draft -> submit -> evaluate and respects oral defense hook", async () => {
		const recorded: MasteryEventDraft[] = [];
		const bank = new Map<string, QuestionRecord>();
		const deps = makeDeps(recorded, bank, true);

		const pf = service.capstonePreflight({ action: "propose", chatIds: ["chat_la"] }, deps);
		assert.ok(pf.inputTokensEst > 0);
		const { capstones } = await service.proposeCapstonesFor({ chatIds: ["chat_la"] }, deps);
		assert.equal(capstones.length, 2);
		assert.equal(capstones[0]!.oralDefense?.available, true);

		const id = capstones[0]!.id;
		service.patchCapstone(id, { action: "start" }, deps);
		service.patchCapstone(id, { action: "draft", markdown: "Initial draft" }, deps);
		const submitted = service.patchCapstone(id, { action: "submit", markdown: "Full audit with bounds." }, deps);
		assert.equal(submitted.status, "submitted");

		const evalPf = service.capstonePreflight({ action: "evaluate", capstoneId: id }, deps);
		assert.ok(evalPf.inputTokensEst > 0);

		const evaluated = await service.evaluateCapstoneFor(id, deps);
		assert.equal(evaluated.status, "passed");
		assert.equal(evaluated.evaluation?.overallPass, true);
		assert.ok((evaluated.evaluation?.weightedScore ?? 0) > 80);
		assert.equal(recorded.filter((e) => e.source === "capstone" && e.rung === 6).length, 1);
	});

	it("guards HTTP mutation routes with the synthesis header", async () => {
		const deps = makeDeps([], new Map(), false);
		const res = await http.synthesisSettingsResponse(
			new Request("http://localhost/api/synthesis/settings", {
				method: "PUT",
				headers: { "Content-Type": "application/json", origin: "http://localhost" },
				body: JSON.stringify({ scanTokenCap: 10000 }),
			}),
			deps,
		);
		assert.equal(res.status, 403);

		const ok = await http.synthesisSettingsResponse(
			new Request("http://localhost/api/synthesis/settings", {
				method: "PUT",
				headers: { "Content-Type": "application/json", origin: "http://localhost", [SYNTHESIS_HEADER]: "1" },
				body: JSON.stringify({ scanTokenCap: 10000 }),
			}),
			deps,
		);
		assert.equal(ok.status, 200);
	});
});
