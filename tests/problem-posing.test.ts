/**
 * Problem posing (fork, Wave 3 — Pillar 3.3,
 * docs/wave3-synthesis-and-transfer.md): the three formats' checklists, the
 * refuter's validation (every constraint answered, no survival with an
 * unmet one), a refuted creation never reaching the bank, the surviving one
 * saved once with `origin: "authored"`, the ledger's Rung 6 evidence, the
 * tutor's card, the HTTP guard and the PP1 audit.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { ChatRecord } from "../src/core/contracts/chat.ts";
import type { GraphChain, GraphNode } from "../src/core/contracts/graph.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { MasteryEvent, MasteryEventDraft } from "../src/core/mastery/contract.ts";
import type { BankQuestionDraft, QuestionRecord } from "../src/core/questions/contract.ts";
import {
	PROBLEM_POSING_HEADER,
	PROBLEM_POSING_TOOL,
	parsePosingLinks,
	parsePosingSpec,
	parsePosingSubmission,
	posingChallengeSummary,
	survivingPosingAttempt,
} from "../src/core/problem-posing/contract.ts";
import { posingCheckIds, posingRefutationProblem, type PosingRefutationOutput } from "../src/agent/subagents/problem-posing-worker.ts";
import { auditChat, renderAuditMarkdown } from "../src/core/teaching-audit.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-posing-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const service = await import("../src/server/problem-posing/service.ts");
const http = await import("../src/server/problem-posing/http.ts");
const store = await import("../src/server/problem-posing/store.ts");
const { problemPosingTutorTools } = await import("../src/server/problem-posing/tutor.ts");
const { readWave3Usage } = await import("../src/server/wave3/usage.ts");

const DATA = process.env.LH_DATA_DIR!;

// ─── core ───────────────────────────────────────────────────────────────────

describe("problem-posing contract", () => {
	it("a counterexample keeps and breaks; a distractor and a breaking case target", () => {
		const base = { title: "Rolle without continuity", context: "Rolle's theorem.", task: "" };
		assert.equal(parsePosingSpec({ ...base, kind: "counterexample", constraints: [{ text: "f(a) = f(b)", role: "satisfy" }] }).ok, false);
		const counter = parsePosingSpec({
			...base,
			kind: "counterexample",
			constraints: [
				{ text: "f(a) = f(b)", role: "satisfy" },
				{ text: "f differentiable on (a, b)", role: "satisfy" },
				{ text: "some c with f'(c) = 0", role: "violate" },
				{ text: "  ", role: "satisfy" },
				{ text: "unknown role", role: "maybe" },
			],
		});
		assert.ok(counter.ok);
		if (counter.ok) {
			assert.deepEqual(
				counter.value.constraints.map((constraint) => [constraint.id, constraint.role]),
				[
					["c1", "satisfy"],
					["c2", "satisfy"],
					["c3", "violate"],
				],
			);
			assert.match(counter.value.task, /counterexample/);
		}
		assert.equal(parsePosingSpec({ ...base, kind: "distractor", constraints: [{ text: "x ≠ 0", role: "satisfy" }] }).ok, false);
		assert.ok(parsePosingSpec({ ...base, kind: "distractor", constraints: [{ text: "x ≠ 0 before dividing", role: "target" }] }).ok);
		assert.ok(parsePosingSpec({ ...base, kind: "break_system", constraints: [{ text: "every bounded sequence converges", role: "target" }] }).ok);
		// Free mode: no constraint, the format's own requirement applies.
		assert.ok(parsePosingSpec({ ...base, kind: "break_system", constraints: [] }).ok);
		assert.equal(parsePosingSpec({ ...base, kind: "riddle", constraints: [] }).ok, false);
	});

	it("a creation needs its justification; a distractor may name its miss", () => {
		assert.equal(parsePosingSubmission({ creation: "f(x) = |x|" }).ok, false);
		const parsed = parsePosingSubmission({ creation: "x = 1 or x = 0", justification: "Forgets x ≠ 0.", missClass: "careless" });
		assert.ok(parsed.ok && parsed.value.missClass === "careless");
		const unknown = parsePosingSubmission({ creation: "a", justification: "b", missClass: "lazy" });
		assert.ok(unknown.ok && unknown.value.missClass === undefined);
		assert.deepEqual(parsePosingLinks(["graph:p1", "topic:t1", "graph:p1", "nope", "plan:chat_a:n1"]), ["graph:p1", "plan:chat_a:n1"]);
	});
});

describe("the refuter's validation", () => {
	const spec = {
		kind: "counterexample" as const,
		title: "t",
		context: "",
		task: "",
		constraints: [
			{ id: "c1", text: "keep", role: "satisfy" as const },
			{ id: "c2", text: "break", role: "violate" as const },
		],
	};
	const output = (overrides: Partial<PosingRefutationOutput>): PosingRefutationOutput => ({
		refutationAttempt: "Tried f(x) = |x| at 0.",
		constraintResults: [
			{ constraintId: "c1", met: true, note: "ok" },
			{ constraintId: "c2", met: true, note: "ok" },
		],
		verdict: "survived",
		bankDraft: { kind: "open", stem: "Find f", answer: "|x|" },
		...overrides,
	});

	it("answers every constraint, and only the given ones", () => {
		assert.equal(posingRefutationProblem(spec, output({})), null);
		assert.match(posingRefutationProblem(spec, output({ constraintResults: [{ constraintId: "c1", met: true, note: "" }] }))!, /missing c2/);
		assert.match(posingRefutationProblem(spec, output({ constraintResults: [...output({}).constraintResults, { constraintId: "c9", met: true, note: "" }] }))!, /Unknown/);
		assert.deepEqual(posingCheckIds({ ...spec, constraints: [] }), ["format"]);
	});

	it("never lets a creation with an unmet constraint survive, and asks a nudge otherwise", () => {
		assert.match(
			posingRefutationProblem(spec, output({ constraintResults: [{ constraintId: "c1", met: false, note: "f(a) ≠ f(b)" }, { constraintId: "c2", met: true, note: "" }] }))!,
			/cannot survive/,
		);
		assert.match(posingRefutationProblem(spec, output({ bankDraft: undefined }))!, /bankDraft/);
		assert.match(posingRefutationProblem(spec, output({ verdict: "refuted", bankDraft: undefined }))!, /refinementNudge/);
		assert.equal(posingRefutationProblem(spec, output({ verdict: "refuted", refinementNudge: "Check the endpoints.", bankDraft: undefined })), null);
	});
});

// ─── server ─────────────────────────────────────────────────────────────────

function gnode(id: string, name: string): GraphNode {
	return { id, name, statement: `${name} holds.`, aliases: [], createdAt: "2026-11-01T00:00:00.000Z", provenance: [] };
}

const NODES = [gnode("p1", "Rolle's theorem"), gnode("p2", "Mean value theorem"), gnode("p3", "Continuity on a closed interval")];
const CHAINS: GraphChain[] = [{ id: "a1", premises: ["p3", "p1"], conclusion: "p2", provenance: [], createdAt: "2026-11-01T00:00:00.000Z" }];

const PLAN_CHAT = {
	id: "chat_calc",
	title: "Calculus",
	kind: "teach",
	tree: {
		version: 1,
		nodes: [
			{ id: "lim", title: "Limits" },
			{ id: "deriv", title: "Derivative", summary: "The rate of change." },
		],
		edges: [{ from: "lim", to: "deriv" }],
	},
	messages: [],
} as unknown as ChatRecord;

let recorded: MasteryEventDraft[] = [];
let questions: QuestionRecord[] = [];
let refuteQueue: Array<PosingRefutationOutput & { model?: string }> = [];
let refuteCalls = 0;
let clock = Date.parse("2026-12-07T10:00:00.000Z");

function deps(): import("../src/server/problem-posing/service.ts").ProblemPosingDeps {
	return {
		now: () => clock,
		random: () => 0.42,
		engine: async () => ({}) as never,
		generate: async ({ kind, target, onStep }) => {
			onStep?.({ input: 900, output: 200, cacheRead: 0, cacheWrite: 0, totalTokens: 1100, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } as never, "fake:model");
			return {
				kind,
				title: `Break ${target.title}`,
				context: target.detail,
				task: "Build it.",
				constraints: [
					{ id: "c1", text: "f(a) = f(b)", role: "satisfy" },
					{ id: "c2", text: "no c with f'(c) = 0", role: "violate" },
				],
			};
		},
		refute: async () => {
			refuteCalls++;
			const next = refuteQueue.shift();
			if (!next) throw new Error("no fake refutation queued");
			return next;
		},
		mastery: () => ({
			entities: {
				"graph:p1": { key: "graph:p1", kind: "graph", title: "Rolle's theorem" },
				"graph:p2": { key: "graph:p2", kind: "graph", title: "Mean value theorem" },
				"plan:chat_calc:deriv": { key: "plan:chat_calc:deriv", kind: "plan", title: "Derivative", chatTitle: "Calculus" },
				"topic:t_old": { key: "topic:t_old", kind: "topic", title: "Gone", missing: "topic-deleted" },
			} as never,
			states: new Map([
				["graph:p2", { stage: "proficient" as const }],
				["graph:p1", { stage: "familiar" as const }],
			]),
		}),
		masteryEnabled: () => true,
		recordEvents: (drafts) => {
			recorded.push(...drafts);
			return drafts.map((draft, i) => ({ ...draft, id: `ev_${recorded.length}_${i}`, recordedAt: draft.at }) as MasteryEvent);
		},
		graph: () => ({ nodes: NODES, chains: CHAINS }),
		getChat: (id) => (id === PLAN_CHAT.id ? PLAN_CHAT : null),
		bank: () => ({ topics: [{ id: "t_calc", name: "Calculus" }], questions }),
		createQuestion: (draft: BankQuestionDraft) => {
			const question = { ...draft, id: `q_${questions.length + 1}`, createdAt: "x", updatedAt: "x" } as QuestionRecord;
			questions.push(question);
			return question;
		},
		dataDir: DATA,
	};
}

beforeEach(() => {
	fs.rmSync(path.join(DATA, "problem-posing"), { recursive: true, force: true });
	fs.rmSync(path.join(DATA, "synthesis"), { recursive: true, force: true });
	store.clearProblemPosingCacheForTests();
	recorded = [];
	questions = [];
	refuteQueue = [];
	refuteCalls = 0;
});

const refuted: PosingRefutationOutput = {
	refutationAttempt: "f(x) = x² on [-1, 1] has f'(0) = 0, so the conclusion holds: it is no counterexample.",
	constraintResults: [{ constraintId: "format", met: false, note: "The conclusion does not break." }],
	verdict: "refuted",
	refinementNudge: "Look at what Rolle needs at the interior points.",
};

const survived: PosingRefutationOutput & { model?: string } = {
	refutationAttempt: "Tried to find c with f'(c) = 0 for |x| on [-1, 1]: none exists, f is not differentiable at 0.",
	constraintResults: [{ constraintId: "format", met: true, note: "Keeps f(-1) = f(1), breaks the conclusion." }],
	verdict: "survived",
	bankDraft: { kind: "open", stem: "Give a function with f(-1) = f(1) and no c with f'(c) = 0.", answer: "f(x) = |x|", commentary: "Differentiability fails at 0." },
	model: "fake:model",
};

describe("problem-posing service", () => {
	it("lists live targets, the most advanced first", () => {
		const targets = service.listPosingTargets(deps());
		assert.deepEqual(
			targets.map((target) => target.entityKey),
			["graph:p2", "graph:p1", "plan:chat_calc:deriv"],
		);
		assert.equal(targets[2]!.where, "Calculus");
	});

	it("a refuted creation never reaches the bank; the survivor is saved once, authored", async () => {
		const { challenge } = service.createFreePosingChallenge({ kind: "counterexample", target: "graph:p1" }, deps());
		assert.equal(challenge.mode, "free");
		assert.equal(challenge.spec.title, "Rolle's theorem");
		assert.deepEqual(challenge.spec.constraints, []);
		assert.deepEqual(challenge.links, ["graph:p1"]);

		// Refuted: the nudge, no bank draft, a Rung 6 incorrect.
		refuteQueue.push(refuted);
		const first = await service.submitPosingCreation(challenge.id, { submission: { creation: "f(x) = x² on [-1, 1]", justification: "f(-1) = f(1)." } }, deps());
		const attempt1 = first.challenge.attempts[0]!;
		assert.equal(attempt1.verdict.verdict, "refuted");
		assert.equal(attempt1.verdict.survived, false);
		assert.equal(attempt1.verdict.suggestedBankDraft, undefined);
		assert.match(attempt1.verdict.refinementNudge!, /interior/);
		assert.equal(attempt1.verdict.constraintResults[0]!.constraint, "The format's requirement");
		assert.throws(() => service.savePosingToBank(challenge.id, deps()), (err: Error & { status?: number }) => err.status === 409);
		assert.equal(questions.length, 0);
		assert.deepEqual(
			recorded.map((draft) => [draft.source, draft.outcome, draft.rung, draft.format, draft.ref?.posingId, draft.dedupeKey]),
			[["problem_posing", "incorrect", 6, "open", challenge.id, `problem_posing:${challenge.id}:a1`]],
		);

		// Survived: a bank draft with the authored metadata.
		refuteQueue.push(survived);
		const second = await service.submitPosingCreation(challenge.id, { submission: { creation: "f(x) = |x| on [-1, 1]", justification: "Not differentiable at 0." } }, deps());
		const survivor = survivingPosingAttempt(second.challenge)!;
		assert.equal(survivor.id, "a2");
		assert.equal(survivor.verdict.model, "fake:model");
		const draft = survivor.verdict.suggestedBankDraft!;
		assert.equal(draft.origin, "authored");
		assert.equal(draft.posingKind, "counterexample");
		assert.equal(draft.rung, 6);
		assert.deepEqual(draft.links, ["graph:p1"]);
		assert.deepEqual(draft.tags, ["learner-authored", "counterexample"]);
		assert.equal(recorded[1]!.outcome, "correct");
		assert.equal(posingChallengeSummary(second.challenge).verdict, "survived");

		const saved = service.savePosingToBank(challenge.id, deps());
		assert.equal(saved.created, true);
		assert.equal(questions.length, 1);
		assert.equal(questions[0]!.origin, "authored");
		const again = service.savePosingToBank(challenge.id, deps());
		assert.deepEqual([again.created, again.questionId], [false, saved.questionId]);
		assert.equal(questions.length, 1);
		assert.equal(refuteCalls, 2);
	});

	it("a malformed bank draft from the refuter falls back to an open question", () => {
		const record = service.createFreePosingChallenge({ kind: "distractor", target: "topic:t_calc" }, deps()).challenge;
		assert.equal(record.topicId, "t_calc");
		assert.deepEqual(record.links, []);
		const draft = service.authoredBankDraft(record, { creation: "x = 0", justification: "Divides by x." }, { kind: "mcq", stem: "?", options: [{ text: "a", correct: false }] });
		assert.equal(draft.kind, "open");
		assert.equal(draft.answer, "x = 0");
		assert.equal(draft.topicId, "t_calc");
		assert.equal(draft.origin, "authored");
	});

	it("generated mode meters the model; the tutor's card links its plan node and propositions", async () => {
		assert.ok(service.posingGeneratePreflight({ kind: "counterexample", target: "plan:chat_calc:deriv" }, deps()).inputTokensEst > 0);
		const { challenge } = await service.generatePosingChallengeFor({ kind: "counterexample", target: "plan:chat_calc:deriv" }, deps());
		assert.equal(challenge.mode, "generated");
		assert.equal(challenge.spec.title, "Break Derivative");
		assert.equal(challenge.spec.context, "The rate of change.");
		assert.deepEqual(readWave3Usage(DATA).map((entry) => entry.feature), ["posing-generate"]);

		const tool = problemPosingTutorTools("chat_calc", deps())[PROBLEM_POSING_TOOL]!;
		const result = await tool.execute("call_pp1", {
			kind: "break_system",
			title: "Every bounded sequence converges",
			context: "A claim about sequences.",
			constraints: [{ text: "every bounded sequence converges", role: "target" }],
			nodeId: "deriv",
			propositionIds: ["p2", "p404"],
		});
		const details = result.details as { ok: boolean; challengeId: string };
		assert.equal(details.ok, true);
		const tutor = store.readPosingChallenge(details.challengeId, DATA)!;
		assert.equal(tutor.origin, "chat");
		assert.equal(tutor.mode, "tutor");
		assert.deepEqual(tutor.chat, { chatId: "chat_calc", toolCallId: "call_pp1" });
		assert.deepEqual(tutor.links, ["plan:chat_calc:deriv", "graph:p2"]);

		const bad = await tool.execute("call_pp2", { kind: "counterexample", title: "x", context: "", constraints: [{ text: "only a target", role: "target" }] });
		assert.equal((bad.details as { ok: boolean }).ok, false);
	});

	it("stops at the attempt cap", async () => {
		const { challenge } = service.createFreePosingChallenge({ kind: "break_system", target: "graph:p2" }, deps());
		const full = { ...challenge, attempts: Array.from({ length: 12 }, (_, i) => ({ id: `a${i + 1}`, at: "x", submission: { creation: "c", justification: "j" }, verdict: { ...service.posingVerdictOf(challenge, { creation: "c", justification: "j" }, refuted, "x") } })) };
		store.savePosingChallenge(full, DATA);
		await assert.rejects(service.submitPosingCreation(challenge.id, { submission: { creation: "c", justification: "j" } }, deps()), (err: Error & { status?: number }) => err.status === 409);
	});
});

describe("problem-posing HTTP", () => {
	const ORIGIN = "http://localhost:3000";
	const post = (url: string, body: unknown, headers: Record<string, string> = { origin: ORIGIN, [PROBLEM_POSING_HEADER]: "1" }) =>
		new Request(`${ORIGIN}${url}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

	it("writes need the same origin and the posing header; reads return the history and one challenge", async () => {
		assert.equal((await http.problemPosingResponse(post("/api/problem-posing", { kind: "distractor", target: "graph:p1" }, { origin: ORIGIN }), deps())).status, 403);
		assert.equal((await http.problemPosingResponse(post("/api/problem-posing", { kind: "distractor", target: "graph:p1" }, { origin: "http://evil.test", [PROBLEM_POSING_HEADER]: "1" }), deps())).status, 403);
		const created = await http.problemPosingResponse(post("/api/problem-posing", { kind: "distractor", target: "graph:p1" }), deps());
		assert.equal(created.status, 201);
		const { challenge } = (await created.json()) as { challenge: { id: string } };
		const one = await http.problemPosingResponse(new Request(`${ORIGIN}/api/problem-posing?id=${challenge.id}`), deps());
		assert.equal(((await one.json()) as { challenge: { id: string } }).challenge.id, challenge.id);
		const overview = (await (await http.problemPosingResponse(new Request(`${ORIGIN}/api/problem-posing`), deps())).json()) as { challenges: unknown[]; targets: unknown[] };
		assert.equal(overview.challenges.length, 1);
		assert.equal(overview.targets.length, 3);
		assert.equal((await http.problemPosingResponse(new Request(`${ORIGIN}/api/problem-posing?id=pp_nope0000`), deps())).status, 404);

		const preflight = await http.problemPosingPreflightResponse(post("/api/problem-posing/preflight", { action: "refute", challengeId: challenge.id, submission: { creation: "x", justification: "y" } }), deps());
		assert.ok(((await preflight.json()) as { inputTokensEst: number }).inputTokensEst > 0);
		assert.equal((await http.problemPosingPreflightResponse(post("/api/problem-posing/preflight", { action: "nap" }), deps())).status, 400);
		assert.equal((await http.problemPosingSaveResponse(post(`/api/problem-posing/${challenge.id}/save-to-bank`, {}), challenge.id, deps())).status, 409);
		assert.equal((await http.problemPosingSubmitResponse(post(`/api/problem-posing/${challenge.id}/submit`, { submission: { creation: "x" } }), challenge.id, deps())).status, 400);
	});
});

// ─── PP1 ────────────────────────────────────────────────────────────────────

describe("PP1 audit", () => {
	function transcript(reply: string): LhMessage[] {
		return [
			{ role: "user", content: "Teach me Rolle.", timestamp: 1 },
			{
				role: "assistant",
				content: [
					{ type: "text", text: "Your turn to author." },
					{ type: "toolCall", id: "call_pp", name: PROBLEM_POSING_TOOL, arguments: { kind: "counterexample", title: "Rolle without differentiability", context: "", constraints: [] } },
				],
				timestamp: 2,
			},
			{ role: "toolResult", toolCallId: "call_pp", toolName: PROBLEM_POSING_TOOL, isError: false, content: [{ type: "text", text: "Shown." }], details: { ok: true, challengeId: "pp_x", kind: "counterexample", title: "x" }, timestamp: 3 },
			{ role: "user", content: "My counterexample is |x| on [-1, 1].", timestamp: 4 },
			{ role: "assistant", content: [{ type: "text", text: reply }], timestamp: 5 },
		] as unknown as LhMessage[];
	}

	it("flags praise without a refutation attempt", () => {
		const report = auditChat({ id: "c1", title: "Calc", messages: transcript("Perfect, great job!") });
		assert.ok(report.flags.some((flag) => flag.rule === "PP1"));
		assert.equal(report.posing?.items[0]!.refutation, "no");
	});

	it("passes a reply that checks the creation, and reads the store's outcomes", () => {
		const record = { id: "c1", title: "Calc", messages: transcript("Let me check each condition: |x| is not differentiable at 0, so the hypothesis fails there."), posingOutcomes: { call_pp: "survived" as const } };
		const report = auditChat(record);
		assert.ok(!report.flags.some((flag) => flag.rule === "PP1"));
		assert.deepEqual([report.posing?.calls, report.posing?.tested, report.posing?.survived], [1, 1, 1]);
		const markdown = renderAuditMarkdown(report, record, { transcript: false });
		assert.match(markdown, /Consolidação Rung 6\+ \(Onda 3\)/);
		assert.match(markdown, /sobreviveram: 100% \(1\/1\)/);
	});

	it("a session without posing has no section", () => {
		const report = auditChat({ id: "c2", title: "Calc", messages: [{ role: "user", content: "hi", timestamp: 1 }] as unknown as LhMessage[] });
		assert.equal(report.posing, undefined);
	});
});
