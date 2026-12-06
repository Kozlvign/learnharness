import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ChatRecord } from "../src/core/contracts/chat.ts";
import type { GraphNode } from "../src/core/contracts/graph.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import { coverageOf, messageFingerprint, messageViewLines, teacherProseBlocks } from "../src/core/coverage.ts";
import { ankiTranscriptExcerpt } from "../src/core/anki/misses.ts";
import type { AnkiMiss } from "../src/core/anki/contract.ts";
import {
	parseStudySheetRecord,
	parseStudySheetSettings,
	STUDY_SHEET_VERSION,
	type StudySheetRecord,
} from "../src/core/study-sheets/contract.ts";
import { buildMasteryBridgeIndex, equivalentKeysOf } from "../src/core/mastery/bridge.ts";
import { EMPTY_MASTERY_DAG } from "../src/core/mastery/dag.ts";
import { replayMastery } from "../src/core/mastery/engine.ts";
import type { MasteryEvent } from "../src/core/mastery/contract.ts";
import type { MasteryLedgerView } from "../src/core/mastery/views.ts";
import type { QuestionAttempt, QuestionRecord } from "../src/core/questions/contract.ts";
import { WORKED_EXAMPLE_TOOL } from "../src/core/worked-example.ts";
import { studySheetWriterPrompt } from "../src/agent/subagents/study-sheet-writer.ts";
import { buildStudySheetContext } from "../src/server/study-sheets/context.ts";
import {
	buildStudySheetPersonalInsights,
	computeStudySheetUpdateAvailable,
	countWorkedExamplesForNode,
	formatPersonalPitfallForWriter,
} from "../src/server/study-sheets/insights.ts";
import { startStudySheetsTrigger } from "../src/server/study-sheets/trigger.ts";
import type { ServerEvent, ServerEventListener } from "../src/core/events.ts";

function assistantMsg(
	id: string,
	text: string,
	calls: Array<{ id: string; name: string; arguments: Record<string, unknown> }> = [],
	ts = 1000,
): LhMessage {
	return {
		id,
		role: "assistant",
		content: [
			...(text ? [{ type: "text" as const, text }] : []),
			...calls.map((c) => ({ type: "toolCall" as const, id: c.id, name: c.name, arguments: c.arguments })),
		],
		api: "faux",
		provider: "faux",
		model: "faux-model",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason: "stop",
		timestamp: ts,
	} as unknown as LhMessage;
}

function toolResultMsg(id: string, toolCallId: string, toolName: string, isError: boolean, ts = 1100): LhMessage {
	return {
		id,
		role: "toolResult",
		toolCallId,
		toolName,
		content: [{ type: "text", text: isError ? "invalid" : "ok" }],
		details: {},
		isError,
		timestamp: ts,
	} as unknown as LhMessage;
}

const SAMPLE_EXAMPLE = {
	title: "Factoring a removable discontinuity",
	source: "Stewart 2.3, Example 1",
	problem: "Evaluate $\\lim_{x \\to 2} \\frac{x^2 - 4}{x - 2}$.",
	steps: [
		{ label: "Factor the numerator", detail: "$x^2 - 4 = (x - 2)(x + 2)$." },
		{ label: "Cancel for $x \\neq 2$", detail: "Since $x \\to 2$ never evaluates at $x = 2$, the ratio equals $x + 2$." },
	],
	takeaway: "Cancelling a common factor preserves the limit while keeping the domain restriction at $x = 2$.",
};

describe("Phase 6.1 — worked_example in graph extraction and Anki", () => {
	it("preserves byte-identical lines and sha256 fingerprints on messages without worked examples", () => {
		const plain = assistantMsg("m_plain", "A limit inspects nearby values, not the point itself.");
		const lines = messageViewLines(plain, plain.id);
		assert.deepEqual(lines, ["TEACHER [m_plain] A limit inspects nearby values, not the point itself."]);
		const fp1 = messageFingerprint(plain);
		const fp2 = messageFingerprint(plain, new Set(["other_call"]));
		assert.equal(fp1, fp2);
	});

	it("includes accepted worked_example calls in messageViewLines, teacherProseBlocks, and coverage, while skipping errored ones", () => {
		const withValid = assistantMsg("m_ex", "Let us work an example.", [
			{ id: "we_ok", name: WORKED_EXAMPLE_TOOL, arguments: SAMPLE_EXAMPLE },
		]);
		const withFailed = assistantMsg("m_bad", "Retry coming.", [
			{ id: "we_err", name: WORKED_EXAMPLE_TOOL, arguments: SAMPLE_EXAMPLE },
		]);
		const errResult = toolResultMsg("r_err", "we_err", WORKED_EXAMPLE_TOOL, true);
		const transcript = [withValid, withFailed, errResult];

		const cov = coverageOf(transcript, [], "chat_1");
		assert.equal(cov.uncovered.length, 2);
		const validLines = messageViewLines(withValid, withValid.id);
		assert.equal(validLines.length, 2);
		assert.match(validLines[1]!, /\[Worked example: Factoring a removable discontinuity \(Stewart 2\.3, Example 1\)\]/);
		assert.match(validLines[1]!, /Factor the numerator/);
		assert.match(validLines[1]!, /Takeaway:/);

		const prose = teacherProseBlocks(transcript);
		// m_ex prose + m_ex worked example + m_bad prose (m_bad worked example excluded due to error result)
		assert.equal(prose.length, 3);
		assert.ok(prose.some((b) => b.includes("Factoring a removable discontinuity")));
	});

	it("includes worked_example content in ankiTranscriptExcerpt after a miss", () => {
		const messages: LhMessage[] = [
			assistantMsg("m0", "Question posed", [], 1000),
			toolResultMsg("r0", "q1", "quiz", false, 1100),
			assistantMsg(
				"m1",
				"Watch how cancellation works when $x \\neq 2$.",
				[{ id: "we_1", name: WORKED_EXAMPLE_TOOL, arguments: SAMPLE_EXAMPLE }],
				1200,
			),
		];
		const miss = { messageIndex: 1 } as AnkiMiss;
		const excerpt = ankiTranscriptExcerpt({ messages }, miss, 2000);
		assert.match(excerpt, /Watch how cancellation works/);
		assert.match(excerpt, /\[Worked example: Factoring a removable discontinuity/);
		assert.match(excerpt, /Cancelling a common factor preserves the limit/);
	});
});

describe("Phase 6.2 — live Study Sheets (personal pitfalls, multi-session context, update badge, opt-in auto-refresh)", () => {
	const node: GraphNode = {
		id: "n_limit01",
		name: "Removable Discontinuity",
		statement: "Cancelling $(x - a)$ preserves $\\lim_{x \\to a}$ without changing the domain.",
		aliases: [],
		createdAt: "2026-11-01T10:00:00.000Z",
		provenance: [
			{ chatId: "chat_1", messageId: "m1" },
			{ chatId: "chat_2", messageId: "m2" },
		],
	};

	const chat1: ChatRecord = {
		id: "chat_1",
		title: "Calculus Ch. 2 — Limits",
		createdAt: "2026-11-01T10:00:00.000Z",
		updatedAt: "2026-11-01T11:00:00.000Z",
		messages: [
			assistantMsg("m1", "In Chapter 2, removable discontinuities appear when numerator and denominator share a factor.", [
				{ id: "we_c1", name: WORKED_EXAMPLE_TOOL, arguments: SAMPLE_EXAMPLE },
			]),
		],
	};

	const chat2: ChatRecord = {
		id: "chat_2",
		title: "Calculus Ch. 3 — Derivatives",
		createdAt: "2026-11-10T10:00:00.000Z",
		updatedAt: "2026-11-10T11:00:00.000Z",
		messages: [
			assistantMsg("m2", "Difference quotients $\\frac{f(x+h)-f(x)}{h}$ are removable discontinuities at $h = 0$."),
		],
	};

	it("parses new StudySheetSettings.autoRefreshOnReencounter (default off) and StudySheetRecord snapshot counts", () => {
		assert.deepEqual(parseStudySheetSettings({}), {});
		assert.deepEqual(parseStudySheetSettings({ autoRefreshOnReencounter: false }), {});
		assert.deepEqual(parseStudySheetSettings({ autoRefreshOnReencounter: true }), { autoRefreshOnReencounter: true });

		const parsed = parseStudySheetRecord(
			{
				version: STUDY_SHEET_VERSION,
				nodeId: "n_limit01",
				status: "ready",
				generatedAt: "2026-11-02T00:00:00.000Z",
				model: "faux:m",
				sourceChatId: "chat_1",
				provenanceCountAtGeneration: 1,
				workedExamplesCountAtGeneration: 1,
				pitfallsCountAtGeneration: 0,
				content: { explanation: "Detailed explanation of removable discontinuities." },
			},
			"n_limit01",
		);
		assert.ok(parsed);
		assert.equal(parsed.provenanceCountAtGeneration, 1);
		assert.equal(parsed.workedExamplesCountAtGeneration, 1);
		assert.equal(parsed.pitfallsCountAtGeneration, 0);
	});

	it("computes zero-token personalInsights across canonical bridges and detects updateAvailable", () => {
		const events: MasteryEvent[] = [
			{
				id: "ev_1",
				dedupeKey: "teach:chat_1:q1",
				at: "2026-11-03T12:00:00.000Z",
				recordedAt: "2026-11-03T12:00:01.000Z",
				source: "teach",
				entityKeys: ["plan:chat_1:node_lim"],
				outcome: "incorrect",
				mixedContext: false,
				format: "open",
				rung: 3,
				confidence: 95,
				missClass: "structural",
				intent: "repair",
				gap: "cancel-keeps-restriction",
				label: "Does (x^2-4)/(x-2) equal x+2 at x=2?",
			},
			{
				id: "ev_2",
				dedupeKey: "q:att_1",
				at: "2026-11-05T12:00:00.000Z",
				recordedAt: "2026-11-05T12:00:01.000Z",
				source: "questions",
				entityKeys: ["graph:n_limit01"],
				outcome: "incorrect",
				mixedContext: true,
				format: "open",
				rung: 4,
				confidenceBand: "certain",
				missClass: "structural",
				ref: { questionId: "q_1", attemptId: "att_1" },
				label: "Evaluate the limit and state the domain.",
			},
		];
		const bridges = buildMasteryBridgeIndex([
			{ a: "plan:chat_1:node_lim", b: "graph:n_limit01", origin: "provenance", weight: 1 },
		]);
		const replay = replayMastery(events, { equivalentsOf: (key) => equivalentKeysOf(bridges, key) });
		const ledger: MasteryLedgerView = {
			events,
			entities: {},
			states: replay.states,
			transitions: replay.transitions,
			retests: replay.retests,
			dag: EMPTY_MASTERY_DAG,
			bridges,
		};
		const attempts: QuestionAttempt[] = [
			{
				id: "att_1",
				runId: "run_1",
				mode: "challenge",
				questionId: "q_1",
				at: "2026-11-05T12:00:00.000Z",
				answer: { kind: "open", text: "f(2) = 4" },
				outcome: "incorrect",
				missClass: "structural",
				confidence: "certain",
				hintsRevealed: 0,
				hintsTotal: 2,
				glossaryReveals: 0,
				elapsedMs: 12000,
				mixedContext: true,
				gradedBy: "ai",
				aiFeedback: {
					summary: "Domain restriction dropped after cancelling.",
					firstBreak: "Step 2 substituted x = 2 into the simplified form without noting x != 2.",
					model: "faux:m",
					gradedAt: "2026-11-05T12:00:01.000Z",
				},
			},
		];
		const questions: QuestionRecord[] = [];
		const chats = new Map<string, ChatRecord>([
			[chat1.id, chat1],
			[chat2.id, chat2],
		]);
		const sheet: StudySheetRecord = {
			version: STUDY_SHEET_VERSION,
			nodeId: node.id,
			status: "ready",
			generatedAt: "2026-11-02T00:00:00.000Z",
			model: "faux:m",
			sourceChatId: "chat_1",
			provenanceCountAtGeneration: 1,
			workedExamplesCountAtGeneration: 1,
			pitfallsCountAtGeneration: 0,
			content: { explanation: "Initial explanation." },
		};

		const insights = buildStudySheetPersonalInsights(node, sheet, {
			nowMs: Date.parse("2026-11-12T00:00:00.000Z"),
			ledger,
			attempts,
			questions,
			getChat: (id) => chats.get(id) ?? null,
		});

		assert.deepEqual(insights.openGaps, ["cancel-keeps-restriction"]);
		assert.equal(insights.overconfidentMisses, 2);
		assert.equal(insights.missClasses.structural, 2);
		assert.equal(insights.personalPitfalls.length, 2);
		assert.match(insights.personalPitfalls[0]!.firstBreak ?? "", /Step 2 substituted x = 2/);
		assert.equal(insights.reappearances.length, 1);
		assert.equal(insights.reappearances[0]!.chatId, "chat_2");

		const exCount = countWorkedExamplesForNode(node, (id) => chats.get(id) ?? null);
		assert.equal(exCount, 1);
		const update = computeStudySheetUpdateAvailable(sheet, node, insights, 2, exCount);
		assert.deepEqual(update, { newSessions: 1, newExamples: 0, newPitfalls: 2 });

		// Once regenerated with current counts, updateAvailable clears to null
		const freshSheet: StudySheetRecord = {
			...sheet,
			generatedAt: "2026-11-12T00:00:00.000Z",
			provenanceCountAtGeneration: 2,
			workedExamplesCountAtGeneration: 1,
			pitfallsCountAtGeneration: 2,
		};
		assert.equal(computeStudySheetUpdateAvailable(freshSheet, node, insights, 2, exCount), null);

		// Writer context carries both later sessions and personal pitfalls
		const built = buildStudySheetContext(
			node.id,
			{
				readNodes: () => [node],
				readChains: () => [],
				readSources: () => [],
				getChat: (id) => chats.get(id) ?? null,
			},
			undefined,
			insights.personalPitfalls.map(formatPersonalPitfallForWriter),
		);
		assert.ok(built);
		assert.equal(built.provenanceCount, 2);
		assert.equal(built.pitfallsCount, 2);
		assert.equal(built.context.additionalSessions?.length, 1);
		const prompt = studySheetWriterPrompt(built.context);
		assert.match(prompt, /LATER APPEARANCES/);
		assert.match(prompt, /Calculus Ch\. 3 — Derivatives/);
		assert.match(prompt, /LEARNER'S ACTUAL PITFALLS/);
		assert.match(prompt, /Step 2 substituted x = 2/);
	});

	it("trigger announces stale sheets by default on graph-nodes-linked, and only auto-enqueues when opted in", async () => {
		const listeners = new Set<ServerEventListener>();
		const enqueued: Array<{ ids: string[]; force?: boolean }> = [];
		const announced: Array<string | undefined> = [];
		let autoRefresh = false;

		const stop = startStudySheetsTrigger({
			subscribe: (fn) => {
				listeners.add(fn);
				return () => listeners.delete(fn);
			},
			enqueue: async (ids, opts) => {
				enqueued.push({ ids, force: opts?.force });
			},
			autoRefreshEnabled: () => autoRefresh,
			hasReadySheet: (id) => id === "n_ready",
			announce: (id) => announced.push(id),
		});

		const fire = (event: ServerEvent) => {
			for (const l of listeners) l(event);
		};

		// Default (autoRefresh = false): announces ready sheet without enqueueing model work
		fire({ type: "graph-nodes-linked", chatId: "chat_2", nodeIds: ["n_ready", "n_missing"] });
		assert.equal(enqueued.length, 0);
		assert.deepEqual(announced, ["n_ready"]);

		// Opt-in (autoRefresh = true): enqueues ready linked sheet with force: true
		autoRefresh = true;
		fire({ type: "graph-nodes-linked", chatId: "chat_3", nodeIds: ["n_ready", "n_missing"] });
		assert.deepEqual(enqueued, [{ ids: ["n_ready"], force: true }]);

		stop();
	});
});
