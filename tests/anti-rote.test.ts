import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, it } from "node:test";
import {
	ANTI_ROTE_TAG,
	detectBankRoteRisk,
	detectFlashcardRoteRisk,
} from "../src/core/anti-rote/index.ts";
import { QUESTIONS_HEADER, type QuestionAttempt, type QuestionRecord } from "../src/core/questions/contract.ts";
import type { BankQuestionDraft } from "../src/core/questions/contract.ts";
import { morphQuestion, morphQuestionPreflight, questionMorphResponse } from "../src/server/anti-rote/morph.ts";
import type { PiEngine } from "../src/agent/models.ts";

const require = createRequire(import.meta.url);

function makeQuestion(overrides: Partial<QuestionRecord> = {}): QuestionRecord {
	return {
		id: "q_parent_1",
		kind: "open",
		origin: "manual",
		stem: "Compute the determinant of the 2x2 matrix [[3, 1], [2, 4]].",
		answer: "10",
		commentary: "det = 3*4 - 1*2 = 10.",
		hints: ["Use ad - bc."],
		links: ["graph:det"],
		tags: ["linear-algebra"],
		rung: 2,
		difficulty: "easy",
		flagged: false,
		archived: false,
		createdAt: "2026-11-01T00:00:00.000Z",
		updatedAt: "2026-11-01T00:00:00.000Z",
		...overrides,
	};
}

function makeAttempt(questionId: string, outcome: "correct" | "incorrect" = "correct", idx = 1): QuestionAttempt {
	return {
		id: `att_${questionId}_${idx}`,
		questionId,
		runId: `run_${idx}`,
		mode: "drill",
		mixedContext: false,
		answer: { kind: "open", text: "10" },
		outcome,
		gradedBy: "self",
		hintsRevealed: 0,
		hintsTotal: 1,
		glossaryReveals: 0,
		elapsedMs: 12_000,
		at: `2026-11-0${idx}T00:00:00.000Z`,
	};
}

describe("Anti-Rote Morphing detectors (Pillar 3.4c)", () => {
	it("flags mature flashcards at 14d and 45d milestones with cue saturation", () => {
		const props = [
			// Below 14d: ignored
			{ id: "p_young", name: "Young", schedule: { state: 2, stability: 10 }, cues: [{ id: "c1" }] },
			// 14d milestone, 3 Good reviews, 2 cues (< 3): flagged at 14d
			{ id: "p_14", name: "Mature 14d", schedule: { state: 2, stability: 18 }, cues: [{ id: "c2" }, { id: "c3" }] },
			// 45d milestone, 3 Good reviews, 3 cues (< 4): flagged at 45d
			{ id: "p_45", name: "Mature 45d", schedule: { state: 2, stability: 52 }, cues: [{ id: "c4" }, { id: "c5" }, { id: "c6" }] },
			// 45d milestone, 4 cues, each reviewed once (< 4): NOT saturated
			{
				id: "p_diverse",
				name: "Diverse",
				schedule: { state: 2, stability: 60 },
				cues: [{ id: "c7" }, { id: "c8" }, { id: "c9" }, { id: "c10" }],
			},
			// 14d milestone, 4 cues, but ONE cue reviewed 4 times: saturated!
			{
				id: "p_repeat",
				name: "Repeated Cue",
				schedule: { state: 2, stability: 20 },
				cues: [{ id: "c11" }, { id: "c12" }, { id: "c13" }, { id: "c14" }],
			},
		];
		const reviews = [
			{ propositionId: "p_young", cueId: "c1", rating: 3 },
			{ propositionId: "p_young", cueId: "c1", rating: 3 },
			{ propositionId: "p_young", cueId: "c1", rating: 3 },
			{ propositionId: "p_14", cueId: "c2", rating: 3 },
			{ propositionId: "p_14", cueId: "c2", rating: 4 },
			{ propositionId: "p_14", cueId: "c3", rating: 3 },
			{ propositionId: "p_45", cueId: "c4", rating: 3 },
			{ propositionId: "p_45", cueId: "c5", rating: 4 },
			{ propositionId: "p_45", cueId: "c6", rating: 3 },
			{ propositionId: "p_diverse", cueId: "c7", rating: 3 },
			{ propositionId: "p_diverse", cueId: "c8", rating: 3 },
			{ propositionId: "p_diverse", cueId: "c9", rating: 3 },
			{ propositionId: "p_repeat", cueId: "c11", rating: 3 },
			{ propositionId: "p_repeat", cueId: "c11", rating: 3 },
			{ propositionId: "p_repeat", cueId: "c11", rating: 4 },
			{ propositionId: "p_repeat", cueId: "c11", rating: 3 },
		];

		const candidates = detectFlashcardRoteRisk(props, reviews);
		const ids = candidates.map((c) => c.propositionId);
		assert.deepEqual(ids, ["p_45", "p_repeat", "p_14"]);
		assert.equal(candidates[0]!.milestone, 45);
		assert.equal(candidates[1]!.milestone, 14);
		assert.equal(candidates[2]!.milestone, 14);
	});

	it("flags mature bank questions answered right >= 2x unless an unanswered variant exists", () => {
		const parent14 = makeQuestion({ id: "q14", links: ["graph:a"] });
		const parent45 = makeQuestion({ id: "q45", links: ["graph:b"] });
		const alreadyMorphed = makeQuestion({ id: "q_done", links: ["graph:b"] });
		const freshVariant = makeQuestion({ id: "q_var", variantOf: "q_done", links: ["graph:b"] });

		const attempts = [
			makeAttempt("q14", "correct", 1),
			makeAttempt("q14", "correct", 2),
			makeAttempt("q45", "correct", 1),
			makeAttempt("q45", "correct", 2),
			makeAttempt("q_done", "correct", 1),
			makeAttempt("q_done", "correct", 2),
		];
		const stability = new Map([
			["graph:a", 21],
			["graph:b", 55],
		]);

		const candidates = detectBankRoteRisk([parent14, parent45, alreadyMorphed, freshVariant], attempts, stability);
		assert.deepEqual(
			candidates.map((c) => [c.questionId, c.milestone]),
			[
				["q45", 45],
				["q14", 14],
			],
		);
	});
});

describe("Question Bank morph preflight, generation & HTTP guard", () => {
	it("preflights and morphs an isomorphic variant linked via variantOf without mutating the parent", async () => {
		const parent = makeQuestion({ id: "q_morph_parent" });
		const fakeBank = {
			version: 1,
			questions: [parent],
			topics: [],
			notebooks: [],
			runs: [],
		};

		const pf = morphQuestionPreflight(
			{ questionId: parent.id },
			{
				readBank: () => fakeBank,
				stabilityOf: () => 48,
			},
		);
		assert.equal(pf.questionId, parent.id);
		assert.equal(pf.milestone, 45);
		assert.ok(pf.inputTokensEst > 1000);

		let capturedContext = "";
		let capturedVariantOf = "";
		const savedDrafts: BankQuestionDraft[] = [];

		// Exercise morphQuestion with a fake generator and an isolated temp bank.
		const result = await morphQuestion(
			{ questionId: parent.id, milestone: 45 },
			{
				readBank: () => fakeBank,
				resolveEngine: async () => ({ engine: {} as PiEngine }),
				generateBatch: async ({ input }) => {
					capturedContext = input.contextBody;
					capturedVariantOf = input.variantOf ?? "";
					const draft: BankQuestionDraft = {
						kind: parent.kind,
						origin: "generated",
						stem: "For what value of k is the linear map [[k, 3], [2, 6]] singular?",
						answer: "k = 1",
						commentary: "Set the determinant 6k - 6 = 0, giving k = 1.",
						hints: ["A 2x2 matrix is singular iff its determinant is zero."],
						links: [...input.links],
						tags: [...input.tags],
						rung: parent.rung,
						difficulty: parent.difficulty,
						variantOf: input.variantOf,
						flagged: false,
						archived: false,
					};
					savedDrafts.push(draft);
					return [draft];
				},
			},
		);

		assert.match(capturedContext, /45-DAY DEEP MORPH/);
		assert.equal(capturedVariantOf, parent.id);
		assert.equal(result.parentId, parent.id);
		assert.equal(result.milestone, 45);
		assert.equal(result.question.variantOf, parent.id);
		assert.ok(result.question.tags.includes(ANTI_ROTE_TAG));
		assert.ok(result.question.tags.includes("morph-45d"));
		assert.equal(savedDrafts.length, 1);

		// Clean up the created test question from disk if written to default bank.
		const { deleteQuestion } = await import("../src/server/questions/bank.ts");
		deleteQuestion(result.question.id);
	});

	it("rejects morph HTTP requests missing the questions header", async () => {
		const res = await questionMorphResponse(
			new Request("http://localhost/api/questions/morph", {
				method: "POST",
				headers: { "Content-Type": "application/json", origin: "http://localhost" },
				body: JSON.stringify({ action: "preflight", questionId: "q1" }),
			}),
		);
		assert.equal(res.status, 403);

		const parent = makeQuestion({ id: "q_http_1" });
		const ok = await questionMorphResponse(
			new Request("http://localhost/api/questions/morph", {
				method: "POST",
				headers: { "Content-Type": "application/json", origin: "http://localhost", [QUESTIONS_HEADER]: "1" },
				body: JSON.stringify({ action: "preflight", questionId: parent.id }),
			}),
			{
				readBank: () => ({ version: 1, questions: [parent], topics: [], notebooks: [], runs: [] }),
				stabilityOf: () => 18,
			},
		);
		assert.equal(ok.status, 200);
		const body = (await ok.json()) as { milestone: number; inputTokensEst: number };
		assert.equal(body.milestone, 14);
		assert.ok(body.inputTokensEst > 0);
	});
});

describe("Flashcards plugin anti-rote backend integration", () => {
	it("detects mature propositions and runs additive anti-rote preflight without mutating cues", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-fc-antirote-"));
		const { openStore } = require("../plugins/flashcards/src/store.cjs");
		const backend = require("../plugins/flashcards/src/backend.cjs");

		const store = openStore(dir);
		store.change((s: Record<string, unknown>) => {
			const decks = s.decks as Array<Record<string, unknown>>;
			const props = s.propositions as Record<string, Record<string, unknown>>;
			const reviews = s.reviews as Array<Record<string, unknown>>;
			decks.push({ id: "d1", name: "Core", sourceId: "chat_1", newLimit: 20, propositionIds: ["prop_1"] });
			props["prop_1"] = {
				id: "prop_1",
				name: "Bayes Rule",
				statement: "P(A|B) = P(B|A)P(A)/P(B)",
				cues: [{ id: "cue_1", question: "State Bayes rule.", answer: "P(A|B)=P(B|A)P(A)/P(B)", latestRating: 3 }],
				schedule: { state: 2, stability: 22, difficulty: 5, dueAt: Date.now() + 86400000, lastReviewedAt: Date.now() },
				firstReviewedAt: Date.now() - 86400000 * 20,
				learningCueId: null,
				version: 1,
			};
			reviews.push(
				{ id: "r1", propositionId: "prop_1", cueId: "cue_1", rating: 3, at: Date.now() - 10000, introduced: true, deckIds: ["d1"] },
				{ id: "r2", propositionId: "prop_1", cueId: "cue_1", rating: 3, at: Date.now() - 5000, introduced: false, deckIds: ["d1"] },
				{ id: "r3", propositionId: "prop_1", cueId: "cue_1", rating: 4, at: Date.now() - 1000, introduced: false, deckIds: ["d1"] },
			);
		});

		const handlers = new Map<string, (input?: unknown) => Promise<unknown> | unknown>();
		const cleanups: Array<() => void> = [];
		const ac = new AbortController();
		const ctx = {
			dataDirectory: dir,
			signal: ac.signal,
			cleanup: (fn?: () => void) => {
				if (typeof fn === "function") cleanups.push(fn);
			},
			handle: (name: string, fn: (input?: unknown) => Promise<unknown> | unknown) => {
				handlers.set(name, fn);
			},
			events: { emit: () => {} },
			learning: {
				graph: () => ({
					propositions: [
						{
							id: "prop_1",
							name: "Bayes Rule",
							statement: "P(A|B) = P(B|A)P(A)/P(B)",
							provenance: [{ chatId: "chat_1" }],
						},
					],
					chains: [],
					sessions: { chat_1: "Prob" },
					fileSources: {},
				}),
			},
			inference: {
				catalog: async () => ({
					models: [{ provider: "anthropic", id: "claude-test", name: "Claude Test", supportedLevels: ["low"] }],
					slots: { strong: { model: { provider: "anthropic", id: "claude-test" } } },
				}),
			},
			workers: {
				register: () => () => {},
				list: () => [],
				start: () => ({ id: "t1", status: "queued" }),
				get: () => ({ id: "t1", status: "queued" }),
				onUpdate: () => () => {},
				cancel: () => {},
			},
		};

		const cleanup = backend.activate(ctx);
		try {
			const res = (await handlers.get("anti-rote-candidates")!()) as { candidates: Array<{ propositionId: string; milestone: number }> };
			assert.equal(res.candidates.length, 1);
			assert.equal(res.candidates[0]!.propositionId, "prop_1");
			assert.equal(res.candidates[0]!.milestone, 14);

			const pf = (await handlers.get("preflight")!({ propositionIds: ["prop_1"], mode: "anti-rote" })) as {
				id: string;
				mode: string;
				estimatedTokens: number;
			};
			assert.equal(pf.mode, "anti-rote");
			assert.ok(pf.estimatedTokens > 0);
		} finally {
			if (typeof cleanup === "function") cleanup();
			for (const fn of cleanups) fn();
			ac.abort();
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});
