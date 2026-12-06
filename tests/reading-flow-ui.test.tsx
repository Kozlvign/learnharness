// Fork: reading flow (docs/reading-flow.md). The collapsed `[!DETAILS]` block,
// the three-line check invitation, "Thinking while reading" made active, the
// Focused reading preset, Settings → Reading, the voice picker and read aloud,
// the session controls, and block focus mode over a transcript.
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup as renderMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { MessageResponse } from "../components/ai-elements/message.tsx";
import { QuestionDock } from "../components/question-dock.tsx";
import { ReadingThinkingField } from "../components/reading-thinking.tsx";
import { BUILTIN_THEMES, DEFAULT_THEME, projectView, sanitizeReadingPrefs, sideEntryPoints, sideSegmentMap, type LhMessage, type ReadingPrefs } from "../src/core/index.ts";
import { composeFocusedReadingPreset, FocusedReadingButton, isFocusedReadingApplied } from "../components/reading/focused-reading.tsx";
import { ReadingSettingsView } from "../components/reading/reading-settings.tsx";
import { isReadingAloud, pickVoice, readAloud, stopReadAloud, voicesForLocale, type VoiceLike } from "../components/reading/read-aloud.ts";
import { resetReadingPrefsForTests } from "../components/reading/reading-prefs.tsx";
import { FocusModeButton, TeachingPaceChip } from "../components/reading/session-reading-controls.tsx";
import { FocusModeController, focusBlocksOf, resetFocusModeForTests, stepFocus } from "../components/reading/focus-mode.tsx";
import { messageSpeechMarkdown, splitAssistantMessageSegments } from "../components/reading/session-reading.tsx";

const render = (node: React.ReactNode) => renderMarkup(<InteractionLayersProvider>{node}</InteractionLayersProvider>);
const markdown = (md: string) => render(<MessageResponse mode="static">{md}</MessageResponse>);
const prefs = (over: Partial<ReadingPrefs> = {}): ReadingPrefs => ({ ...sanitizeReadingPrefs(undefined), ...over });

// ─── the collapsed block ──────────────────────────────────────────────────────

describe("> [!DETAILS] blocks", () => {
	it("render closed, with the marker line's rest as the title and math inside", () => {
		const html = markdown("> [!DETAILS] Por que $0$ quebra a prova\n> Dividir por $0$ não vale: $\\frac{1}{0}$ não existe.");
		const doc = parseHTML(`<html><body>${html}</body></html>`).document;
		const details = doc.querySelector('[data-testid="md-details"]');
		assert.ok(details, "the collapsed block mounts");
		assert.equal(details.tagName, "DETAILS");
		assert.equal(details.hasAttribute("open"), false, "closed at first");
		const title = details.querySelector('[data-testid="md-details-title"]')!;
		assert.match(title.textContent!, /Por que/);
		assert.ok(title.querySelector(".katex"), "math in the title renders");
		assert.ok(!html.includes("[!DETAILS]"), "the marker never leaks");
		const body = details.querySelector("summary + div")!;
		assert.match(body.textContent!, /não vale/);
		assert.doesNotMatch(body.textContent!, /Por que/, "the title is not repeated in the content");
		assert.ok(!doc.querySelector('[data-testid="md-callout"]'), "not a key-idea box");
	});

	it("without a title it says Details (interface text, translated)", () => {
		const html = markdown("> [!DETAILS]\n>\n> First paragraph.\n>\n> Second paragraph.");
		assert.match(html, /<span data-testid="md-details-title" data-lh-i18n="on">Details<\/span>/);
		assert.match(html, /First paragraph\./);
		assert.match(html, /Second paragraph\./);
	});

	it("leaves the key-idea callout and plain quotes as they were", () => {
		assert.match(markdown("> [!IMPORTANT]\n> The core."), /data-testid="md-callout"/);
		const plain = markdown("> [!DETAILSX] not a marker");
		assert.ok(!plain.includes("md-details"));
	});
});

// ─── the waiting check ────────────────────────────────────────────────────────

describe("the check invitation shows up to three lines", () => {
	const input = { question: "Se $s$ é racional e $s = \\sqrt{2} + 1$, o que $s - 1$ precisa ser? Explique usando o fechamento de $\\mathbb{Q}$ na subtração.", options: [{ label: "Racional" }, { label: "Irracional" }], correctAnswer: "Racional", explanation: "Fechamento." };

	it("the reveal bar wraps the question, clamped to three lines", () => {
		const html = render(<QuestionDock toolName="quiz" toolCallId="q" input={input as never} expanded={false} reveal onExpand={() => {}} onSubmit={() => {}} />);
		const bar = html.match(/<button[^>]*data-testid="teach-check-reveal"[\s\S]*?<\/button>/)?.[0];
		assert.ok(bar);
		assert.match(bar, /data-multiline=""/);
		assert.match(bar, /line-clamp-3/);
		assert.ok(bar.includes('class="katex"'), "math renders in the teaser");
		assert.ok(!bar.includes("data-preview-line"), "not the one-line measured strip");
	});

	it("the scroll-collapse strip keeps its single measured line", () => {
		const html = render(<QuestionDock toolName="quiz" toolCallId="q" input={input as never} expanded={false} onExpand={() => {}} onSubmit={() => {}} />);
		const bar = html.match(/<button[^>]*data-testid="question-dock-bar"[\s\S]*?<\/button>/)?.[0];
		assert.ok(bar);
		assert.match(bar, /data-preview-line/);
		assert.ok(!bar.includes("data-multiline"));
	});
});

// ─── Thinking while reading ───────────────────────────────────────────────────

describe("Thinking while reading", () => {
	it("asks for the core idea in one sentence, with the dictation shortcut", () => {
		const html = render(<ReadingThinkingField value="" revision={0} onChange={() => {}} claim />);
		assert.match(html, /placeholder="Summarize the core idea in one sentence, in your own words \((?:Ctrl\+|⌘)D to dictate\)\."/);
		assert.match(html, /data-testid="reading-thinking-dictate"/);
		assert.match(html, />Dictate</);
	});

	it("shows Dictate only while the field takes dictation", () => {
		const html = render(<ReadingThinkingField value="" revision={0} onChange={() => {}} claim={false} />);
		assert.ok(!html.includes("reading-thinking-dictate"));
	});
});

// ─── Focused reading ──────────────────────────────────────────────────────────

describe("the Focused reading preset", () => {
	const mocha = BUILTIN_THEMES.find((theme) => theme.id === "catppuccin-mocha")!;
	const latte = BUILTIN_THEMES.find((theme) => theme.id === "catppuccin-latte")!;

	it("narrows the column, sets 17px and a soft bold on a monochrome theme", () => {
		const next = composeFocusedReadingPreset({ theme: "default", codeLigatures: true }, DEFAULT_THEME);
		assert.equal(next.transcriptMaxWidth, 46);
		assert.equal(next.proseFontSize, 17);
		assert.equal(next.mdRendering?.boldColor, "#f0c674");
		assert.equal(next.codeLigatures, true, "other settings stay");
		assert.ok(isFocusedReadingApplied(next, DEFAULT_THEME));
	});

	it("keeps a theme's own bold color and a bold color the learner chose", () => {
		assert.equal(composeFocusedReadingPreset({ theme: mocha.id }, mocha).mdRendering, undefined);
		assert.equal(composeFocusedReadingPreset({ theme: latte.id }, latte).mdRendering, undefined);
		const chosen = composeFocusedReadingPreset({ mdRendering: { boldColor: "#ff0000", headingWeight: 700 } }, DEFAULT_THEME);
		assert.deepEqual(chosen.mdRendering, { boldColor: "#ff0000", headingWeight: 700 });
	});

	it("the button says Apply, then Applied", () => {
		assert.match(render(<FocusedReadingButton appearance={{}} theme={DEFAULT_THEME} onApply={() => {}} />), />Apply<\/button>/);
		const applied = render(<FocusedReadingButton appearance={composeFocusedReadingPreset({}, DEFAULT_THEME)} theme={DEFAULT_THEME} onApply={() => {}} />);
		assert.match(applied, /disabled=""/);
		assert.match(applied, /Applied/);
	});
});

// ─── Settings → Reading ───────────────────────────────────────────────────────

const VOICES: VoiceLike[] = [
	{ voiceURI: "maria", name: "Microsoft Maria - Portuguese (Brazil)", lang: "pt-BR", localService: true },
	{ voiceURI: "antonio", name: "Microsoft Antonio Online (Natural) - Portuguese (Brazil)", lang: "pt-BR", localService: false },
	{ voiceURI: "daniel", name: "Microsoft Daniel - Portuguese (Brazil)", lang: "pt-BR", localService: true },
	{ voiceURI: "duarte", name: "Microsoft Duarte - Portuguese (Portugal)", lang: "pt_PT", localService: true },
	{ voiceURI: "zira", name: "Microsoft Zira - English (United States)", lang: "en-US", localService: true },
	{ voiceURI: "david", name: "Microsoft David - English (United States)", lang: "en-US", localService: true },
];

describe("Settings → Reading", () => {
	const view = (over: Partial<React.ComponentProps<typeof ReadingSettingsView>> = {}) => render(
		<ReadingSettingsView prefs={prefs()} onPatch={() => {}} speechAvailable voices={VOICES} locale="pt-BR" testing={false} onTestVoice={() => {}} {...over} />,
	);

	it("shows the pace, the reading toggles and the voice, grouped by language", () => {
		const html = view();
		assert.match(html, /data-testid="reading-pace-concise"[^>]*aria-checked="true"|aria-checked="true"[^>]*data-testid="reading-pace-concise"/);
		assert.match(html, /Align display math left/);
		assert.match(html, /Start sessions in block focus mode/);
		assert.match(html, /<optgroup label="Tutor&#x27;s language">.*Antonio.*<\/optgroup>/s);
		assert.match(html, /<optgroup label="Other languages">.*Zira.*\(en-US\)/s);
		assert.match(html, /Automatic: Microsoft Antonio Online/);
		assert.match(html, /data-testid="reading-test-voice"[^>]*>Test voice</);
	});

	it("says so when the browser has no voices", () => {
		const html = view({ speechAvailable: false });
		assert.match(html, /This browser has no speech voices\./);
		assert.ok(!html.includes("reading-voice"));
	});
});

describe("the voice picker", () => {
	it("prefers a deeper, natural voice of the tutor's exact language", () => {
		assert.equal(pickVoice(VOICES, "pt-BR", "")?.voiceURI, "antonio");
		assert.equal(pickVoice(VOICES.filter((voice) => voice.voiceURI !== "antonio"), "pt-BR", "")?.voiceURI, "daniel");
		assert.equal(pickVoice(VOICES, "en", "")?.voiceURI, "david");
		assert.equal(pickVoice([VOICES[3]!], "pt-BR", "")?.voiceURI, "duarte", "the same language in another region");
		assert.equal(pickVoice(VOICES.slice(4), "pt-BR", ""), null, "no voice of the language: the browser's default");
	});

	it("keeps the learner's choice while it exists", () => {
		assert.equal(pickVoice(VOICES, "pt-BR", "zira")?.voiceURI, "zira");
		assert.equal(pickVoice(VOICES, "pt-BR", "gone")?.voiceURI, "antonio");
		assert.deepEqual(voicesForLocale(VOICES, "pt-BR").map((voice) => voice.voiceURI), ["maria", "antonio", "daniel", "duarte"]);
	});
});

// ─── mounted: read aloud, the session controls, focus mode ────────────────────

describe("mounted", () => {
	const saved = new Map<string, unknown>();
	const GLOBALS = ["window", "document", "Element", "HTMLElement", "Node", "CustomEvent", "MutationObserver", "requestAnimationFrame", "cancelAnimationFrame", "IS_REACT_ACT_ENVIRONMENT"] as const;
	let root: Root | undefined;
	let host: HTMLElement | undefined;
	let page: Document;
	let win: Window & typeof globalThis;
	const spoken: { text: string; rate: number; pitch: number; voice: unknown; onend: (() => void) | null }[] = [];
	let cancelled = 0;

	before(() => {
		const { window, document } = parseHTML("<!doctype html><html><body></body></html>");
		page = document as unknown as Document;
		win = window as unknown as Window & typeof globalThis;
		class Utterance { text: string; rate = 1; pitch = 1; voice: unknown = null; lang = ""; onend: (() => void) | null = null; onerror: unknown = null; constructor(text: string) { this.text = text; } }
		Object.assign(win, {
			SpeechSynthesisUtterance: Utterance,
			speechSynthesis: {
				getVoices: () => VOICES,
				speak: (u: Utterance) => spoken.push(u),
				cancel: () => { cancelled++; },
				addEventListener() {},
				removeEventListener() {},
			},
		});
		const next: Record<string, unknown> = {
			window, document, Element: window.Element, HTMLElement: window.HTMLElement, Node: window.Node, CustomEvent: window.CustomEvent,
			MutationObserver: (window as unknown as { MutationObserver: unknown }).MutationObserver,
			requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0) as unknown as number,
			cancelAnimationFrame: (id: number) => clearTimeout(id),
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
	beforeEach(() => {
		spoken.length = 0;
		cancelled = 0;
		resetReadingPrefsForTests(prefs());
		resetFocusModeForTests();
	});
	afterEach(async () => {
		await act(async () => root?.unmount());
		host?.remove();
		root = undefined;
		host = undefined;
		page.body.innerHTML = "";
	});

	async function mount(element: React.ReactElement, into?: HTMLElement) {
		host = into ?? (page.createElement("div") as unknown as HTMLElement);
		if (!into) page.body.append(host);
		root = createRoot(host);
		await act(async () => root!.render(<InteractionLayersProvider>{element}</InteractionLayersProvider>));
	}
	const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });

	it("reads in short pieces with the chosen voice; a new reading stops the old one", () => {
		assert.ok(readAloud("m1", "Primeira frase. Segunda frase.", { voiceURI: "", rate: 1.3, pitch: 0.9 }, "pt-BR"));
		assert.deepEqual(spoken.map((u) => u.text), ["Primeira frase.", "Segunda frase."]);
		assert.equal((spoken[0]!.voice as VoiceLike).voiceURI, "antonio");
		assert.equal(spoken[0]!.rate, 1.3);
		assert.equal(spoken[0]!.pitch, 0.9);
		assert.ok(isReadingAloud());
		spoken[1]!.onend?.();
		assert.ok(!isReadingAloud(), "the last piece ends the reading");
		readAloud("m2", "Uma.", { voiceURI: "", rate: 1, pitch: 1 }, "pt-BR");
		const before = cancelled;
		readAloud("m3", "Outra.", { voiceURI: "", rate: 1, pitch: 1 }, "pt-BR");
		assert.ok(cancelled > before, "starting another message cancels the queue");
		stopReadAloud();
		assert.ok(!isReadingAloud());
	});

	it("the pace chip opens the unified delivery-mode popover and toggles Question first; equal to default clears override", async () => {
		const puts: unknown[] = [];
		const fetchBefore = globalThis.fetch;
		globalThis.fetch = (async (_url: string, init?: RequestInit) => {
			if (init?.body) puts.push(JSON.parse(String(init.body)));
			return new Response(JSON.stringify({ prefs: prefs({ sessionPaces: puts.length % 2 ? { chat_1: "question-first" } : {} }) }), { headers: { "content-type": "application/json" } });
		}) as typeof fetch;
		try {
			await mount(<TeachingPaceChip chatId="chat_1" />);
			const chip = () => page.querySelector('[data-testid="teaching-pace-chip"]') as HTMLElement;
			assert.equal(chip().getAttribute("data-pace"), "concise");
			assert.equal(chip().getAttribute("data-delivery-mode"), "auto");
			await act(async () => chip().click());
			const qfToggle = () => page.querySelector('[data-testid="pace-question-first-toggle"]') as HTMLElement;
			assert.ok(qfToggle(), "popover exposes the Question first toggle");
			await act(async () => qfToggle().click());
			assert.equal(chip().getAttribute("data-pace"), "question-first");
			await act(async () => qfToggle().click());
			assert.equal(chip().getAttribute("data-pace"), "concise");
			assert.deepEqual(puts, [{ session: { chatId: "chat_1", pace: "question-first" } }, { session: { chatId: "chat_1", pace: null } }]);
		} finally {
			globalThis.fetch = fetchBefore;
		}
	});

	function transcript(): HTMLElement {
		const scroller = page.createElement("div") as unknown as HTMLElement;
		scroller.innerHTML = [
			'<div class="is-assistant"><div><div class="lh-source-passage"><div class="lh-prose"><p>Old turn.</p></div></div></div></div>',
			'<div class="is-assistant"><div>',
			'<div class="lh-source-passage"><div class="lh-prose"><div data-testid="md-callout"><p>The core.</p></div><p>Short prose.</p><hr><ul><li>A list.</li></ul></div></div>',
			'<div data-material-id="worked-example:we1"><p>Worked example</p></div>',
			'<div class="reasoning">Thinking…</div>',
			"</div></div>",
		].join("");
		page.body.append(scroller);
		return scroller;
	}
	const current = () => page.querySelector("[data-lh-focus-current]")?.textContent;
	const key = async (k: string) => {
		const event = new win.Event("keydown", { bubbles: true, cancelable: true }) as Event & { key?: string };
		Object.defineProperty(event, "key", { value: k });
		await act(async () => { win.dispatchEvent(event); });
	};

	it("finds the latest message's reading blocks: prose blocks and materials, in order", () => {
		const root = transcript();
		const latest = root.querySelectorAll(".is-assistant")[1]!;
		assert.deepEqual(focusBlocksOf(latest).map((block) => block.textContent), ["The core.", "Short prose.", "A list.", "Worked example"]);
		assert.equal(stepFocus(0, -1, 4), 0);
		assert.equal(stepFocus(3, 1, 4), 3);
	});

	it("focus mode: off changes nothing; on, it walks the blocks by keys and clicks", async () => {
		const root = transcript();
		const holder = page.createElement("div") as unknown as HTMLElement;
		page.body.append(holder);
		await mount(<><FocusModeController chatId="chat_f" root={root} /><FocusModeButton chatId="chat_f" /></>, holder);
		assert.equal(page.querySelector("[data-lh-focus-block]"), null, "off: no attributes");
		await key("ArrowDown");
		assert.equal(current(), undefined, "off: the arrows are not taken");

		await act(async () => { win.dispatchEvent(new win.CustomEvent("lh:kbd-toggle-focus-mode")); });
		await settle();
		assert.equal(page.querySelectorAll("[data-lh-focus-block]").length, 4);
		assert.ok(root.querySelectorAll(".is-assistant")[1]!.firstElementChild!.hasAttribute("data-lh-focus-active"));
		assert.equal(current(), "The core.");
		assert.equal(page.querySelector('[data-testid="focus-mode-position"]')?.textContent, "1/4");
		await key("ArrowDown");
		assert.equal(current(), "Short prose.");
		await key("j");
		assert.equal(current(), "A list.");
		await key("k");
		assert.equal(current(), "Short prose.");
		await act(async () => { (page.querySelector('[data-material-id]') as HTMLElement).click(); });
		assert.equal(current(), "Worked example");
		assert.equal(page.querySelector('[data-testid="focus-mode-position"]')?.textContent, "4/4");

		await act(async () => { (page.querySelector('[data-testid="focus-mode-toggle"]') as HTMLElement).click(); });
		assert.equal(page.querySelector("[data-lh-focus-block]"), null, "off again: every attribute is gone");
		assert.equal(page.querySelector("[data-lh-focus-active]"), null);
	});

	it("sessions start in focus mode when the setting says so", async () => {
		resetReadingPrefsForTests(prefs({ focusMode: true }));
		const root = transcript();
		const holder = page.createElement("div") as unknown as HTMLElement;
		page.body.append(holder);
		await mount(<FocusModeController chatId="chat_g" root={root} />, holder);
		await settle();
		assert.equal(current(), "The core.");
	});
});

describe("read-aloud source", () => {
	it("is the message's text parts, in order", () => {
		assert.equal(messageSpeechMarkdown([{ type: "text", text: "One." }, { type: "reasoning", text: "hidden" }, { type: "tool-quiz" }, { type: "text", text: "Two." }]), "One.\n\nTwo.");
	});
});

describe("tutor blocks inside one grouped tutor message", () => {
	const teacher = (id: string, text: string): LhMessage => ({ ...fauxAssistantMessage(text), id });
	const toolStep = (id: string, name: string, callId: string, args: Record<string, string>): LhMessage =>
		({ ...fauxAssistantMessage([fauxToolCall(name, args, { id: callId })], { stopReason: "toolUse" }), id });
	const result = (id: string, toolName: string, toolCallId: string): LhMessage =>
		({ id, role: "toolResult", toolName, toolCallId, content: [{ type: "text", text: "Done" }], isError: false, timestamp: 1 });
	// Teach → answered check → teach → answered check → teach, all in one view
	// group (answer results do not break it). The tutor's own read step stays
	// inside its block.
	const messages: LhMessage[] = [
		{ id: "start", role: "user", content: "Teach me", timestamp: 1 },
		toolStep("work", "read", "read", { path: "notes.md" }), result("read-result", "read", "read"),
		teacher("lesson", "First explanation."), toolStep("question", "quiz", "check", { question: "First check" }), result("answer", "quiz", "check"),
		teacher("next", "Second explanation."), teacher("more", "Second, continued."), toolStep("probe", "quiz", "check-2", { question: "Second check" }), result("answer-2", "quiz", "check-2"),
		teacher("last", "Third explanation."),
	];
	const view = projectView(messages);
	const group = view.find((message) => message.role === "assistant")!;
	const segmentOf = sideSegmentMap(messages);
	const textOf = (segment: { start: number; end: number }) => messageSpeechMarkdown(group.parts.slice(segment.start, segment.end));

	it("splits at answered checks; the tutor's own steps stay in their block", () => {
		assert.equal(view.filter((message) => message.role === "assistant").length, 1, "one grouped view message");
		const segments = splitAssistantMessageSegments(group.id, group.parts, segmentOf);
		assert.deepEqual(segments.map((segment) => segment.id), ["work", "next", "last"]);
		assert.deepEqual(segments.map(textOf), ["First explanation.", "Second explanation.\n\nSecond, continued.", "Third explanation."]);
		assert.equal(segments[0]!.start, 0);
		assert.equal(segments.at(-1)!.end, group.parts.length);
		for (const [i, segment] of segments.entries()) {
			assert.equal(segment.renderFrom, segment.start);
			if (i > 0) {
				assert.equal(segment.start, segments[i - 1]!.end, "blocks tile the message");
				assert.equal(group.parts[segment.start]!.type, "step-start", "a block opens at a step");
			}
		}
		// The side question entries sit at the same boundaries: one per block.
		assert.deepEqual([...sideEntryPoints(messages, view).get(group.id)!.keys()], segments.map((segment) => segment.end));
	});

	it("keeps ids stable under the transcript window and drops blocks it hides", () => {
		const all = splitAssistantMessageSegments(group.id, group.parts, segmentOf);
		const second = all[1]!;
		assert.deepEqual(splitAssistantMessageSegments(group.id, group.parts, segmentOf, second.start).map((segment) => [segment.id, segment.renderFrom]),
			[["next", second.start], ["last", all[2]!.start]]);
		const mid = splitAssistantMessageSegments(group.id, group.parts, segmentOf, second.start + 1);
		assert.deepEqual(mid.map((segment) => [segment.id, segment.start, segment.renderFrom]), [["next", second.start, second.start + 1], ["last", all[2]!.start, all[2]!.start]]);
		assert.deepEqual(splitAssistantMessageSegments(group.id, group.parts, segmentOf, group.parts.length), []);
	});

	it("without known segments the message stays one block", () => {
		assert.deepEqual(splitAssistantMessageSegments(group.id, group.parts, new Map()), [{ id: group.id, start: 0, end: group.parts.length, renderFrom: 0 }]);
	});
});
