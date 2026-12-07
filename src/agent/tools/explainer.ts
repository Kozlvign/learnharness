/**
 * explainer: the teacher shows an instant, structured multimodal explanation
 * card (fork feature, docs/multimodal-explainers.md). Teacher only, always on
 * like worked_example. SERVER-SIDE and instant (0s wait): validated content
 * lands in the record as `details`, which the chat card, Side Panel, Study
 * Sheets, Anki export, and Chalkboard Audio read.
 *
 * Uses a flat TypeBox object (with `kind` discriminator + optional kind fields)
 * instead of `anyOf`/`oneOf` so every provider (OpenAI, Anthropic, Gemini,
 * local endpoints) accepts the tool schema cleanly; `explainerProblems` enforces
 * full cross-field invariants and returns actionable retry feedback.
 */
import { Type, type Static } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { invalidInputResult, serverExecute } from "../tool-execute.ts";
import {
	EXPLAINER_KINDS,
	EXPLAINER_TOOL,
	explainerKindLabel,
	explainerProblems,
	parseExplainer,
	type ExplainerData,
} from "../../core/explainer/contract.ts";
import { VARIATION_STAGES } from "../../core/explainer/variation.ts";

const microCheckSchema = Type.Object({
	prompt: Type.String({ description: "One short active micro-check prompt (non-blocking)." }),
	kind: Type.Union([Type.Literal("choice"), Type.Literal("part"), Type.Literal("predict")]),
	options: Type.Optional(Type.Array(Type.String(), { description: "2–3 short choices for choice/predict." })),
	answerIndex: Type.Optional(Type.Integer({ description: "0-based correct index in options." })),
	targetId: Type.Optional(Type.String({ description: "Correct part id for anatomy kind:'part'." })),
	feedback: Type.String({ description: "One sentence shown immediately after the learner taps." }),
});

const storyboardFrameSchema = Type.Object({
	id: Type.Optional(Type.String()),
	headline: Type.String({ description: "Short frame title (3–7 words)." }),
	visual: Type.Object({
		type: Type.Union([Type.Literal("math"), Type.Literal("mermaid"), Type.Literal("code"), Type.Literal("diagram-text")]),
		content: Type.String({ description: "LaTeX math, Mermaid source, code snippet, or structured visual text." }),
		highlight: Type.Optional(Type.String({ description: "Exact substring inside content to spotlight on this frame." })),
	}),
	caption: Type.String({ description: "1–2 short anchor sentences explaining what changed on this frame." }),
	spoken: Type.Optional(Type.String({ description: "Conversational spoken script for Chalkboard Audio (written for the ear, no markdown symbols)." })),
});

const anatomyPartSchema = Type.Object({
	id: Type.String({ description: "Short identifier matching [[id:text]] inside display." }),
	label: Type.String({ description: "Human-readable name of this piece." }),
	role: Type.String({ description: "What this piece does, in one sentence." }),
	concreteExample: Type.String({ description: "Concrete numeric or real-world value." }),
	whatIf: Type.String({ description: "Causal perturbation: what happens if this piece is doubled, zeroed, or flipped." }),
});

const contrastRowSchema = Type.Object({
	dimension: Type.String({ description: "Axis being compared (2–5 words)." }),
	left: Type.String({ description: "Left column entry (e.g. Right / Intuition / Before)." }),
	right: Type.String({ description: "Right column entry (e.g. Common trap / Formal / After)." }),
	whyItMatters: Type.Optional(Type.String({ description: "One short line on why this difference matters." })),
});

const stepperStepSchema = Type.Object({
	label: Type.String({ description: "Short step label." }),
	action: Type.String({ description: "What happens at this step (1 sentence)." }),
	state: Type.Array(Type.Object({
		key: Type.String(),
		value: Type.String(),
		changed: Type.Optional(Type.Boolean({ description: "True when this value changed on this step." })),
	}), { minItems: 1 }),
	note: Type.Optional(Type.String()),
});

const analogyMappingSchema = Type.Object({
	id: Type.Optional(Type.String()),
	concrete: Type.String({ description: "Familiar concrete element." }),
	formal: Type.String({ description: "Target formal/abstract element." }),
	bridge: Type.String({ description: "One sentence explaining why they correspond." }),
});

const sandboxParamSchema = Type.Object({
	id: Type.String({ description: "Variable identifier used in expressions (e.g. a, b, k)." }),
	label: Type.String(),
	min: Type.Number(),
	max: Type.Number(),
	step: Type.Number(),
	initial: Type.Number(),
	unit: Type.Optional(Type.String()),
});

const sandboxSeriesSchema = Type.Object({
	label: Type.String(),
	expr: Type.String({ description: "Safe math expression over param ids (and x for function-plot/reactive-table)." }),
	exprY: Type.Optional(Type.String({ description: "Y-component expression for preset:'vector-2d'." })),
	color: Type.Optional(Type.Union([Type.Literal("primary"), Type.Literal("amber"), Type.Literal("emerald"), Type.Literal("rose")])),
});

const sandboxMissionSchema = Type.Object({
	prompt: Type.String({ description: "10-second discovery mission for the learner." }),
	goalExpr: Type.String({ description: "Boolean math expression over param ids (e.g. abs(b*b - 4*a*c) < 0.25)." }),
	insightOnComplete: Type.String({ description: "One sentence naming the pattern the learner just discovered." }),
	revealParams: Type.Optional(Type.Record(Type.String(), Type.Number())),
});

// Fork, Wave 2 (docs/deep-rigor.md): one minimal variant of a variation set.
const variationItemSchema = Type.Object({
	id: Type.Optional(Type.String()),
	stage: Type.Optional(Type.Union(VARIATION_STAGES.map((s) => Type.Literal(s)), {
		description: "contrast = vary a critical dimension; generalization = vary an irrelevant aspect (the rule holds); fusion = vary two at once. Default contrast.",
	})),
	changedIngredient: Type.String({ description: "The ONE ingredient changed against the base case (everything else frozen)." }),
	variant: Type.String({ description: "The micro-variant shown (short Markdown/LaTeX/code)." }),
	correctChipIndex: Type.Integer({ description: "0-based index in predictionChips of the real effect." }),
	reveal: Type.String({ description: "1–2 dry lines shown right after the tap: why it moved that way." }),
});

export const explainerInputSchema = Type.Object({
	kind: Type.Union(EXPLAINER_KINDS.map((k) => Type.Literal(k)), {
		description: "Format: storyboard (slides/chalkboard), anatomy (clickable formula/code + whatIf), contrast (side-by-side), stepper (state trace), analogy (concrete<->formal + whereItBreaks), puzzle (order/fill), sandbox (instant slider plot/bars/table/vector), or variation (minimal-pair set: frozen base case + 3–5 one-ingredient variants with one-tap predictions).",
	}),
	title: Type.String({ description: "Short title for the card." }),
	core: Type.String({ description: "One-sentence verbal anchor of the core idea (replaces [!IMPORTANT])." }),
	takeaway: Type.Optional(Type.String({ description: "One thing to remember after interacting." })),
	source: Type.Optional(Type.String({ description: "Optional source reference from the learner's material." })),
	microCheck: Type.Optional(microCheckSchema),
	// storyboard
	frames: Type.Optional(Type.Array(storyboardFrameSchema, { description: "For storyboard: 2–6 sequential frames." })),
	// anatomy
	subjectKind: Type.Optional(Type.Union([Type.Literal("formula"), Type.Literal("code"), Type.Literal("concept")])),
	display: Type.Optional(Type.String({ description: "For anatomy: expression/code with [[id:text]] clickable tokens." })),
	parts: Type.Optional(Type.Array(anatomyPartSchema, { description: "For anatomy: 2+ part definitions matching [[id:text]]." })),
	// contrast
	variant: Type.Optional(Type.Union([
		Type.Literal("right-vs-trap"),
		Type.Literal("intuition-vs-formal"),
		Type.Literal("before-vs-after"),
		Type.Literal("compare"),
	])),
	leftLabel: Type.Optional(Type.String()),
	rightLabel: Type.Optional(Type.String()),
	rows: Type.Optional(Type.Array(contrastRowSchema, { description: "For contrast: 2–6 aligned rows." })),
	// stepper
	steps: Type.Optional(Type.Array(stepperStepSchema, { description: "For stepper: 2–8 traced state steps." })),
	// analogy
	concreteTitle: Type.Optional(Type.String()),
	formalTitle: Type.Optional(Type.String()),
	scenario: Type.Optional(Type.String({ description: "For analogy: 1–2 sentences setting up the familiar concrete scene." })),
	mappings: Type.Optional(Type.Array(analogyMappingSchema, { description: "For analogy: 2–6 1-to-1 mappings." })),
	whereItBreaks: Type.Optional(Type.Array(Type.String(), { description: "For analogy (REQUIRED): 1–2 places where the analogy stops holding." })),
	// puzzle
	mode: Type.Optional(Type.Union([Type.Literal("order"), Type.Literal("fill")])),
	prompt: Type.Optional(Type.String({ description: "For puzzle: 1-line task prompt." })),
	items: Type.Optional(Type.Array(Type.Object({ id: Type.Optional(Type.String()), text: Type.String() }), { description: "For puzzle mode:'order': 3–6 items in correct order (UI shuffles)." })),
	template: Type.Optional(Type.String({ description: "For puzzle mode:'fill': text with {{0}}, {{1}} slots." })),
	answers: Type.Optional(Type.Array(Type.String(), { description: "For puzzle mode:'fill': correct chip for each slot." })),
	chips: Type.Optional(Type.Array(Type.String(), { description: "For puzzle mode:'fill': answer chips + 1–2 distractors." })),
	// sandbox
	preset: Type.Optional(Type.Union([
		Type.Literal("function-plot"),
		Type.Literal("proportion-bars"),
		Type.Literal("reactive-table"),
		Type.Literal("vector-2d"),
	])),
	params: Type.Optional(Type.Array(sandboxParamSchema, { description: "For sandbox: 1–3 slider parameters." })),
	series: Type.Optional(Type.Array(sandboxSeriesSchema, { description: "For sandbox: 1–4 plotted/computed series." })),
	xRange: Type.Optional(Type.Array(Type.Number(), { description: "For sandbox: [minX, maxX]." })),
	yRange: Type.Optional(Type.Array(Type.Number(), { description: "For sandbox: [minY, maxY]." })),
	sampleXs: Type.Optional(Type.Array(Type.Number(), { description: "For sandbox reactive-table: sample x values." })),
	liveReadoutTemplate: Type.Optional(Type.String({ description: "For sandbox: plain-language status using {{expr}}." })),
	mission: Type.Optional(sandboxMissionSchema),
	// variation (fork, Wave 2)
	baseCase: Type.Optional(Type.String({ description: "For variation: the frozen base case every variant departs from." })),
	invariantContext: Type.Optional(Type.String({ description: "For variation: what stays fixed across the whole set." })),
	predictionChips: Type.Optional(Type.Array(Type.String(), {
		description: "For variation: 2–5 one-tap prediction chips in the learner's language. Default quantitative set: goes up / goes down / stays the same / flips / the rule breaks; write domain-specific chips when effects are not quantities.",
	})),
	variants: Type.Optional(Type.Array(variationItemSchema, { description: "For variation: 3–5 minimal variants, each changing exactly ONE ingredient." })),
});

export type ExplainerToolInput = Static<typeof explainerInputSchema>;

export const EXPLAINER_DESCRIPTION =
	"Show an instant interactive multimodal explanation card (0s wait) instead of a wall of prose: " +
	"storyboard (step-by-step slides & Chalkboard Audio), anatomy (clickable formula/code pieces with 'what if?'), " +
	"contrast (side-by-side comparison / right-vs-trap), stepper (state trace with changed diffs), " +
	"analogy (clickable concrete<->formal bridge with mandatory whereItBreaks), puzzle (order/fill assembly), " +
	"sandbox (instant slider-driven plot/bars/table/vector with optional discovery mission), " +
	"or variation (minimal-pair set: a frozen base case, then 3–5 variants each changing ONE ingredient; the learner predicts each effect with one tap before the reveal). " +
	"Keep prose outside the card to one short framing line; do not repeat the card in text.";

const show = serverExecute(EXPLAINER_TOOL, explainerInputSchema, (input) => {
	const data = parseExplainer(input) as ExplainerData;
	const label = explainerKindLabel(data.kind);
	return {
		text: `Shown to the learner: ${label} explainer "${data.title}" (${data.kind}). Do not repeat its contents in prose; frame briefly and proceed to the check when ready.`,
		details: data,
	};
});

export const explainerTool: AgentTool<typeof explainerInputSchema> = {
	name: EXPLAINER_TOOL,
	label: EXPLAINER_TOOL,
	description: EXPLAINER_DESCRIPTION,
	parameters: explainerInputSchema,
	execute: async (toolCallId, input, signal) => {
		const problems = explainerProblems(input);
		if (problems.length > 0) return invalidInputResult(EXPLAINER_TOOL, problems);
		return show(toolCallId, input, signal);
	},
};
