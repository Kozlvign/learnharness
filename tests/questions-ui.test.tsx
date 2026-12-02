// Fork: question bank (docs/questions-and-mastery.md): the question card in
// its states (picking with struck options, the answer key after a confident
// miss, an open answer's solution and self-grade, true/false), the topic
// tree, the list's plain snippets and the filter count.
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

const { QuestionCard, emptyCardState, cardHasAnswer } = await import("../components/questions/question-card.tsx");
const { flattenTopics } = await import("../components/questions/topics.ts");
const { plainSnippet } = await import("../components/questions/run-report.tsx");
const { activeFilterCount } = await import("../components/questions/question-browser.tsx");
type QuestionRecord = import("../src/core/questions/contract.ts").QuestionRecord;
type QuestionAttempt = import("../src/core/questions/contract.ts").QuestionAttempt;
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

	it("reduces a statement to one plain line", () => {
		assert.equal(plainSnippet("Find **x**:\n\n$$x^2 = 4$$ and [see](http://x)"), "Find x: [math] and see");
		assert.equal(plainSnippet("a".repeat(200), 10), "aaaaaaaaa…");
	});

	it("counts active filters, not the search text", () => {
		assert.equal(activeFilterCount({ text: "x" }), 0);
		assert.equal(activeFilterCount({ kinds: ["mcq", "tf"], rungMin: 2, rungMax: 4, smart: "ready" }), 4);
	});
});
