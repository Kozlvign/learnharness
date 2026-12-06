/**
 * Marco 5 deep integration tests (fork feature, docs/questions-and-mastery.md — M5):
 *  - Silent `record_check_verdict` tool validation & output shape
 *  - `deriveAtlasProgressLh` / `deriveAtlasProgress` using real verdicts (with legacy fallback)
 *  - `teachMasteryEvents` consuming `record_check_verdict` verdict + missClass
 *  - `masteryContextNote` compaction-proof `<learner_mastery>` digest
 *  - `sessionMarkdown` hiding `record_check_verdict` acks
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	CHECK_VERDICT_TOOL,
	createAtlas,
	deriveAtlasProgress,
	deriveAtlasProgressLh,
	masteryContextNote,
	sessionMarkdown,
	type ChatRecord,
	type LhMessage,
	type MasteryEntityView,
	type MasteryOverview,
} from "../src/core/index.ts";
import { DEFAULT_FSRS_CALIBRATION } from "../src/core/mastery/fsrs.ts";
import { teachMasteryEvents } from "../src/core/mastery/backfill.ts";
import { checkVerdictTool } from "../src/agent/tools/check-verdict.ts";

const T0 = Date.parse("2026-11-20T10:00:00.000Z");

function sampleAtlas() {
	return createAtlas({
		title: "Calculus",
		overview: "Limits to integrals.",
		activePlanId: "limits",
		plans: [
			{
				id: "limits",
				title: "Limits",
				kind: "spine",
				goal: "Master limits",
				tree: {
					version: 1,
					nodes: [
						{ id: "n1", title: "One-sided limits" },
						{ id: "n2", title: "Continuity" },
					],
					edges: [{ from: "n1", to: "n2" }],
				},
			},
			{
				id: "derivatives",
				title: "Derivatives",
				kind: "spine",
				goal: "Master derivatives",
			},
		],
		edges: [{ from: "limits", to: "derivatives", relation: "requires" }],
	});
}

function explainTranscript(withVerdict?: { verdict: "correct" | "partial" | "incorrect"; missClass?: string }): LhMessage[] {
	const messages: LhMessage[] = [
		{
			role: "assistant",
			id: "m1",
			api: "anthropic-messages",
			provider: "anthropic",
			model: "claude",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "toolUse",
			timestamp: T0,
			content: [
				{
					type: "toolCall",
					id: "call_exp_1",
					name: "explain",
					arguments: {
						type: "check",
						nodeId: "n1",
						intent: "climb",
						rung: 4,
						question: "Why does lim_{x->0} |x|/x fail to exist?",
					},
				},
			],
		} as unknown as LhMessage,
		{
			role: "toolResult",
			id: "m2",
			toolCallId: "call_exp_1",
			toolName: "explain",
			content: [{ type: "text", text: "Because |x| is always positive so it equals 1." }],
			details: { text: "Because |x| is always positive so it equals 1.", confidence: 90 },
			isError: false,
			timestamp: T0 + 10_000,
		} as unknown as LhMessage,
	];

	if (withVerdict) {
		messages.push(
			{
				role: "assistant",
				id: "m3",
				api: "anthropic-messages",
				provider: "anthropic",
				model: "claude",
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "toolUse",
				timestamp: T0 + 15_000,
				content: [
					{
						type: "toolCall",
						id: "call_v_1",
						name: CHECK_VERDICT_TOOL,
						arguments: {
							toolCallId: "call_exp_1",
							verdict: withVerdict.verdict,
							...(withVerdict.missClass ? { missClass: withVerdict.missClass } : {}),
						},
					},
				],
			} as unknown as LhMessage,
			{
				role: "toolResult",
				id: "m4",
				toolCallId: "call_v_1",
				toolName: CHECK_VERDICT_TOOL,
				content: [{ type: "text", text: `Recorded verdict "${withVerdict.verdict}" for check call_exp_1.` }],
				details: {
					ok: true,
					toolCallId: "call_exp_1",
					verdict: withVerdict.verdict,
					...(withVerdict.missClass ? { missClass: withVerdict.missClass } : {}),
				},
				isError: false,
				timestamp: T0 + 16_000,
			} as unknown as LhMessage,
		);
	}
	return messages;
}

describe("record_check_verdict tool", () => {
	it("validates answered teach checks and rejects unknown call ids", async () => {
		const record = {
			id: "chat-1",
			title: "Calculus",
			createdAt: new Date(T0).toISOString(),
			updatedAt: new Date(T0).toISOString(),
			messages: explainTranscript(),
		} as ChatRecord;

		const tool = checkVerdictTool({
			chatId: "chat-1",
			chatStore: { getChat: (id) => (id === "chat-1" ? record : null) },
		});

		const okRes = await tool.execute("tc1", {
			toolCallId: "call_exp_1",
			verdict: "incorrect",
			missClass: "structural",
			note: "Forgot negative x side.",
		});
		assert.deepEqual(okRes.details, {
			ok: true,
			toolCallId: "call_exp_1",
			verdict: "incorrect",
			missClass: "structural",
			note: "Forgot negative x side.",
		});

		// Correct verdict drops missClass cleanly
		const okCorrect = await tool.execute("tc2", {
			toolCallId: "call_exp_1",
			verdict: "correct",
			missClass: "careless",
		});
		assert.deepEqual(okCorrect.details, {
			ok: true,
			toolCallId: "call_exp_1",
			verdict: "correct",
		});

		// Unknown toolCallId returns a structured refusal from serverExecute
		const badRes = await tool.execute("tc3", { toolCallId: "does_not_exist", verdict: "correct" });
		assert.equal((badRes.details as { ok?: unknown })?.ok, false);
		assert.match(String((badRes.details as { error?: unknown })?.error ?? ""), /does not match a teach check/);
	});
});

describe("Atlas progress & mastery backfill with record_check_verdict", () => {
	it("uses the real verdict in deriveAtlasProgressLh and keeps legacy fallback", () => {
		const atlas = sampleAtlas();

		// Legacy chat without record_check_verdict: substantive explain still counts as attempted at rung 4
		const legacy = deriveAtlasProgressLh(atlas, explainTranscript());
		assert.equal(legacy.get("limits")?.highestRung, 4);

		// With record_check_verdict = incorrect: rung 4 must NOT be credited as passed!
		const wrong = deriveAtlasProgressLh(atlas, explainTranscript({ verdict: "incorrect", missClass: "structural" }));
		assert.equal(wrong.get("limits")?.highestRung, null);

		// With record_check_verdict = correct: rung 4 IS credited
		const right = deriveAtlasProgressLh(atlas, explainTranscript({ verdict: "correct" }));
		assert.equal(right.get("limits")?.highestRung, 4);
	});

	it("uses the real verdict in deriveAtlasProgress (projected UI view)", () => {
		const atlas = sampleAtlas();
		const viewMessages = [
			{
				parts: [
					{
						type: "tool-explain",
						toolCallId: "call_exp_1",
						state: "output-available",
						input: { type: "check", nodeId: "n1", intent: "climb", rung: 5 },
						output: { text: "Wrong explanation" },
					},
					{
						type: `tool-${CHECK_VERDICT_TOOL}`,
						toolCallId: "call_v_1",
						state: "output-available",
						output: { ok: true, toolCallId: "call_exp_1", verdict: "incorrect" },
					},
				],
			},
		];
		const progress = deriveAtlasProgress(atlas, viewMessages);
		assert.equal(progress.get("limits")?.highestRung, null);
	});

	it("folds record_check_verdict outcome and missClass in teachMasteryEvents with stable dedupeKey and hides ack in sessionMarkdown", () => {
		const messages = explainTranscript({ verdict: "incorrect", missClass: "structural" });
		const drafts = teachMasteryEvents({ id: "chat-1", kind: "teach", messages });
		assert.equal(drafts.length, 1);
		assert.equal(drafts[0]!.outcome, "incorrect");
		assert.equal(drafts[0]!.missClass, "structural");
		assert.equal(drafts[0]!.confidence, 90);
		assert.equal(drafts[0]!.format, "open");
		assert.equal(drafts[0]!.reasoning, true);
		assert.equal(drafts[0]!.dedupeKey, "teach:chat-1:call_exp_1");

		// Markdown export must omit the silent verdict ack
		const md = sessionMarkdown(messages);
		assert.ok(!md.includes("Recorded verdict"));
	});
});

describe("masteryContextNote (<learner_mastery>)", () => {
	function makeEntity(patch: Partial<MasteryEntityView> & { key: string; title: string }): MasteryEntityView {
		const stage = patch.stage ?? "not_started";
		return {
			kind: "plan",
			firstSeenAt: "2026-11-01T10:00:00.000Z",
			updatedAt: "2026-11-24T10:00:00.000Z",
			stage,
			stageSince: null,
			proficientAt: null,
			peakStage: stage,
			highestRung: null,
			lastEventAt: null,
			lastGradedAt: null,
			freshness: null,
			fluency: null,
			openGaps: [],
			counts: {
				events: 0,
				correct: 0,
				partial: 0,
				incorrect: 0,
				ungraded: 0,
				independent: 0,
				assisted: 0,
				luckyGuesses: 0,
				overconfidentMisses: 0,
				dontKnow: 0,
			},
			missClasses: {},
			luckyGuessAt: null,
			overconfidentMissAt: null,
			regressedAt: null,
			challengePassed: false,
			nextGate: {
				nextStage: stage === "mastered" ? null : "familiar",
				progress: stage === "mastered" ? 1 : 0,
				readyToMaster: false,
				requirements: [],
			},
			...patch,
		};
	}

	it("returns undefined when there are no actionable items", () => {
		const overview: MasteryOverview = {
			generatedAt: "2026-11-25T12:00:00.000Z",
			eventCount: 0,
			counts: {
				plan: { not_started: 1, attempted: 0, familiar: 0, proficient: 0, mastered: 0 },
				graph: { not_started: 0, attempted: 0, familiar: 0, proficient: 0, mastered: 0 },
				topic: { not_started: 0, attempted: 0, familiar: 0, proficient: 0, mastered: 0 },
			},
			freshness: { fresh: 0, aging: 0, due: 0 },
			entities: [makeEntity({ key: "plan:c1:n1", chatId: "c1", nodeId: "n1", title: "Basics" })],
			rootCauses: [],
			calibration: DEFAULT_FSRS_CALIBRATION,
		};
		assert.equal(masteryContextNote(overview, { mode: "teach", chatId: "c1" }), undefined);
	});

	it("emits a compact <learner_mastery> digest with regressed, overconfident, spaced proficient, due mastered, and root causes", () => {
		const nowMs = Date.parse("2026-11-25T12:00:00.000Z");
		const overview: MasteryOverview = {
			generatedAt: "2026-11-25T12:00:00.000Z",
			eventCount: 12,
			counts: {
				plan: { not_started: 0, attempted: 0, familiar: 1, proficient: 1, mastered: 1 },
				graph: { not_started: 0, attempted: 0, familiar: 0, proficient: 0, mastered: 0 },
				topic: { not_started: 0, attempted: 0, familiar: 0, proficient: 0, mastered: 0 },
			},
			freshness: { fresh: 1, aging: 0, due: 1 },
			calibration: DEFAULT_FSRS_CALIBRATION,
			entities: [
				makeEntity({
					key: "plan:c1:n1",
					chatId: "c1",
					nodeId: "n1",
					title: "One-sided limits",
					stage: "mastered",
					peakStage: "mastered",
					freshness: { state: "due", retrievability: 0.72, stabilityDays: 5, difficulty: 5, elapsedDays: 19, halfLifeDays: 14, dueAt: "2026-11-20T00:00:00.000Z", calibrated: false },
				}),
				makeEntity({
					key: "plan:c1:n2",
					chatId: "c1",
					nodeId: "n2",
					title: "Squeeze theorem",
					stage: "proficient",
					peakStage: "proficient",
					stageSince: "2026-11-23T12:00:00.000Z",
					proficientAt: "2026-11-23T12:00:00.000Z",
					nextGate: { nextStage: "mastered", progress: 0.3, readyToMaster: true, requirements: [] },
				}),
				makeEntity({
					key: "plan:c1:n3",
					chatId: "c1",
					nodeId: "n3",
					title: "Continuity",
					stage: "familiar",
					peakStage: "mastered",
					regressedAt: "2026-11-24T10:00:00.000Z",
					overconfidentMissAt: "2026-11-24T10:00:00.000Z",
					missClasses: { discrimination: 2 },
				}),
			],
			rootCauses: [
				{
					entityKey: "plan:c1:n3",
					misses: 2,
					conceptualMiss: false,
					lastMissAt: "2026-11-24T10:00:00.000Z",
					suspects: [{ key: "plan:c1:n1", distance: 1, stage: "mastered", reasons: ["due"] }],
				},
			],
		};

		const note = masteryContextNote(overview, { mode: "teach", chatId: "c1", nowMs });
		assert.ok(note);
		assert.ok(note.startsWith("<learner_mastery>"));
		assert.ok(note.endsWith("</learner_mastery>"));
		assert.ok(note.includes("Continuity [node: n3]"));
		assert.ok(note.includes("Squeeze theorem [node: n2]"));
		assert.ok(note.includes("One-sided limits [node: n1]"));
		assert.ok(note.includes("discrimination×2"));
		assert.ok(note.includes("← One-sided limits (due)"));
	});
});
