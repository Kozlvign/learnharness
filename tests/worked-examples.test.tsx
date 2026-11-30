/**
 * Worked examples (fork feature, docs/worked-examples.md): the teacher's
 * worked_example tool, its card with the steps hidden at first (never
 * shown while the call streams), the shared progress between the card and
 * its side panel copy, the Materials list, the Markdown export and the side
 * conversation's lesson document.
 */
import React, { act } from "react";
import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import type { LhViewMessage, LhViewPart } from "../src/core/index.ts";
import { parseWorkedExample, WORKED_EXAMPLE_TOOL } from "../src/core/worked-example.ts";
import { toolActivityLabel } from "../src/core/pending.ts";
import { sessionMarkdown, workedExampleMarkdown } from "../src/core/session-markdown.ts";
import { sideChatLessonDocument } from "../src/core/side-chat.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import { workedExampleTool } from "../src/agent/tools/worked-example.ts";
import { CONVERSATION_TOOL_NAMES } from "../src/agent/teacher-agent.ts";
import { artifactRenderers } from "../components/artifacts/index.ts";
import { WorkedExampleCard, WorkedExampleView } from "../components/artifacts/worked-example-card.tsx";
import { WorkedExampleRevealProvider } from "../components/worked-example.tsx";
import { ToolPartRenderer } from "../components/plugin-renderers.tsx";
import { SidePanel, type SidePanelHandle } from "../components/side-panel.tsx";
import { CLOSED_SIDE_PANEL } from "../components/side-panel-state.ts";
import { findMaterial, materialFallbackLabel, materialKindLabel, sessionMaterials, switchesOnArrival } from "../components/session-materials.ts";

const EXAMPLE = {
	title: "A reta por (2, 3)",
	source: "Stewart 1.1, Example 2, p. 12",
	problem: "Ache a reta por $(2, 3)$ com $m = -\\tfrac12$.",
	steps: [
		{ label: "Substitua o ponto", detail: "$y - 3 = m(x - 2)$, porque o ponto é $(x_1, y_1)$." },
		{ label: "Substitua a inclinação", detail: "$y - 3 = -\\tfrac12(x - 2)$.\nPronto." },
	],
	takeaway: "O ponto entra com sinal trocado.",
};

const render = (element: React.ReactElement) => parseHTML(`<html><body>${renderToStaticMarkup(element)}</body></html>`).document;
const q = (doc: { querySelector(s: string): Element | null }, id: string) => doc.querySelector(`[data-testid="${id}"]`);
const part = (over: Partial<LhViewPart> = {}) => ({ type: `tool-${WORKED_EXAMPLE_TOOL}`, state: "output-available", toolCallId: "we1", input: EXAMPLE, output: EXAMPLE, ...over });

// ─── the shape ──────────────────────────────────────────────────────────────

describe("worked example shape", () => {
	it("parses defensively and keeps the source", () => {
		assert.deepEqual(parseWorkedExample(EXAMPLE), EXAMPLE);
		assert.deepEqual(parseWorkedExample({ title: " ", source: "", problem: "P", steps: [{ label: "L", detail: "D" }, { label: "", detail: "x" }, "bad"], takeaway: "" }), {
			problem: "P", steps: [{ label: "L", detail: "D" }],
		});
		assert.equal(parseWorkedExample({ problem: "P", steps: [] }), null);
		assert.equal(parseWorkedExample({ problem: " ", steps: [{ label: "L", detail: "D" }] }), null);
		assert.equal(parseWorkedExample(null), null);
	});
});

// ─── the tool ───────────────────────────────────────────────────────────────

describe("the worked_example tool", () => {
	it("records the trimmed example and confirms it in one line", async () => {
		const result = await workedExampleTool.execute("we1", {
			title: "  A reta  ", source: " ", problem: " P ", steps: [{ label: " Faça ", detail: " isto " }, { label: "Depois", detail: "aquilo" }], takeaway: "",
		});
		assert.equal(result.isError, undefined);
		assert.deepEqual(result.details, { title: "A reta", problem: "P", steps: [{ label: "Faça", detail: "isto" }, { label: "Depois", detail: "aquilo" }] });
		const text = result.content.find((c) => c.type === "text");
		assert.ok(text && text.type === "text");
		assert.match(text.text, /^Shown to the learner: worked example "A reta", 2 steps\. Its steps start hidden/);
	});

	it("refuses a blank problem or a step without its label or detail, so the model can retry", async () => {
		const result = await workedExampleTool.execute("we2", { problem: " ", steps: [{ label: "L", detail: " " }] });
		assert.equal(result.isError, true);
		const text = result.content.find((c) => c.type === "text");
		assert.ok(text && text.type === "text");
		assert.match(text.text, /Invalid tool input for tool "worked_example"[\s\S]*problem is empty[\s\S]*steps\[0\] needs both a label and a detail/);
	});

	it("is a reserved conversation tool with its own activity label", () => {
		assert.ok((CONVERSATION_TOOL_NAMES as readonly string[]).includes(WORKED_EXAMPLE_TOOL));
		assert.equal(toolActivityLabel(WORKED_EXAMPLE_TOOL), "Writing a worked example…");
		assert.equal((workedExampleTool.parameters.properties.steps as { minItems?: number }).minItems, 1);
	});
});

// ─── the card ───────────────────────────────────────────────────────────────

describe("the worked example card", () => {
	it("is the registry's renderer for worked_example parts", () => {
		assert.equal(artifactRenderers[WORKED_EXAMPLE_TOOL], WorkedExampleCard);
	});

	it("starts with the problem and every step hidden", () => {
		const doc = render(<WorkedExampleCard part={part()} />);
		const card = q(doc, "worked-example-card")!;
		assert.match(card.textContent!, /Ache a reta por/);
		assert.match(q(doc, "worked-example-source")!.textContent!, /Stewart 1\.1, Example 2, p\. 12/);
		assert.equal(doc.querySelectorAll('[data-testid="worked-example-step"]').length, 0);
		assert.doesNotMatch(card.textContent!, /Substitua o ponto|porque o ponto/, "no step shows before the learner asks");
		assert.equal(q(doc, "worked-example-takeaway"), null);
		assert.equal(q(doc, "worked-example-progress")!.textContent, "0 / 2 steps");
		assert.ok(q(doc, "worked-example-show-all"));
		assert.ok(q(doc, "worked-example-hint"));
		assert.ok(q(doc, "worked-example-reveal-next"));
		assert.equal(q(doc, "open-in-side-panel"), null, "no side panel outside a session");
		assert.ok(card.querySelector('[data-lh-i18n="off"]'), "the teacher's content is never translated");
	});

	it("never shows the solution while the call streams, nor on failure", () => {
		for (const streaming of [<WorkedExampleCard key="card" part={part({ state: "input-streaming", output: undefined })} />, <ToolPartRenderer key="renderer" part={part({ state: "input-streaming", output: undefined }) as LhViewPart} />]) {
			const doc = render(streaming);
			assert.ok(q(doc, "worked-example-pending"));
			assert.equal(q(doc, "live-tool-card"), null, "the live input card would show the streaming arguments");
			assert.doesNotMatch(doc.body.textContent!, /Ache a reta|Substitua/);
		}
		const failed = render(<WorkedExampleCard part={part({ state: "output-error", output: undefined })} />);
		assert.match(q(failed, "worked-example-failed")!.textContent!, /could not be shown/);
		assert.doesNotMatch(failed.body.textContent!, /Substitua/);
		const unreadable = render(<WorkedExampleCard part={part({ output: { problem: "P" } })} />);
		assert.match(q(unreadable, "worked-example-failed")!.textContent!, /could not be displayed/);
	});
});

describe("the worked example card, mounted", () => {
	const saved = new Map<string, unknown>();
	const GLOBALS = ["window", "document", "Element", "HTMLElement", "Node", "CustomEvent", "IS_REACT_ACT_ENVIRONMENT"] as const;
	let root: Root | undefined;
	let host: HTMLElement | undefined;
	let page: Document;

	before(() => {
		const { window, document } = parseHTML("<!doctype html><html><body></body></html>");
		page = document as unknown as Document;
		const next: Record<string, unknown> = {
			window, document, Element: window.Element, HTMLElement: window.HTMLElement, Node: window.Node, CustomEvent: window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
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

	async function mount(element: React.ReactElement) {
		host = page.createElement("div") as unknown as HTMLElement;
		page.body.append(host);
		root = createRoot(host);
		await act(async () => root!.render(element));
	}
	const click = async (element: Element | null) => {
		assert.ok(element);
		await act(async () => (element as HTMLElement).click());
	};
	const inCard = (n: number, id: string) => page.querySelectorAll('[data-testid="worked-example-card"]')[n]!.querySelector(`[data-testid="${id}"]`);
	const stepsIn = (n: number) => page.querySelectorAll('[data-testid="worked-example-card"]')[n]!.querySelectorAll('[data-testid="worked-example-step"]').length;

	it("reveals a hint, then the step, then the takeaway after the last one", async () => {
		await mount(<WorkedExampleView example={EXAMPLE} toolCallId="we1" />);
		await click(inCard(0, "worked-example-hint"));
		assert.match(inCard(0, "worked-example-step-hint")!.textContent!, /Substitua o ponto/);
		assert.doesNotMatch(inCard(0, "worked-example-step-hint")!.textContent!, /porque/);
		await click(inCard(0, "worked-example-reveal-next"));
		assert.equal(stepsIn(0), 1);
		assert.equal(inCard(0, "worked-example-progress")!.textContent, "1 / 2 steps");
		assert.equal(inCard(0, "worked-example-takeaway"), null);
		await click(inCard(0, "worked-example-reveal-next"));
		assert.equal(stepsIn(0), 2);
		assert.match(inCard(0, "worked-example-takeaway")!.textContent!, /sinal trocado/);
		assert.equal(inCard(0, "worked-example-reveal-row"), null);
		await click(inCard(0, "worked-example-hide-steps"));
		assert.equal(stepsIn(0), 0, "Hide steps starts the reveal over");
		await click(inCard(0, "worked-example-show-all"));
		assert.equal(stepsIn(0), 2);
	});

	it("shares its progress with the side panel's copy inside a session", async () => {
		await mount(
			<WorkedExampleRevealProvider>
				<WorkedExampleView example={EXAMPLE} toolCallId="we1" />
				<WorkedExampleView example={EXAMPLE} toolCallId="we1" />
				<WorkedExampleView example={EXAMPLE} toolCallId="we_other" />
			</WorkedExampleRevealProvider>,
		);
		await click(inCard(0, "worked-example-reveal-next"));
		assert.equal(stepsIn(1), 1, "the same example, the same progress");
		await click(inCard(1, "worked-example-hint"));
		assert.ok(inCard(0, "worked-example-step-hint"));
		assert.equal(stepsIn(2), 0, "another example keeps its own");
	});

	it("keeps each copy's own progress outside a session", async () => {
		await mount(<><WorkedExampleView example={EXAMPLE} toolCallId="we1" /><WorkedExampleView example={EXAMPLE} toolCallId="we1" /></>);
		await click(inCard(0, "worked-example-reveal-next"));
		assert.equal(stepsIn(0), 1);
		assert.equal(stepsIn(1), 0);
	});
});

// ─── the Materials list and the side panel ──────────────────────────────────

describe("worked examples in the Materials list", () => {
	const MESSAGES: LhViewMessage[] = [
		{ id: "a1", role: "assistant", parts: [
			{ type: "text", text: "Vamos a um exemplo." },
			part() as LhViewPart,
			part({ toolCallId: "we_streaming", state: "input-streaming", output: undefined }) as LhViewPart,
			part({ toolCallId: "we_failed", state: "output-error", output: undefined }) as LhViewPart,
			part({ toolCallId: "we2", output: { problem: "Sem título", steps: [{ label: "L", detail: "D" }] } }) as LhViewPart,
		] },
	];
	const items = sessionMaterials(MESSAGES, { plan: false });

	it("lists the delivered examples only, named by title or number, without switching an open panel", () => {
		assert.deepEqual(items.map((item) => [item.kind, item.id]), [
			["worked-example", "material:example:we1"],
			["worked-example", "material:example:we2"],
		]);
		assert.equal(items[0]!.title, "A reta por (2, 3)");
		assert.equal(materialFallbackLabel(items[1]!), "Worked example 2");
		assert.equal(materialKindLabel(items[0]!), "Worked example");
		assert.equal(switchesOnArrival(items[0]!), false);
		assert.equal(findMaterial(items, { toolCallId: "we2" }), items[1]);
	});

	it("shows the example in the side panel, hidden at first and without Open in side panel", () => {
		const browsable = items;
		const panel: SidePanelHandle = {
			ready: true,
			state: { ...CLOSED_SIDE_PANEL, open: true, selectedId: "material:example:we1" },
			width: 480,
			browsable,
			current: browsable[0]!,
			toggle() {}, close() {}, select() {}, setTab() {}, resize() {}, commitWidth() {},
		};
		const doc = render(<SidePanel panel={panel} items={items} onShowInChat={() => {}} onOpenPlan={() => {}} />);
		assert.ok(doc.querySelector('[data-testid="side-panel-body"] [data-testid="worked-example-card"]'));
		assert.equal(doc.querySelectorAll('[data-testid="worked-example-step"]').length, 0);
		assert.equal(q(doc, "open-in-side-panel"), null);
		assert.match(q(doc, "side-panel-selector")!.textContent!, /A reta por \(2, 3\)/);
	});
});

// ─── the Markdown export and the side conversation ──────────────────────────

function call(id: string, args: unknown): LhMessage {
	return {
		id: `a_${id}`, role: "assistant", content: [{ type: "text", text: "Vamos a um exemplo." }, { type: "toolCall", id, name: WORKED_EXAMPLE_TOOL, arguments: args }],
		api: "openai-completions", provider: "openrouter", model: "test", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, stopReason: "toolUse", timestamp: 1,
	} as never;
}
function shown(id: string, details: unknown, isError = false): LhMessage {
	return { id: `r_${id}`, role: "toolResult", toolCallId: id, toolName: WORKED_EXAMPLE_TOOL, content: [{ type: "text", text: "Shown" }], details, isError, timestamp: 2 } as never;
}

describe("worked examples in Markdown", () => {
	it("writes the whole example, multi-line work kept inside its step", () => {
		assert.equal(workedExampleMarkdown(EXAMPLE), [
			"**A reta por (2, 3)**",
			"*Source: Stewart 1.1, Example 2, p. 12*",
			"**Problem.** Ache a reta por $(2, 3)$ com $m = -\\tfrac12$.",
			"1. **Substitua o ponto** — $y - 3 = m(x - 2)$, porque o ponto é $(x_1, y_1)$.\n2. **Substitua a inclinação** — $y - 3 = -\\tfrac12(x - 2)$.\n    Pronto.",
			"**Takeaway.** O ponto entra com sinal trocado.",
		].join("\n\n"));
	});

	it("exports a delivered example, and nothing for a refused one", () => {
		const markdown = sessionMarkdown([call("we1", EXAMPLE), shown("we1", EXAMPLE), call("we2", { problem: "REFUSED", steps: [] }), shown("we2", null, true)], { anchors: false });
		assert.match(markdown, /### Worked example\n\n\*\*A reta por \(2, 3\)\*\*/);
		assert.match(markdown, /2\. \*\*Substitua a inclinação\*\*/);
		assert.doesNotMatch(markdown, /REFUSED/);
	});

	it("gives the side conversation the whole example", () => {
		const doc = sideChatLessonDocument([call("we1", EXAMPLE), shown("we1", EXAMPLE)]);
		assert.match(doc, /### Teacher\n\nVamos a um exemplo\./);
		assert.match(doc, /### Worked example[\s\S]*1\. \*\*Substitua o ponto\*\*[\s\S]*Takeaway/);
	});
});
