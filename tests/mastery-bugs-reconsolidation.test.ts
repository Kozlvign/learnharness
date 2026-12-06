/**
 * The hypercorrection protocol (fork feature, mastery/bugs.ts,
 * docs/questions-and-mastery.md, "Confident misses"): the autopsy of a
 * miss (bank attempts and `record_check_verdict`), the reconsolidation
 * queue in two windows, the Personal Bug Library across sessions, the
 * confusable pairs, the `<learner_mastery>` lines, the bank's
 * reconsolidation check and twin job, the hybrid discrimination vaccine,
 * and the audit's L6 section.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { PiEngine } from "../src/agent/models.ts";
import type { ChatRecord } from "../src/core/contracts/chat.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { BankQuestionDraft } from "../src/core/questions/contract.ts";
import type { MasteryEvent } from "../src/core/mastery/contract.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-bugs-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const bugs = await import("../src/core/mastery/bugs.ts");
const contract = await import("../src/core/mastery/contract.ts");
const { masteryFoldOfChat } = await import("../src/core/mastery/backfill.ts");
const { masteryContextNote } = await import("../src/core/mastery/context.ts");
const { buildMasteryOverview } = await import("../src/core/mastery/views.ts");
const { replayMastery } = await import("../src/core/mastery/engine.ts");
const { buildMasteryDag } = await import("../src/core/mastery/dag.ts");
const { parseQuestionDraft } = await import("../src/core/questions/contract.ts");
const { auditChat, renderAuditMarkdown } = await import("../src/core/teaching-audit.ts");
const worker = await import("../src/agent/subagents/question-worker.ts");
const bank = await import("../src/server/questions/bank.ts");
const store = await import("../src/server/questions/store.ts");
const reconsolidation = await import("../src/server/questions/reconsolidation.ts");
const mastery = await import("../src/server/mastery/store.ts");

const DATA = process.env.LH_DATA_DIR!;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const T0 = Date.parse("2026-11-20T15:00:00.000Z");
let clock = T0;
const deps = { ...bank.DEFAULT_QUESTION_BANK_DEPS, now: () => clock, graphNodes: () => [] };
const FAKE_ENGINE = { model: { provider: "fake", id: "fake-strong" }, level: "high" } as unknown as PiEngine;

beforeEach(() => {
	store.clearQuestionsForTests();
	mastery.clearMasteryForTests();
	fs.rmSync(DATA, { recursive: true, force: true });
	clock = T0;
});

const KEY = "topic:t_limits";
const OTHER = "topic:t_continuity";
let seq = 0;
function ev(overrides: Partial<MasteryEvent> & { atMs?: number; question?: string } = {}): MasteryEvent {
	const { atMs, question, ...rest } = overrides;
	seq += 1;
	return {
		id: `me_${String(seq).padStart(4, "0")}`,
		dedupeKey: `test:${seq}`,
		at: new Date(atMs ?? T0).toISOString(),
		recordedAt: new Date(atMs ?? T0).toISOString(),
		source: "questions",
		entityKeys: [KEY],
		outcome: "correct",
		mixedContext: true,
		format: "mcq",
		rung: 3,
		confidenceBand: "certain",
		ref: { questionId: question ?? `q_${seq}` },
		...rest,
	};
}

function confidentMiss(atMs: number, question: string, autopsy: Partial<MasteryEvent["autopsy"]> = {}, patch: Partial<MasteryEvent> = {}): MasteryEvent {
	return ev({
		atMs,
		question,
		outcome: "incorrect",
		confidenceBand: "certain",
		autopsy: { recordedAt: new Date(atMs).toISOString(), ...autopsy },
		...patch,
	});
}

describe("the autopsy contract", () => {
	it("normalizes the bug slug, clips the rule and keeps a valid confusion", () => {
		assert.equal(contract.normalizeBugSlug("  Drop the Domain — Restriction!! "), "drop-the-domain-restriction");
		assert.equal(contract.normalizeBugSlug("Ação à força"), "acao-a-forca");
		assert.equal(contract.normalizeBugSlug("!!!"), undefined);
		const autopsy = contract.parseMasteryAutopsy({ assumedRule: `  ${"x".repeat(300)} `, bugSlug: "Swap N/S", confusedWithKey: OTHER, recordedAt: new Date(T0).toISOString() })!;
		assert.equal(autopsy.bugSlug, "swap-n-s");
		assert.equal(autopsy.assumedRule!.length, contract.MASTERY_ASSUMED_RULE_MAX);
		assert.ok(autopsy.assumedRule!.endsWith("…"));
		assert.equal(autopsy.confusedWithKey, OTHER);
		assert.equal(contract.parseMasteryAutopsy({ confusedWithKey: "not a key", recordedAt: new Date(T0).toISOString() }), undefined);
		assert.equal(contract.parseMasteryAutopsy({ bugSlug: "x" }), undefined, "a time is required");
		const stored = contract.parseMasteryEvent({ ...confidentMiss(T0, "q1", { bugSlug: "drop-domain" }) });
		assert.equal(stored?.autopsy?.bugSlug, "drop-domain");
	});

	it("takes the autopsy only on a miss verdict", () => {
		const miss = contract.parseCheckVerdictDetails({ ok: true, toolCallId: "c1", verdict: "incorrect", bugSlug: "Drop Domain", assumedRule: "x/x is always 1", confusedWithKey: OTHER });
		assert.deepEqual(
			{ bugSlug: miss?.bugSlug, assumedRule: miss?.assumedRule, confusedWithKey: miss?.confusedWithKey },
			{ bugSlug: "drop-domain", assumedRule: "x/x is always 1", confusedWithKey: OTHER },
		);
		const right = contract.parseCheckVerdictDetails({ ok: true, toolCallId: "c2", verdict: "correct", bugSlug: "drop-domain" });
		assert.equal(right?.bugSlug, undefined);
	});
});

describe("teach checks: the verdict's autopsy reaches the ledger", () => {
	function assistantCalls(calls: Array<{ id: string; name: string; arguments: Record<string, unknown> }>, ts: number): LhMessage {
		return {
			role: "assistant",
			content: calls.map((c) => ({ type: "toolCall" as const, id: c.id, name: c.name, arguments: c.arguments as never })),
			api: "anthropic-messages",
			provider: "anthropic",
			model: "test",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "toolUse",
			timestamp: ts,
		} as unknown as LhMessage;
	}
	function toolResult(toolCallId: string, toolName: string, details: Record<string, unknown>, ts: number): LhMessage {
		return { role: "toolResult", toolCallId, toolName, content: [{ type: "text", text: "ok" }], details: details as never, isError: false, timestamp: ts } as unknown as LhMessage;
	}
	const options = [
		{ value: "a", label: "x ≠ 1 is lost", correct: true },
		{ value: "b", label: "It is just x + 1" },
	];
	const chat: ChatRecord = {
		id: "chat_bugs",
		title: "Limits",
		kind: "teach",
		createdAt: "2026-11-20T10:00:00.000Z",
		updatedAt: "2026-11-20T10:10:00.000Z",
		messages: [
			assistantCalls(
				[
					{ id: "q_sure", name: "quiz", arguments: { type: "check", nodeId: "n1", intent: "step", rung: 3, question: "Simplify (x²−1)/(x−1)", options } },
					{ id: "q_gap", name: "quiz", arguments: { type: "check", nodeId: "n1", intent: "step", rung: 3, question: "Again, with x²−4", gap: "cancel-keeps-restriction", options } },
					{ id: "q_unsure", name: "quiz", arguments: { type: "check", nodeId: "n1", intent: "step", rung: 3, question: "And this one?", options } },
				],
				Date.parse("2026-11-20T10:01:00.000Z"),
			),
			toolResult("q_sure", "quiz", { answers: [{ value: "b", label: "It is just x + 1" }], correct: false, confidence: 90 }, Date.parse("2026-11-20T10:02:00.000Z")),
			toolResult("q_gap", "quiz", { answers: [{ value: "b", label: "It is just x + 1" }], correct: false, confidence: 95 }, Date.parse("2026-11-20T10:03:00.000Z")),
			toolResult("q_unsure", "quiz", { answers: [{ value: "b", label: "It is just x + 1" }], correct: false, confidence: 40 }, Date.parse("2026-11-20T10:04:00.000Z")),
			toolResult(
				"v1",
				contract.CHECK_VERDICT_TOOL,
				{ ok: true, toolCallId: "q_sure", verdict: "incorrect", missClass: "structural", bugSlug: "drop-domain-restriction", assumedRule: "Cancelling a factor keeps the function the same", confusedWithKey: OTHER },
				Date.parse("2026-11-20T10:02:10.000Z"),
			),
		],
	};

	it("records the verdict's autopsy, and the gap slug for a confident miss without one", () => {
		const { events } = masteryFoldOfChat(chat, []);
		const byCall = new Map(events.map((event) => [event.ref?.callId, event]));
		assert.deepEqual(byCall.get("q_sure")!.autopsy, {
			assumedRule: "Cancelling a factor keeps the function the same",
			bugSlug: "drop-domain-restriction",
			confusedWithKey: OTHER,
			recordedAt: "2026-11-20T10:02:00.000Z",
		});
		assert.equal(byCall.get("q_gap")!.autopsy?.bugSlug, "cancel-keeps-restriction", "the gap names the bug of a confident miss");
		assert.equal(byCall.get("q_unsure")!.autopsy, undefined, "a hesitant miss has no autopsy of its own");
	});

	it("audits the confident misses and their autopsies (L6)", () => {
		const report = auditChat(chat);
		assert.equal(report.confidentMisses?.length, 2);
		assert.equal(report.confidentMisses![0]!.bugSlug, "drop-domain-restriction");
		const markdown = renderAuditMarkdown(report, chat);
		assert.match(markdown, /## Erros confiantes e autópsias \(L6\)/);
		assert.match(markdown, /Checagens erradas com confiança ≥ 80%: 2/);
		assert.match(markdown, /Bugs: drop-domain-restriction/);
		assert.match(markdown, /Sem autópsia/);
	});
});

describe("the reconsolidation queue", () => {
	it("runs the two windows: an unseen item each time, a stated confidence, the right delays", () => {
		const events = [
			confidentMiss(T0, "q_origin", { bugSlug: "drop-domain", assumedRule: "cancel freely" }),
			ev({ atMs: T0 + 5 * MIN, question: "q_early" }), // too early for window 1
			ev({ atMs: T0 + 20 * MIN, question: "q_origin" }), // the origin itself never counts
			ev({ atMs: T0 + 25 * MIN, question: "q_guess", confidenceBand: "guess" }), // a guess does not pass
			ev({ atMs: T0 + 30 * MIN, question: "q_hint", hintsRevealed: 2 }), // help does not pass
			ev({ atMs: T0 + 35 * MIN, question: "q_triage", triageSubtype: "first_move" }), // recognition is not the rule
		];
		let state = bugs.deriveReconsolidation(events, T0 + 40 * MIN);
		assert.equal(state.tasks.length, 1);
		let task = state.tasks[0]!;
		assert.equal(task.stage, "window1_short");
		assert.equal(task.status, "ready");
		assert.equal(task.opensAt, new Date(T0 + 15 * MIN).toISOString());
		assert.equal(task.idealUntilAt, new Date(T0 + 6 * HOUR).toISOString());
		assert.equal(task.bugSlug, "drop-domain");
		assert.equal(task.assumedRule, "cancel freely");
		assert.deepEqual(task.excludedQuestionIds, ["q_origin"]);
		assert.equal(bugs.deriveReconsolidation(events, T0 + 10 * MIN).tasks[0]!.status, "scheduled");
		assert.equal(bugs.deriveReconsolidation(events, T0 + 7 * HOUR).tasks[0]!.status, "overdue");

		events.push(ev({ atMs: T0 + HOUR, question: "q_twin1", confidenceBand: "unsure" }));
		state = bugs.deriveReconsolidation(events, T0 + 2 * HOUR);
		task = state.tasks[0]!;
		assert.equal(task.stage, "window2_spaced");
		assert.equal(task.window1PassedAt, new Date(T0 + HOUR).toISOString());
		assert.equal(task.opensAt, new Date(T0 + HOUR + DAY).toISOString());
		assert.equal(task.idealUntilAt, new Date(T0 + HOUR + 3 * DAY).toISOString());
		assert.equal(task.status, "scheduled");
		assert.deepEqual(task.excludedQuestionIds.sort(), ["q_origin", "q_twin1"]);

		events.push(ev({ atMs: T0 + 3 * HOUR, question: "q_twin2" })); // too early for window 2
		events.push(ev({ atMs: T0 + 30 * HOUR, question: "q_twin1" })); // window 1's item does not count again
		assert.equal(bugs.deriveReconsolidation(events, T0 + 30 * HOUR).tasks[0]!.status, "ready");
		events.push(ev({ atMs: T0 + 31 * HOUR, question: "q_twin3" }));
		state = bugs.deriveReconsolidation(events, T0 + 32 * HOUR);
		assert.equal(state.tasks.length, 0);
		assert.equal(state.resolved.length, 1);
		assert.equal(state.resolved[0]!.bugSlug, "drop-domain");
		assert.equal(state.resolved[0]!.resolvedAt, new Date(T0 + 31 * HOUR).toISOString());
	});

	it("starts over on a new confident miss, and ignores hesitant misses and flashcards", () => {
		const events = [
			confidentMiss(T0, "q1"),
			ev({ atMs: T0 + HOUR, question: "q2" }),
			confidentMiss(T0 + 2 * HOUR, "q3"),
			ev({ atMs: T0 + 3 * HOUR, question: "q2" }), // still excluded after the restart
			ev({ atMs: T0 + 4 * HOUR, question: "q4", source: "flashcards", ref: { flashcardId: "f1" } as never }),
			ev({ atMs: T0 + 5 * HOUR, outcome: "incorrect", confidenceBand: "unsure", question: "q5" }),
		];
		const [task] = bugs.deriveReconsolidation(events, T0 + 6 * HOUR).tasks;
		assert.equal(task!.stage, "window1_short");
		assert.equal(task!.originQuestionId, "q3");
		assert.deepEqual(task!.excludedQuestionIds.sort(), ["q1", "q2", "q3"]);
		assert.equal(bugs.deriveReconsolidation(events, T0 + 6 * HOUR).tasks.length, 1, "a hesitant miss opens nothing");
	});
});

describe("the Personal Bug Library and the confusable pairs", () => {
	it("gathers bugs across sessions, extinguishes them after reconsolidation, and pairs confusions canonically", () => {
		const events = [
			confidentMiss(T0, "q1", { bugSlug: "drop-domain", assumedRule: "cancel freely", confusedWithKey: OTHER }),
			confidentMiss(T0 + HOUR, "c1", { bugSlug: "drop-domain", assumedRule: "x/x is 1" }, { source: "teach", entityKeys: ["plan:chat_a:n1"], ref: { chatId: "chat_a", callId: "c1" } as never }),
			ev({ atMs: T0 + 2 * HOUR, question: "q9", outcome: "partial", confidenceBand: "unsure", entityKeys: [OTHER], autopsy: { confusedWithKey: KEY, recordedAt: new Date(T0 + 2 * HOUR).toISOString() } }),
		];
		let view = bugs.buildBugLibraryView(events, T0 + 3 * HOUR);
		assert.equal(view.bugs.length, 1);
		const bug = view.bugs[0]!;
		assert.equal(bug.occurrences, 2);
		assert.equal(bug.overconfidentOccurrences, 2);
		assert.deepEqual(bug.entityKeys, [KEY, "plan:chat_a:n1"]);
		assert.deepEqual(bug.recentAssumedRules, ["x/x is 1", "cancel freely"]);
		assert.equal(bug.resolvedAt, null);
		assert.equal(view.pairs.length, 1);
		const pair = view.pairs[0]!;
		assert.equal(pair.id, `${OTHER}|${KEY}`, "A < B");
		assert.equal(pair.count, 2);
		assert.equal(pair.overconfidentCount, 1);
		assert.equal(pair.needsVaccine, true);
		assert.equal(view.reconsolidation.length, 2);
		assert.deepEqual(bugs.parseConfusablePairId(pair.id), { entityA: OTHER, entityB: KEY });
		assert.equal(bugs.parseConfusablePairId(`${KEY}|${OTHER}`), null, "only the canonical order");
		assert.equal(bugs.canonicalConfusablePair(KEY, KEY), null);

		const vaccinated = bugs.buildBugLibraryView(events, T0 + 3 * HOUR, { vaccinations: [{ pairId: pair.id, at: new Date(T0 + 2.5 * HOUR).toISOString() }] });
		assert.equal(vaccinated.pairs[0]!.needsVaccine, false);
		assert.equal(vaccinated.pairs[0]!.lastVaccineAt, new Date(T0 + 2.5 * HOUR).toISOString());

		// Both entities pass both windows: the bug goes extinct.
		for (const [i, key] of [KEY, "plan:chat_a:n1"].entries()) {
			events.push(ev({ atMs: T0 + 3 * HOUR + i * MIN, question: `w1_${i}`, entityKeys: [key] }));
			events.push(ev({ atMs: T0 + 30 * HOUR + i * MIN, question: `w2_${i}`, entityKeys: [key] }));
		}
		view = bugs.buildBugLibraryView(events, T0 + 31 * HOUR);
		assert.equal(view.reconsolidation.length, 0);
		assert.equal(view.bugs[0]!.resolvedAt, new Date(T0 + 30 * HOUR + MIN).toISOString());

		// It bites again: active once more.
		events.push(confidentMiss(T0 + 40 * HOUR, "q20", { bugSlug: "drop-domain" }));
		assert.equal(bugs.buildBugLibraryView(events, T0 + 41 * HOUR).bugs[0]!.resolvedAt, null);
	});

	it("tells the tutor about the bugs and pairs near the session", () => {
		const events = [
			confidentMiss(T0, "q1", { bugSlug: "drop-domain", assumedRule: "cancel freely", confusedWithKey: OTHER }),
			confidentMiss(T0 + HOUR, "q2", { confusedWithKey: OTHER }),
		];
		const replay = replayMastery(events, { dayKeyOf: (ms) => new Date(ms).toISOString().slice(0, 10) });
		const ledger = {
			events,
			entities: {
				[KEY]: { key: KEY, kind: "topic" as const, title: "Limits", topicId: "t_limits", firstSeenAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-01T00:00:00.000Z" },
				[OTHER]: { key: OTHER, kind: "topic" as const, title: "Continuity", topicId: "t_continuity", firstSeenAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-01T00:00:00.000Z" },
			},
			states: replay.states,
			transitions: replay.transitions,
			retests: replay.retests,
			dag: buildMasteryDag([]),
			dayKeyOf: (ms: number) => new Date(ms).toISOString().slice(0, 10),
		};
		const overview = buildMasteryOverview(ledger as never, T0 + 2 * HOUR);
		const library = bugs.buildBugLibraryView(events, T0 + 2 * HOUR);
		const note = masteryContextNote(overview, { mode: "probe", nowMs: T0 + 2 * HOUR, bugLibrary: library })!;
		assert.match(note, /Recurring misconceptions \(Personal Bug Library/);
		assert.match(note, /- drop-domain ×1, 1 confident on Limits — assumed: "cancel freely"/);
		assert.match(note, /Confusable concept pairs \(contrast explicitly/);
		assert.match(note, /- Continuity ↔ Limits: confused 2×, 2 confident \(due a discrimination vaccine\)/);
		const quiet = masteryContextNote(overview, { mode: "probe", nowMs: T0 + 2 * HOUR })!;
		assert.ok(!quiet.includes("Personal Bug Library"));
	});
});

describe("the bank side", () => {
	function mcq(stem: string, topicId: string, patch: Record<string, unknown> = {}) {
		return {
			kind: "mcq",
			stem,
			topicId,
			options: [
				{ id: "a", text: "right", correct: true },
				{ id: "b", text: "wrong", missClass: "structural" },
			],
			rung: 3,
			...patch,
		};
	}
	function answer(runId: string, questionId: string, optionId: "a" | "b", confidence?: "guess" | "unsure" | "certain") {
		return bank.answerInRun(runId, { questionId, answer: { kind: "mcq", optionId }, ...(confidence ? { confidence } : {}), hintsRevealed: 0, glossaryReveals: 0, elapsedMs: 20_000 }, deps);
	}

	it("saves a miss's autopsy on the attempt and the ledger, under the same event", () => {
		const topic = bank.createTopic({ name: "Limits" }, deps);
		const other = bank.createTopic({ name: "Continuity" }, deps);
		const q1 = bank.createQuestion(mcq("Simplify it", topic.id), deps);
		const run = bank.createRun({ mode: "drill", questionIds: [q1.id] }, deps).run!;
		const { attempt } = answer(run.id, q1.id, "b", "certain");
		const before = mastery.readMasteryEvents();
		assert.equal(before.length, 1);

		const saved = bank.regradeAttempt(attempt!.id, { autopsy: { assumedRule: "cancel freely", bugSlug: "Drop Domain", confusedWithKey: `topic:${other.id}` } }, deps).attempt!;
		assert.equal(saved.autopsy?.bugSlug, "drop-domain");
		assert.equal(saved.regradedAt, undefined, "an autopsy is not a new grade");
		const after = mastery.readMasteryEvents();
		assert.equal(after.length, 1, "the event is replaced, not duplicated");
		assert.equal(after[0]!.dedupeKey, before[0]!.dedupeKey);
		assert.equal(after[0]!.autopsy?.confusedWithKey, `topic:${other.id}`);
		assert.equal(store.readAttempts().find((item) => item.id === attempt!.id)?.autopsy?.assumedRule, "cancel freely");

		assert.throws(() => bank.regradeAttempt(attempt!.id, { autopsy: { confusedWithKey: `topic:${topic.id}` } }, deps), /another idea/);
		assert.throws(() => bank.regradeAttempt(attempt!.id, { autopsy: {} }, deps), /Write the rule/);
		const cleared = bank.regradeAttempt(attempt!.id, { autopsy: null }, deps).attempt!;
		assert.equal(cleared.autopsy, undefined);
		assert.equal(mastery.readMasteryEvents()[0]!.autopsy, undefined);

		const q2 = bank.createQuestion(mcq("Another", topic.id), deps);
		const run2 = bank.createRun({ mode: "drill", questionIds: [q2.id] }, deps).run!;
		const right = answer(run2.id, q2.id, "a", "certain").attempt!;
		assert.throws(() => bank.regradeAttempt(right.id, { autopsy: { bugSlug: "x" } }, deps), /Only a miss/);
	});

	it("checks reconsolidation with an unseen twin and a required confidence, and asks for twins it lacks", async () => {
		const topic = bank.createTopic({ name: "Limits" }, deps);
		const lonely = bank.createTopic({ name: "Series" }, deps);
		const origin = bank.createQuestion(mcq("Origin", topic.id), deps);
		const twin = bank.createQuestion(mcq("Twin", topic.id, { tags: ["drop-domain"] }), deps);
		const plain = bank.createQuestion(mcq("Plain", topic.id), deps);
		const triageItem = bank.createQuestion(mcq("Triage", topic.id, { triage: { subtype: "first_move" } }), deps);
		const solo = bank.createQuestion(mcq("Solo", lonely.id), deps);

		const first = bank.createRun({ mode: "drill", questionIds: [origin.id, solo.id] }, deps).run!;
		const missed = answer(first.id, origin.id, "b", "certain").attempt!;
		bank.regradeAttempt(missed.id, { autopsy: { bugSlug: "drop-domain", assumedRule: "cancel freely" } }, deps);
		answer(first.id, solo.id, "b", "certain");

		assert.throws(() => reconsolidation.startReconsolidationRun({}, deps), /No reconsolidation check is due yet/);
		let queue = reconsolidation.reconsolidationQueue(deps);
		assert.equal(queue.tasks.length, 2);
		assert.equal(queue.due, 0);

		clock = T0 + 20 * MIN;
		queue = reconsolidation.reconsolidationQueue(deps);
		assert.equal(queue.due, 2);
		assert.equal(queue.missingTwins, 1, "the lonely topic has no other item");
		const limitsTask = queue.tasks.find((task) => task.entityKey === `topic:${topic.id}`)!;
		assert.equal(limitsTask.title, "Limits");
		assert.equal(limitsTask.hasTwin, true);

		const { run, missingTwins } = reconsolidation.startReconsolidationRun({}, deps);
		assert.ok(run);
		assert.equal(run.title, "Reconsolidation check");
		assert.equal(run.forceConfidence, true);
		assert.deepEqual(run.questionIds, [twin.id], "the bug-tagged twin, never the origin or a triage item");
		assert.deepEqual(run.reconsolidationTaskIds, [limitsTask.id]);
		assert.deepEqual(missingTwins.map((item) => item.title), ["Series"]);
		assert.ok(![origin.id, triageItem.id].includes(run.questionIds[0]!));
		void plain;

		assert.throws(
			() => bank.answerInRun(run.id, { questionId: twin.id, answer: { kind: "mcq", optionId: "a" }, hintsRevealed: 0, glossaryReveals: 0, elapsedMs: 9_000 }, deps),
			/how sure you are/,
		);
		answer(run.id, twin.id, "a", "unsure");
		queue = reconsolidation.reconsolidationQueue(deps);
		const next = queue.tasks.find((task) => task.entityKey === `topic:${topic.id}`)!;
		assert.equal(next.stage, "window2_spaced");
		assert.equal(next.status, "scheduled");

		// The twin job: two structural twins, on the learner's click.
		const seen: Array<{ contextBody: string; count: number; kinds: readonly string[]; tags: readonly string[]; topicId?: string }> = [];
		const generateBatch = async ({ input }: Parameters<typeof worker.generateQuestionsCommitCheck>[0]): Promise<BankQuestionDraft[]> => {
			seen.push({ contextBody: input.contextBody, count: input.count, kinds: [...input.kinds], tags: [...input.tags], ...(input.topicId ? { topicId: input.topicId } : {}) });
			return Array.from({ length: input.count }, (_, i) => {
				const parsed = parseQuestionDraft({ ...mcq(`Generated ${seen.length}.${i}`, input.topicId ?? topic.id), origin: "generated", links: [...input.links], tags: [...input.tags] });
				assert.ok(parsed.ok);
				return parsed.value;
			});
		};
		const runner = { wait: true, resolveEngine: async () => ({ engine: FAKE_ENGINE }), generateBatch, bankDeps: deps };
		const seriesTask = queue.tasks.find((task) => task.entityKey === `topic:${lonely.id}`)!;
		const job = await reconsolidation.startReconsolidationTwin({ taskId: seriesTask.id }, runner);
		assert.equal(job.totalCreated, 2);
		assert.equal(seen[0]!.count, 2);
		assert.deepEqual(seen[0]!.kinds, ["mcq"]);
		assert.equal(seen[0]!.topicId, lonely.id);
		assert.deepEqual(seen[0]!.tags, ["reconsolidation-twin"]);
		assert.ok(seen[0]!.contextBody.includes("RECONSOLIDATION TWIN MODE"));
		assert.ok(seen[0]!.contextBody.includes('"Solo"'), "the missed stem is named, to be avoided");
		await assert.rejects(reconsolidation.startReconsolidationTwin({ taskId: "rc:none" }, runner), /No such reconsolidation task/);
		assert.equal(reconsolidation.reconsolidationQueue(deps).missingTwins, 0, "the twins now serve the lonely topic");
	});

	it("vaccinates a confusable pair from the bank, or writes contrastive items for it", async () => {
		const a = bank.createTopic({ name: "Limits" }, deps);
		const b = bank.createTopic({ name: "Continuity" }, deps);
		const pair = bugs.canonicalConfusablePair(`topic:${a.id}`, `topic:${b.id}`)!;
		const seen: Array<{ contextBody: string; count: number; topicId?: string; tags: readonly string[] }> = [];
		const generateBatch = async ({ input }: Parameters<typeof worker.generateQuestionsCommitCheck>[0]): Promise<BankQuestionDraft[]> => {
			seen.push({ contextBody: input.contextBody, count: input.count, tags: [...input.tags], ...(input.topicId ? { topicId: input.topicId } : {}) });
			return Array.from({ length: input.count }, (_, i) => {
				const parsed = parseQuestionDraft({ ...mcq(`Vaccine ${seen.length}.${i}`, input.topicId!), origin: "generated", tags: [...input.tags] });
				assert.ok(parsed.ok);
				return parsed.value;
			});
		};
		const runner = { wait: true, resolveEngine: async () => ({ engine: FAKE_ENGINE }), generateBatch, bankDeps: deps };

		await assert.rejects(reconsolidation.startDiscriminationVaccine({ entityA: `topic:${a.id}`, entityB: `topic:${a.id}` }, runner), /two different ideas/);
		bank.createQuestion(mcq("Only one", a.id), deps);
		const jobs = await reconsolidation.startDiscriminationVaccine({ pairId: pair.id }, runner);
		assert.equal(jobs.kind, "job");
		assert.equal(jobs.kind === "job" && jobs.jobs.length, 2);
		assert.equal(seen.length, 2);
		assert.ok(seen.every((item) => item.count === 3 && item.tags.includes("discrimination-vaccine") && item.contextBody.includes("DISCRIMINATION VACCINE MODE")));
		assert.deepEqual(seen.map((item) => item.topicId).sort(), [a.id, b.id].sort());

		const result = await reconsolidation.startDiscriminationVaccine({ pairId: pair.id }, runner);
		assert.equal(result.kind, "run");
		assert.equal(seen.length, 2, "no model call");
		const run = store.readBank().runs.find((item) => item.id === (result.kind === "run" ? result.runId : ""))!;
		assert.equal(run.vaccinePairId, pair.id);
		assert.equal(run.mixedContext, true);
		assert.ok(run.title.startsWith("Discrimination vaccine · "));
		const topicOf = new Map(store.readBank().questions.map((q) => [q.id, q.topicId]));
		const sides = run.questionIds.map((id) => topicOf.get(id));
		assert.ok(sides.length >= 4 && sides.length <= 8);
		for (let i = 1; i < Math.min(4, sides.length); i++) assert.notEqual(sides[i], sides[i - 1], "alternating the two ideas");

		assert.deepEqual(store.readMasteryVaccinations(), []);
		clock = T0 + HOUR;
		bank.finishRun(run.id, deps);
		assert.deepEqual(store.readMasteryVaccinations(), [{ pairId: pair.id, at: new Date(T0 + HOUR).toISOString() }]);
	});
});
