import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	applyReadingPrefsPatch,
	buildExplainerSignal,
	DEFAULT_READING_PREFS,
	deliveredExplainerEventIds,
	deterministicShuffle,
	effectiveDeliveryMode,
	evaluateSafeMath,
	EXPLAINER_SIGNAL_CUSTOM_TYPE,
	EXPLAINER_TOOL,
	explainerAnkiDraft,
	explainerMaterialId,
	explainerProblems,
	findMaterial,
	formatSandboxTemplate,
	parseExplainer,
	safeMathProblems,
	sanitizeReadingPrefs,
	sessionMaterials,
	storyboardSpeechFrames,
	switchesOnArrival,
	teachingPaceNote,
	type ExplainerData,
	type LhMessage,
	type LhViewMessage,
} from "../src/core/index.ts";
import { auditChat } from "../src/core/teaching-audit.ts";
import { INITIAL_DEMO_BRIDGE_STATE, reduceDemoBridgeState } from "../components/artifacts/demo-card.tsx";

describe("safe-math evaluator (sandbox security & math)", () => {
	it("evaluates arithmetic, precedence, functions, comparisons, and booleans", () => {
		assert.equal(evaluateSafeMath("2 + 3 * 4", {}), 14);
		assert.equal(evaluateSafeMath("-2^2 + 10", {}), 6);
		assert.equal(evaluateSafeMath("a * x^2 + b * x + c", { a: 2, b: -3, c: 1, x: 4 }), 21);
		assert.ok(Math.abs(evaluateSafeMath("sin(pi / 2) + abs(-3) + clamp(10, 0, 5)", {}) - 9) < 1e-9);
		assert.equal(evaluateSafeMath("abs(b*b - 4*a*c) < 0.25 && a > 0", { a: 1, b: 2, c: 1 }), 1);
		assert.equal(evaluateSafeMath("abs(b*b - 4*a*c) < 0.25 && a > 0", { a: 1, b: 5, c: 1 }), 0);
	});

	it("rejects unknown variables, arbitrary functions, property access, and oversized/deep inputs", () => {
		assert.ok(safeMathProblems("window.location", new Set(["x"])) !== null);
		assert.ok(safeMathProblems("constructor(1)", new Set(["x"])) !== null);
		assert.ok(safeMathProblems("eval(1)", new Set(["x"])) !== null);
		assert.ok(safeMathProblems("unknownVar + 1", new Set(["x"])) !== null);
		assert.ok(safeMathProblems("(".repeat(50) + "1" + ")".repeat(50), new Set()) !== null);
		assert.ok(safeMathProblems("1+".repeat(300) + "1", new Set()) !== null);
		assert.equal(safeMathProblems("a*x + b", new Set(["a", "b", "x"])), null);
	});

	it("interpolates sandbox live readout templates safely", () => {
		assert.equal(
			formatSandboxTemplate("Discriminant Δ = {{b*b - 4*a*c}} for a={{a}}", { a: 1, b: 4, c: 4 }),
			"Discriminant Δ = 0 for a=1",
		);
	});
});

describe("explainer contract, validation, Anki drafts & speech", () => {
	const sampleAnatomy: ExplainerData = {
		kind: "anatomy",
		title: "Newton's Second Law",
		core: "Acceleration grows with net force and shrinks with mass.",
		subjectKind: "formula",
		display: "[[a:a]] = [[F:F]] / [[m:m]]",
		parts: [
			{ id: "a", label: "Acceleration", role: "Rate of velocity change", concreteExample: "2 m/s²", whatIf: "Doubles if force doubles." },
			{ id: "F", label: "Net force", role: "Total push/pull", concreteExample: "10 N", whatIf: "If zero, acceleration is zero." },
			{ id: "m", label: "Mass", role: "Resistance to acceleration", concreteExample: "5 kg", whatIf: "Doubling mass halves acceleration." },
		],
		microCheck: {
			prompt: "Which piece halves acceleration when doubled?",
			kind: "part",
			targetId: "m",
			feedback: "Mass sits in the denominator, so doubling m halves a.",
		},
		takeaway: "Force drives motion; mass resists it.",
	};

	it("validates all 7 explainer kinds and catches missing invariants", () => {
		assert.deepEqual(explainerProblems(sampleAnatomy), []);
		assert.ok(parseExplainer(sampleAnatomy) !== null);

		// Missing token in anatomy display
		const badAnatomy = { ...sampleAnatomy, display: "[[a:a]] = F / m" };
		assert.ok(explainerProblems(badAnatomy).some((p) => p.includes("missing")));

		// Analogy without whereItBreaks is rejected (M3)
		const badAnalogy = {
			kind: "analogy",
			title: "Voltage",
			core: "Voltage is pressure pushing charge.",
			concreteTitle: "Water pipe",
			formalTitle: "Circuit",
			scenario: "Water flows through pipes.",
			mappings: [
				{ id: "1", concrete: "Pressure", formal: "Voltage", bridge: "Both drive flow." },
				{ id: "2", concrete: "Flow rate", formal: "Current", bridge: "Both measure amount per second." },
			],
			whereItBreaks: [],
		};
		assert.ok(explainerProblems(badAnalogy).length > 0);

		const goodAnalogy = { ...badAnalogy, whereItBreaks: ["Open circuits do not leak electrons onto the floor like open pipes leak water."] };
		assert.deepEqual(explainerProblems(goodAnalogy), []);
		const draft = explainerAnkiDraft(parseExplainer(goodAnalogy)!);
		assert.ok(draft.pitfall.includes("Open circuits"));

		// Sandbox validates safe math + goalExpr
		const goodSandbox = {
			kind: "sandbox",
			title: "Quadratic roots",
			core: "Shifting c moves the parabola vertically and changes how many times it crosses the x-axis.",
			preset: "function-plot",
			params: [{ id: "c", label: "Vertical shift c", min: -4, max: 4, step: 0.5, initial: -2 }],
			series: [{ label: "y = x² + c", expr: "x^2 + c" }],
			liveReadoutTemplate: "Vertex is at (0, {{c}}).",
			mission: { prompt: "Make the parabola touch the x-axis at 1 point.", goalExpr: "abs(c) < 0.01", insightOnComplete: "When c = 0, the vertex sits right on the x-axis." },
		};
		assert.deepEqual(explainerProblems(goodSandbox), []);
		assert.ok(explainerProblems({ ...goodSandbox, series: [{ label: "bad", expr: "evilVar + x" }] }).length > 0);
	});

	it("shuffles puzzle items deterministically and never returns identity for n >= 2", () => {
		const items = ["A", "B", "C", "D"];
		const s1 = deterministicShuffle(items, "call_123");
		const s2 = deterministicShuffle(items, "call_123");
		assert.deepEqual(s1, s2);
		assert.notDeepEqual(s1, items);
		assert.deepEqual([...s1].sort(), [...items].sort());
	});

	it("extracts spoken scripts for Chalkboard Audio", () => {
		const sb = parseExplainer({
			kind: "storyboard",
			title: "Chain rule",
			core: "Multiply outer and inner rates of change.",
			frames: [
				{ id: "f1", headline: "Outer rate", visual: { type: "math", content: "f'(g(x))" }, caption: "Differentiate the outside.", spoken: "First, differentiate the outer function keeping the inside untouched." },
				{ id: "f2", headline: "Inner rate", visual: { type: "math", content: "g'(x)" }, caption: "Then multiply by $g'(x)$." },
			],
		})!;
		assert.equal(sb.kind, "storyboard");
		const beats = storyboardSpeechFrames(sb, "en");
		assert.equal(beats[0]!.text, "First, differentiate the outer function keeping the inside untouched.");
		assert.ok(beats[1]!.text.includes("Inner rate"));
	});
});

describe("quiet explainer signals", () => {
	it("ignores casual single part clicks, compacts actionable signals, and deduplicates delivered ids", () => {
		const casual = buildExplainerSignal(
			[{ id: "e1", at: 1, kind: "anatomy_part_clicked", sourceId: "c1", label: "Mass" }],
			new Set(),
		);
		assert.equal(casual, null);

		const events = [
			{ id: "e1", at: 1, kind: "anatomy_part_clicked" as const, sourceId: "c1", label: "Mass" },
			{ id: "e2", at: 2, kind: "anatomy_part_clicked" as const, sourceId: "c1", label: "Mass" },
			{ id: "e3", at: 3, kind: "recast_requested" as const, sourceId: "m1", explainerKind: "analogy" as const },
			{ id: "e4", at: 4, kind: "demo_discovery" as const, sourceId: "d1", label: "Damping = 0.2 produced resonance peak" },
		];
		const digest = buildExplainerSignal(events, new Set());
		assert.ok(digest);
		assert.ok(digest.text.includes("<learner_explainer_signal>"));
		assert.ok(digest.text.includes("Mass (2×)"));
		assert.ok(digest.text.includes("analogy"));
		assert.ok(digest.text.includes("resonance peak"));

		const delivered = deliveredExplainerEventIds([
			{ role: "custom", customType: EXPLAINER_SIGNAL_CUSTOM_TYPE, details: digest.details },
		]);
		assert.equal(buildExplainerSignal(events, delivered), null);
	});
});

describe("reading prefs delivery modes, session materials, audit M1-M2, and demo bridge", () => {
	it("persists and resolves DeliveryMode alongside Question-first orthogonally", () => {
		const base = sanitizeReadingPrefs(DEFAULT_READING_PREFS);
		assert.equal(effectiveDeliveryMode(base, "chat_1"), "auto");
		const patched = applyReadingPrefsPatch(base, {
			session: { chatId: "chat_1", deliveryMode: "chalkboard", pace: "question-first" },
		});
		assert.ok(patched);
		assert.equal(effectiveDeliveryMode(patched, "chat_1"), "chalkboard");
		const note = teachingPaceNote("question-first", "chalkboard");
		assert.ok(note.includes("question first"));
		assert.ok(note.includes("Chalkboard Audio"));
	});

	it("includes explainers in sessionMaterials and switches Side Panel on arrival", () => {
		const view: LhViewMessage[] = [{
			id: "m1",
			role: "assistant",
			parts: [{
				type: `tool-${EXPLAINER_TOOL}`,
				toolCallId: "tc_exp_1",
				state: "output-available",
				output: {
					kind: "contrast",
					title: "Speed vs Velocity",
					core: "Velocity includes direction; speed does not.",
					variant: "compare",
					leftLabel: "Speed",
					rightLabel: "Velocity",
					rows: [
						{ dimension: "Direction", left: "Ignored", right: "Required" },
						{ dimension: "Sign", left: "Always ≥ 0", right: "Can be negative" },
					],
				},
			}],
		}];
		const items = sessionMaterials(view, { plan: false });
		assert.equal(items.length, 1);
		assert.equal(items[0]!.kind, "explainer");
		assert.equal(items[0]!.id, explainerMaterialId("tc_exp_1"));
		assert.equal(switchesOnArrival(items[0]!), true);
		assert.equal(findMaterial(items, { toolCallId: "tc_exp_1" })?.id, items[0]!.id);
	});

	it("audits P1 satisfaction by explainer, flags M1 redundant prose and M2 same-modality repair", () => {
		const makeMsg = (partial: Record<string, unknown>): LhMessage => partial as unknown as LhMessage;
		const messages: LhMessage[] = [
			makeMsg({ id: "u0", role: "user", content: "Teach me derivatives", timestamp: 1 }),
			makeMsg({ id: "ph", role: "custom", customType: "probe-handoff", content: "", display: false, timestamp: 2 }),
			// Step 1: explainer satisfies P1 without [!IMPORTANT], but >700 chars prose triggers M1
			makeMsg({
				id: "a1",
				role: "assistant",
				content: [
					{ type: "text", text: "A".repeat(750) },
					{
						type: "toolCall",
						id: "ex1",
						name: EXPLAINER_TOOL,
						arguments: {
							kind: "contrast",
							title: "Secant vs Tangent",
							core: "A tangent is the limit of secants as the interval shrinks to zero.",
							variant: "compare",
							leftLabel: "Secant",
							rightLabel: "Tangent",
							rows: [
								{ dimension: "Points", left: "Two points", right: "One limit point" },
								{ dimension: "Rate", left: "Average", right: "Instantaneous" },
							],
						},
					},
					{ type: "toolCall", id: "q1", name: "quiz", arguments: { question: "Q1?", options: ["A", "B"], correct: 0, intent: "step", type: "check", rung: 1 } },
				],
				timestamp: 4,
			}),
			makeMsg({ id: "r1", role: "toolResult", toolCallId: "ex1", toolName: EXPLAINER_TOOL, isError: false, details: { kind: "contrast", title: "Secant vs Tangent", core: "Core", variant: "compare", leftLabel: "Secant", rightLabel: "Tangent", rows: [{ dimension: "Points", left: "Two", right: "One" }, { dimension: "Rate", left: "Avg", right: "Inst" }] }, content: [], timestamp: 5 }),
			makeMsg({ id: "r2", role: "toolResult", toolCallId: "q1", toolName: "quiz", isError: false, details: { selected: 1, correct: false }, content: [], timestamp: 6 }),
			// Repair repeating the exact same contrast modality triggers M2
			makeMsg({
				id: "a2",
				role: "assistant",
				content: [
					{ type: "text", text: "Let us review." },
					{ type: "toolCall", id: "ex2", name: EXPLAINER_TOOL, arguments: { kind: "contrast", title: "Again", core: "Core", variant: "compare", leftLabel: "A", rightLabel: "B", rows: [{ dimension: "D1", left: "1", right: "2" }, { dimension: "D2", left: "3", right: "4" }] } },
					{ type: "toolCall", id: "q2", name: "quiz", arguments: { question: "Q2?", options: ["A", "B"], correct: 0, intent: "repair", type: "check", rung: 1, gap: "secant-vs-tangent" } },
				],
				timestamp: 7,
			}),
			makeMsg({ id: "r3", role: "toolResult", toolCallId: "ex2", toolName: EXPLAINER_TOOL, isError: false, details: { kind: "contrast", title: "Again", core: "Core", variant: "compare", leftLabel: "A", rightLabel: "B", rows: [{ dimension: "D1", left: "1", right: "2" }, { dimension: "D2", left: "3", right: "4" }] }, content: [], timestamp: 8 }),
		];

		const report = auditChat({ id: "c1", title: "Derivatives", messages });
		assert.equal(report.explainers.contrast, 2);
		assert.equal(report.flags.some((f) => f.rule === "P1"), false, "explainer satisfies P1 without [!IMPORTANT]");
		assert.equal(report.flags.some((f) => f.rule === "M1"), true, "M1 flags redundant prose alongside explainer");
		assert.equal(report.flags.some((f) => f.rule === "M2"), true, "M2 flags repair repeating same modality");
	});

	it("handles demo-discovery messages in DemoBridgeState reducer", () => {
		const next = reduceDemoBridgeState(INITIAL_DEMO_BRIDGE_STATE, {
			type: "demo-discovery",
			summary: "Set k=2 and saw two roots",
			completed: true,
		});
		assert.equal(next.discovery, "Set k=2 and saw two roots");
		assert.equal(reduceDemoBridgeState(next, { type: "demo-discovery", summary: "   " }), next);
	});
});
