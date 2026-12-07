/**
 * Wave 2, milestone 2A (docs/deep-rigor.md): minimal-pair variation sets
 * (`explainer` kind `variation`) and the 90-second productive failure with
 * its contrastive consolidation (PF1) — contract, tool, quiet signal, UI,
 * audit and supervisor. No model.
 */
import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import {
	buildExplainerSignal,
	DEFAULT_VARIATION_CHIPS,
	defaultVariationChips,
	EXPLAINER_KINDS,
	EXPLAINER_TOOL,
	explainerAnkiDraft,
	explainerProblems,
	parseExplainer,
	productiveFailureOf,
	RECAST_KINDS,
	teachTagProblems,
	teachExplainInputObject,
	teachQuizInputObject,
	variationOutcomeLabel,
	type ExplainerInteractionEvent,
	type LhMessage,
	type VariationExplainer,
} from "../src/core/index.ts";
import { auditChat, renderAuditMarkdown } from "../src/core/teaching-audit.ts";
import { pf1ConsolidationOf, superviseClass } from "../src/core/pedagogical-supervisor.ts";
import { pedagogicalSupervisorNote } from "../src/agent/pedagogical-guard.ts";
import { explainerTool } from "../src/agent/tools/explainer.ts";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { ExplainerView } from "../components/explainers/explainer-card.tsx";
import { VariationView, variationOutcomeOf } from "../components/explainers/variation-view.tsx";
import { formatTimebox, ProductiveFailureBanner } from "../components/productive-failure-banner.tsx";

const variationInput = (patch: Record<string, unknown> = {}) => ({
	kind: "variation",
	title: "Step size in gradient descent",
	core: "The step size alone decides whether descent converges, oscillates or diverges.",
	baseCase: "$f(x)=x^2$, start $x_0=1$, step $\\eta=0.1$: $x$ shrinks by 20% per step.",
	invariantContext: "Same function, same starting point.",
	variants: [
		{ stage: "contrast", changedIngredient: "Step doubled to 0.2", variant: "$\\eta=0.2$", correctChipIndex: 1, reveal: "Each step now shrinks x by 40%." },
		{ stage: "contrast", changedIngredient: "Step raised to 1.5", variant: "$\\eta=1.5$", correctChipIndex: 4, reveal: "|1-2η| > 1: the iterates blow up." },
		{ stage: "generalization", changedIngredient: "Start moved to x0 = 5", variant: "$x_0=5$", correctChipIndex: 2, reveal: "The shrink factor does not depend on the start." },
	],
	...patch,
});

describe("variation explainer: contract, validation, Anki", () => {
	it("joins the explainer and recast kinds", () => {
		assert.ok((EXPLAINER_KINDS as readonly string[]).includes("variation"));
		assert.ok((RECAST_KINDS as readonly string[]).includes("variation"));
	});

	it("parses a valid set, defaulting the chips and the stage", () => {
		const parsed = parseExplainer(variationInput({ variants: variationInput().variants.map(({ stage: _stage, ...v }) => v) }));
		assert.ok(parsed && parsed.kind === "variation");
		assert.deepEqual(parsed.predictionChips, [...DEFAULT_VARIATION_CHIPS]);
		assert.equal(parsed.variants.length, 3);
		assert.ok(parsed.variants.every((v) => v.stage === "contrast"));
		assert.deepEqual(parsed.variants.map((v) => v.id), ["v1", "v2", "v3"]);
		assert.deepEqual(explainerProblems(variationInput()), []);
	});

	it("keeps domain chips and localized defaults", () => {
		const parsed = parseExplainer(variationInput({
			predictionChips: ["Still valid", "Breaks"],
			variants: variationInput().variants.map((v) => ({ ...v, correctChipIndex: v.correctChipIndex === 4 ? 1 : 0 })),
		}));
		assert.ok(parsed && parsed.kind === "variation");
		assert.deepEqual(parsed.predictionChips, ["Still valid", "Breaks"]);
		assert.deepEqual(defaultVariationChips("pt-BR"), ["Sobe", "Desce", "Mantém", "Inverte", "A regra quebra"]);
		assert.deepEqual(defaultVariationChips("xx"), [...DEFAULT_VARIATION_CHIPS]);
	});

	it("rejects out-of-range chips, too few variants and repeated ingredients with actionable problems", () => {
		const badIndex = variationInput({ variants: [...variationInput().variants.slice(0, 2), { changedIngredient: "x", variant: "y", correctChipIndex: 9, reveal: "z" }] });
		assert.equal(parseExplainer(badIndex), null);
		assert.ok(explainerProblems(badIndex).some((p) => p.includes("correctChipIndex")));
		const few = variationInput({ variants: variationInput().variants.slice(0, 2) });
		assert.ok(explainerProblems(few).some((p) => p.includes("3–5 variants")));
		const repeated = variationInput({ variants: [...variationInput().variants.slice(0, 2), { ...variationInput().variants[0] }] });
		assert.ok(explainerProblems(repeated).some((p) => p.includes("different single ingredient")));
		assert.ok(explainerProblems(variationInput({ baseCase: "" })).some((p) => p.includes("baseCase")));
		assert.ok(explainerProblems(variationInput({ predictionChips: ["Only one"] })).some((p) => p.includes("2–5 predictionChips")));
	});

	it("drafts an Anki card with the base case on the front and the change table on the back", () => {
		const data = parseExplainer(variationInput())!;
		const draft = explainerAnkiDraft(data);
		assert.ok(draft.front.includes("x_0=1"));
		assert.ok(draft.back.includes("| O que muda | O que acontece |"));
		assert.ok(draft.back.includes("Step raised to 1.5"));
		assert.ok(draft.back.includes("The rule breaks"));
		assert.ok(draft.pitfall.includes("Same function"));
	});

	it("the explainer tool shows a variation card and refuses a broken one", async () => {
		const ok = await explainerTool.execute("tc_var", variationInput() as never, undefined);
		assert.equal((ok.details as VariationExplainer).kind, "variation");
		const bad = await explainerTool.execute("tc_bad", variationInput({ variants: [] }) as never, undefined).catch((error: Error) => error);
		const text = bad instanceof Error ? bad.message : JSON.stringify(bad);
		assert.ok(text.includes("variants"), "the refusal names the variants");
	});
});

describe("variation quiet signal", () => {
	it("reports a finished set with its mispredicted ingredients", () => {
		const label = variationOutcomeLabel("Step size", { correct: 2, total: 3, missed: ["Step raised to 1.5"] });
		const event: ExplainerInteractionEvent = { id: "e1", at: 1, kind: "variation_completed", sourceId: "tc_var", explainerKind: "variation", label, ok: false, attempts: 2 };
		const digest = buildExplainerSignal([event], new Set());
		assert.ok(digest);
		assert.ok(digest.text.includes("Minimal-pair variation set finished"));
		assert.ok(digest.text.includes("missed: Step raised to 1.5"));
		assert.ok(digest.text.includes("Repair the boundary"));
		assert.deepEqual(digest.details.eventIds, ["e1"]);
	});
});

describe("VariationView", () => {
	const saved = new Map<string, unknown>();
	const GLOBALS = ["window", "document", "Element", "HTMLElement", "Node", "CustomEvent", "IS_REACT_ACT_ENVIRONMENT"] as const;
	let page: Document;
	let root: Root | undefined;
	let host: HTMLElement | undefined;

	before(() => {
		const { window, document } = parseHTML("<!doctype html><html><body></body></html>");
		page = document as unknown as Document;
		const next: Record<string, unknown> = {
			window, document, Element: window.Element, HTMLElement: window.HTMLElement, Node: window.Node, CustomEvent: window.CustomEvent,
			IS_REACT_ACT_ENVIRONMENT: true,
		};
		for (const name of GLOBALS) {
			saved.set(name, (globalThis as Record<string, unknown>)[name]);
			(globalThis as Record<string, unknown>)[name] = next[name];
		}
	});
	after(() => {
		for (const name of GLOBALS) (globalThis as Record<string, unknown>)[name] = saved.get(name);
	});
	afterEach(async () => {
		await act(async () => root?.unmount());
		host?.remove();
		root = undefined;
		host = undefined;
	});

	it("renders statically inside the explainer card with the frozen base case and the first variant", () => {
		const html = renderToStaticMarkup(
			<InteractionLayersProvider>
				<ExplainerView data={parseExplainer(variationInput())!} cardKey="tc_var" />
			</InteractionLayersProvider>,
		);
		assert.ok(html.includes('data-explainer-kind="variation"'));
		assert.ok(html.includes('data-testid="variation-base"'));
		assert.ok(html.includes("Base case (frozen)"));
		assert.ok(html.includes('data-testid="variation-variant-0"'));
		assert.ok(!html.includes('data-testid="variation-variant-1"'), "one variant at a time");
		assert.ok(html.includes('data-testid="variation-chip-4"'));
	});

	it("reveals each prediction, stacks the answered variants and reports the outcome once", async () => {
		const data = parseExplainer(variationInput()) as VariationExplainer;
		const outcomes: unknown[] = [];
		host = page.createElement("div") as unknown as HTMLElement;
		page.body.append(host);
		root = createRoot(host);
		await act(async () => root!.render(<VariationView data={data} onComplete={(o) => outcomes.push(o)} />));
		const chip = (n: number) => page.querySelector(`[data-testid="variation-chip-${n}"]`) as unknown as HTMLElement;
		await act(async () => chip(1).click()); // right
		assert.equal(page.querySelector('[data-testid="variation-variant-0"]')!.getAttribute("data-state"), "right");
		await act(async () => chip(0).click()); // wrong (real: the rule breaks)
		assert.equal(page.querySelector('[data-testid="variation-variant-1"]')!.getAttribute("data-state"), "missed");
		assert.ok(page.body.textContent!.includes("you predicted: Goes up"));
		await act(async () => chip(2).click()); // right
		const summary = page.querySelector('[data-testid="variation-summary"]');
		assert.ok(summary?.textContent?.includes("2/3 predictions right"));
		assert.ok(summary?.textContent?.includes("Tripped by: Contrast #2"));
		assert.deepEqual(outcomes, [{ correct: 2, total: 3, missed: ["Step raised to 1.5"] }]);
		assert.deepEqual(variationOutcomeOf(data, [1, 4, 2]), { correct: 3, total: 3, missed: [] });
	});
});

describe("productive failure: schema, validation, banner", () => {
	it("the teach tools declare it; only predictions carry it", () => {
		assert.ok("productiveFailure" in teachQuizInputObject.properties);
		assert.ok("timeboxSec" in teachExplainInputObject.properties);
		assert.deepEqual(teachTagProblems({ type: "predict", intent: "step", productiveFailure: true, timeboxSec: 90 }), []);
		assert.ok(teachTagProblems({ type: "check", intent: "step", rung: 2, productiveFailure: true }).some((p) => p.includes("predictions only")));
		assert.ok(teachTagProblems({ type: "predict", intent: "step", timeboxSec: 60 }).some((p) => p.includes("timeboxSec goes with")));
	});

	it("productiveFailureOf clamps the timebox and ignores checks and old records", () => {
		assert.deepEqual(productiveFailureOf({ type: "predict", productiveFailure: true }), { timeboxSec: 90 });
		assert.deepEqual(productiveFailureOf({ type: "predict", productiveFailure: true, timeboxSec: 600 }), { timeboxSec: 180 });
		assert.deepEqual(productiveFailureOf({ type: "predict", productiveFailure: true, timeboxSec: 5 }), { timeboxSec: 30 });
		assert.equal(productiveFailureOf({ type: "check", productiveFailure: true }), null);
		assert.equal(productiveFailureOf({ type: "predict" }), null);
		assert.equal(productiveFailureOf(null), null);
	});

	it("the banner normalizes the attempt and never offers a submit", () => {
		const html = renderToStaticMarkup(<ProductiveFailureBanner timeboxSec={90} />);
		assert.ok(html.includes("Productive exploration (~1:30)"));
		assert.ok(html.includes("Propose your best hypothesis"));
		assert.ok(html.includes('role="progressbar"'));
		assert.ok(html.includes("Pause bar"));
		assert.ok(!/type="submit"/.test(html));
		assert.equal(formatTimebox(65), "1:05");
	});
});

// ─── PF1: audit and supervisor ──────────────────────────────────────────────

let seq = 0;
const T0 = Date.UTC(2026, 11, 6, 12, 0, 0);
function assistant(at: number, calls: Array<{ id: string; name: string; args: Record<string, unknown> }>, text = ""): LhMessage {
	return {
		id: `a_${++seq}`,
		role: "assistant",
		content: [...(text ? [{ type: "text" as const, text }] : []), ...calls.map((c) => ({ type: "toolCall" as const, id: c.id, name: c.name, arguments: c.args }))],
		api: "faux", provider: "faux", model: "faux-model",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason: calls.length ? "toolUse" : "stop",
		timestamp: at,
	} as unknown as LhMessage;
}
function result(callId: string, tool: string, at: number, details: Record<string, unknown>): LhMessage {
	return { id: `r_${callId}`, role: "toolResult", toolCallId: callId, toolName: tool, content: [{ type: "text", text: "ok" }], details, isError: false, timestamp: at } as unknown as LhMessage;
}
const handoff = (at: number): LhMessage[] => [
	assistant(at, [{ id: "pd", name: "probe_done", args: { summary: "ready" } }]),
	result("pd", "probe_done", at + 1, { ok: true }),
	{ id: `m_${++seq}`, role: "custom", customType: "probe-handoff", content: "", display: true, details: {}, timestamp: at + 2 } as unknown as LhMessage,
];
const contrastArgs = {
	kind: "contrast", title: "Your model vs. the formal one", core: "The missing piece is the limit.", variant: "intuition-vs-formal",
	leftLabel: "Your attempt", rightLabel: "Formal", rows: [{ dimension: "Slope", left: "Two points", right: "A limit" }, { dimension: "Rate", left: "Average", right: "Instant" }],
};
function pfSession(consolidate: boolean): LhMessage[] {
	return [
		...handoff(T0),
		assistant(T0 + 10, [{ id: "pf1", name: "explain", args: { type: "predict", nodeId: "derivative", intent: "step", question: "How would you define speed at an instant?", correctAnswer: "As a limit of average speeds.", productiveFailure: true, timeboxSec: 90 } }], "Antes de qualquer definição:"),
		result("pf1", "explain", T0 + 20, { kind: "explain", text: "Distance over a tiny time.", dontKnow: false, answers: [], answeredAt: new Date(T0 + 20).toISOString() }),
		assistant(
			T0 + 30,
			[
				...(consolidate ? [{ id: "ex1", name: EXPLAINER_TOOL, args: contrastArgs }] : []),
				{ id: "q2", name: "quiz", args: { type: "check", nodeId: "derivative", intent: "step", rung: 2, question: "q", options: ["a", "b"], correctAnswer: "a" } },
			],
			"> [!IMPORTANT]\n> A derivada é o limite das taxas médias.",
		),
		...(consolidate ? [result("ex1", EXPLAINER_TOOL, T0 + 31, contrastArgs)] : []),
	];
}

describe("PF1 consolidation", () => {
	it("the audit flags a productive-failure attempt not consolidated by a contrast", () => {
		const missing = auditChat({ id: "c", title: "Derivadas", messages: pfSession(false) });
		assert.ok(missing.flags.some((f) => f.rule === "PF1"));
		assert.deepEqual(missing.productiveFailure, { attempts: 1, consolidated: 0, pending: 0 });
		const markdown = renderAuditMarkdown(missing, { id: "c", title: "Derivadas", messages: pfSession(false) }, { transcript: true });
		assert.ok(markdown.includes("## Falha produtiva (PF1)"));
		assert.ok(markdown.includes("productiveFailure=true"), "the transcript tags carry it");

		const done = auditChat({ id: "c", title: "Derivadas", messages: pfSession(true) });
		assert.ok(!done.flags.some((f) => f.rule === "PF1"));
		assert.deepEqual(done.productiveFailure, { attempts: 1, consolidated: 1, pending: 0 });
	});

	it("a session without productive failure keeps its report unchanged", () => {
		const plain = auditChat({ id: "c", title: "t", messages: handoff(T0) });
		assert.equal(plain.productiveFailure, undefined);
	});

	it("the supervisor asks for the contrast right after the attempt, and stops once it is shown", () => {
		const answered = pfSession(false).slice(0, 5);
		const report = superviseClass({ messages: answered, nodeTitles: new Map([["derivative", "Derivada"]]) });
		assert.deepEqual(report.pf1Consolidation, { nodeId: "derivative", title: "Derivada" });
		const note = pedagogicalSupervisorNote(report);
		assert.ok(note?.includes("PF1"));
		assert.ok(note?.includes("intuition-vs-formal"));
		assert.equal(pf1ConsolidationOf(pfSession(true), 2), null, "a contrast after the answer consolidated it");
		assert.equal(superviseClass({ messages: handoff(T0) }).pf1Consolidation, undefined);
	});
});
