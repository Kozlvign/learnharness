import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { ExplainerCard, ExplainerView } from "../components/explainers/explainer-card.tsx";
import type { ExplainerData } from "../src/core/index.ts";

function renderHtml(node: React.ReactNode): string {
	return renderToStaticMarkup(
		<InteractionLayersProvider>
			{node}
		</InteractionLayersProvider>,
	);
}

describe("multimodal explainer UI cards (all 7 formats)", () => {
	it("renders streaming pending state without spoiling hidden content", () => {
		const html = renderHtml(
			<ExplainerCard part={{ type: "tool-explainer", state: "input-streaming", toolCallId: "tc_stream" }} />,
		);
		assert.ok(html.includes('data-testid="explainer-pending"'));
	});

	it("renders Storyboard with Chalkboard Audio button and beat tabs", () => {
		const data: ExplainerData = {
			kind: "storyboard",
			title: "Derivative Intuition",
			core: "Zooming in on a smooth curve makes it look like a straight line.",
			frames: [
				{ id: "f1", headline: "Secant slope", visual: { type: "math", content: "\\frac{f(x+h)-f(x)}{h}" }, caption: "Start with two points.", spoken: "Start with two points on the curve." },
				{ id: "f2", headline: "Shrink h", visual: { type: "math", content: "\\lim_{h\\to 0}" }, caption: "Let h approach zero." },
			],
			microCheck: { prompt: "What happens to the secant as h -> 0?", kind: "predict", options: ["Becomes tangent", "Becomes vertical"], answerIndex: 0, feedback: "It approaches the tangent line." },
		};
		const html = renderHtml(<ExplainerView data={data} cardKey="sb1" />);
		assert.ok(html.includes('data-testid="explainer-storyboard"'));
		assert.ok(html.includes('data-testid="chalkboard-play-toggle"'));
		assert.ok(html.includes('data-testid="explainer-micro-check"'));
	});

	it("renders Anatomy with clickable tokens and What-If perturbation", () => {
		const data: ExplainerData = {
			kind: "anatomy",
			title: "Ohm's Law",
			core: "Current is voltage divided by resistance.",
			subjectKind: "formula",
			display: "[[I:I]] = [[V:V]] / [[R:R]]",
			parts: [
				{ id: "I", label: "Current", role: "Charge flow per second", concreteExample: "2 A", whatIf: "Doubles when V doubles." },
				{ id: "V", label: "Voltage", role: "Electrical push", concreteExample: "10 V", whatIf: "Zero V means zero current." },
				{ id: "R", label: "Resistance", role: "Opposition to flow", concreteExample: "5 Ω", whatIf: "Doubling R halves current." },
			],
		};
		const html = renderHtml(<ExplainerView data={data} cardKey="an1" />);
		assert.ok(html.includes('data-testid="explainer-anatomy"'));
		assert.ok(html.includes('data-testid="anatomy-token-I"'));
		assert.ok(html.includes("What if it changes?"));
	});

	it("renders Contrast, Stepper, Analogy (with whereItBreaks), Puzzle, and Sandbox", () => {
		const contrast: ExplainerData = {
			kind: "contrast",
			title: "Correlation vs Causation",
			core: "Moving together does not mean one causes the other.",
			variant: "right-vs-trap",
			leftLabel: "Right",
			rightLabel: "Common trap",
			rows: [
				{ dimension: "Evidence", left: "Controlled intervention", right: "Co-occurring trend" },
				{ dimension: "Confounders", left: "Ruled out", right: "Ignored" },
			],
		};
		assert.ok(renderHtml(<ExplainerView data={contrast} cardKey="c1" />).includes('data-testid="explainer-contrast"'));

		const stepper: ExplainerData = {
			kind: "stepper",
			title: "Swap variables",
			core: "A temporary variable preserves the overwritten value.",
			steps: [
				{ label: "Save a", action: "Copy a into tmp.", state: [{ key: "a", value: "3" }, { key: "tmp", value: "3", changed: true }] },
				{ label: "Assign", action: "Set a = b.", state: [{ key: "a", value: "7", changed: true }, { key: "tmp", value: "3" }] },
			],
		};
		assert.ok(renderHtml(<ExplainerView data={stepper} cardKey="st1" />).includes('data-testid="explainer-stepper"'));

		const analogy: ExplainerData = {
			kind: "analogy",
			title: "RAM vs Disk",
			core: "RAM is fast workspace; disk is long-term storage.",
			concreteTitle: "Desk & Cabinet",
			formalTitle: "RAM & SSD",
			scenario: "You work on papers spread on a desk and file them in a cabinet.",
			mappings: [
				{ id: "1", concrete: "Desk surface", formal: "RAM", bridge: "Fast immediate access." },
				{ id: "2", concrete: "Filing cabinet", formal: "SSD", bridge: "Large persistent storage." },
			],
			whereItBreaks: ["RAM loses everything when power turns off; a real desk keeps papers overnight."],
		};
		const analogyHtml = renderHtml(<ExplainerView data={analogy} cardKey="al1" />);
		assert.ok(analogyHtml.includes('data-testid="analogy-where-it-breaks"'));
		assert.ok(analogyHtml.includes("loses everything when power turns off"));

		const puzzle: ExplainerData = {
			kind: "puzzle",
			title: "Proof order",
			core: "Put the three proof moves in logical order.",
			mode: "order",
			prompt: "Arrange from assumption to contradiction.",
			items: [
				{ id: "1", text: "Assume √2 = a/b in lowest terms." },
				{ id: "2", text: "Show a² = 2b², so a is even." },
				{ id: "3", text: "Deduce b is also even, contradicting lowest terms." },
			],
		};
		assert.ok(renderHtml(<ExplainerView data={puzzle} cardKey="pz1" />).includes('data-testid="explainer-puzzle-order"'));

		const sandbox: ExplainerData = {
			kind: "sandbox",
			title: "Slope explorer",
			core: "Changing m tilts the line around the y-intercept.",
			preset: "function-plot",
			params: [{ id: "m", label: "Slope m", min: -3, max: 3, step: 0.5, initial: 1 }],
			series: [{ label: "y = m·x", expr: "m * x" }],
			liveReadoutTemplate: "Current slope is {{m}}.",
			mission: { prompt: "Make the line horizontal.", goalExpr: "abs(m) < 0.01", insightOnComplete: "Zero slope means y never changes." },
		};
		const sandboxHtml = renderHtml(<ExplainerView data={sandbox} cardKey="sbx1" />);
		assert.ok(sandboxHtml.includes('data-testid="explainer-sandbox"'));
		assert.ok(sandboxHtml.includes("Current slope is 1."));
	});
});
