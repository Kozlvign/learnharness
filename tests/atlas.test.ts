/**
 * Multi-plan Atlas tests (fork, docs/atlas.md): pure DAG invariants, consent
 * folding, teacher tools, cross-plan review validation, compaction-proof memory,
 * server PATCH route, transcript block projection, and multi-plan audit.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import type { LhMessage } from "../src/core/native-messages.ts";

assert.equal(process.env.NODE_ENV, "test");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-atlas-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const { askPurposeProblems } = await import("../src/core/question-core.ts");
const {
	ATLAS_INIT_TOOL,
	ATLAS_MUTATE_TOOL,
	AtlasError,
	activateAtlasPlan,
	addPlanToAtlas,
	atlasConsentOf,
	createAtlas,
	deriveAtlasProgressLh,
	mergeAtlasPlans,
	recordAtlasHandover,
	setAtlasPlanTree,
	splitAtlasPlan,
	unmetPrerequisitesOf,
	upsertAtlasSymbols,
} = await import("../src/core/atlas.ts");
const { atlasContextNote } = await import("../src/core/atlas-context.ts");
const { createTree } = await import("../src/core/plan-tree.ts");
const { atlasBlocksFor } = await import("../src/core/plan-blocks.ts");
const { parseChatInput, inputAppends } = await import("../src/core/input-events.ts");
const { toLlmMessages, nativeInputCause, newAtlasFocusMessage } = await import("../src/core/native-messages.ts");
const { projectView } = await import("../src/core/view.ts");
const { auditChat, renderAuditMarkdown } = await import("../src/core/teaching-audit.ts");
const { atlasTools } = await import("../src/agent/tools/atlas.ts");
const { planTools } = await import("../src/agent/tools/plan.ts");
const { teachQuizToolFor, teachExplainToolFor } = await import("../src/agent/tools.ts");
const { CONVERSATION_TOOL_NAMES, composeInstructions } = await import("../src/agent/teacher-agent.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { patchChatAtlas } = await import("../src/server/atlas.ts");

const T0 = Date.UTC(2026, 10, 30, 20, 0, 0);

function assistant(id: string, at: number, calls: Array<{ id: string; name: string; args: Record<string, unknown> }>, text = ""): LhMessage {
	return {
		id,
		role: "assistant",
		content: [
			...(text ? [{ type: "text" as const, text }] : []),
			...calls.map((c) => ({ type: "toolCall" as const, id: c.id, name: c.name, arguments: c.args })),
		],
		api: "faux",
		provider: "faux",
		model: "faux-model",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason: "toolUse",
		timestamp: at,
	} as unknown as LhMessage;
}

function toolResult(callId: string, toolName: string, at: number, details: Record<string, unknown>, isError = false, text = "ok"): LhMessage {
	return {
		id: `tr_${callId}`,
		role: "toolResult",
		toolCallId: callId,
		toolName,
		content: [{ type: "text", text }],
		details,
		isError,
		timestamp: at,
	} as unknown as LhMessage;
}

function atlasAsk(callId: string, at: number): LhMessage {
	return assistant(`a_${callId}`, at, [
		{
			id: callId,
			name: "ask_user_question",
			args: {
				question: "Posso organizar o livro em múltiplos planos?",
				purpose: "atlas",
				options: [
					{ label: "Aceitar arquitetura", value: "accept" },
					{ label: "Personalizar", value: "customize" },
					{ label: "Manter plano único", value: "single" },
				],
			},
		},
	]);
}

function samplePlans() {
	return [
		{ id: "bridge-algebra", title: "Algebra Bridge", kind: "bridge" as const, depth: "fast" as const, goal: "Manipulate conjugates and rational forms effortlessly" },
		{ id: "limits", title: "Limits & Continuity", kind: "spine" as const, depth: "rigorous" as const, goal: "Limits and continuity feel inevitable", sources: ["Stewart §§2.1–2.8"] },
		{ id: "derivatives", title: "Derivatives", kind: "spine" as const, depth: "standard" as const, goal: "Derivatives arise naturally as local linear approximations", sources: ["Stewart §§3.1–3.9"] },
		{ id: "synthesis", title: "Mixed Synthesis", kind: "synthesis" as const, depth: "rigorous" as const, goal: "Solve untagged multi-chapter problems without method hints" },
	];
}

describe("Multi-plan Atlas core & validation", () => {
	it("creates a valid polymorphic DAG and rejects cycles, self-loops, and duplicates", () => {
		const atlas = createAtlas({
			title: "Stewart Calculus",
			overview: "Bridge algebra, then two core spines plus synthesis.",
			activePlanId: "bridge-algebra",
			plans: samplePlans(),
			edges: [
				{ from: "bridge-algebra", to: "limits", relation: "bridges" },
				{ from: "limits", to: "derivatives", relation: "requires" },
				{ from: "derivatives", to: "synthesis", relation: "synthesizes" },
			],
			symbols: [{ symbol: "ε", meaning: "Target output tolerance > 0", introducedInPlanId: "limits" }],
		});
		assert.equal(atlas.version, 1);
		assert.equal(atlas.plans.length, 4);
		assert.equal(atlas.edges.length, 3);
		assert.equal(atlas.symbols?.length, 1);

		assert.throws(
			() =>
				createAtlas({
					title: "Cyclic",
					overview: "Bad",
					activePlanId: "a",
					plans: [
						{ id: "a", title: "A", kind: "spine", goal: "Goal A" },
						{ id: "b", title: "B", kind: "spine", goal: "Goal B" },
					],
					edges: [
						{ from: "a", to: "b", relation: "requires" },
						{ from: "b", to: "a", relation: "requires" },
					],
				}),
			AtlasError,
		);

		assert.throws(
			() =>
				createAtlas({
					title: "Too small",
					overview: "Only one",
					activePlanId: "a",
					plans: [{ id: "a", title: "A", kind: "spine", goal: "Goal A" }],
				}),
			AtlasError,
		);
	});

	it("supports add, split, merge, activate, handover, symbols, and unmetPrerequisitesOf", () => {
		let atlas = createAtlas({
			title: "Course",
			overview: "Overview",
			activePlanId: "limits",
			plans: samplePlans(),
			edges: [
				{ from: "bridge-algebra", to: "limits", relation: "requires" },
				{ from: "limits", to: "derivatives", relation: "requires" },
			],
		});
		assert.deepEqual(unmetPrerequisitesOf(atlas, "derivatives").map((p) => p.id), ["limits"]);

		atlas = addPlanToAtlas(
			atlas,
			{ id: "formal-proofs", title: "Epsilon-Delta Proofs", kind: "lens", depth: "rigorous", status: "optional", goal: "Construct ε-δ proofs cleanly" },
			[{ from: "limits", to: "formal-proofs", relation: "enriches" }],
		);
		assert.equal(atlas.plans.length, 5);

		atlas = splitAtlasPlan(
			atlas,
			"derivatives",
			[
				{ id: "deriv-rules", title: "Differentiation Rules", kind: "spine", goal: "Rules follow from linearity and limit definition" },
				{ id: "deriv-apps", title: "Optimization & Modeling", kind: "lens", depth: "applied", goal: "Model real rates and extrema" },
			],
			[{ from: "deriv-rules", to: "deriv-apps", relation: "requires" }],
		);
		assert.equal(atlas.plans.some((p) => p.id === "derivatives"), false);
		assert.equal(atlas.edges.some((e) => e.from === "limits" && e.to === "deriv-rules"), true);

		atlas = mergeAtlasPlans(atlas, "deriv-apps", "deriv-rules");
		assert.equal(atlas.plans.some((p) => p.id === "deriv-apps"), false);

		atlas = recordAtlasHandover(
			atlas,
			"limits",
			{ solid: ["one-sided limits"], fragileGaps: ["conjugate-domain"], clicks: ["continuity = limit matches value"], impactOnNext: "compress derivative definition" },
			"consolidated",
		);
		assert.equal(atlas.plans.find((p) => p.id === "limits")?.status, "consolidated");
		assert.deepEqual(unmetPrerequisitesOf(atlas, "deriv-rules"), []);

		atlas = activateAtlasPlan(atlas, "deriv-rules");
		assert.equal(atlas.activePlanId, "deriv-rules");

		atlas = upsertAtlasSymbols(atlas, [{ symbol: "δ", meaning: "Input neighborhood radius > 0" }]);
		assert.equal(atlas.symbols?.length, 1);
	});

	it("keeps a studied plan's map, handover, symbols and progress in the first split replacement", () => {
		let atlas = createAtlas({ title: "Course", overview: "Overview", activePlanId: "limits", plans: samplePlans(), symbols: [{ symbol: "L", meaning: "limit", introducedInPlanId: "limits" }] });
		atlas = setAtlasPlanTree(atlas, "limits", createTree([{ id: "limit-laws", title: "Limit laws" }], []));
		atlas = recordAtlasHandover(atlas, "limits", { solid: ["limits"], fragileGaps: ["one-sided"], clicks: ["local behavior"] });
		const before = structuredClone(atlas);
		const replacements = [
			{ id: "limits-core", title: "Core", kind: "spine" as const, goal: "Core limits" },
			{ id: "limits-proof", title: "Proofs", kind: "lens" as const, goal: "Prove limits" },
		];
		for (const activePlanId of ["limits-core", "limits-proof"]) {
			const split = splitAtlasPlan(atlas, "limits", replacements, [], { activePlanId });
			const first = split.plans.find((p) => p.id === "limits-core")!;
			const second = split.plans.find((p) => p.id === "limits-proof")!;
			assert.deepEqual(first.tree, atlas.plans.find((p) => p.id === "limits")?.tree);
			assert.deepEqual(first.handover?.fragileGaps, ["one-sided"]);
			assert.equal(first.status, activePlanId === first.id ? "active" : "paused");
			assert.equal(second.tree, undefined);
			assert.equal(second.handover, undefined);
			assert.equal(second.status, "seed");
			assert.equal(split.symbols?.[0]?.introducedInPlanId, first.id);
			const messages = [assistant("a_split", T0, [{ id: "q_split", name: "quiz", args: { nodeId: "limit-laws", rung: 4 } }]), toolResult("q_split", "quiz", T0 + 1, { correct: true })];
			assert.equal(deriveAtlasProgressLh(split, messages).get(first.id)?.highestRung, 4);
			assert.deepEqual(deriveAtlasProgressLh(split, messages).get(first.id)?.openGaps, ["one-sided"]);
		}
		assert.deepEqual(atlas, before);
	});

	it("preserves both micro maps, handovers, symbols and recorded progress when merging studied plans", () => {
		let atlas = createAtlas({ title: "Course", overview: "Overview", activePlanId: "derivatives", plans: samplePlans(), symbols: [{ symbol: "d", meaning: "derivative", introducedInPlanId: "derivatives" }] });
		atlas = setAtlasPlanTree(atlas, "limits", createTree([{ id: "lim-intuition", title: "Limits" }], []));
		atlas = setAtlasPlanTree(atlas, "derivatives", createTree([{ id: "secant", title: "Secants" }, { id: "tangent", title: "Tangents" }], [{ from: "secant", to: "tangent" }]));
		atlas = recordAtlasHandover(atlas, "limits", { solid: ["limits"], fragileGaps: ["one-sided"], clicks: ["local behavior"], impactOnNext: "Use limit laws" });
		atlas = recordAtlasHandover(atlas, "derivatives", { solid: ["secants"], fragileGaps: ["quotients"], clicks: ["slope"], impactOnNext: "Practice rates" });
		const before = structuredClone(atlas);
		const merged = mergeAtlasPlans(atlas, "derivatives", "limits");
		const plan = merged.plans.find((p) => p.id === "limits")!;
		assert.deepEqual(plan.tree?.nodes.map((n) => n.id), ["lim-intuition", "secant", "tangent"]);
		assert.deepEqual(plan.tree?.edges, [{ from: "secant", to: "tangent" }]);
		assert.deepEqual(plan.handover?.solid, ["limits", "secants"]);
		assert.deepEqual(plan.handover?.fragileGaps, ["one-sided", "quotients"]);
		assert.deepEqual(plan.handover?.clicks, ["local behavior", "slope"]);
		assert.equal(plan.handover?.impactOnNext, "Use limit laws\nPractice rates");
		assert.equal(merged.symbols?.[0]?.introducedInPlanId, "limits");
		assert.equal(merged.activePlanId, "limits");
		assert.equal(plan.status, "active");
		const messages = [assistant("questions", T0, [
			{ id: "q_limit", name: "quiz", args: { nodeId: "lim-intuition", rung: 3 } },
			{ id: "q_derivative", name: "quiz", args: { nodeId: "secant", rung: 4 } },
		]), toolResult("q_limit", "quiz", T0 + 1, { correct: true }), toolResult("q_derivative", "quiz", T0 + 2, { correct: true })];
		const progress = deriveAtlasProgressLh(merged, messages).get("limits")!;
		assert.equal(progress.questionCount, 2);
		assert.equal(progress.highestRung, 4);
		assert.equal(progress.visitedNodes, 2);
		assert.deepEqual(atlas, before, "merge leaves its input untouched");
	});

	it("retains a studied source when merging into a seed and rejects colliding micro node ids without losing data", () => {
		let atlas = createAtlas({ title: "Course", overview: "Overview", activePlanId: "derivatives", plans: samplePlans() });
		atlas = setAtlasPlanTree(atlas, "derivatives", createTree([{ id: "rate", title: "Rate" }], []));
		atlas = recordAtlasHandover(atlas, "derivatives", { solid: ["rates"], fragileGaps: [], clicks: [] });
		const merged = mergeAtlasPlans(atlas, "derivatives", "limits");
		assert.deepEqual(merged.plans.find((p) => p.id === "limits")?.tree, atlas.plans.find((p) => p.id === "derivatives")?.tree);
		assert.deepEqual(merged.plans.find((p) => p.id === "limits")?.handover?.solid, ["rates"]);
		atlas = setAtlasPlanTree(atlas, "limits", createTree([{ id: "rate", title: "Another rate" }], []));
		const before = structuredClone(atlas);
		assert.throws(() => mergeAtlasPlans(atlas, "derivatives", "limits"), /Cannot merge plan maps: Duplicate node id/);
		assert.deepEqual(atlas, before);
	});

	it("validates ask_user_question purpose='atlas' and folds consent cleanly", () => {
		assert.deepEqual(
			askPurposeProblems({
				purpose: "atlas",
				options: [{ value: "accept" }, { value: "customize" }, { value: "single" }],
			}),
			[],
		);
		assert.ok(
			askPurposeProblems({
				purpose: "atlas",
				options: [{ value: "accept" }, { value: "single" }],
			}).length > 0,
		);

		assert.equal(atlasConsentOf([]).status, "none");
		const pending = [atlasAsk("ask1", T0)];
		assert.equal(atlasConsentOf(pending).status, "pending");

		const customized = [atlasAsk("ask1", T0), toolResult("ask1", "ask_user_question", T0 + 1, { answers: [{ value: "customize" }] })];
		assert.equal(atlasConsentOf(customized).status, "customize");

		const declined = [atlasAsk("ask1", T0), toolResult("ask1", "ask_user_question", T0 + 1, { answers: [{ value: "single" }] })];
		assert.equal(atlasConsentOf(declined).status, "declined");

		const granted = [atlasAsk("ask1", T0), toolResult("ask1", "ask_user_question", T0 + 1, { answers: [{ value: "accept" }] })];
		assert.equal(atlasConsentOf(granted).status, "granted");
		const failedInit = [...granted, toolResult("bad_init", ATLAS_INIT_TOOL, T0 + 2, { ok: false, error: "Invalid plan" })];
		assert.equal(atlasConsentOf(failedInit).status, "granted", "an invalid operation must not consume approval");
		const failedSplit = [...granted, toolResult("bad_split", ATLAS_MUTATE_TOOL, T0 + 2, { ok: false, action: "split_plan" })];
		assert.equal(atlasConsentOf(failedSplit).status, "granted");

		const used = [...granted, toolResult("init1", ATLAS_INIT_TOOL, T0 + 2, { ok: true, consumedConsent: true })];
		assert.equal(atlasConsentOf(used).status, "used");
	});
});

describe("Multi-plan Atlas tools, cross-plan review, compaction-proof memory, API & audit", () => {
	it("enforces consent & title on atlas_init, crystallizes via plan_init, allows cross-plan review, and keeps memory compaction-proof", async () => {
		const chat = chatStore.createChat("Stewart Calculus", undefined, { titleSource: "user" });
		const aTools = atlasTools({ chatId: chat.id, chatStore });
		const pTools = planTools({ chatId: chat.id, chatStore });
		const quiz = teachQuizToolFor({ chatId: chat.id, chatStore });
		const explain = teachExplainToolFor({ chatId: chat.id, chatStore });

		// Refused without atlas consent
		const noConsent = await aTools[ATLAS_INIT_TOOL]!.execute("c0", {
			title: "Stewart",
			overview: "Full book",
			activePlanId: "limits",
			plans: samplePlans(),
		});
		assert.equal((noConsent.details as { ok?: boolean })?.ok, false);

		// Grant consent in transcript
		chatStore.saveMessages(chat.id, [
			atlasAsk("ask_atlas_1", T0),
			toolResult("ask_atlas_1", "ask_user_question", T0 + 1, { answers: [{ value: "accept" }] }),
		]);

		const created = await aTools[ATLAS_INIT_TOOL]!.execute("c1", {
			title: "Stewart Calculus",
			overview: "Bridge + Limits + Derivatives + Synthesis",
			activePlanId: "limits",
			plans: samplePlans(),
			edges: [
				{ from: "bridge-algebra", to: "limits", relation: "requires" },
				{ from: "limits", to: "derivatives", relation: "requires" },
			],
			symbols: [{ symbol: "L", meaning: "Limit value as x approaches a", introducedInPlanId: "limits" }],
		});
		assert.equal((created.details as { ok?: boolean })?.ok, true);

		// Active plan is still a seed -> quiz must be refused with helpful message
		const seedQuiz = await quiz.execute("q0", {
			type: "check",
			nodeId: "lim-def",
			intent: "step",
			rung: 2,
			question: "Q?",
			options: [
				{ label: "A", value: "a", explanation: "Right" },
				{ label: "B", value: "b", explanation: "Wrong" },
			],
			explanation: "Because A",
			correctAnswer: "a",
		});
		assert.equal(seedQuiz.content[0]?.type === "text" && seedQuiz.content[0].text.includes("seed"), true);

		// Crystallize active plan `limits` with plan_init -> mirrors record.tree
		const initLimits = await pTools.plan_init!.execute("p1", {
			mermaid: "graph TD\n  lim-intuition[Limit intuition] --> lim-laws[Limit laws]",
		});
		assert.equal((initLimits.details as { ok?: boolean })?.ok, true);
		const afterLimits = chatStore.getChat(chat.id)!;
		assert.equal(afterLimits.tree?.nodes.length, 2);
		assert.equal(afterLimits.atlas?.plans.find((p) => p.id === "limits")?.status, "active");

		// Switch to `derivatives` (fluid, no consent needed) and crystallize it
		const activated = await aTools[ATLAS_MUTATE_TOOL]!.execute("m1", {
			action: "activate_plan",
			planId: "derivatives",
		});
		assert.equal((activated.details as { ok?: boolean })?.ok, true);
		assert.equal(activated.content[0]?.type === "text" && activated.content[0].text.includes("Non-linear jump"), true);

		const initDeriv = await pTools.plan_init!.execute("p2", {
			mermaid: "graph TD\n  secant-to-tangent[Secant to tangent] --> power-rule[Power rule]",
		});
		assert.equal((initDeriv.details as { ok?: boolean })?.ok, true);

		// Step quiz targeting an earlier plan's node must FAIL
		const badStep = await quiz.execute("q1", {
			type: "check",
			nodeId: "lim-intuition",
			intent: "step",
			rung: 2,
			question: "Q?",
			options: [
				{ label: "A", value: "a", explanation: "Right" },
				{ label: "B", value: "b", explanation: "Wrong" },
			],
			explanation: "Because A",
			correctAnswer: "a",
		});
		assert.equal((badStep.details as { ok?: boolean } | undefined)?.ok !== true && badStep.content[0]?.type === "text" && badStep.content[0].text.includes("matches no node"), true);

		// Cross-plan review targeting an earlier plan's node MUST SUCCEED (A7 / C3)
		const crossReview = await explain.execute("q2", {
			type: "check",
			nodeId: "lim-intuition",
			intent: "review",
			rung: 4,
			question: "Explain why f(a) need not equal the limit as x -> a.",
			correctAnswer: "The limit depends only on values arbitrarily close to a, never on f(a).",
		});
		assert.equal((crossReview.details as { isError?: boolean } | undefined)?.isError, undefined);

		// add_plan requires fresh atlas consent
		const refusedAdd = await aTools[ATLAS_MUTATE_TOOL]!.execute("m2", {
			action: "add_plan",
			plan: { id: "sat-history", title: "History of Calculus", kind: "satellite", goal: "Understand Newton vs Leibniz" },
		});
		assert.equal((refusedAdd.details as { ok?: boolean })?.ok, false);

		// Record handover + set_symbols (fluid)
		const hand = await aTools[ATLAS_MUTATE_TOOL]!.execute("m3", {
			action: "record_handover",
			planId: "limits",
			handover: {
				solid: ["limit existence"],
				fragileGaps: ["one-sided-jump"],
				clicks: ["limit ignores value at point"],
				impactOnNext: "ready for difference quotient",
				nextStatus: "consolidated",
			},
		});
		assert.equal((hand.details as { ok?: boolean })?.ok, true);

		// Compaction-proof <course_atlas> context retains symbols, handovers, and active plan
		const note = atlasContextNote(chatStore.getChat(chat.id)!);
		assert.ok(note);
		assert.ok(note.includes("<course_atlas>"));
		assert.ok(note.includes("Stewart Calculus"));
		assert.ok(note.includes("L = Limit value as x approaches a"));
		assert.ok(note.includes("one-sided-jump"));
		assert.ok(note.includes("secant-to-tangent"));

		// Server PATCH route: silent depth update + focus-plan
		const depthPatch = patchChatAtlas(chat.id, { action: "set-depth", planId: "derivatives", depth: "applied" });
		assert.equal(depthPatch.ok, true);
		assert.equal(chatStore.getChat(chat.id)?.atlas?.plans.find((p) => p.id === "derivatives")?.depth, "applied");

		const focusPatch = patchChatAtlas(chat.id, { action: "focus-plan", planId: "synthesis" });
		assert.equal(focusPatch.ok, true);
		if (focusPatch.ok) {
			assert.equal(focusPatch.body.isSeed, true);
		}

		// parseChatInput & inputAppends for atlas-focus
		const parsedFocus = parseChatInput({ type: "atlas-focus", planId: "synthesis", previousPlanId: "derivatives" });
		assert.equal(parsedFocus.type, "atlas-focus");
		const appended = inputAppends(chatStore.getChat(chat.id)!, parsedFocus);
		const focusMarker = appended.find((m) => m.role === "custom" && m.customType === "atlas-focus");
		assert.ok(focusMarker);
		assert.equal(nativeInputCause(focusMarker, []), "learner");
		assert.ok(toLlmMessages([focusMarker]).length === 1);

		// atlasBlocksFor & projectView
		const atlasNow = chatStore.getChat(chat.id)!.atlas!;
		const initCall = assistant("a_init", T0 + 10, [{ id: "call_init", name: ATLAS_INIT_TOOL, args: { title: atlasNow.title } }]);
		const initRes = toolResult("call_init", ATLAS_INIT_TOOL, T0 + 11, { ok: true, atlas: atlasNow, changeSummary: "Created 4-plan Atlas" });
		const blocks = atlasBlocksFor([], [initCall, initRes], atlasNow);
		assert.equal(blocks.length, 1);
		assert.equal(toLlmMessages(blocks).length, 0); // UI-only marker

		const projected = projectView([initCall, initRes, ...blocks, focusMarker]);
		assert.equal(projected[0]?.parts.some((p) => p.type === "data-atlas-block"), true);
		assert.equal(projected[1]?.parts.some((p) => p.type === "data-atlas-focus"), true);

		// Prompt & tool registry integration
		assert.ok(CONVERSATION_TOOL_NAMES.includes(ATLAS_INIT_TOOL));
		assert.ok(CONVERSATION_TOOL_NAMES.includes(ATLAS_MUTATE_TOOL));
		assert.ok(composeInstructions("teacher").includes("Multi-plan Atlas"));

		// Audit report includes Atlas section & flags A6 when consolidated without handover
		const noHandoverAtlas = setAtlasPlanTree(
			createAtlas({
				title: "Audit Course",
				overview: "Test",
				activePlanId: "p2",
				plans: [
					{ id: "p1", title: "Plan 1", kind: "spine", status: "consolidated", goal: "Goal 1" },
					{ id: "p2", title: "Plan 2", kind: "spine", status: "active", goal: "Goal 2" },
				],
			}),
			"p1",
			createTree([{ id: "n1", title: "Node 1" }], []),
		);
		const auditMessages: LhMessage[] = [
			atlasAsk("a_p", T0),
			toolResult("a_p", "ask_user_question", T0 + 1, { answers: [{ value: "accept" }] }),
			assistant("a_q1", T0 + 2, [{ id: "q_n1", name: "quiz", args: { type: "check", nodeId: "n1", intent: "step", rung: 3, question: "Q1?", options: [{ label: "A", value: "a", explanation: "ok" }, { label: "B", value: "b", explanation: "no" }], explanation: "A", correctAnswer: "a" } }]),
			toolResult("q_n1", "quiz", T0 + 3, { correct: true, confidence: 90 }),
		];
		const progress = deriveAtlasProgressLh(noHandoverAtlas, auditMessages);
		assert.equal(progress.get("p1")?.highestRung, 3);
		assert.equal(progress.get("p1")?.visitedNodes, 1);

		const report = auditChat({ id: "audit-1", title: "Audit Course", atlas: noHandoverAtlas, messages: auditMessages });
		assert.ok(report.atlas);
		assert.equal(report.flags.some((f) => f.rule === "A6"), true);
		const md = renderAuditMarkdown(report, { id: "audit-1", title: "Audit Course", atlas: noHandoverAtlas, messages: auditMessages });
		assert.ok(md.includes("## Atlas e múltiplos planos (A1–A7)"));
	});

	it("ensures newAtlasFocusMessage produces clear non-linear and seed guidance", () => {
		const msg = newAtlasFocusMessage({
			planId: "p3",
			planTitle: "Optimization",
			previousPlanId: "p1",
			previousPlanTitle: "Limits",
			isSeed: true,
			depth: "applied",
			unmetPrerequisites: [{ id: "p2", title: "Derivatives", status: "seed" }],
		});
		assert.ok(msg.content.includes("Non-linear jump"));
		assert.ok(msg.content.includes("Derivatives"));
		assert.ok(msg.content.includes("still a seed"));
	});
});
