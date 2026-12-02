/**
 * Mastery & Evolution UI tests (fork feature, docs/questions-and-mastery.md — M4):
 * pure grouping, filtering, challenge readiness, plus SSR rendering of
 * MasteryStrip, MasteryEvolutionTab and MasteryAnalyticsTab.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { MasteryEntityView, MasteryTimelineView } from "../src/core/index.ts";

const {
	groupMasteryEntities,
	matchesMasteryFilter,
	summarizeChallengeReadiness,
} = await import("../components/mastery/helpers.ts");
const { MasteryLegend, MasteryStrip } = await import("../components/mastery/mastery-strip.tsx");
const { MasteryEvolutionTab } = await import("../components/mastery/mastery-evolution-tab.tsx");
const { MasteryAnalyticsTab } = await import("../components/mastery/mastery-analytics-tab.tsx");

const NOW = Date.parse("2026-11-25T12:00:00.000Z");

function entity(patch: Partial<MasteryEntityView> & { key: string; title: string }): MasteryEntityView {
	const stage = patch.stage ?? "not_started";
	return {
		kind: "plan",
		firstSeenAt: "2026-11-01T10:00:00.000Z",
		updatedAt: "2026-11-20T10:00:00.000Z",
		stage,
		stageSince: null,
		proficientAt: null,
		peakStage: stage,
		highestRung: null,
		lastEventAt: null,
		lastGradedAt: null,
		freshness: null,
		openGaps: [],
		counts: {
			events: 0,
			correct: 0,
			partial: 0,
			incorrect: 0,
			ungraded: 0,
			independent: 0,
			assisted: 0,
			luckyGuesses: 0,
			overconfidentMisses: 0,
			dontKnow: 0,
		},
		missClasses: { cue: 0, discrimination: 0, execution: 0, careless: 0, structural: 0 },
		luckyGuessAt: null,
		overconfidentMissAt: null,
		regressedAt: null,
		challengePassed: false,
		nextGate: {
			nextStage: stage === "mastered" ? null : "familiar",
			progress: stage === "mastered" ? 1 : 0,
			readyToMaster: false,
			requirements: [],
		},
		...patch,
	};
}

describe("mastery UI helpers", () => {
	const items: MasteryEntityView[] = [
		entity({
			key: "plan:c1:n1",
			title: "One-sided limits",
			chatId: "c1",
			courseTitle: "Calculus",
			planId: "p1",
			planTitle: "Ch. 2 Limits",
			planOrder: 0,
			nodeOrder: 0,
			stage: "mastered",
			peakStage: "mastered",
			highestRung: 4,
			freshness: { state: "due", elapsedDays: 20, halfLifeDays: 14, dueAt: "2026-11-19T10:00:00.000Z" },
		}),
		entity({
			key: "plan:c1:n2",
			title: "Squeeze theorem",
			chatId: "c1",
			courseTitle: "Calculus",
			planId: "p1",
			planTitle: "Ch. 2 Limits",
			planOrder: 0,
			nodeOrder: 1,
			stage: "proficient",
			stageSince: "2026-11-23T12:00:00.000Z",
			proficientAt: "2026-11-23T12:00:00.000Z",
			peakStage: "proficient",
			highestRung: 3,
			freshness: { state: "fresh", elapsedDays: 2, halfLifeDays: 7, dueAt: "2026-11-30T10:00:00.000Z" },
			nextGate: { nextStage: "mastered", progress: 0.25, readyToMaster: true, requirements: [] },
		}),
		entity({
			key: "plan:c1:n3",
			title: "Continuity",
			chatId: "c1",
			courseTitle: "Calculus",
			planId: "p1",
			planTitle: "Ch. 2 Limits",
			planOrder: 0,
			nodeOrder: 2,
			stage: "familiar",
			peakStage: "mastered",
			regressedAt: "2026-11-24T10:00:00.000Z",
			overconfidentMissAt: "2026-11-24T10:00:00.000Z",
			openGaps: ["removable-discontinuity"],
		}),
	];

	it("groups plan entities by course and plan in node order", () => {
		const sections = groupMasteryEntities(items, "plan");
		assert.equal(sections.length, 1);
		assert.equal(sections[0]!.title, "Calculus");
		assert.equal(sections[0]!.groups.length, 1);
		assert.deepEqual(
			sections[0]!.groups[0]!.entities.map((e) => e.title),
			["One-sided limits", "Squeeze theorem", "Continuity"],
		);
	});

	it("filters by quick filters (regressed, recheck, overconfident, gaps) and search text", () => {
		assert.equal(items.filter((e) => matchesMasteryFilter(e, "regressed", "")).length, 1);
		assert.equal(items.filter((e) => matchesMasteryFilter(e, "recheck", "")).length, 1);
		assert.equal(items.filter((e) => matchesMasteryFilter(e, "overconfident", "")).length, 1);
		assert.equal(items.filter((e) => matchesMasteryFilter(e, "gaps", "")).length, 1);
		assert.equal(items.filter((e) => matchesMasteryFilter(e, "all", "squeeze")).length, 1);
	});

	it("summarizes mastery challenge readiness accurately", () => {
		const readiness = summarizeChallengeReadiness(items, NOW);
		assert.equal(readiness.regressed, 1);
		assert.equal(readiness.readyToMaster, 1);
		assert.equal(readiness.fading, 1);
		assert.equal(readiness.fragile, 0);
		assert.equal(readiness.totalActionable, 3);
	});
});

describe("mastery UI rendering", () => {
	it("renders MasteryStrip blocks with stages and legend", () => {
		const entities = [
			entity({ key: "topic:t1", kind: "topic", title: "Derivatives", stage: "mastered", highestRung: 5 }),
			entity({ key: "topic:t2", kind: "topic", title: "Integrals", stage: "attempted", regressedAt: "2026-11-24T00:00:00.000Z" }),
		];
		const html = renderToStaticMarkup(
			React.createElement(
				"div",
				null,
				React.createElement(MasteryStrip, { entities, showLabels: true }),
				React.createElement(MasteryLegend),
			),
		);
		assert.ok(html.includes("data-testid=\"mastery-strip\""));
		assert.ok(html.includes("data-stage=\"mastered\""));
		assert.ok(html.includes("data-stage=\"attempted\""));
		assert.ok(html.includes("Derivatives"));
		assert.ok(html.includes("data-testid=\"mastery-legend\""));
	});

	it("renders MasteryEvolutionTab and MasteryAnalyticsTab cleanly", () => {
		const timeline: MasteryTimelineView = {
			generatedAt: "2026-11-25T12:00:00.000Z",
			from: "2026-08-27T12:00:00.000Z",
			transitions: [
				{
					id: "tr1",
					eventId: "ev1",
					at: "2026-11-24T14:00:00.000Z",
					entityKey: "topic:t1",
					title: "Chain rule",
					kind: "topic",
					source: "questions",
					from: "proficient",
					to: "mastered",
					direction: "up",
					reason: "spaced-mixed",
					mixedContext: true,
				},
			],
			series: [
				{ at: "2026-11-18T12:00:00.000Z", counts: { not_started: 1, attempted: 0, familiar: 1, proficient: 1, mastered: 0 } },
				{ at: "2026-11-25T12:00:00.000Z", counts: { not_started: 0, attempted: 0, familiar: 1, proficient: 1, mastered: 1 } },
			],
			calibration: {
				bands: {
					guess: { answered: 2, correct: 1, partial: 0, rate: 0.5 },
					unsure: { answered: 4, correct: 3, partial: 0, rate: 0.75 },
					certain: { answered: 5, correct: 4, partial: 0, rate: 0.8 },
				},
				bins: [],
			},
			misses: {
				misses: 2,
				byClass: { cue: 1, discrimination: 1, execution: 0, careless: 0, structural: 0, unclassified: 0 },
				dontKnow: 0,
				overconfident: 1,
			},
			retention: {
				retests: 3,
				held: 2,
				rate: 0.667,
				byElapsed: [
					{ maxDays: 3, retests: 1, held: 1, rate: 1 },
					{ maxDays: 7, retests: 2, held: 1, rate: 0.5 },
					{ maxDays: 30, retests: 0, held: 0, rate: null },
					{ maxDays: null, retests: 0, held: 0, rate: null },
				],
			},
		};

		const evoHtml = renderToStaticMarkup(
			React.createElement(MasteryEvolutionTab, {
				transitions: timeline.transitions,
				days: 90,
				onDays: () => {},
				filter: "all",
				onFilter: () => {},
				onSelectEntity: () => {},
			}),
		);
		assert.ok(evoHtml.includes("Chain rule"));
		assert.ok(evoHtml.includes("Spaced mixed mastery"));

		const analyticsHtml = renderToStaticMarkup(
			React.createElement(MasteryAnalyticsTab, {
				timeline,
				studyStats: null,
				days: 90,
			}),
		);
		assert.ok(analyticsHtml.includes("Stage progression over time"));
		assert.ok(analyticsHtml.includes("Confidence calibration"));
		assert.ok(analyticsHtml.includes("67%"));
	});
});
