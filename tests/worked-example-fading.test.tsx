/**
 * Wave 1 — worked examples' fading and subgoals (fork feature,
 * docs/worked-examples.md, "Fading and subgoals"): the shape and the tool's
 * checks, the subgoal groups and faded steps, the scaffold for a mastery
 * level and its `<learner_mastery>` line, the text and Markdown renderings
 * (unchanged for plain examples), the explainer signal, the audit (WE1),
 * and the mounted card: faded steps, telemetry and the tab's storage.
 */
import React, { act } from "react";
import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { formatWorkedExampleText, parseWorkedExample, WORKED_EXAMPLE_TOOL, type WorkedExampleData } from "../src/core/worked-example.ts";
import {
	effectiveFadingMode,
	fadedStepIndexes,
	groupWorkedExampleSubgoals,
	workedExampleScaffoldFor,
	workedExampleScaffoldLine,
	type WorkedExampleScaffoldInput,
} from "../src/core/worked-example-fading.ts";
import { workedExampleMarkdown } from "../src/core/session-markdown.ts";
import { buildExplainerSignal, type ExplainerInteractionEvent } from "../src/core/explainer/signals.ts";
import { auditChat, renderAuditMarkdown, type AuditRecord } from "../src/core/teaching-audit.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import { masteryContextNote } from "../src/core/mastery/context.ts";
import { emptyMasteryState } from "../src/core/mastery/engine.ts";
import { DEFAULT_FSRS_CALIBRATION } from "../src/core/mastery/fsrs.ts";
import { masteryEntityView } from "../src/core/mastery/views.ts";
import type { MasteryEntityState } from "../src/core/mastery/contract.ts";
import { createWorkedExampleTool, workedExampleProblems, workedExampleTool, type WorkedExampleInput } from "../src/agent/tools/worked-example.ts";
import { WorkedExampleView } from "../components/artifacts/worked-example-card.tsx";
import { WorkedExampleRevealProvider, workedExampleStorageKey } from "../components/worked-example.tsx";
import { ExplainerSessionProvider } from "../components/explainers/api.ts";

const PLAIN: WorkedExampleData = {
	title: "Linha",
	problem: "Ache a reta.",
	steps: [
		{ label: "Ponto", detail: "Use o ponto." },
		{ label: "Inclinação", detail: "Use $m$." },
	],
	takeaway: "Sinal trocado.",
};

const FADED: WorkedExampleData = {
	title: "Regra da cadeia",
	problem: "Derive $\\sin(x^2)$.",
	steps: [
		{ label: "Identifique a externa", detail: "$\\sin u$", subgoal: "Decompor" },
		{ label: "Identifique a interna", detail: "$u = x^2$", subgoal: "Decompor" },
		{ label: "Derive a externa", detail: "$\\cos u$", subgoal: "Derivar e multiplicar", faded: true, prompt: "Qual a derivada de $\\sin u$?", choices: ["$\\cos u$", "$-\\cos u$"], correctChoiceIndex: 0 },
		{ label: "Multiplique", detail: "$2x\\cos(x^2)$", subgoal: "Derivar e multiplicar", faded: true, prompt: "Monte o produto." },
	],
	fadingMode: "backward",
	nodeId: "chain-rule",
	takeaway: "De fora para dentro.",
};

// ─── the shape and the tool ─────────────────────────────────────────────────

describe("fading: the shape and the tool", () => {
	it("parses a plain example unchanged and keeps well-formed fading fields only", () => {
		assert.deepEqual(parseWorkedExample(PLAIN), PLAIN);
		assert.deepEqual(parseWorkedExample(FADED), FADED);
		const sloppy = parseWorkedExample({
			problem: "P",
			fadingMode: "sideways",
			fadedCount: 0,
			steps: [{ label: "L", detail: "D", faded: "yes", choices: ["a"], correctChoiceIndex: 0, subgoal: " " }],
		});
		assert.deepEqual(sloppy, { problem: "P", steps: [{ label: "L", detail: "D" }] });
		assert.deepEqual(parseWorkedExample({ problem: "P", steps: [{ label: "L", detail: "D", choices: ["a", "b"], correctChoiceIndex: 2 }] })?.steps[0], { label: "L", detail: "D" });
	});

	it("refuses unsound fading and accepts the sound one", () => {
		const base = { problem: "P", steps: [{ label: "A", detail: "a" }, { label: "B", detail: "b" }] } as WorkedExampleInput;
		assert.deepEqual(workedExampleProblems({ ...base, ...FADED } as WorkedExampleInput), []);
		assert.match(workedExampleProblems({ ...base, fadingMode: "targeted" }).join(" "), /mark the bottleneck step faded/);
		assert.match(workedExampleProblems({ ...base, fadingMode: "backward", fadedCount: 2 }).join(" "), /at most 1/);
		assert.match(workedExampleProblems({ ...base, steps: base.steps.map((step) => ({ ...step, faded: true })) }).join(" "), /keep at least one step worked/);
		assert.match(workedExampleProblems({ ...base, steps: [{ label: "A", detail: "a", faded: true, choices: ["x", "y"] }, base.steps[1]!] }).join(" "), /correctChoiceIndex must point/);
		assert.match(workedExampleProblems({ ...base, fadingMode: "full", steps: [{ label: "A", detail: "a", faded: true }, base.steps[1]!] }).join(" "), /fadingMode is full/);
	});

	it("stores the fading and, with a scaffold reader, the prescription", async () => {
		const plain = await workedExampleTool.execute("we_plain", PLAIN as WorkedExampleInput, undefined);
		assert.deepEqual(plain.details, PLAIN, "a plain example's record is unchanged");
		const tool = createWorkedExampleTool({ scaffoldOf: (nodeId) => (nodeId === "chain-rule" ? { nodeId, scaffold: "backward" } : null) });
		const result = await tool.execute("we_faded", FADED as WorkedExampleInput, undefined);
		assert.deepEqual(result.details, { ...FADED, prescribed: { nodeId: "chain-rule", scaffold: "backward" } });
		assert.match((result.content[0] as { text: string }).text, /2 faded steps for the learner to complete first/);
	});
});

// ─── subgoals, faded steps and the scaffold ─────────────────────────────────

describe("fading: subgoals, faded steps and the scaffold", () => {
	it("groups consecutive steps by subgoal", () => {
		const groups = groupWorkedExampleSubgoals(FADED.steps);
		assert.deepEqual(groups.map((group) => [group.subgoal, group.steps.map((s) => s.index)]), [["Decompor", [0, 1]], ["Derivar e multiplicar", [2, 3]]]);
		assert.deepEqual(groupWorkedExampleSubgoals(PLAIN.steps).map((group) => group.subgoal), [null]);
	});

	it("fades the marked steps, else the last ones under backward, never every step", () => {
		assert.deepEqual(fadedStepIndexes(FADED), [2, 3]);
		assert.deepEqual(fadedStepIndexes({ ...FADED, fadingMode: "full" }), []);
		const four = Array.from({ length: 4 }, (_, i) => ({ label: `S${i}`, detail: "d" }));
		assert.deepEqual(fadedStepIndexes({ steps: four, fadingMode: "backward" }), [2, 3], "two from four steps on");
		assert.deepEqual(fadedStepIndexes({ steps: four.slice(0, 3), fadingMode: "backward" }), [2]);
		assert.deepEqual(fadedStepIndexes({ steps: four, fadingMode: "backward", fadedCount: 9 }), [1, 2, 3], "the first step stays worked");
		assert.deepEqual(fadedStepIndexes({ steps: four, fadingMode: "targeted" }), []);
		assert.equal(effectiveFadingMode(PLAIN), "full");
		assert.equal(effectiveFadingMode(FADED), "backward");
	});

	const level = (patch: Partial<WorkedExampleScaffoldInput>): WorkedExampleScaffoldInput => ({
		stage: "familiar",
		peakStage: "familiar",
		regressedAt: null,
		openGaps: [],
		fluency: null,
		...patch,
	});

	it("prescribes by level: full, backward, targeted or skip (expertise reversal)", () => {
		assert.equal(workedExampleScaffoldFor(level({ stage: "not_started", peakStage: "not_started" })), "full");
		assert.equal(workedExampleScaffoldFor(level({ stage: "attempted", peakStage: "attempted" })), "full");
		assert.equal(workedExampleScaffoldFor(level({})), "backward");
		const fluency = (state: "labored" | "developing" | "automatic") => ({ state, ratio: 1, medianElapsedMs: 1000, samples: 3, isFundamental: false, directDependents: 0, transitiveDependents: 0 });
		assert.equal(workedExampleScaffoldFor(level({ stage: "proficient", peakStage: "proficient", fluency: fluency("labored") })), "targeted");
		assert.equal(workedExampleScaffoldFor(level({ stage: "proficient", peakStage: "proficient", fluency: fluency("automatic") })), "skip");
		assert.equal(workedExampleScaffoldFor(level({ stage: "proficient", peakStage: "proficient", fluency: fluency("developing") })), "backward");
		assert.equal(workedExampleScaffoldFor(level({ stage: "proficient", peakStage: "proficient", fluency: fluency("automatic"), openGaps: ["g"] })), "full", "a gap brings the full example back");
		assert.equal(workedExampleScaffoldFor(level({ stage: "familiar", peakStage: "mastered", regressedAt: "2026-11-01T00:00:00.000Z" })), "full", "so does a slip");
		assert.equal(workedExampleScaffoldFor(level({ stage: "mastered", peakStage: "mastered" })), "skip");
		assert.match(workedExampleScaffoldLine("chain-rule", level({})), /^- \[node: chain-rule\] familiar → backward-faded worked_example/);
	});

	it("tells the tutor the active node's scaffold, only when it is not a full example", () => {
		const nowMs = Date.parse("2026-11-02T10:00:00.000Z");
		const state = (stage: MasteryEntityState["stage"]): MasteryEntityState => ({ ...emptyMasteryState(`plan:c:n`), stage, peakStage: stage, lastGradedAt: "2026-11-02T09:00:00.000Z" });
		const overview = (stage: MasteryEntityState["stage"]) => ({
			generatedAt: new Date(nowMs).toISOString(),
			eventCount: 1,
			counts: {
				plan: { not_started: 0, attempted: 0, familiar: 1, proficient: 0, mastered: 0 },
				graph: { not_started: 0, attempted: 0, familiar: 0, proficient: 0, mastered: 0 },
				topic: { not_started: 0, attempted: 0, familiar: 0, proficient: 0, mastered: 0 },
			},
			freshness: { fresh: 0, aging: 0, due: 0 },
			entities: [masteryEntityView({ key: "plan:c:n", kind: "plan", title: "Cadeia", chatId: "c", nodeId: "n", firstSeenAt: "", updatedAt: "" }, state(stage), nowMs)],
			rootCauses: [],
			calibration: DEFAULT_FSRS_CALIBRATION,
		});
		const note = masteryContextNote(overview("familiar"), { mode: "teach", chatId: "c", activeNodeId: "n" });
		assert.ok(note?.includes("Active node scaffolding"), note);
		assert.ok(note?.includes("- [node: n] familiar → backward-faded worked_example"), note);
		assert.equal(masteryContextNote(overview("attempted"), { mode: "teach", chatId: "c", activeNodeId: "n" }), undefined, "a full example is the default: no line");
		assert.equal(masteryContextNote(overview("familiar"), { mode: "teach", chatId: "c" }), undefined, "no active node, no line");
	});
});

// ─── renderings and signals ─────────────────────────────────────────────────

describe("fading: renderings and signals", () => {
	it("renders a plain example exactly as before and shows subgoals when present", () => {
		assert.equal(formatWorkedExampleText(PLAIN), "[Worked example: Linha]\nProblem: Ache a reta.\nSteps:\n1. Ponto: Use o ponto.\n2. Inclinação: Use $m$.\nTakeaway: Sinal trocado.");
		assert.equal(workedExampleMarkdown(PLAIN), "**Linha**\n\n**Problem.** Ache a reta.\n\n1. **Ponto** — Use o ponto.\n2. **Inclinação** — Use $m$.\n\n**Takeaway.** Sinal trocado.");
		const text = formatWorkedExampleText(FADED);
		assert.match(text, /Steps:\nSubgoal: Decompor\n1\. Identifique a externa/);
		assert.match(text, /2\. Identifique a interna: \$u = x\^2\$\nSubgoal: Derivar e multiplicar\n3\./);
		const markdown = workedExampleMarkdown(FADED);
		assert.match(markdown, /\*Subgoal: Decompor\*\n\n1\. \*\*Identifique a externa\*\*/);
		assert.match(markdown, /\*Subgoal: Derivar e multiplicar\*\n\n3\. \*\*Derive a externa\*\*/);
	});

	it("tells the tutor what the learner did with each example's faded steps", () => {
		const events: ExplainerInteractionEvent[] = [
			{ id: "e1", at: 1, kind: "worked_example_step_completed", sourceId: "we1", label: "Regra da cadeia · step 3", ok: true },
			{ id: "e2", at: 2, kind: "worked_example_step_revealed", sourceId: "we1", label: "Regra da cadeia · step 4 (direct reveal)", ok: false },
			{ id: "e3", at: 3, kind: "worked_example_step_completed", sourceId: "we2", label: "Outro · step 2", ok: false },
			{ id: "e4", at: 4, kind: "worked_example_all_revealed", sourceId: "we2", label: "Outro" },
		];
		const signal = buildExplainerSignal(events, new Set())!;
		assert.ok(signal.text.includes('- Worked example "Regra da cadeia": completed 1 faded step on their own; revealed 1 faded step without attempting.'), signal.text);
		assert.ok(signal.text.includes('- Worked example "Outro": 1 only partly or with a wrong choice; opened every step at once.'), signal.text);
		assert.deepEqual(signal.details.workedExamples, [
			{ sourceId: "we1", title: "Regra da cadeia", completed: 1, partial: 0, revealed: 1 },
			{ sourceId: "we2", title: "Outro", completed: 0, partial: 1, revealed: 0, allRevealed: true },
		]);
		assert.equal(buildExplainerSignal(events, new Set(events.map((e) => e.id))), null);
	});
});

// ─── the audit ──────────────────────────────────────────────────────────────

function assistant(id: string, at: number, calls: Array<{ id: string; name: string; args: unknown }>): LhMessage {
	return {
		id,
		role: "assistant",
		content: calls.map((c) => ({ type: "toolCall" as const, id: c.id, name: c.name, arguments: c.args })),
		api: "faux",
		provider: "faux",
		model: "faux-model",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason: "toolUse",
		timestamp: at,
	} as unknown as LhMessage;
}

function result(callId: string, at: number, details: unknown): LhMessage {
	return { id: `r_${callId}`, role: "toolResult", toolCallId: callId, toolName: WORKED_EXAMPLE_TOOL, content: [{ type: "text", text: "Shown." }], details, isError: false, timestamp: at } as unknown as LhMessage;
}

describe("fading: the audit", () => {
	it("counts modes, subgoals and the faded steps' outcomes, and flags a full example the mastery said to skip (WE1)", () => {
		const T = Date.UTC(2026, 10, 2, 10);
		const record: AuditRecord = {
			id: "c1",
			title: "Cálculo",
			messages: [
				assistant("a1", T, [{ id: "we_full", name: WORKED_EXAMPLE_TOOL, args: { ...PLAIN, nodeId: "limits" } }]),
				result("we_full", T + 1, { ...PLAIN, nodeId: "limits", prescribed: { nodeId: "limits", scaffold: "skip" } }),
				assistant("a2", T + 2, [{ id: "we_faded", name: WORKED_EXAMPLE_TOOL, args: FADED }]),
				result("we_faded", T + 3, { ...FADED, prescribed: { nodeId: "chain-rule", scaffold: "backward" } }),
				{
					id: "sig1",
					role: "custom",
					customType: "explainer-signal",
					content: "<learner_explainer_signal>…</learner_explainer_signal>",
					display: false,
					details: { eventIds: ["e1", "e2"], workedExamples: [{ sourceId: "we_faded", completed: 1, partial: 0, revealed: 1 }] },
					timestamp: T + 4,
				} as unknown as LhMessage,
			],
		};
		const report = auditChat(record);
		assert.deepEqual(
			report.workedExamples?.map((row) => [row.callId, row.mode, row.fadedSteps, row.subgoals, row.prescribed, row.completed, row.revealed]),
			[
				["we_full", "full", 0, 0, "skip", 0, 0],
				["we_faded", "backward", 2, 2, "backward", 1, 1],
			],
		);
		const we1 = report.flags.filter((flag) => flag.rule === "WE1");
		assert.equal(we1.length, 1);
		assert.equal(we1[0]!.index, 0);
		const markdown = renderAuditMarkdown(report, record);
		assert.match(markdown, /## Exemplos resolvidos: fading e subgoals \(WE1\)/);
		assert.match(markdown, /- Por modo: completo 1 · backward 1 · targeted 0/);
		assert.match(markdown, /feitos sozinho: 1 · parcialmente ou escolha errada: 0 · revelados sem tentar: 1/);
	});
});

// ─── the mounted card ───────────────────────────────────────────────────────

describe("fading: the mounted card", () => {
	const saved = new Map<string, unknown>();
	const GLOBALS = ["window", "document", "Element", "HTMLElement", "Node", "CustomEvent", "IS_REACT_ACT_ENVIRONMENT", "fetch"] as const;
	let root: Root | undefined;
	let host: HTMLElement | undefined;
	let page: Document;
	const storage = new Map<string, string>();
	const posted: Array<{ url: string; body: Record<string, unknown> }> = [];

	before(() => {
		const { window, document } = parseHTML("<!doctype html><html><body></body></html>");
		page = document as unknown as Document;
		Object.defineProperty(window, "sessionStorage", {
			configurable: true,
			value: {
				getItem: (key: string) => storage.get(key) ?? null,
				setItem: (key: string, value: string) => void storage.set(key, value),
				removeItem: (key: string) => void storage.delete(key),
			},
		});
		const fetchStub = async (url: string, init?: { method?: string; body?: string }) => {
			if (init?.method === "POST") posted.push({ url, body: JSON.parse(init.body ?? "{}") as Record<string, unknown> });
			return { ok: true, json: async () => ({}) };
		};
		const next: Record<string, unknown> = {
			window, document, Element: window.Element, HTMLElement: window.HTMLElement, Node: window.Node, CustomEvent: window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true, fetch: fetchStub,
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
	const $ = (id: string) => page.querySelector(`[data-testid="${id}"]`);
	const $$ = (id: string) => [...page.querySelectorAll(`[data-testid="${id}"]`)];
	const session = (children: React.ReactNode) => (
		<WorkedExampleRevealProvider chatId="c1">
			<ExplainerSessionProvider chatId="c1">{children}</ExplainerSessionProvider>
		</WorkedExampleRevealProvider>
	);

	it("shows the subgoals, turns the faded steps into cards and reports what was done", async () => {
		storage.clear();
		posted.length = 0;
		await mount(session(<WorkedExampleView example={FADED} toolCallId="we_faded" />));
		await click($("worked-example-show-all"));
		await click($("worked-example-hide-steps"));
		posted.length = 0;
		await click($("worked-example-reveal-next"));
		await click($("worked-example-reveal-next"));
		assert.equal($$("worked-example-step").length, 2);
		assert.deepEqual($$("worked-example-subgoal").map((el) => el.textContent), ["1Decompor", "2Derivar e multiplicar"]);
		assert.equal($("worked-example-reveal-row"), null, "a faded step waits instead of Reveal next step");
		assert.ok($("worked-example-faded-card"));
		assert.equal($$("worked-example-faded-choice").length, 2);
		// A wrong choice: the step opens, counted as partly done.
		await click($$("worked-example-faded-choice")[1]!);
		assert.equal($$("worked-example-step").length, 3);
		assert.equal($$("worked-example-faded-outcome")[0]!.textContent, "You completed part of this step");
		// The open step: revealed without an attempt.
		assert.ok($("worked-example-faded-draft"));
		assert.equal(($("worked-example-faded-compare-button") as HTMLButtonElement).disabled, true);
		await click($("worked-example-faded-reveal"));
		assert.equal($$("worked-example-step").length, 4);
		assert.ok($("worked-example-takeaway"));
		assert.deepEqual(
			posted.map((p) => [p.body.kind, p.body.label, p.body.ok]),
			[
				["worked_example_step_completed", "Regra da cadeia · step 3", false],
				["worked_example_step_revealed", "Regra da cadeia · step 4 (direct reveal)", false],
			],
		);
		assert.ok(posted.every((p) => p.url === "/api/explainers/c1/events" && p.body.sourceId === "we_faded"));
		// The progress is in the tab's storage…
		const stored = JSON.parse(storage.get(workedExampleStorageKey("c1")) ?? "{}") as Record<string, { revealed: number; faded?: Record<string, { outcome: string }> }>;
		assert.equal(stored.we_faded?.revealed, 4);
		assert.equal(stored.we_faded?.faded?.["2"]?.outcome, "partial");
	});

	it("restores the progress after a reload and reports Show all over pending faded steps", async () => {
		storage.clear();
		storage.set(workedExampleStorageKey("c1"), JSON.stringify({ we_faded: { hidden: true, revealed: 2, hinted: false } }));
		posted.length = 0;
		await mount(session(<WorkedExampleView example={FADED} toolCallId="we_faded" />));
		assert.equal($$("worked-example-step").length, 2, "two steps were shown before the reload");
		assert.ok($("worked-example-faded-card"));
		await click($("worked-example-show-all"));
		assert.equal($$("worked-example-step").length, 4);
		assert.deepEqual(posted.map((p) => [p.body.kind, p.body.label]), [["worked_example_all_revealed", "Regra da cadeia"]]);
	});

	it("a plain example keeps its reveal and sends nothing", async () => {
		storage.clear();
		posted.length = 0;
		await mount(session(<WorkedExampleView example={PLAIN} toolCallId="we_plain" />));
		assert.equal($("worked-example-faded-card"), null);
		assert.equal($$("worked-example-subgoal").length, 0);
		await click($("worked-example-reveal-next"));
		await click($("worked-example-reveal-next"));
		assert.equal($$("worked-example-step").length, 2);
		assert.deepEqual(posted, []);
	});
});
