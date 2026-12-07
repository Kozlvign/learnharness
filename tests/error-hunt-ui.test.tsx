/**
 * Wave 2, milestone 2C UI tests: ErrorHuntPicker, ErrorHuntSolver (/questions),
 * and ErrorHuntCard (Teaching answered card). No model.
 */
import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import type { ErrorHuntPick, ErrorHuntSpec, QuestionRecord } from "../src/core/index.ts";
import { ErrorHuntPicker } from "../components/questions/error-hunt-picker.tsx";
import { ErrorHuntSolver, errorHuntNextStep } from "../components/questions/error-hunt-solver.tsx";
import { ErrorHuntCard } from "../components/artifacts/error-hunt-card.tsx";

const flawedSpec: ErrorHuntSpec = {
	claim: "If x^2 = x then x = 1",
	lines: [
		{ id: "L1", content: "Start from x^2 = x." },
		{ id: "L2", content: "Divide both sides by x to get x = 1." },
		{ id: "L3", content: "Hence x = 1." },
	],
	isSolid: false,
	firstBreakIndex: 1,
	faultCategory: "silent-hypothesis",
	breakExplanation: "Dividing by x drops x = 0.",
	minimalCounterexample: "x = 0",
	minimalRepair: "Factor x(x - 1) = 0",
	cleanVersion: "Rewrite x^2 - x = 0 as x(x - 1) = 0, giving x = 0 or x = 1.",
};

const bankQuestion: QuestionRecord = {
	id: "q_ui_1",
	kind: "error_hunt",
	origin: "manual",
	stem: flawedSpec.claim,
	errorHunt: flawedSpec,
	hints: [],
	topicId: "t_alg",
	links: [],
	tags: [],
	rung: 5,
	flagged: false,
	archived: false,
	createdAt: "2026-12-06T00:00:00.000Z",
	updatedAt: "2026-12-06T00:00:00.000Z",
};

let prevDom: Record<string, unknown> = {};
const roots: Root[] = [];

before(() => {
	const dom = parseHTML("<!doctype html><html><body></body></html>");
	prevDom = {
		window: globalThis.window,
		document: globalThis.document,
		HTMLElement: globalThis.HTMLElement,
		Node: globalThis.Node,
	};
	Object.assign(globalThis, {
		IS_REACT_ACT_ENVIRONMENT: true,
		window: dom.window,
		document: dom.document,
		HTMLElement: dom.window.HTMLElement,
		Node: dom.window.Node,
	});
});

afterEach(() => {
	while (roots.length > 0) {
		const root = roots.pop()!;
		act(() => root.unmount());
	}
	document.body.innerHTML = "";
});

after(() => {
	Object.assign(globalThis, prevDom);
});

describe("error hunt UI: picker, bank solver & answered card", () => {
	it("lets the learner click a line, choose fault category, or declare solid", () => {
		let latest: ErrorHuntPick | null = null;
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		roots.push(root);

		function Harness() {
			const [pick, setPick] = React.useState<ErrorHuntPick | null>(null);
			return (
				<ErrorHuntPicker
					lines={flawedSpec.lines}
					pick={pick}
					onPick={(next) => {
						latest = next;
						setPick(next);
					}}
					md={(t) => <span>{t}</span>}
				/>
			);
		}

		act(() => root.render(<Harness />));
		const line1 = container.querySelector('[data-testid="error-hunt-line-1"]') as HTMLElement;
		assert.ok(line1);
		act(() => line1.click());
		assert.deepEqual(latest, { kind: "line", index: 1 });

		const cat = container.querySelector('[data-testid="error-hunt-category-silent-hypothesis"]') as HTMLElement;
		assert.ok(cat);
		act(() => cat.click());
		assert.deepEqual(latest, { kind: "line", index: 1, category: "silent-hypothesis" });

		const solidBtn = container.querySelector('[data-testid="error-hunt-solid"]') as HTMLElement;
		act(() => solidBtn.click());
		assert.deepEqual(latest, { kind: "solid" });
	});

	it("renders non-blocking familiar+ stage note and reveals the clean version in ErrorHuntSolver", () => {
		assert.equal(errorHuntNextStep(bankQuestion, { huntPick: { kind: "line", index: 1, category: "silent-hypothesis" }, huntCounterexample: "x=0" }), "compare");
		assert.equal(errorHuntNextStep(bankQuestion, { huntPick: { kind: "solid" } }), "submit");

		const preRevealHtml = renderToStaticMarkup(
			<ErrorHuntSolver
				question={bankQuestion}
				state={{ huntPick: { kind: "line", index: 1, category: "silent-hypothesis" }, huntCounterexample: "x=0", solutionShown: false }}
				onChange={() => {}}
				examPending={false}
				stage="attempted"
			/>,
		);
		assert.ok(preRevealHtml.includes("error-hunt-stage-note"));
		assert.ok(preRevealHtml.includes("error-hunt-counterexample"));

		const revealedHtml = renderToStaticMarkup(
			<ErrorHuntSolver
				question={bankQuestion}
				state={{ huntPick: { kind: "line", index: 1, category: "silent-hypothesis" }, huntCounterexample: "x=0", solutionShown: true }}
				onChange={() => {}}
				examPending={false}
				stage="familiar"
			/>,
		);
		assert.ok(revealedHtml.includes("error-hunt-clean-version"));
		assert.ok(revealedHtml.includes("Solid / repaired version"));
		assert.ok(revealedHtml.includes("x(x - 1) = 0"));
	});

	it("renders ErrorHuntCard with the clean version prominently displayed", () => {
		const html = renderToStaticMarkup(
			<ErrorHuntCard
				input={{
					claim: flawedSpec.claim,
					lines: flawedSpec.lines.map((l) => l.content),
					isSolid: flawedSpec.isSolid,
					firstBreakIndex: flawedSpec.firstBreakIndex,
					faultCategory: flawedSpec.faultCategory,
					breakExplanation: flawedSpec.breakExplanation,
					minimalCounterexample: flawedSpec.minimalCounterexample,
					minimalRepair: flawedSpec.minimalRepair,
					cleanVersion: flawedSpec.cleanVersion,
				}}
				answer={{
					kind: "explain",
					tool: "error_hunt",
					questionText: flawedSpec.claim,
					dontKnow: false,
					answers: [],
					text: "x = 0",
					errorHunt: {
						pick: { kind: "line", index: 1, category: "silent-hypothesis" },
						pickLabel: "L2",
						isSolid: false,
						outcome: "correct",
						located: true,
						categoryCorrect: true,
						needsOpenGrade: true,
					},
					answeredAt: "2026-12-06T12:00:00.000Z",
				}}
			/>,
		);
		assert.ok(html.includes("Error hunt"));
		assert.ok(html.includes("error-hunt-clean-version"));
		assert.ok(html.includes("Solid / repaired version"));
		assert.ok(html.includes("x(x - 1) = 0"));
	});
});
