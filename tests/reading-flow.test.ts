// Fork: reading flow (docs/reading-flow.md). The preferences record, its file
// and route, the tutor's delivery doctrine and pace note, speech text, and the
// audit's delivery flags (P2, P3).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { createFauxCore } from "@earendil-works/pi-ai";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-reading-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const core = await import("../src/core/reading-prefs.ts");
const { latexToSpeech, speechTextFromMarkdown, splitSpeechChunks } = await import("../src/core/tts-text.ts");
const store = await import("../src/agent/reading-prefs.ts");
const { readingPrefsResponse } = await import("../src/server/reading-http.ts");
const { composeInstructions, createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { sessionTitleContextNote } = await import("../src/core/session-title.ts");
const { auditChat, DELIVERY_PROSE_BUDGET, longestMathList, visibleProseLength } = await import("../src/core/teaching-audit.ts");
const { KEYBOARD_ACTIONS, actionForBinding } = await import("../src/core/keyboard.ts");

const ORIGIN = "http://localhost:3000";

function req(opts: { method?: string; body?: unknown; header?: boolean; origin?: string | null } = {}): Request {
	const method = opts.method ?? "GET";
	const headers = new Headers();
	if (opts.origin !== null) headers.set("origin", opts.origin ?? ORIGIN);
	if (opts.header !== false && method !== "GET") headers.set(core.READING_HEADER, "1");
	if (opts.body !== undefined) headers.set("content-type", "application/json");
	return new Request(`${ORIGIN}/api/reading`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
}

// ─── the record ───────────────────────────────────────────────────────────────

describe("reading preferences record", () => {
	it("defaults: concise, math left, focus off, a calm voice, the stuck nudge on at 4 minutes, focus & calculation aids on", () => {
		const prefs = core.sanitizeReadingPrefs(undefined);
		assert.deepEqual(prefs, {
			defaultPace: "concise",
			sessionPaces: {},
			defaultDeliveryMode: "auto",
			sessionDeliveryModes: {},
			leftAlignMath: true,
			focusMode: false,
			tts: { voiceURI: "", rate: 1.2, pitch: 0.92 },
			stuckNudge: { enabled: true, minutes: 4 },
			preSubmitChecklist: true,
			calcBlocksGuide: true,
		});
	});

	it("focus & calculation aids default on, sanitize invalid values, and patch cleanly", () => {
		const base = core.sanitizeReadingPrefs(undefined);
		assert.equal(base.preSubmitChecklist, true);
		assert.equal(base.calcBlocksGuide, true);
		const sanitized = core.sanitizeReadingPrefs({ preSubmitChecklist: "nope", calcBlocksGuide: false });
		assert.equal(sanitized.preSubmitChecklist, true);
		assert.equal(sanitized.calcBlocksGuide, false);
		const patched = core.applyReadingPrefsPatch(base, { preSubmitChecklist: false, calcBlocksGuide: false })!;
		assert.equal(patched.preSubmitChecklist, false);
		assert.equal(patched.calcBlocksGuide, false);
		assert.equal(core.applyReadingPrefsPatch(base, { preSubmitChecklist: 0 }), null);
		assert.equal(core.applyReadingPrefsPatch(base, { calcBlocksGuide: "yes" }), null);
	});

	// Fork: the stuck nudge (docs/reading-flow.md).
	it("the stuck nudge: whole minutes clamped to 1–30, patches validated, the rest kept", () => {
		assert.deepEqual(core.sanitizeReadingPrefs({ stuckNudge: { enabled: false, minutes: 90.4 } }).stuckNudge, { enabled: false, minutes: core.STUCK_NUDGE_MAX_MINUTES });
		assert.deepEqual(core.sanitizeReadingPrefs({ stuckNudge: { enabled: "no", minutes: 0 } }).stuckNudge, { enabled: true, minutes: core.STUCK_NUDGE_MIN_MINUTES });
		assert.deepEqual(core.sanitizeReadingPrefs({ stuckNudge: "x" }).stuckNudge, { enabled: true, minutes: 4 });
		const base = core.sanitizeReadingPrefs(undefined);
		const off = core.applyReadingPrefsPatch(base, { stuckNudge: { enabled: false } })!;
		assert.deepEqual(off.stuckNudge, { enabled: false, minutes: 4 }, "a partial patch keeps the minutes");
		const slower = core.applyReadingPrefsPatch(off, { stuckNudge: { minutes: 6.6 } })!;
		assert.deepEqual(slower.stuckNudge, { enabled: false, minutes: 7 });
		assert.equal(core.applyReadingPrefsPatch(base, { stuckNudge: { enabled: 1 } }), null);
		assert.equal(core.applyReadingPrefsPatch(base, { stuckNudge: { minutes: "4" } }), null);
		assert.equal(core.applyReadingPrefsPatch(base, { stuckNudge: [] }), null);
		assert.deepEqual(base.stuckNudge, { enabled: true, minutes: 4 }, "the input record is never mutated");
	});

	it("sanitizes what it reads: invalid fields fall back, numbers clamp", () => {
		const prefs = core.sanitizeReadingPrefs({
			defaultPace: "fast", leftAlignMath: "yes", focusMode: true,
			sessionPaces: { chat_a: "question-first", "bad id!": "concise", chat_b: "slow" },
			tts: { voiceURI: 3, rate: 9, pitch: 0.1 },
		});
		assert.equal(prefs.defaultPace, "concise");
		assert.equal(prefs.leftAlignMath, true);
		assert.equal(prefs.focusMode, true);
		assert.deepEqual(prefs.sessionPaces, { chat_a: "question-first" });
		assert.deepEqual(prefs.tts, { voiceURI: "", rate: core.TTS_RATE_MAX, pitch: core.TTS_PITCH_MIN });
	});

	it("applies patches, refuses invalid ones, and clears a session's override", () => {
		const base = core.sanitizeReadingPrefs(undefined);
		const next = core.applyReadingPrefsPatch(base, { defaultPace: "question-first", tts: { rate: 1.5 }, session: { chatId: "chat_x", pace: "concise" } })!;
		assert.equal(next.defaultPace, "question-first");
		assert.equal(next.tts.rate, 1.5);
		assert.equal(next.tts.pitch, 0.92, "a partial voice patch keeps the rest");
		assert.equal(core.effectiveTeachingPace(next, "chat_x"), "concise");
		assert.equal(core.effectiveTeachingPace(next, "chat_y"), "question-first");
		const cleared = core.applyReadingPrefsPatch(next, { session: { chatId: "chat_x", pace: null } })!;
		assert.deepEqual(cleared.sessionPaces, {});
		assert.equal(core.applyReadingPrefsPatch(base, { defaultPace: "slow" }), null);
		assert.equal(core.applyReadingPrefsPatch(base, { focusMode: 1 }), null);
		assert.equal(core.applyReadingPrefsPatch(base, { session: { chatId: "../x", pace: "concise" } }), null);
		assert.equal(core.applyReadingPrefsPatch(base, []), null);
		assert.deepEqual(base, core.sanitizeReadingPrefs(undefined), "the input record is never mutated");
	});

	it("keeps at most READING_MAX_SESSION_PACES overrides, dropping the oldest", () => {
		let prefs = core.sanitizeReadingPrefs(undefined);
		for (let i = 0; i <= core.READING_MAX_SESSION_PACES; i++) prefs = core.applyReadingPrefsPatch(prefs, { session: { chatId: `chat_${i}`, pace: "question-first" } })!;
		assert.equal(Object.keys(prefs.sessionPaces).length, core.READING_MAX_SESSION_PACES);
		assert.equal(prefs.sessionPaces.chat_0, undefined);
		// Setting an old session again makes it the newest.
		prefs = core.applyReadingPrefsPatch(prefs, { session: { chatId: "chat_1", pace: "concise" } })!;
		prefs = core.applyReadingPrefsPatch(prefs, { session: { chatId: "chat_new", pace: "concise" } })!;
		assert.equal(prefs.sessionPaces.chat_1, "concise");
		assert.equal(prefs.sessionPaces.chat_2, undefined);
	});

	it("the pace note names the delivery rules and the question-first opening", () => {
		const concise = core.teachingPaceNote("concise");
		assert.match(concise, /^<teaching_pace>\n[\s\S]*<\/teaching_pace>$/);
		assert.match(concise, /P1–P4/);
		assert.match(concise, /\[!DETAILS\]/);
		const first = core.teachingPaceNote("question-first");
		assert.match(first, /`predict` question/);
		assert.match(first, /explicitly asks for the explanation or an example first/);
	});
});

// ─── the file and the route ───────────────────────────────────────────────────

describe("reading preferences file and route", () => {
	beforeEach(() => fs.rmSync(store.readingPrefsFile(), { force: true }));

	it("reads the defaults without a file and writes <data>/reading.json", () => {
		assert.equal(store.readReadingPrefs().defaultPace, "concise");
		const saved = store.saveReadingPrefs({ leftAlignMath: false, session: { chatId: "chat_a", pace: "question-first" } })!;
		assert.equal(saved.leftAlignMath, false);
		assert.equal(store.readingPrefsFile(), path.join(process.env.LH_DATA_DIR!, "reading.json"));
		const onDisk = JSON.parse(fs.readFileSync(store.readingPrefsFile(), "utf8"));
		assert.equal(onDisk.sessionPaces.chat_a, "question-first");
		assert.equal(store.readReadingPrefs().leftAlignMath, false);
		assert.equal(store.saveReadingPrefs({ defaultPace: 3 }), null, "an invalid patch writes nothing");
		assert.match(store.teachingPaceContextNote("chat_a"), /question first/);
		assert.match(store.teachingPaceContextNote("chat_b"), /Pace: concise/);
	});

	it("an unreadable file means the defaults", () => {
		fs.mkdirSync(path.dirname(store.readingPrefsFile()), { recursive: true });
		fs.writeFileSync(store.readingPrefsFile(), "{ not json");
		assert.deepEqual(store.readReadingPrefs(), core.sanitizeReadingPrefs(undefined));
	});

	it("GET and PUT, same-origin only; writes need the header", async () => {
		const got = await readingPrefsResponse(req());
		assert.equal(got.status, 200);
		assert.equal(((await got.json()) as { prefs: { defaultPace: string } }).prefs.defaultPace, "concise");
		const put = await readingPrefsResponse(req({ method: "PUT", body: { defaultPace: "question-first" } }));
		assert.equal(put.status, 200);
		assert.equal(((await put.json()) as { prefs: { defaultPace: string } }).prefs.defaultPace, "question-first");
		assert.equal((await readingPrefsResponse(req({ method: "PUT", body: { defaultPace: "nope" } }))).status, 400);
		assert.equal((await readingPrefsResponse(req({ method: "PUT", header: false, body: { focusMode: true } }))).status, 403);
		assert.equal((await readingPrefsResponse(req({ origin: "http://evil.test" }))).status, 403);
		assert.equal((await readingPrefsResponse(req({ method: "DELETE" }))).status, 405);
		const text = new Request(`${ORIGIN}/api/reading`, { method: "PUT", headers: { origin: ORIGIN, [core.READING_HEADER]: "1", "content-type": "text/plain" }, body: "{}" });
		assert.equal((await readingPrefsResponse(text)).status, 415);
		assert.equal(store.readReadingPrefs().focusMode, false, "refused writes changed nothing");
	});
});

// ─── the tutor ────────────────────────────────────────────────────────────────

describe("the delivery doctrine and the pace note", () => {
	it("19-delivery.md composes into the teacher, before the teaching loop, not into the prober", () => {
		const teacher = composeInstructions("teacher");
		for (const code of ["(P1)", "(P2)", "(P3)", "(P4)"]) assert.ok(teacher.includes(code), code);
		assert.ok(teacher.indexOf("## Delivery — the core first") < teacher.indexOf("# Teach — one step at a time"));
		assert.ok(teacher.includes("including any example the learner asks for, is a `worked_example`"));
		assert.ok(teacher.includes("> [!DETAILS] Short title"), "the shared formatting documents the collapsed block");
		assert.ok(!composeInstructions("prober").includes("(P1)"));
	});

	it("a teaching session's prompt carries its pace before the title note", () => {
		fs.rmSync(store.readingPrefsFile(), { force: true });
		const chat = { id: "chat_pace", title: "Irracionais", titleSource: "auto" } as never;
		const chatStore = { getChat: (id: string) => (id === "chat_pace" ? chat : null) } as never;
		const ctx = { chatId: "chat_pace", chatStore, jobStore: {} as never, spawn: () => {} } as never;
		const faux = createFauxCore({});
		const opts = { engine: { model: faux.getModel(), streamFn: faux.streamSimple } };
		const concise = createTeacherAgent(ctx, opts).state.systemPrompt;
		assert.ok(concise.endsWith(`${core.teachingPaceNote("concise")}\n\n---\n\n${sessionTitleContextNote(chat)}`));
		store.saveReadingPrefs({ session: { chatId: "chat_pace", pace: "question-first" } });
		const first = createTeacherAgent(ctx, opts).state.systemPrompt;
		assert.ok(first.includes(core.teachingPaceNote("question-first")));
		assert.ok(!first.includes(core.teachingPaceNote("concise")));
		assert.ok(!createTeacherAgent(undefined, opts).state.systemPrompt.includes("<teaching_pace>"), "a bare agent gets no session notes");
	});
});

// ─── speech ───────────────────────────────────────────────────────────────────

describe("speech text", () => {
	it("reads LaTeX in words, in Portuguese and English", () => {
		assert.equal(latexToSpeech(String.raw`\sqrt{2} \notin \mathbb{Q}`, "pt-BR"), "raiz de 2 não pertence aos racionais");
		assert.equal(latexToSpeech(String.raw`s \in \mathbb{Q}`, "en"), "s is in the rationals");
		assert.equal(latexToSpeech(String.raw`\frac{a}{b} \neq 0`, "pt-BR"), "a sobre b diferente de 0");
		assert.equal(latexToSpeech("x^2 + y^{3} = z^{n}", "en"), "x squared plus y cubed equals z to the power of n");
		assert.equal(latexToSpeech(String.raw`\lim_{x \to 0} x`, "pt-BR"), "o limite quando x tende a 0 de x");
		assert.equal(latexToSpeech(String.raw`x_1 \le x_2`, "pt-BR"), "x índice 1 menor ou igual a x índice 2");
		assert.equal(latexToSpeech(String.raw`\left( \sqrt[3]{x} \right)`, "en"), "the root of index 3 of x");
	});

	it("turns Markdown into speech: no syntax, no code, no collapsed details", () => {
		const text = speechTextFromMarkdown([
			"> [!IMPORTANT]",
			"> Suponha que $s \\in \\mathbb{Q}$.",
			"",
			"## Passo 1",
			"",
			"- **Isole** a raiz: `x`",
			"",
			"$$",
			"2s = \\frac{p}{q}",
			"$$",
			"",
			"> [!DETAILS] Por que $0$ quebra a prova",
			"> Dividir por zero não vale.",
			"",
			"```python",
			"print(1)",
			"print(2)",
			"```",
			"",
			"[Fonte](http://example.test)",
		].join("\n"), "pt-BR");
		assert.equal(text, [
			"Suponha que s pertence aos racionais.",
			"Passo 1.",
			"Isole a raiz: x.",
			"2s igual a p sobre q.",
			"bloco de código.",
			"Fonte.",
		].join("\n"));
		assert.equal(speechTextFromMarkdown("```mermaid\ngraph TD\nA-->B\n```", "en"), "diagram.");
	});

	it("cuts long text into short pieces at sentence ends", () => {
		assert.deepEqual(splitSpeechChunks("One. Two!\nThree"), ["One.", "Two!", "Three"]);
		const long = `${"word ".repeat(80).trim()}.`;
		const pieces = splitSpeechChunks(long, 100);
		assert.ok(pieces.length > 1 && pieces.every((piece) => piece.length <= 100));
		assert.equal(pieces.join(" "), long);
	});
});

// ─── the audit ────────────────────────────────────────────────────────────────

describe("delivery audit (P2, P3)", () => {
	const proof = [
		"Prova:",
		"",
		"1. Suponha que $s = \\sqrt{2} + 1$ seja racional.",
		"2. Então $s - 1 = \\sqrt{2}$.",
		"   Como $\\mathbb{Q}$ é fechado na subtração, $s - 1 \\in \\mathbb{Q}$.",
		"3. Logo $\\sqrt{2} \\in \\mathbb{Q}$, contradição.",
	].join("\n");

	it("finds a numbered solution with math, not a plain list or code", () => {
		assert.equal(longestMathList(proof), 3);
		assert.equal(longestMathList("1. maçã\n2. banana\n3. uva"), 0);
		assert.equal(longestMathList("```\n1. a = 1\n2. b = 2\n3. c = 3\n```"), 0);
		assert.equal(longestMathList("1. $a$\n2. $b$"), 0, "two items are not a worked solution");
	});

	it("measures visible prose without details, code or diagrams", () => {
		assert.equal(visibleProseLength("abc\n\n> [!DETAILS] t\n> hidden text\n\n```py\nx = 1\n```\ndef"), 7);
	});

	function record(teaching: string, extra: unknown[] = []) {
		let t = 0;
		const at = () => ++t;
		return {
			id: "chat_audit", title: "Audit", messages: [
				{ role: "user", content: [{ type: "text", text: "Quero aprender irracionais." }], timestamp: at() },
				{ role: "custom", customType: "probe-handoff", content: "", display: false, details: null, timestamp: at() },
				{ role: "assistant", content: [{ type: "text", text: teaching }, ...extra], stopReason: extra.length ? "toolUse" : "stop", timestamp: at(), api: "x", provider: "x", model: "m", usage: {} },
				...(extra.length ? [
					{ role: "toolResult", toolCallId: "we1", toolName: "worked_example", content: [{ type: "text", text: "ok" }], details: {}, isError: false, timestamp: at() },
					{ role: "assistant", content: [{ type: "text", text: "Repare no passo 2." }], stopReason: "stop", timestamp: at(), api: "x", provider: "x", model: "m", usage: {} },
				] : []),
			],
		} as never;
	}

	it("flags P2 without a worked example and P3 past the budget", () => {
		const flags = auditChat(record(`${proof}\n\n${"Texto corrido. ".repeat(Math.ceil(DELIVERY_PROSE_BUDGET / 15) + 5)}`)).flags;
		assert.ok(flags.some((flag) => flag.rule === "P2" && /3 passos/.test(flag.message)));
		assert.ok(flags.some((flag) => flag.rule === "P3"));
	});

	it("no P2 when the turn showed a worked_example card; no P3 within the budget", () => {
		const call = { type: "toolCall", id: "we1", name: "worked_example", arguments: { problem: "P", steps: [{ label: "L", detail: "D" }] } };
		const flags = auditChat(record(proof, [call])).flags;
		assert.ok(!flags.some((flag) => flag.rule === "P2"));
		assert.ok(!flags.some((flag) => flag.rule === "P3"));
	});

	// P1: a new step's check, a repair or a worked example without its core callout.
	function checkTurn(teaching: string, args: Record<string, unknown>, result: "answered" | "rejected" | "open" = "answered") {
		let t = 0;
		const at = () => ++t;
		const call = { type: "toolCall", id: "q1", name: "quiz", arguments: { nodeId: "n1", question: "Q?", options: [{ label: "a" }, { label: "b" }], explanation: "E", correctAnswer: "a", ...args } };
		return {
			id: "chat_p1", title: "P1", messages: [
				{ role: "user", content: [{ type: "text", text: "Quero aprender." }], timestamp: at() },
				{ role: "custom", customType: "probe-handoff", content: "", display: false, details: null, timestamp: at() },
				{ role: "assistant", content: [{ type: "text", text: teaching }, call], stopReason: "toolUse", timestamp: at(), api: "x", provider: "x", model: "m", usage: {} },
				...(result === "open" ? [] : [{ role: "toolResult", toolCallId: "q1", toolName: "quiz", content: [{ type: "text", text: "{}" }], details: result === "answered" ? { kind: "quiz", correct: true, answers: [], dontKnow: false, questionText: "Q?" } : {}, isError: result === "rejected", timestamp: at() }]),
			],
		} as never;
	}
	const p1 = (rec: never) => auditChat(rec).flags.filter((flag) => flag.rule === "P1");

	it("flags P1 on a new step's check or a repair taught without a [!IMPORTANT] core", () => {
		assert.equal(p1(checkTurn("Texto do passo.", { type: "check", intent: "step", rung: 2 })).length, 1);
		assert.equal(p1(checkTurn("Texto do reparo.", { type: "check", intent: "repair", rung: 1, gap: "g" })).length, 1);
		assert.equal(p1(checkTurn("Ainda sem resposta.", { type: "check", intent: "step", rung: 2 }, "open")).length, 1, "an open check was posed too");
		assert.match(p1(checkTurn("Texto do passo.", { type: "check", intent: "step", rung: 2 }))[0]!.message, /\[!IMPORTANT\]/);
	});

	it("no P1 with the callout, on predictions, climbs and reviews, or on a rejected call", () => {
		const core = "> [!IMPORTANT]\n> A regra central.\n\nDesenvolvimento.";
		assert.equal(p1(checkTurn(core, { type: "check", intent: "step", rung: 2 })).length, 0);
		assert.equal(p1(checkTurn("Pense antes.", { type: "predict", intent: "step" })).length, 0);
		assert.equal(p1(checkTurn("Mais difícil.", { type: "check", intent: "climb", rung: 3 })).length, 0);
		assert.equal(p1(checkTurn("Lembra?", { type: "check", intent: "review", rung: 2 })).length, 0);
		assert.equal(p1(checkTurn("Texto.", { type: "check", intent: "step", rung: 2 }, "rejected")).length, 0);
	});

	it("flags P1 on a worked example taught without the callout", () => {
		const call = { type: "toolCall", id: "we1", name: "worked_example", arguments: { problem: "P", steps: [{ label: "L", detail: "D" }] } };
		assert.ok(auditChat(record("Veja o exemplo.", [call])).flags.some((flag) => flag.rule === "P1"));
		assert.ok(!auditChat(record("> [!important]\n> O núcleo.", [call])).flags.some((flag) => flag.rule === "P1"));
	});
});

describe("the focus mode shortcut", () => {
	it("Mod+Shift+O toggles block focus mode, listed with the chat shortcuts", () => {
		const def = KEYBOARD_ACTIONS.find((action) => action.id === "toggle-focus-mode");
		assert.equal(def?.binding, "mod+shift+o");
		assert.equal(def?.scope, "chat");
		assert.equal(actionForBinding("mod+shift+o"), "toggle-focus-mode");
		assert.equal(KEYBOARD_ACTIONS.filter((action) => action.binding === "mod+shift+o").length, 1);
	});
});
