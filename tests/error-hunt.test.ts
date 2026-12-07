/**
 * Wave 2, milestone 2C (docs/deep-rigor.md, EH1): adversarial error-hunting
 * across the pure core, bank contract/grading/challenge/capture/report,
 * Commit & Check validation (20% solid ratio), teacher tool EH1 gate,
 * mastery ledger soft hooks (`firstBreak`, `bugSlug`, `falsePositive`), and
 * teaching audit. No model.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	ERROR_HUNT_TOOL,
	buildMasteryChallenge,
	deriveGateSpec,
	errorHuntBatchProblems,
	errorHuntFalsePositiveRate,
	errorHuntSpecProblems,
	gradeAnswer,
	gradeErrorHuntAnswer,
	isEligibleForErrorHunt,
	masteryDraftOfAttempt,
	parseErrorHuntSpec,
	parseMasteryEvent,
	parseQuestionDraft,
	questionMatchesGate,
	type ErrorHuntSpec,
	type LhMessage,
	type QuestionAttempt,
	type QuestionRecord,
} from "../src/core/index.ts";
import { captureDraftFromSession } from "../src/core/questions/capture.ts";
import { teachMasteryEvents } from "../src/core/mastery/backfill.ts";
import { emptyMasteryState } from "../src/core/mastery/engine.ts";
import { auditChat, renderAuditMarkdown } from "../src/core/teaching-audit.ts";
import { errorHuntToolFor } from "../src/agent/tools/error-hunt.ts";
import { validateGeneratedBatch } from "../src/agent/subagents/question-worker.ts";

function flawedSpec(patch: Partial<ErrorHuntSpec> = {}): ErrorHuntSpec {
	return {
		claim: "Prove that if $x^2 = x$, then $x = 1$.",
		lines: [
			{ id: "L1", content: "Start from $x^2 = x$." },
			{ id: "L2", content: "Divide both sides by $x$ to obtain $x = 1$." },
			{ id: "L3", content: "Therefore $x = 1$ is the unique solution." },
		],
		isSolid: false,
		firstBreakIndex: 1,
		faultCategory: "silent-hypothesis",
		breakExplanation: "Line L2 divides by $x$ without checking $x \\neq 0$, silently discarding $x = 0$.",
		minimalCounterexample: "$x = 0$ satisfies $0^2 = 0$, yet $0 \\neq 1$.",
		minimalRepair: "Factor $x(x - 1) = 0$ to obtain $x = 0$ or $x = 1$.",
		cleanVersion: "1. Start from $x^2 = x$.\n2. Rewrite as $x(x - 1) = 0$.\n3. Hence $x = 0$ or $x = 1$.",
		bugSlug: "divide-by-zero-hidden",
		...patch,
	};
}

function solidSpec(patch: Partial<ErrorHuntSpec> = {}): ErrorHuntSpec {
	return {
		claim: "Show that $0.999\\ldots = 1$.",
		lines: [
			{ id: "L1", content: "Write $0.999\\ldots = \\sum_{k=1}^{\\infty} 9 \\cdot 10^{-k}$." },
			{ id: "L2", content: "This is a geometric series with first term $a = 9/10$ and ratio $r = 1/10$." },
			{ id: "L3", content: "Since $|r| < 1$, the sum converges to $a/(1 - r) = (9/10)/(9/10) = 1$." },
		],
		isSolid: true,
		breakExplanation: "Every step is justified by the geometric series convergence theorem ($|r| = 1/10 < 1$).",
		cleanVersion: "The proof as written is completely valid: $\\sum_{k=1}^{\\infty} 9\\cdot 10^{-k} = \\frac{9/10}{1 - 1/10} = 1$.",
		...patch,
	};
}

function bankHunt(spec: ErrorHuntSpec, rung = 5, id = "q_eh1"): QuestionRecord {
	return {
		id,
		kind: "error_hunt",
		origin: "manual",
		stem: spec.claim,
		errorHunt: spec,
		hints: ["Check implicit domain assumptions."],
		topicId: "t_alg",
		links: [],
		tags: [],
		rung,
		flagged: false,
		archived: false,
		createdAt: "2026-12-01T00:00:00.000Z",
		updatedAt: "2026-12-01T00:00:00.000Z",
	};
}

describe("error hunt core: parsing, 3-act grading & solid-proof ratio", () => {
	it("parses flawed and solid specs and rejects inconsistent specs", () => {
		const parsedFlawed = parseErrorHuntSpec(flawedSpec());
		assert.ok(parsedFlawed);
		assert.equal(parsedFlawed.firstBreakIndex, 1);
		assert.equal(parsedFlawed.bugSlug, "divide-by-zero-hidden");

		const parsedSolid = parseErrorHuntSpec(solidSpec());
		assert.ok(parsedSolid);
		assert.equal(parsedSolid.isSolid, true);

		assert.ok(errorHuntSpecProblems({ ...solidSpec(), firstBreakIndex: 0 }).length > 0);
		assert.ok(errorHuntSpecProblems({ ...flawedSpec(), minimalCounterexample: undefined }, 5).some((p) => p.includes("minimalCounterexample")));
	});

	it("grades Acts 1 and 2a accurately, including false positives, false negatives and late picks", () => {
		const flawed = flawedSpec();
		const solid = solidSpec();

		const solidRight = gradeErrorHuntAnswer(solid, { kind: "solid" }, 5);
		assert.equal(solidRight.outcome, "correct");
		assert.equal(solidRight.falsePositive, undefined);

		const falsePos = gradeErrorHuntAnswer(solid, { kind: "line", index: 1, category: "silent-hypothesis" }, 5);
		assert.equal(falsePos.outcome, "incorrect");
		assert.equal(falsePos.falsePositive, true);
		assert.equal(falsePos.missClass, "discrimination");

		const falseNeg = gradeErrorHuntAnswer(flawed, { kind: "solid" }, 5);
		assert.equal(falseNeg.outcome, "incorrect");
		assert.equal(falseNeg.falseNegative, true);

		const late = gradeErrorHuntAnswer(flawed, { kind: "line", index: 2, category: "silent-hypothesis" }, 5);
		assert.equal(late.outcome, "incorrect");
		assert.equal(late.lateBy, 1);

		const wrongCat = gradeErrorHuntAnswer(flawed, { kind: "line", index: 1, category: "boundary-edge-case" }, 5);
		assert.equal(wrongCat.outcome, "partial");
		assert.equal(wrongCat.located, true);
		assert.equal(wrongCat.categoryCorrect, false);

		const r4Exact = gradeErrorHuntAnswer(flawed, { kind: "line", index: 1, category: "silent-hypothesis" }, 4);
		assert.equal(r4Exact.outcome, "correct");
		assert.equal(r4Exact.needsOpenGrade, undefined);

		const r5NeedsOpen = gradeErrorHuntAnswer(flawed, { kind: "line", index: 1, category: "silent-hypothesis" }, 5);
		assert.equal(r5NeedsOpen.outcome, "correct");
		assert.equal(r5NeedsOpen.needsOpenGrade, true);
	});

	it("enforces at least 20% solid solutions in Commit & Check batches of 4+ error hunts", () => {
		const fourFlawed = [flawedSpec(), flawedSpec(), flawedSpec(), flawedSpec()];
		assert.ok(errorHuntBatchProblems(fourFlawed).length > 0);
		assert.equal(errorHuntBatchProblems([flawedSpec(), flawedSpec(), flawedSpec(), solidSpec()]).length, 0);

		const makeItem = (spec: ErrorHuntSpec, i: number) => ({
			kind: "error_hunt" as const,
			stem: `${spec.claim} (#${i})`,
			errorHunt: { ...spec, lines: spec.lines.map((l) => l.content) },
			errorHuntAudit: "Checked every line before the break and verified uniqueness.",
			commitProof: "Full worked verification of every step and boundary condition.",
			shortcutCheck: "No trivial surface cue gives the answer away.",
			uniquenessCheck: "Unique earliest invalid step verified.",
			rung: 5,
			hints: ["Look at every division.", "Test x = 0."],
		});

		const rejected = validateGeneratedBatch(
			{ questions: [0, 1, 2, 3].map((i) => makeItem(flawedSpec(), i)) },
			{ count: 4, kinds: ["error_hunt"], rungMin: 4, rungMax: 6, title: "Algebra", contextBody: "Quadratics", links: [], tags: [] },
		);
		assert.equal(rejected.ok, false);

		const accepted = validateGeneratedBatch(
			{ questions: [makeItem(flawedSpec(), 0), makeItem(flawedSpec(), 1), makeItem(flawedSpec(), 2), makeItem(solidSpec(), 3)] },
			{ count: 4, kinds: ["error_hunt"], rungMin: 4, rungMax: 6, title: "Algebra", contextBody: "Quadratics", links: [], tags: [] },
		);
		assert.equal(accepted.ok, true);
	});
});

describe("error hunt bank integration: contract, grading, familiar+ gate & soft hooks", () => {
	it("parses bank drafts, grades hybrid R5 answers, and emits mastery soft hooks", () => {
		const q = bankHunt(flawedSpec(), 5);
		const parsed = parseQuestionDraft({
			kind: "error_hunt",
			origin: "manual",
			stem: q.stem,
			errorHunt: q.errorHunt,
			rung: 5,
			topicId: "t_alg",
		});
		assert.equal(parsed.ok, true);

		// R5 exact Acts 1–2a requires selfGrade (or AI grade)
		const needsSelf = gradeAnswer(q, { kind: "error_hunt", pick: { kind: "line", index: 1, category: "silent-hypothesis" }, counterexample: "x=0" });
		assert.equal(needsSelf.ok, false);

		const gradedSelf = gradeAnswer(
			q,
			{ kind: "error_hunt", pick: { kind: "line", index: 1, category: "silent-hypothesis" }, counterexample: "x=0", repair: "factor" },
			{ outcome: "correct" },
		);
		assert.equal(gradedSelf.ok, true);
		if (gradedSelf.ok) assert.equal(gradedSelf.outcome, "correct");

		// Solid proof false positive auto-grades and carries falsePositive soft hook to MasteryEvent
		const qSolid = bankHunt(solidSpec(), 5, "q_solid");
		const fpGrade = gradeAnswer(qSolid, { kind: "error_hunt", pick: { kind: "line", index: 0, category: "silent-hypothesis" } });
		assert.equal(fpGrade.ok, true);
		const attempt: QuestionAttempt = {
			id: "qa_fp",
			questionId: qSolid.id,
			runId: "run_1",
			mode: "drill",
			at: "2026-12-06T12:00:00.000Z",
			mixedContext: false,
			answer: { kind: "error_hunt", pick: { kind: "line", index: 0, category: "silent-hypothesis" } },
			outcome: "incorrect",
			gradedBy: "auto",
			hintsRevealed: 0,
			hintsTotal: 1,
			glossaryReveals: 0,
			elapsedMs: 12_000,
			missClass: "discrimination",
			errorHunt: { isSolid: true, located: false, falsePositive: true },
		};
		const draft = masteryDraftOfAttempt(qSolid, attempt);
		assert.ok(draft);
		assert.equal(draft.format, "open");
		assert.equal(draft.activityTag, "error_hunt");
		assert.equal(draft.falsePositive, true);

		const parsedEvent = parseMasteryEvent({ ...draft, id: "ev_1", recordedAt: attempt.at });
		assert.ok(parsedEvent);
		assert.equal(parsedEvent.activityTag, "error_hunt");
		assert.equal(parsedEvent.falsePositive, true);

		assert.deepEqual(errorHuntFalsePositiveRate([{ isSolid: true, falsePositive: true }, { isSolid: true, falsePositive: false }]), {
			solid: 2,
			falsePositives: 1,
		});
	});

	it("blocks error_hunt below familiar in Mastery Challenge gate selection", () => {
		assert.equal(isEligibleForErrorHunt("not_started"), false);
		assert.equal(isEligibleForErrorHunt("attempted"), false);
		assert.equal(isEligibleForErrorHunt("familiar"), true);
		assert.equal(isEligibleForErrorHunt("proficient"), true);

		const nowMs = Date.parse("2026-12-06T12:00:00.000Z");
		const dayKey = (ms: number) => new Date(ms).toISOString().slice(0, 10);

		const attempted = { ...emptyMasteryState("topic:t_alg"), stage: "attempted" as const, lastGradedAt: "2026-12-05T12:00:00.000Z" };
		const attemptedSpec = deriveGateSpec(attempted, nowMs, dayKey);
		const q = bankHunt(flawedSpec(), 5);
		assert.equal(questionMatchesGate(q, attemptedSpec), false);

		const familiar = { ...emptyMasteryState("topic:t_alg"), stage: "familiar" as const, lastGradedAt: "2026-12-05T12:00:00.000Z" };
		const familiarSpec = deriveGateSpec(familiar, nowMs, dayKey);
		assert.equal(questionMatchesGate(q, familiarSpec), true);

		const challenge = buildMasteryChallenge({
			questions: [q],
			stats: new Map(),
			states: new Map([["topic:t_alg", attempted]]),
			nowMs,
			dayKeyOf: dayKey,
		});
		assert.equal(challenge.picks[0]?.gateMatched, false);
	});
});

describe("error hunt in Teaching: EH1 gate, capture, ledger fold & audit", () => {
	it("enforces the EH1 negative-suggestion soft gate once per turn on an unexposed node", async () => {
		const record = { id: "c1", title: "Algebra", messages: [] as LhMessage[] };
		const tool = errorHuntToolFor({
			chatId: "c1",
			chatStore: { getChat: () => record as never },
			nodeIdProblem: () => null,
			stageOf: () => "not_started",
		});
		const input = {
			nodeId: "quadratics",
			intent: "climb" as const,
			rung: 5,
			claim: flawedSpec().claim,
			lines: flawedSpec().lines.map((l) => l.content),
			isSolid: false,
			firstBreakIndex: 1,
			faultCategory: "silent-hypothesis" as const,
			breakExplanation: flawedSpec().breakExplanation,
			minimalCounterexample: flawedSpec().minimalCounterexample,
			minimalRepair: flawedSpec().minimalRepair,
			cleanVersion: flawedSpec().cleanVersion,
			bugSlug: "divide-by-zero-hidden",
		};

		const first = await tool.execute("call_eh1", input, new AbortController().signal);
		assert.equal((first as { isError?: boolean }).isError, true);

		// Retry in the same turn is allowed (soft gate — e.g. learner explicitly asked for it)
		const second = await tool.execute("call_eh2", input, new AbortController().signal);
		assert.notEqual((second as { isError?: boolean }).isError, true);
	});

	it("captures teach error_hunt into the bank, folds into mastery ledger, and audits EH1", () => {
		const spec = flawedSpec();
		const messages: LhMessage[] = [
			{
				id: "m1",
				role: "assistant",
				timestamp: 1_700_000_000_000,
				content: [{
					type: "toolCall",
					id: "call_eh",
					name: ERROR_HUNT_TOOL,
					arguments: {
						nodeId: "quadratics",
						intent: "challenge",
						rung: 5,
						claim: spec.claim,
						lines: spec.lines.map((l) => l.content),
						isSolid: false,
						firstBreakIndex: 1,
						faultCategory: "silent-hypothesis",
						breakExplanation: spec.breakExplanation,
						minimalCounterexample: spec.minimalCounterexample,
						minimalRepair: spec.minimalRepair,
						cleanVersion: spec.cleanVersion,
						bugSlug: spec.bugSlug,
					},
				}],
			} as unknown as LhMessage,
			{
				id: "m2",
				role: "toolResult",
				toolCallId: "call_eh",
				toolName: ERROR_HUNT_TOOL,
				isError: false,
				timestamp: 1_700_000_030_000,
				content: [{ type: "text", text: "Answered" }],
				details: {
					kind: "explain",
					tool: ERROR_HUNT_TOOL,
					questionText: spec.claim,
					dontKnow: false,
					answers: [],
					text: "x = 0 breaks L2; factor x(x-1)=0.",
					errorHunt: {
						pick: { kind: "line", index: 1, category: "silent-hypothesis" },
						outcome: "correct",
						located: true,
						categoryCorrect: true,
						needsOpenGrade: true,
						firstBreak: "L2",
					},
					answeredAt: "2026-12-06T12:00:30.000Z",
				},
			} as unknown as LhMessage,
		];

		const captured = captureDraftFromSession({ id: "c1", title: "Algebra", kind: "teach", messages } as never, "call_eh");
		assert.ok(captured.ok);
		if (captured.ok) {
			assert.equal(captured.draft.kind, "error_hunt");
			assert.equal(captured.draft.errorHunt?.firstBreakIndex, 1);
			assert.equal(captured.draft.errorHunt?.bugSlug, "divide-by-zero-hidden");
		}

		const events = teachMasteryEvents({ id: "c1", kind: "teach", messages });
		assert.equal(events.length, 1);
		assert.equal(events[0]?.activityTag, "error_hunt");
		assert.equal(events[0]?.firstBreak, "L2");

		const auditRec = { id: "c1", title: "Algebra", messages };
		const report = auditChat(auditRec);
		assert.ok(report.flags.some((f) => f.rule === "EH1"), "audit should flag EH1 when hunt precedes any teaching on the node");
		const md = renderAuditMarkdown(report, auditRec, { transcript: false });
		assert.ok(md.includes("Caça ao erro"));
	});
});
