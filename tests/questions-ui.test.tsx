// Fork: question bank (docs/questions-and-mastery.md): the question card in
// its states (picking with struck options, the answer key after a confident
// miss, an open answer's solution and self-grade, true/false), the topic
// tree, statements with typeset math in the list and the report, and the
// filter count.
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";

const { QuestionCard, emptyCardState, cardHasAnswer } = await import("../components/questions/question-card.tsx");
const { flattenTopics } = await import("../components/questions/topics.ts");
const { RunReport } = await import("../components/questions/run-report.tsx");
const { activeFilterCount, QuestionBrowser } = await import("../components/questions/question-browser.tsx");
const { ServerEventsProvider } = await import("../components/server-events.tsx");
const { buildRunReport } = await import("../src/core/questions/report.ts");
const { emptyQuestionStats } = await import("../src/core/questions/filter.ts");
type QuestionRecord = import("../src/core/questions/contract.ts").QuestionRecord;
type QuestionAttempt = import("../src/core/questions/contract.ts").QuestionAttempt;
type QuestionRun = import("../src/core/questions/contract.ts").QuestionRun;
type QuestionListItem = import("../components/questions/api.ts").QuestionListItem;
type CardProps = Parameters<typeof QuestionCard>[0];

const AT = "2026-12-01T10:00:00.000Z";

const mcq: QuestionRecord = {
	id: "q1",
	kind: "mcq",
	origin: "manual",
	stem: "Which limit equals **one**?",
	options: [
		{ id: "a", text: "sin(x)/x as x → 0", correct: true, explanation: "The classic limit." },
		{ id: "b", text: "x as x → 0", correct: false, explanation: "That one is zero.", missClass: "discrimination" },
		{ id: "c", text: "1/x as x → 0", correct: false },
	],
	commentary: "Squeeze sin(x)/x between cos(x) and 1.",
	hints: ["Think of the unit circle.", "Squeeze it."],
	topicId: "t1",
	links: [],
	tags: [],
	rung: 3,
	difficulty: "medium",
	source: { label: "Stewart 2.3 #12", year: 2020 },
	flagged: false,
	archived: false,
	createdAt: AT,
	updatedAt: AT,
};

function props(patch: Partial<CardProps> = {}): CardProps {
	return {
		question: mcq,
		state: emptyCardState(),
		onChange() {},
		examPending: false,
		requireConfidence: false,
		glossary: null,
		topicPath: ["Mathematics", "Limits"],
		onSubmit() {},
		onDontKnow() {},
		onSaveNote: async () => {},
		onToggleFlag() {},
		...patch,
	};
}

const miss: QuestionAttempt = {
	id: "qa_1",
	questionId: "q1",
	runId: "run_1",
	mode: "drill",
	at: AT,
	mixedContext: true,
	answer: { kind: "mcq", optionId: "b" },
	outcome: "incorrect",
	gradedBy: "auto",
	confidence: "certain",
	hintsRevealed: 1,
	hintsTotal: 2,
	glossaryReveals: 0,
	elapsedMs: 12_000,
	missClass: "discrimination",
};

describe("the question card", () => {
	it("before answering: meta, options with keys, struck options, hints, confidence and the actions", () => {
		const html = renderToStaticMarkup(<QuestionCard {...props({ state: { ...emptyCardState(), optionId: "a", eliminated: ["c"], hintsRevealed: 1 } })} />);
		assert.match(html, /Mathematics › Limits/);
		assert.match(html, /Rung 3 · Transfer/);
		assert.match(html, /Stewart 2\.3 #12 · 2020/);
		assert.equal((html.match(/data-testid="question-option"/g) ?? []).length, 3);
		assert.match(html, /aria-checked="true"[^>]*data-option-id="a"/);
		assert.match(html, /line-through/);
		assert.match(html, /Think of the unit circle\./);
		assert.match(html, /Next hint \(1\/2\)/);
		assert.match(html, /data-testid="confidence-certain"/);
		assert.match(html, /data-testid="confirm-answer"/);
		assert.doesNotMatch(html, /The classic limit\./, "no explanations before the answer");
		assert.doesNotMatch(html, /data-testid="answer-review"/);
	});

	it("after a confident miss: the key, each option's diagnosis, the warning, the commentary and the stage changes", () => {
		const html = renderToStaticMarkup(<QuestionCard {...props({
			attempt: miss,
			transitions: [{ entityKey: "topic:t1", title: "Limits", from: "familiar", to: "attempted", direction: "down", reason: "overconfident-miss" }],
		})} />);
		assert.match(html, /data-testid="answer-review"/);
		assert.match(html, /data-testid="answer-outcome"[^>]*>Incorrect</);
		assert.match(html, /aria-label="Right answer"/);
		assert.match(html, /aria-label="Your answer"/);
		assert.match(html, /The classic limit\./);
		assert.match(html, /That one is zero\./);
		assert.match(html, /Picked a similar idea/);
		assert.match(html, /Sure and wrong/);
		assert.match(html, /<details open=""[^>]*data-testid="commentary"/);
		assert.match(html, /Familiar → Attempted/);
		assert.match(html, /1 of 2 hints/);
		assert.match(html, /data-testid="toggle-flag"/);
		assert.doesNotMatch(html, /data-testid="confirm-answer"/);
		assert.doesNotMatch(html, /data-testid="bank-hints"/, "hints close once graded");
	});

	it("an open question: draft, then the solution step by step and the honest grade", () => {
		const open: QuestionRecord = {
			...mcq,
			id: "q2",
			kind: "open",
			options: undefined,
			answer: "L = 1",
			steps: [{ label: "Bound it", detail: "cos x ≤ sin x / x ≤ 1" }, { label: "Squeeze", detail: "Both bounds → 1" }],
		};
		const drafting = renderToStaticMarkup(<QuestionCard {...props({ question: open, state: { ...emptyCardState(), text: "my work" } })} />);
		assert.match(drafting, /data-testid="open-answer"/);
		assert.match(drafting, /data-testid="show-solution"/);
		assert.doesNotMatch(drafting, /L = 1/);
		const solving = renderToStaticMarkup(<QuestionCard {...props({ question: open, state: { ...emptyCardState(), text: "my work", solutionShown: true, stepsShown: 1, selfGrade: { outcome: "partial" } } })} />);
		assert.match(solving, /L = 1/);
		assert.match(solving, /Solution steps · 1\/2/);
		assert.match(solving, /Bound it/);
		assert.doesNotMatch(solving, /Both bounds/);
		assert.match(solving, /data-testid="self-grade"/);
		assert.match(solving, /data-testid="miss-execution"/);
		assert.equal(cardHasAnswer(open, { ...emptyCardState(), solutionShown: true }), false);
		assert.equal(cardHasAnswer(open, { ...emptyCardState(), solutionShown: true, selfGrade: { outcome: "correct" } }), true);
		// In an exam the solution waits for the end.
		const exam = renderToStaticMarkup(<QuestionCard {...props({ question: open, examPending: true, state: { ...emptyCardState(), text: "x" } })} />);
		assert.doesNotMatch(exam, /data-testid="show-solution"/);
		assert.match(exam, /Save answer/);
		assert.match(exam, /graded when you finish the exam/);
	});

	it("true or false shows both verdicts with their keys", () => {
		const tf: QuestionRecord = { ...mcq, id: "q3", kind: "tf", options: undefined, tf: { answer: false, explanation: "Not always." } };
		const html = renderToStaticMarkup(<QuestionCard {...props({ question: tf, state: { ...emptyCardState(), tf: true } })} />);
		assert.match(html, /data-testid="question-true"/);
		assert.match(html, /<kbd[^>]*>C<\/kbd>/);
		assert.match(html, /<kbd[^>]*>E<\/kbd>/);
		assert.equal(cardHasAnswer(tf, { ...emptyCardState(), tf: false }), true);
	});

	it("blindContext hides topicPath and reason until answered or explicitly revealed", () => {
		const blindHtml = renderToStaticMarkup(
			<QuestionCard
				{...props({
					blindContext: true,
					topicPath: ["Calculus", "Chain rule"],
					reason: { title: "Chain rule", category: "ready" },
				})}
			/>,
		);
		assert.match(blindHtml, /data-testid="blind-context-pill"/);
		assert.match(blindHtml, /data-testid="reveal-topic-btn"/);
		assert.doesNotMatch(blindHtml, /Chain rule/);

		const revealedHtml = renderToStaticMarkup(
			<QuestionCard
				{...props({
					blindContext: true,
					topicPath: ["Calculus", "Chain rule"],
					reason: { title: "Chain rule", category: "ready" },
					state: { ...emptyCardState(), topicRevealed: true },
				})}
			/>,
		);
		assert.match(revealedHtml, /Calculus › Chain rule/);
		assert.match(revealedHtml, /Topic revealed/);
	});
});

describe("bank page helpers", () => {
	it("flattens topics depth first, siblings by name, orphans as roots", () => {
		const topic = (id: string, name: string, parentId: string | null) => ({ id, name, parentId, createdAt: AT, updatedAt: AT });
		const rows = flattenTopics([topic("b", "Physics", null), topic("a", "Mathematics", null), topic("c", "Limits", "a"), topic("d", "Algebra", "a"), topic("e", "Lost", "gone")]);
		assert.deepEqual(rows.map((row) => [row.topic.id, row.depth]), [["e", 0], ["a", 0], ["d", 1], ["c", 1], ["b", 0]]);
		assert.deepEqual(rows[3]!.path, ["Mathematics", "Limits"]);
	});

	it("counts active filters, not the search text", () => {
		assert.equal(activeFilterCount({ text: "x" }), 0);
		assert.equal(activeFilterCount({ kinds: ["mcq", "tf"], rungMin: 2, rungMax: 4, smart: "ready" }), 4);
	});
});

describe("statements in lists", () => {
	const fraction = String.raw`\dfrac{12}{(0{,}2)^2}`;
	const mathQuestion: QuestionRecord = { ...mcq, id: "q-math", stem: `Qual é o valor de $${fraction}$ em notação **científica**?` };
	const typeset = (root: ParentNode) => [...root.querySelectorAll(".katex[data-tex]")].map((node) => node.getAttribute("data-tex"));

	it("the bank's list typesets each statement's math", async () => {
		const { window, document } = parseHTML("<html><body></body></html>");
		const item: QuestionListItem = { question: mathQuestion, stats: emptyQuestionStats(), topicPath: ["Matemática"], linkTitles: {} };
		const body = { items: [item], total: 1, counts: { total: 1, unsolved: 1, wrong: 0, right: 0 }, offset: 0 };
		const globals = { window, document, IS_REACT_ACT_ENVIRONMENT: true, fetch: async () => new Response(JSON.stringify(body), { status: 200 }) };
		const previous = Object.getOwnPropertyDescriptors(globalThis);
		Object.assign(globalThis, globals);
		const host = document.createElement("div"); document.body.append(host);
		const root = createRoot(host);
		const noop = async () => {};
		try {
			await act(async () => root.render(
				<ServerEventsProvider connect={() => ({ close() {}, onOpen() {}, onEvent() {} })}>
					<QuestionBrowser
						overview={null} filter={{}} onFilter={() => {}} sort="newest" onSort={() => {}}
						onPractice={noop} onExam={noop} onSaveNotebook={noop} onEdit={() => {}} onDelete={noop}
						onAddToNotebook={noop} onRemoveFromNotebook={noop} onNewQuestion={() => {}} busy={false} error={null}
					/>
				</ServerEventsProvider>,
			));
			await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
			const row = host.querySelector('[data-testid="solve-question"]');
			assert.ok(row, "the row is listed");
			assert.deepEqual(typeset(row), [fraction]);
			assert.equal(row.querySelector("strong")?.textContent, "científica");
			assert.ok(!row.textContent.includes("$"), "no raw TeX delimiters");
			assert.ok(row.querySelector('[data-lh-i18n="off"] .line-clamp-2'));
		} finally {
			await act(async () => root.unmount()); host.remove();
			for (const key of Object.keys(globals)) {
				if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
				else Reflect.deleteProperty(globalThis, key);
			}
		}
	});

	it("a run's report typesets each statement's math on one line", () => {
		const run: QuestionRun = { id: "run_1", mode: "drill", title: "Drill", questionIds: [mathQuestion.id], feedback: "immediate", mixedContext: false, createdAt: AT, finishedAt: AT };
		const report = buildRunReport(run, new Map([[mathQuestion.id, mathQuestion]]), [], [], (key) => key);
		const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
		const html = renderToStaticMarkup(
			<AppRouterContext.Provider value={router as never}>
				<RunReport view={{ run, questions: [mathQuestion], attempts: {}, report, topicPaths: {}, titles: {} }} onReload={() => {}} />
			</AppRouterContext.Provider>,
		);
		const { document } = parseHTML(`<html><body>${html}</body></html>`);
		const snippet = document.querySelector("[data-question-snippet]");
		assert.ok(snippet, "the statement is listed");
		assert.deepEqual(typeset(snippet), [fraction]);
		assert.ok(!snippet.textContent.includes("$"), "no raw TeX delimiters");
		assert.ok(snippet.querySelector(".line-clamp-1"));
	});
});
