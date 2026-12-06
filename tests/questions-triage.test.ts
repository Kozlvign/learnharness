/**
 * Structural triage drills (fork feature, docs/questions-and-mastery.md,
 * "Triage sprints"): the `triage` contract on multiple-choice questions, the
 * interleaved sprint, its perceptual report, the epistemic cap in the
 * mastery ledger (light evidence up to familiar only), the perceptual
 * fluency axis, the `triage` run mode end to end, and the hybrid
 * `startTriageSprint` (instant run vs. Commit & Check job).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { PiEngine } from "../src/agent/models.ts";
import type { BankQuestionDraft, QuestionAttempt, QuestionRecord } from "../src/core/questions/contract.ts";
import type { MasteryEntityState, MasteryEvent } from "../src/core/mastery/contract.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-triage-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const triage = await import("../src/core/questions/triage.ts");
const { parseQuestionDraft } = await import("../src/core/questions/contract.ts");
const { masteryDraftOfAttempt } = await import("../src/core/questions/grading.ts");
const { questionMatchesGate } = await import("../src/core/questions/challenge.ts");
const { parseMasteryEvent } = await import("../src/core/mastery/contract.ts");
const engine = await import("../src/core/mastery/engine.ts");
const fluency = await import("../src/core/mastery/fluency.ts");
const { masteryEntityView } = await import("../src/core/mastery/views.ts");
const worker = await import("../src/agent/subagents/question-worker.ts");
const bank = await import("../src/server/questions/bank.ts");
const store = await import("../src/server/questions/store.ts");
const gen = await import("../src/server/questions/generate-pipeline.ts");
const mastery = await import("../src/server/mastery/store.ts");

const DATA = process.env.LH_DATA_DIR!;
const HOUR = 3_600_000;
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

function triageMcq(patch: Record<string, unknown> = {}) {
	return {
		kind: "mcq",
		stem: "A ladder slides down a wall: which principle decides the first move?",
		options: [
			{ id: "a", text: "Related rates on the Pythagorean constraint", correct: true },
			{ id: "b", text: "Conservation of energy", missClass: "cue" },
			{ id: "c", text: "Optimization of the length", missClass: "discrimination" },
		],
		rung: 3,
		triage: { subtype: "first_move" },
		...patch,
	};
}

function question(id: string, patch: Partial<QuestionRecord> = {}): QuestionRecord {
	return {
		id,
		kind: "mcq",
		origin: "manual",
		stem: `Stem ${id}`,
		options: [
			{ id: "a", text: "right", correct: true },
			{ id: "b", text: "wrong", correct: false, missClass: "cue" },
		],
		hints: [],
		links: [],
		tags: [],
		flagged: false,
		archived: false,
		triage: { subtype: "first_move" },
		createdAt: "2026-11-01T00:00:00.000Z",
		updatedAt: "2026-11-01T00:00:00.000Z",
		...patch,
	};
}

describe("triage contract", () => {
	it("keeps the metadata on multiple choice only, with its tags, and drops what is malformed", () => {
		const parsed = parseQuestionDraft(triageMcq({ tags: ["kinematics", "triage:dead_end"], triage: { subtype: "surface_trap", targetMs: 9000, decisionAxis: "isomorphism" } }));
		assert.ok(parsed.ok);
		assert.deepEqual(parsed.value.triage, { subtype: "surface_trap", targetMs: 9000, decisionAxis: "isomorphism" });
		assert.deepEqual(parsed.value.tags, ["triage", "triage:surface_trap", "kinematics"], "the stale subtype tag goes");

		const loose = parseQuestionDraft(triageMcq({ triage: { subtype: "dead_end", targetMs: 999_999, decisionAxis: "vibes" } }));
		assert.ok(loose.ok);
		assert.deepEqual(loose.value.triage, { subtype: "dead_end" });

		const unknown = parseQuestionDraft(triageMcq({ triage: { subtype: "gut_feeling" } }));
		assert.ok(unknown.ok);
		assert.equal(unknown.value.triage, undefined);
		assert.deepEqual(unknown.value.tags, []);

		const tf = parseQuestionDraft({ kind: "tf", stem: "True?", tf: { answer: true }, triage: { subtype: "first_move" } });
		assert.ok(tf.ok);
		assert.equal(tf.value.triage, undefined, "only multiple choice can be a triage item");

		assert.equal(triage.triageTargetMsOf({ subtype: "first_move" }), 12_000);
		assert.equal(triage.triageTargetMsOf({ subtype: "surface_trap" }), 15_000);
		assert.equal(triage.triageTargetMsOf({ subtype: "dead_end", targetMs: 8_000 }), 8_000);
	});

	it("never lets a triage item move a gate past familiar", () => {
		const item = question("q_t1", { rung: 4 });
		assert.equal(questionMatchesGate(item, { nextStage: "proficient", missingCodes: ["transfer-proof"], minRung: 3, preferredKinds: ["mcq"] }), false);
		assert.equal(questionMatchesGate(item, { nextStage: null, missingCodes: [], preferredKinds: ["mcq"] }), false);
		assert.equal(questionMatchesGate(item, { nextStage: "familiar", missingCodes: ["valid-evidence"], preferredKinds: ["mcq"] }), true);
		assert.equal(questionMatchesGate({ ...item, triage: undefined }, { nextStage: "proficient", missingCodes: [], minRung: 3, preferredKinds: ["mcq"] }), true);
	});
});

describe("the triage sprint", () => {
	const pool = [
		question("q_a1", { topicId: "t_a", triage: { subtype: "first_move" } }),
		question("q_a2", { topicId: "t_a", triage: { subtype: "first_move" } }),
		question("q_a3", { topicId: "t_a", triage: { subtype: "surface_trap" } }),
		question("q_b1", { topicId: "t_b", triage: { subtype: "first_move" } }),
		question("q_b2", { topicId: "t_b", triage: { subtype: "dead_end" } }),
		question("q_c1", { links: ["plan:chat_x:n1"], triage: { subtype: "dead_end" } }),
		question("q_c2", { links: ["plan:chat_x:n2"], triage: { subtype: "surface_trap" } }),
		question("q_plain", { topicId: "t_a", triage: undefined }),
		question("q_old", { topicId: "t_a", archived: true }),
	];

	it("interleaves concepts and subtypes, never answered first", () => {
		const sprint = triage.buildTriageSprint({ questions: pool, seed: "run_1", size: 7 });
		assert.equal(sprint.length, 7);
		assert.ok(!sprint.some((q) => q.id === "q_plain" || q.id === "q_old"), "only live triage items");
		const conceptOf = (q: QuestionRecord) => q.topicId ?? q.links[0];
		for (let i = 1; i < sprint.length; i++) {
			const same = conceptOf(sprint[i]!) === conceptOf(sprint[i - 1]!) && sprint[i]!.triage!.subtype === sprint[i - 1]!.triage!.subtype;
			assert.ok(!same, `items ${i - 1} and ${i} repeat both concept and subtype`);
		}
		const subtypes = new Map<string, number>();
		for (const q of sprint) subtypes.set(q.triage!.subtype, (subtypes.get(q.triage!.subtype) ?? 0) + 1);
		assert.deepEqual([...subtypes.values()].sort(), [2, 2, 3], "the subtypes stay balanced");

		const stats = new Map([["q_a1", { attempts: 2, lastAt: "2026-11-19T00:00:00.000Z" }]]);
		const small = triage.buildTriageSprint({ questions: pool, stats, seed: "run_2", size: 6 });
		assert.ok(!small.some((q) => q.id === "q_a1"), "the answered item waits while unseen ones remain");
		assert.deepEqual(triage.buildTriageSprint({ questions: pool, seed: "run_1", size: 7 }).map((q) => q.id), sprint.map((q) => q.id), "reproducible");
	});

	it("scopes by topic, entity, course and subtype", () => {
		const ids = (input: Parameters<typeof triage.triageQuestionsInScope>[0]) => triage.triageQuestionsInScope(input).map((q) => q.id).sort();
		assert.deepEqual(ids({ questions: pool, topicIds: ["t_b"] }), ["q_b1", "q_b2"]);
		assert.deepEqual(ids({ questions: pool, entityKeys: ["topic:t_b", "plan:chat_x:n1"] }), ["q_b1", "q_b2", "q_c1"]);
		assert.deepEqual(ids({ questions: pool, chatIds: ["chat_x"] }), ["q_c1", "q_c2"]);
		assert.deepEqual(ids({ questions: pool, subtypes: ["dead_end"] }), ["q_b2", "q_c1"]);
		assert.equal(ids({ questions: pool }).length, 7);
	});

	it("reports accuracy, latency against the target, the speed change and each subtype", () => {
		const items = [
			question("q1", { triage: { subtype: "first_move" } }),
			question("q2", { triage: { subtype: "surface_trap" } }),
			question("q3", { triage: { subtype: "first_move" } }),
			question("q4", { triage: { subtype: "dead_end" } }),
		];
		const attempt = (questionId: string, elapsedMs: number, outcome: QuestionAttempt["outcome"]): QuestionAttempt => ({
			id: `qa_${questionId}`,
			questionId,
			runId: "run_1",
			mode: "triage",
			at: "2026-11-20T15:00:00.000Z",
			mixedContext: true,
			answer: { kind: "mcq", optionId: outcome === "correct" ? "a" : "b" },
			outcome,
			gradedBy: "auto",
			hintsRevealed: 0,
			hintsTotal: 0,
			glossaryReveals: 0,
			elapsedMs,
		});
		const own = new Map([
			["q1", attempt("q1", 20_000, "correct")],
			["q2", attempt("q2", 14_000, "correct")],
			["q3", attempt("q3", 9_000, "correct")],
			["q4", attempt("q4", 6_000, "incorrect")],
		]);
		const metrics = triage.buildTriageMetrics({ questionIds: items.map((q) => q.id) }, new Map(items.map((q) => [q.id, q])), own)!;
		assert.equal(metrics.answered, 4);
		assert.equal(metrics.correct, 3);
		assert.equal(metrics.accuracy, 0.75);
		assert.equal(metrics.medianElapsedMs, 11_500);
		assert.equal(metrics.withinTargetShare, 0.5, "q2 (15 s target) and q3 (12 s) are right within target");
		assert.equal(metrics.speedDeltaMs, 7_500 - 17_000, "faster in the second half");
		assert.deepEqual(metrics.bySubtype.map((row) => [row.subtype, row.answered, row.correct, row.withinTarget]), [
			["first_move", 2, 2, 1],
			["surface_trap", 1, 1, 1],
			["dead_end", 1, 0, 0],
		]);
		assert.equal(triage.buildTriageMetrics({ questionIds: ["q1"] }, new Map(), new Map()), null);
	});
});

describe("triage in the mastery ledger", () => {
	const KEY = "topic:t_kin";
	let seq = 0;
	function ev(overrides: Partial<MasteryEvent> & { atMs?: number } = {}): MasteryEvent {
		const { atMs, ...rest } = overrides;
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
			rung: 4,
			confidenceBand: "certain",
			elapsedMs: 8_000,
			triageSubtype: "first_move",
			ref: { questionId: `q_${seq}` },
			...rest,
		};
	}
	const dayKeyOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
	function apply(events: MasteryEvent[], start: MasteryEntityState = engine.emptyMasteryState(KEY)) {
		let state = start;
		const transitions = [];
		for (const event of events) {
			const out = engine.applyMasteryEvent(state, event, { dayKeyOf });
			state = out.state;
			if (out.transition) transitions.push(out.transition);
			assert.equal(out.retest, null, "a triage answer is never a retest");
		}
		return { state, transitions };
	}

	it("weighs a triage hit lightly toward familiar, never toward proficient", () => {
		const weight = (patch: Partial<MasteryEvent>, assistance: "none" | "light" = "none") => {
			const event = ev(patch);
			return engine.evidenceWeightOf(event, engine.confidenceBandOfEvent(event), assistance);
		};
		assert.deepEqual(weight({}), { familiarWeight: 0.45, independentWeight: 0 });
		assert.deepEqual(weight({ confidenceBand: "unsure" }), { familiarWeight: 0.25, independentWeight: 0 });
		assert.deepEqual(weight({ confidenceBand: undefined }), { familiarWeight: 0.38, independentWeight: 0 });
		assert.deepEqual(weight({}, "light"), { familiarWeight: 0.25, independentWeight: 0 });
		assert.deepEqual(weight({ confidenceBand: "guess" }), { familiarWeight: 0, independentWeight: 0 });
	});

	it("20 triage hits reach familiar and never proficient or mastered (epistemic regression)", () => {
		const hits = Array.from({ length: 20 }, (_, i) => ev({ atMs: T0 + i * DAY, triageSubtype: (["first_move", "surface_trap", "dead_end"] as const)[i % 3] }));
		const { state, transitions } = apply(hits);
		assert.equal(state.stage, "familiar");
		assert.equal(state.peakStage, "familiar");
		assert.deepEqual(transitions.map((t) => t.to), ["attempted", "familiar"], "contact first, then familiar on the third hit");
		assert.equal(state.proficientCredit, 0);
		assert.deepEqual(state.proficientDistinctItems, []);
		assert.equal(state.hasTransferProof, false);
		assert.equal(state.challengePassed, false);
		assert.equal(state.reasonedTransferCount, 0);
		assert.equal(state.highestRung, null);
		assert.deepEqual(state.masteredSpacedItems, []);
		assert.deepEqual(state.recentFluency, [], "the full-solution fluency axis is untouched");
		assert.equal(state.recentPerceptualFluency?.length, 12, "the perceptual axis keeps the last 12");
		assert.equal(engine.computeNextGate(state, T0 + 20 * DAY, dayKeyOf).nextStage, "proficient");
	});

	it("on a proficient entity: no mastered progress, no FSRS growth, only a small freshness nudge", () => {
		const proficient = apply(
			[
				ev({ triageSubtype: undefined, format: "open", reasoning: true, rung: 4, atMs: T0, ref: { questionId: "q_p1" } }),
				ev({ triageSubtype: undefined, format: "open", reasoning: true, rung: 4, atMs: T0 + 10 * 60_000, ref: { questionId: "q_p2" } }),
			],
		).state;
		assert.equal(proficient.stage, "proficient");
		const stability = proficient.stabilityDays;
		const anchor = Date.parse(proficient.freshnessAnchorAt!);
		const after = apply([ev({ atMs: T0 + 3 * DAY }), ev({ atMs: T0 + 5 * DAY })], proficient).state;
		assert.equal(after.stage, "proficient");
		assert.deepEqual(after.masteredSpacedItems, []);
		assert.equal(after.stabilityDays, stability, "no FSRS growth");
		const moved = Date.parse(after.freshnessAnchorAt!) - anchor;
		assert.ok(moved > 0 && moved <= 2 * engine.TRIAGE_REFRESH_SHARE * stability! * DAY + 1, `a small nudge (${moved / DAY} days)`);
	});

	it("counts a triage miss like any miss", () => {
		const familiar = apply(Array.from({ length: 3 }, (_, i) => ev({ atMs: T0 + i * HOUR }))).state;
		assert.equal(familiar.stage, "familiar");
		const missed = apply([ev({ outcome: "incorrect", missClass: "structural", atMs: T0 + DAY })], familiar).state;
		assert.equal(missed.counts.incorrect, 1);
		assert.equal(missed.counts.overconfidentMisses, 1);
		assert.equal(missed.missClasses.structural, 1);
		assert.equal(missed.stage, "attempted", "a structural, confident miss demotes as usual");
	});

	it("reads the perceptual fluency, its trend, and shows it on the view", () => {
		const times = [16_000, 15_000, 11_000, 9_000];
		const state = apply(times.map((elapsedMs, i) => ev({ elapsedMs, atMs: T0 + i * HOUR }))).state;
		const perceptual = fluency.computePerceptualFluency(state)!;
		assert.equal(perceptual.samples, 4);
		assert.equal(perceptual.medianElapsedMs, 13_000);
		assert.equal(perceptual.trendMs, 10_000 - 15_500, "faster over the samples");
		assert.equal(perceptual.state, "developing");
		assert.equal(fluency.computeFluency(state), null);
		const view = masteryEntityView({ key: KEY, kind: "topic", title: "Kinematics", firstSeenAt: new Date(T0).toISOString(), updatedAt: new Date(T0).toISOString() }, state, T0 + DAY);
		assert.equal(view.perceptualFluency?.samples, 4);
		const plain = masteryEntityView({ key: KEY, kind: "topic", title: "Kinematics", firstSeenAt: new Date(T0).toISOString(), updatedAt: new Date(T0).toISOString() }, engine.emptyMasteryState(KEY), T0);
		assert.ok(!("perceptualFluency" in plain));
	});

	it("keeps the subtype on the stored event and the attempt's evidence", () => {
		const stored = parseMasteryEvent({ ...ev(), triageSubtype: "dead_end" });
		assert.equal(stored?.triageSubtype, "dead_end");
		assert.equal(parseMasteryEvent({ ...ev(), triageSubtype: "nope" })?.triageSubtype, undefined);

		const base: QuestionAttempt = {
			id: "qa_1",
			questionId: "q_t1",
			runId: "run_1",
			mode: "drill",
			at: "2026-11-20T15:00:00.000Z",
			mixedContext: false,
			answer: { kind: "mcq", optionId: "a" },
			outcome: "correct",
			gradedBy: "auto",
			hintsRevealed: 0,
			hintsTotal: 0,
			glossaryReveals: 0,
			elapsedMs: 7_000,
		};
		const item = question("q_t1", { topicId: "t_kin", triage: { subtype: "surface_trap" } });
		assert.equal(masteryDraftOfAttempt(item, base)?.triageSubtype, "surface_trap", "a triage item answered anywhere");
		const plain = { ...item, triage: undefined };
		assert.equal(masteryDraftOfAttempt(plain, base)?.triageSubtype, undefined);
		assert.equal(masteryDraftOfAttempt(plain, { ...base, mode: "triage" })?.triageSubtype, "first_move", "any item in a triage sprint");
	});
});

describe("the triage run mode", () => {
	it("starts a sprint from the bank, records light evidence and reports perceptual metrics", () => {
		const kin = bank.createTopic({ name: "Kinematics" }, deps);
		const opt = bank.createTopic({ name: "Optimization" }, deps);
		const subtypes = ["first_move", "surface_trap", "dead_end"] as const;
		for (let i = 0; i < 6; i++) {
			bank.createQuestion(triageMcq({ stem: `Triage item ${i}`, topicId: i % 2 === 0 ? kin.id : opt.id, triage: { subtype: subtypes[i % 3] } }), deps);
		}
		bank.createQuestion({ ...triageMcq({ stem: "A plain one", topicId: kin.id }), triage: undefined }, deps);

		const run = bank.createRun({ mode: "triage" }, deps).run!;
		assert.equal(run.mode, "triage");
		assert.equal(run.title, "Triage sprint");
		assert.equal(run.feedback, "immediate");
		assert.equal(run.questionIds.length, 6);
		assert.equal(run.mixedContext, true);

		for (const [i, questionId] of run.questionIds.entries()) {
			clock = T0 + (i + 1) * 60_000;
			bank.answerInRun(run.id, { questionId, answer: { kind: "mcq", optionId: i === 5 ? "b" : "a" }, confidence: "certain", hintsRevealed: 0, glossaryReveals: 0, elapsedMs: 14_000 - i * 1_000 }, deps);
		}
		const events = mastery.readMasteryEvents();
		assert.equal(events.length, 6);
		assert.ok(events.every((event) => event.triageSubtype !== undefined));
		const view = mastery.masterySnapshot();
		const state = view.states.get(`topic:${kin.id}`)!;
		assert.notEqual(state.stage, "proficient");
		assert.equal(state.proficientCredit, 0);

		const finished = bank.finishRun(run.id, deps);
		const metrics = finished.report!.triage!;
		assert.equal(metrics.answered, 6);
		assert.equal(metrics.correct, 5);
		assert.ok((metrics.speedDeltaMs ?? 0) < 0, "faster in the second half");

		const chosen = bank.createRun({ mode: "triage", questionIds: [run.questionIds[0], "q_missing"] }, deps).run!;
		assert.deepEqual(chosen.questionIds, [run.questionIds[0]]);
		const scoped = bank.createRun({ mode: "triage", topicIds: [opt.id], subtypes: ["dead_end", "surface_trap"] }, deps).run!;
		assert.ok(scoped.questionIds.length > 0);
		const bankQuestions = new Map(store.readBank().questions.map((q) => [q.id, q]));
		assert.ok(scoped.questionIds.every((id) => bankQuestions.get(id)!.topicId === opt.id && bankQuestions.get(id)!.triage!.subtype !== "first_move"));
	});
});

describe("startTriageSprint and the generator", () => {
	const commitCheck = {
		commitProof: "The structure is a related-rates problem: x² + y² = L² differentiated in time.",
		shortcutCheck: "The stem never names the method.",
		uniquenessCheck: "Only A applies the constraint.",
	};
	const baseInput = { count: 1, kinds: ["mcq" as const], rungMin: 2, rungMax: 3, title: "Triage", contextBody: "Kinematics", links: [], tags: ["triage"], triageSprint: true };

	it("rejects a triage batch item without triage metadata or diagnostic distractors", () => {
		const good = {
			kind: "mcq" as const,
			stem: "Which principle decides the ladder problem?",
			options: [
				{ text: "Related rates", correct: true, explanation: "The constraint ties the rates." },
				{ text: "Energy", correct: false, explanation: "No energy is given.", missClass: "cue" as const },
			],
			triage: { subtype: "first_move" as const, decisionAxis: "principle" as const },
			...commitCheck,
		};
		const ok = worker.validateGeneratedBatch({ questions: [good] }, baseInput);
		assert.ok(ok.ok);
		assert.deepEqual(ok.drafts[0]!.triage, { subtype: "first_move", decisionAxis: "principle" });
		assert.deepEqual(ok.drafts[0]!.tags.slice(0, 2), ["triage", "triage:first_move"]);

		const bare = worker.validateGeneratedBatch({ questions: [{ ...good, triage: undefined }] }, baseInput);
		assert.ok(!bare.ok);
		assert.match(bare.error, /triage item must be mcq with triage.subtype/);
		const undiagnosed = worker.validateGeneratedBatch(
			{ questions: [{ ...good, options: [good.options[0]!, { text: "Energy", correct: false }] }] },
			baseInput,
		);
		assert.ok(!undiagnosed.ok);
		assert.match(undiagnosed.error, /explanation and diagnostic missClass/);
	});

	it("generates triage items when the bank has too few, then sprints from the bank with zero AI calls", async () => {
		const topic = bank.createTopic({ name: "Kinematics" }, deps);
		const seen: Array<{ contextBody: string; kinds: readonly string[]; count: number; triageSprint?: boolean; tags: readonly string[] }> = [];
		const generateBatch = async ({ input }: Parameters<typeof worker.generateQuestionsCommitCheck>[0]): Promise<BankQuestionDraft[]> => {
			seen.push({ contextBody: input.contextBody, kinds: [...input.kinds], count: input.count, ...(input.triageSprint ? { triageSprint: true } : {}), tags: [...input.tags] });
			return Array.from({ length: input.count }, (_, i) => {
				const parsed = parseQuestionDraft({
					...triageMcq({ stem: `Generated triage ${seen.length}.${i + 1}`, triage: { subtype: (["first_move", "surface_trap", "dead_end"] as const)[i % 3] } }),
					origin: "generated",
					...(input.topicId ? { topicId: input.topicId } : {}),
					links: [...input.links],
					tags: [...input.tags],
				});
				assert.ok(parsed.ok);
				return parsed.value;
			});
		};
		const runner = { wait: true, resolveEngine: async () => ({ engine: FAKE_ENGINE }), generateBatch };

		await assert.rejects(gen.startTriageSprint({}, runner), /Not enough triage items yet/);

		const job = await gen.startTriageSprint({ topicIds: [topic.id] }, runner);
		assert.equal(job.kind, "job");
		assert.equal(job.job.totalCreated, 15);
		assert.equal(seen.length, 3, "15 items in batches of up to 6");
		assert.ok(seen[0]!.contextBody.includes("STRUCTURAL TRIAGE SPRINT MODE"));
		assert.ok(seen[0]!.contextBody.includes('"Kinematics"'));
		assert.deepEqual(seen[0]!.kinds, ["mcq"]);
		assert.equal(seen[0]!.triageSprint, true);
		assert.deepEqual(seen[0]!.tags, ["triage"]);
		assert.ok(store.readBank().questions.every((q) => q.topicId === topic.id && q.triage));

		const sprint = await gen.startTriageSprint({ topicIds: [topic.id], size: 10 });
		assert.equal(sprint.kind, "run");
		assert.equal(sprint.count, 10);
		assert.equal(seen.length, 3, "no model call");

		const forced = await gen.startTriageSprint({ topicIds: [topic.id], forceGenerate: true, size: 4 }, runner);
		assert.equal(forced.kind, "job");
		assert.equal(seen.at(-1)!.count, 4);
	});
});
