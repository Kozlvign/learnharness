// Fork: progressive hints, the notebook's hint request and the stuck nudge
// (docs/rigor.md, docs/notebook.md, docs/reading-flow.md): the answer's hint
// counts, the audit, the tool description, the dock and notebook controls,
// the answered card's badge, the nudge's timing and its settings row.
import React, { act, useState } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it, mock } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-progressive-hints-"));
process.env.LH_DATA_DIR = scratch;
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const core = await import("../src/core/index.ts");
const { ChatInputError, parseChatInput, DEFAULT_NOTEBOOK_PREFS, emptyNotebookDocument } = core;
const { auditChat, renderAuditMarkdown, renderTranscript } = await import("../src/core/teaching-audit.ts");
const { teachQuizToolFor, teachExplainToolFor, probeQuizTool } = await import("../src/agent/tools.ts");
const { QuestionHints } = await import("../components/question-hints.tsx");
const { AnsweredCard } = await import("../components/answered-card.tsx");
const { StuckNudgeBanner, useStuckNudge, STUCK_NUDGE_TICK_MS } = await import("../components/reading/stuck-nudge.tsx");
const { NotebookDrawer, notebookHintContent, NOTEBOOK_HINT_REQUEST } = await import("../components/notebook/notebook-drawer.tsx");
const { NotebookStore } = await import("../components/notebook/notebook-store.ts");
const { ReadingSettingsView } = await import("../components/reading/reading-settings.tsx");
const { SideThreadBody } = await import("../components/side-thread.tsx");
const { renderWithInteractionLayers } = await import("./interaction-layer-render.tsx");
type QuestionAnswerData = import("../src/core/question-core.ts").QuestionAnswerData;
type NotebookTransport = import("../components/notebook/api.ts").NotebookTransport;

const quizAnswer = (extra: Partial<QuestionAnswerData> = {}): QuestionAnswerData => ({
	kind: "quiz", tool: "quiz", questionText: "Slope at P?", options: [{ index: 1, label: "4" }, { index: 2, label: "2" }],
	dontKnow: false, answers: [{ index: 1, label: "4", value: "4" }], correct: true, correctIndices: [1],
	answeredAt: "2026-12-01T00:00:00.000Z", ...extra,
} as QuestionAnswerData);

// ─── the answer event ─────────────────────────────────────────────────────────

describe("the answer's hint counts", () => {
	it("keeps opened hints, drops zero, refuses impossible counts", () => {
		const helped = parseChatInput({ type: "answer", toolCallId: "q1", answer: quizAnswer({ hintsRevealed: 1, hintsTotal: 2 }) });
		if (helped.type !== "answer") throw new Error("not an answer");
		assert.equal(helped.answer.hintsRevealed, 1);
		assert.equal(helped.answer.hintsTotal, 2);
		const none = parseChatInput({ type: "answer", toolCallId: "q1", answer: quizAnswer({ hintsRevealed: 0, hintsTotal: 2 }) });
		if (none.type !== "answer") throw new Error("not an answer");
		assert.ok(!("hintsRevealed" in none.answer) && !("hintsTotal" in none.answer));
		for (const counts of [{ hintsRevealed: 3, hintsTotal: 2 }, { hintsRevealed: -1, hintsTotal: 2 }, { hintsRevealed: 1.5, hintsTotal: 2 }, { hintsRevealed: 1 }, { hintsRevealed: "1", hintsTotal: 2 }, { hintsRevealed: 4, hintsTotal: 4 }]) {
			assert.throws(() => parseChatInput({ type: "answer", toolCallId: "q1", answer: { ...quizAnswer(), ...counts } }), ChatInputError, JSON.stringify(counts));
		}
	});
});

// ─── the tools and the audit ──────────────────────────────────────────────────

describe("hints in the teach tools and the audit", () => {
	it("only the teach tools describe hints", () => {
		const ctx = { chatId: "chat_x", chatStore: { getChat: () => null } } as never;
		assert.match(teachQuizToolFor(ctx).description, /`hints`/);
		assert.match(teachExplainToolFor(ctx).description, /`hints`/);
		assert.doesNotMatch(probeQuizTool.description, /`hints`/);
	});

	function hintedSession() {
		let t = 0;
		const at = () => ++t;
		const quiz = { type: "toolCall", id: "q1", name: "quiz", arguments: {
			type: "check", nodeId: "n1", intent: "step", rung: 2, question: "Q?", options: [{ label: "a" }, { label: "b" }],
			explanation: "E", correctAnswer: "a", hints: ["Say the rule in words.", "Try it with 24 and 42."],
		} };
		return {
			id: "chat_hints", title: "Hints", messages: [
				{ role: "user", content: [{ type: "text", text: "Quero aprender." }], timestamp: at() },
				{ role: "custom", customType: "probe-handoff", content: "", display: false, details: null, timestamp: at() },
				{ role: "assistant", content: [{ type: "text", text: "> [!IMPORTANT]\n> Núcleo." }, quiz], stopReason: "toolUse", timestamp: at(), api: "x", provider: "x", model: "m", usage: {} },
				{ role: "toolResult", toolCallId: "q1", toolName: "quiz", content: [{ type: "text", text: "{}" }], details: { kind: "quiz", correct: true, answers: [{ label: "a", value: "a" }], dontKnow: false, questionText: "Q?", hintsRevealed: 1, hintsTotal: 2 }, isError: false, timestamp: at() },
			],
		} as never;
	}

	it("records the hints a question carried and the ones opened", () => {
		const record = hintedSession();
		const report = auditChat(record);
		const q = report.questions.find((question) => question.callId === "q1")!;
		assert.equal(q.hintsTotal, 2);
		assert.equal(q.hintsRevealed, 1);
		const markdown = renderAuditMarkdown(report, record);
		assert.match(markdown, /Perguntas com dicas progressivas: 1 · respondidas depois de abrir dica: 1 \(msg 2: 1\/2, certa\)/);
		const transcript = renderTranscript(record);
		assert.match(transcript, /- Dica 1: Say the rule in words\./);
		assert.match(transcript, /- Dica 2: Try it with 24 and 42\./);
		assert.match(transcript, /dicas abertas 1\/2/);
	});
});

// ─── the controls ─────────────────────────────────────────────────────────────

describe("the hint controls", () => {
	it("one button opens the hints one at a time; the opened ones stay listed", () => {
		const items = ["First $x$.", "Second."];
		const closed = renderToStaticMarkup(<QuestionHints items={items} revealed={0} onReveal={() => {}} />);
		assert.match(closed, />Hint \(0\/2\)</);
		assert.doesNotMatch(closed, /question-hints-item/);
		const one = renderToStaticMarkup(<QuestionHints items={items} revealed={1} onReveal={() => {}} />);
		assert.equal(one.split('data-testid="question-hints-item"').length - 1, 1);
		assert.match(one, />Next hint \(1\/2\)</);
		const all = renderToStaticMarkup(<QuestionHints items={items} revealed={2} onReveal={() => {}} />);
		assert.equal(all.split('data-testid="question-hints-item"').length - 1, 2);
		assert.doesNotMatch(all, /question-hints-reveal/);
		assert.equal(renderToStaticMarkup(<QuestionHints items={items} revealed={2} shown={false} onReveal={() => {}} />), "", "folded strip with all hints opened renders nothing");
		assert.equal(renderToStaticMarkup(<QuestionHints items={[]} revealed={0} onReveal={() => {}} />), "");
	});

	it("the answered card says how many hints were used", () => {
		assert.match(renderToStaticMarkup(<AnsweredCard answer={quizAnswer({ hintsRevealed: 1, hintsTotal: 2 })} />), />1 hint used</);
		assert.match(renderToStaticMarkup(<AnsweredCard answer={quizAnswer({ hintsRevealed: 2, hintsTotal: 2 })} />), />2 hints used</);
		assert.doesNotMatch(renderToStaticMarkup(<AnsweredCard answer={quizAnswer()} />), /answered-hints/);
	});

	it("the nudge offers what applies, and its close button only dismisses", () => {
		let dismissed = 0;
		const both = renderToStaticMarkup(<StuckNudgeBanner onNextHint={() => {}} onAskHint={() => {}} askLabel="Ask for a hint on my notebook" onDismiss={() => { dismissed++; }} />);
		assert.match(both, /data-testid="stuck-nudge-next-hint"/);
		assert.match(both, />Ask for a hint on my notebook</);
		assert.match(both, /aria-label="Not now"/);
		const askOnly = renderToStaticMarkup(<StuckNudgeBanner onAskHint={() => {}} askLabel="Ask a side question" onDismiss={() => {}} />);
		assert.doesNotMatch(askOnly, /stuck-nudge-next-hint/);
		assert.equal(dismissed, 0);
	});

	it("Settings → Reading shows the nudge toggle, and the minutes only while it is on", () => {
		const prefs = core.sanitizeReadingPrefs(undefined);
		const view = (stuckNudge: { enabled: boolean; minutes: number }) => renderToStaticMarkup(
			<ReadingSettingsView prefs={{ ...prefs, stuckNudge }} onPatch={() => {}} speechAvailable={false} voices={[]} locale="pt-BR" testing={false} onTestVoice={() => {}} />,
		);
		const on = view({ enabled: true, minutes: 4 });
		assert.match(on, /Gentle hint nudge when stuck/);
		assert.match(on, /data-testid="reading-stuck-minutes"/);
		assert.match(on, />4 min</);
		assert.doesNotMatch(view({ enabled: false, minutes: 4 }), /reading-stuck-minutes/);
	});
});

// ─── the notebook ─────────────────────────────────────────────────────────────

describe("the notebook's hint request", () => {
	async function loadedStore(page: { text?: string } = {}) {
		const doc = emptyNotebookDocument();
		doc.pages[0]!.text = page.text ?? "";
		const transport: NotebookTransport = {
			fetchNotebook: async () => doc,
			fetchNotebookSummary: async () => false,
			putNotebook: async () => {},
			fetchNotebookPrefs: async () => ({ ...DEFAULT_NOTEBOOK_PREFS, mode: "notes" }),
			putNotebookPrefs: async () => {},
		};
		const store = new NotebookStore("chat_hint", transport);
		await store.ensureLoaded();
		return store;
	}

	it("takes what is on screen: the notes (or their selection), nothing when empty", async () => {
		assert.deepEqual(await notebookHintContent({ text: " ba = 36 + ab ", strokes: [] }, "notes"), { image: null, notes: "ba = 36 + ab" });
		assert.deepEqual(await notebookHintContent({ text: "all of it", strokes: [] }, "split", "of it"), { image: null, notes: "of it" });
		assert.equal(await notebookHintContent({ text: "notes only", strokes: [] }, "sketch"), null);
		assert.equal(await notebookHintContent({ text: "  ", strokes: [] }, "notes"), null);
		assert.match(NOTEBOOK_HINT_REQUEST, /hint/);
	});

	it("shows Ask for a hint when there is a step, the peeked question's hints and the nudge", async () => {
		const store = await loadedStore({ text: "my working" });
		const html = renderWithInteractionLayers(
			<NotebookDrawer store={store} columnRef={{ current: null }} onClose={() => {}} peek={{ kind: "question", text: "Find ab." }} sendTarget={null}
				onAskHint={async () => null} hints={{ items: ["h1", "h2"], revealed: 0, onReveal: () => {} }} nudge={<span data-testid="nudge-slot" />} />,
		);
		assert.match(html, /data-testid="notebook-ask-hint"/);
		assert.match(html, /data-testid="notebook-hints-reveal"/);
		assert.match(html, /data-testid="nudge-slot"/);
		const plain = renderWithInteractionLayers(<NotebookDrawer store={store} columnRef={{ current: null }} onClose={() => {}} peek={null} sendTarget={null} />);
		assert.doesNotMatch(plain, /notebook-ask-hint|notebook-hints/);
	});
});

// ─── live: the dock's hints and the nudge's timing ───────────────────────────

describe("live", async () => {
	const { parseHTML } = await import("linkedom");
	const { createRoot } = await import("react-dom/client");
	const { QuestionDock } = await import("../components/question-dock.tsx");

	async function withDom<T>(run: (host: HTMLElement, root: import("react-dom/client").Root) => Promise<T>): Promise<T> {
		const dom = parseHTML("<html><body></body></html>");
		Object.defineProperty(dom.document, "visibilityState", { configurable: true, get: () => "visible" });
		const previous = new Map<string, PropertyDescriptor | undefined>();
		for (const [key, value] of Object.entries({ window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} disconnect() {} } })) {
			previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
			Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
		}
		const host = document.createElement("div"); document.body.append(host);
		const root = createRoot(host);
		try {
			return await run(host, root);
		} finally {
			await act(async () => root.unmount());
			for (const [key, descriptor] of previous) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as Record<string, unknown>)[key];
		}
	}

	it("the dock opens hints on request and sends how many were opened", async () => {
		await withDom(async (host, root) => {
			let sent: QuestionAnswerData | undefined;
			function Harness() {
				const [revealed, setRevealed] = useState(0);
				return <QuestionDock toolName="quiz" toolCallId="q1"
					input={{ type: "check", question: "Slope?", options: [{ label: "4" }, { label: "2" }], correctAnswer: "4", explanation: "The derivative is 4.", hints: ["Differentiate first.", "At $x=1$, $2x=2$."] } as never}
					expanded onExpand={() => {}} onSubmit={(answer) => { sent = answer; }} dictationClaim={false}
					hintsRevealed={revealed} onRevealHint={() => setRevealed((n) => n + 1)} />;
			}
			await act(async () => root.render(<Harness />));
			const reveal = () => host.querySelector<HTMLButtonElement>('[data-testid="question-hints-reveal"]');
			assert.match(reveal()!.textContent ?? "", /Hint \(0\/2\)/);
			assert.equal(host.querySelectorAll('[data-testid="question-hints-item"]').length, 0, "no hint shows up front");
			await act(async () => { reveal()!.click(); });
			assert.equal(host.querySelectorAll('[data-testid="question-hints-item"]').length, 1);
			assert.match(reveal()!.textContent ?? "", /Next hint \(1\/2\)/);
			const option = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((button) => button.textContent?.includes("4"))!;
			await act(async () => { option.click(); });
			const submit = host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
			await act(async () => { submit.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
			assert.equal(sent?.hintsRevealed, 1);
			assert.equal(sent?.hintsTotal, 2);
		});
	});

	it("the plugin-aware submission path captures the count with the question's hints", async () => {
		const { buildAnswer, validatePluginBuiltinSubmissionAnswer } = core;
		await withDom(async (host, root) => {
			let captured: import("../src/core/question-core.ts").AnswerRequest | undefined;
			let question: import("../src/core/question-core.ts").QuestionData | undefined;
			await act(async () => root.render(<QuestionDock toolName="quiz" toolCallId="q2"
				input={{ type: "check", question: "Slope?", options: [{ label: "4" }, { label: "2" }], correctAnswer: "4", explanation: "E.", hints: ["h1", "h2", "h3"] } as never}
				expanded onExpand={() => {}} onSubmit={() => {}} dictationClaim={false} hintsRevealed={2} onRevealHint={() => {}}
				onPrepareSubmission={(capture) => { question = capture.question; captured = capture.capture(); }} />));
			const option = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((button) => button.textContent?.includes("4"))!;
			await act(async () => { option.click(); });
			const submit = host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
			await act(async () => { submit.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
			assert.equal(captured?.hintsRevealed, 2);
			assert.deepEqual(question?.hints, ["h1", "h2", "h3"]);
			// What ChatView's prepareBuiltin does: the validated answer, plus the host-owned count.
			const validated = validatePluginBuiltinSubmissionAnswer(question!, { values: captured!.values!, images: [] });
			const answer = buildAnswer(question!, { ...validated, hintsRevealed: captured!.hintsRevealed }, "quiz");
			assert.equal(answer.hintsRevealed, 2);
			assert.equal(answer.hintsTotal, 3);
		});
	});

	it("openAndAsk opens the step's conversation and sends the sketch and the notes in one step", async () => {
		const { useSideThread } = await import("../components/use-side-thread.ts");
		const { ServerEventsProvider } = await import("../components/server-events.tsx");
		const IMAGE = `${"d".repeat(32)}.png`;
		const posts: Record<string, unknown>[] = [];
		const realFetch = globalThis.fetch;
		globalThis.fetch = (async (url: string, init?: RequestInit) => {
			if (init?.method === "POST") {
				posts.push(JSON.parse(String(init.body)));
				const thread = { id: "side_msg_t1", anchor: { messageId: "msg_t1", partId: "msg_t1-t0", blockIndex: 0, blockText: "Teach" }, open: true, createdAt: "", messages: [{ id: "u", role: "user", text: NOTEBOOK_HINT_REQUEST, attachments: [IMAGE], at: "" }] };
				return new Response(`${JSON.stringify({ type: "thread", thread })}\n${JSON.stringify({ type: "done", thread })}\n`);
			}
			return Response.json({ threads: [], answering: {} });
		}) as typeof fetch;
		try {
			await withDom(async (host, root) => {
				const messages = [
					core.newUserMessage("teach me"),
					{ id: "msg_t1", role: "assistant", content: [{ type: "text", text: "Teach" }], stopReason: "stop", api: "x", provider: "x", model: "m", usage: {}, timestamp: 1 },
				] as never;
				let side!: ReturnType<typeof useSideThread>;
				function Harness() {
					side = useSideThread("chat_h", messages, () => "dock thinking");
					return <span data-testid="thread">{side.state?.threadId ?? "closed"}</span>;
				}
				const source = { close() {}, onOpen() {}, onEvent() {} };
				await act(async () => root.render(<ServerEventsProvider connect={() => source}><Harness /></ServerEventsProvider>));
				let sent = false;
				await act(async () => {
					sent = await side.openAndAsk({ sourceMessageId: "msg_t1", anchor: { kind: "composer" } }, NOTEBOOK_HINT_REQUEST, { attachments: [IMAGE], working: "Notebook notes:\nba = 36 + ab" });
				});
				assert.equal(sent, true);
				assert.equal(host.querySelector('[data-testid="thread"]')!.textContent, "side_msg_t1");
				assert.equal(posts.length, 1);
				assert.equal(posts[0]!.text, NOTEBOOK_HINT_REQUEST);
				assert.deepEqual(posts[0]!.attachments, [IMAGE]);
				assert.equal(posts[0]!.working, "dock thinking\n\nNotebook notes:\nba = 36 + ab");
				assert.equal((posts[0]!.anchor as { messageId: string }).messageId, "msg_t1");
				assert.deepEqual(posts[0]!.quotes, []);

				// Opening with a stale pendingPassage first must NOT leak that quote into a notebook hint request.
				await act(async () => {
					side.open({ sourceMessageId: "msg_t1", anchor: { kind: "composer" }, passage: { text: "stale highlight", sourceMessageId: "msg_t1" } });
				});
				await act(async () => {
					await side.openAndAsk({ sourceMessageId: "msg_t1", anchor: { kind: "composer" } }, NOTEBOOK_HINT_REQUEST, { working: "Notebook notes:\nupdated" });
				});
				assert.equal(posts.length, 2);
				assert.deepEqual(posts[1]!.quotes, [], "notebook hint request clears unrelated pending passage");
			});
		} finally {
			globalThis.fetch = realFetch;
		}
	});

	it("the side composer takes images and shows them on the learner's message", () => {
		const html = renderWithInteractionLayers(<SideThreadBody
			state={{ threadId: "side_x", segmentId: "x", answering: false, streamText: "", mode: "popover", anchor: { kind: "composer" },
				messages: [{ id: "u", role: "user", text: "", attachments: [`${"e".repeat(32)}.png`], at: "" }] }}
			onAsk={async () => true} onStop={() => {}} onExpand={() => {}} onFloat={() => {}} onClose={() => {}} />);
		assert.match(html, /data-testid="attach-field-images"/);
		assert.match(html, /data-testid="message-images"/);
		assert.match(html, new RegExp(`/api/attachments/${"e".repeat(32)}\\.png`));
	});

	it("notebook unfolds the peek strip when a hint is revealed externally (e.g. from the stuck nudge)", async () => {
		const doc = emptyNotebookDocument();
		const transport: NotebookTransport = {
			fetchNotebook: async () => doc,
			fetchNotebookSummary: async () => false,
			putNotebook: async () => {},
			fetchNotebookPrefs: async () => ({ ...DEFAULT_NOTEBOOK_PREFS, mode: "notes" }),
			putNotebookPrefs: async () => {},
		};
		const store = new NotebookStore("chat_peek_unfold", transport);
		await store.ensureLoaded();
		await withDom(async (host, root) => {
			function Harness() {
				const [revealed, setRevealed] = useState(0);
				return <NotebookDrawer store={store} columnRef={{ current: null }} onClose={() => {}}
					peek={{ kind: "question", text: "Find ab." }} sendTarget={null}
					hints={{ items: ["State the rule in words.", "Try 24 and 42."], revealed, onReveal: () => setRevealed((n) => n + 1) }}
					nudge={<StuckNudgeBanner onNextHint={() => setRevealed((n) => n + 1)} onDismiss={() => {}} />} />;
			}
			await act(async () => root.render(<Harness />));
			assert.equal(host.querySelectorAll('[data-testid="notebook-hints-item"]').length, 0);
			const nextBtn = host.querySelector<HTMLButtonElement>('[data-testid="stuck-nudge-next-hint"]')!;
			await act(async () => { nextBtn.click(); });
			assert.equal(host.querySelectorAll('[data-testid="notebook-hints-item"]').length, 1, "unfolded strip shows the newly revealed hint");
		});
	});

	it("the nudge comes due after the minutes of visible time, once per question", async () => {
		mock.timers.enable({ apis: ["setInterval", "Date"], now: 0 });
		try {
			await withDom(async (host, root) => {
				let dismiss = () => {};
				function Probe({ id, active }: { id: string; active: boolean }) {
					const nudge = useStuckNudge({ key: id, active, enabled: true, minutes: 1 });
					dismiss = nudge.dismiss;
					return <span data-testid="due">{nudge.due ? "due" : "waiting"}</span>;
				}
				const due = () => host.querySelector('[data-testid="due"]')!.textContent;
				const tick = async (ms: number) => { for (let at = 0; at < ms; at += STUCK_NUDGE_TICK_MS) await act(async () => { mock.timers.tick(STUCK_NUDGE_TICK_MS); }); };
				await act(async () => root.render(<Probe id="q1" active={false} />));
				await tick(120_000);
				assert.equal(due(), "waiting", "a closed check does not count");
				await act(async () => root.render(<Probe id="q1" active />));
				await tick(55_000);
				assert.equal(due(), "waiting");
				await tick(10_000);
				assert.equal(due(), "due");
				await act(async () => { dismiss(); });
				assert.equal(due(), "waiting", "dismissed for this question");
				await tick(120_000);
				assert.equal(due(), "waiting", "never again for it");
				await act(async () => root.render(<Probe id="q2" active />));
				await tick(65_000);
				assert.equal(due(), "due", "a new question counts on its own");
			});
		} finally {
			mock.timers.reset();
		}
	});
});
