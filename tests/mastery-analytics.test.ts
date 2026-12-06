/**
 * Mastery ledger (fork feature, docs/questions-and-mastery.md): the
 * evolution and diagnosis aggregations — the timeline filter, the stage
 * series, calibration, the miss profile and retention.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
	calibrationOf,
	masteryTimeline,
	missProfileOf,
	retentionOf,
	stageCountsByKind,
	stageDistributionSeries,
} from "../src/core/mastery/analytics.ts";
import type { MasteryEvent, MasteryRetest, MasteryStage, MasteryTransition } from "../src/core/mastery/contract.ts";

const DAY = 86_400_000;
const NOW = Date.parse("2026-11-30T12:00:00.000Z");
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();

function transition(entityKey: string, at: string, from: MasteryStage, to: MasteryStage, patch: Partial<MasteryTransition> = {}): MasteryTransition {
	return {
		id: `e_${at}:${entityKey}`,
		at,
		entityKey,
		eventId: `e_${at}`,
		source: "teach",
		from,
		to,
		direction: MASTERY_RANK[to] > MASTERY_RANK[from] ? "up" : "down",
		reason: "correct",
		mixedContext: false,
		...patch,
	} as MasteryTransition;
}
const MASTERY_RANK: Record<MasteryStage, number> = { not_started: 0, attempted: 1, familiar: 2, proficient: 3, mastered: 4 };

function event(outcome: MasteryEvent["outcome"], patch: Partial<MasteryEvent> = {}): MasteryEvent {
	return {
		id: `e${Math.random()}`,
		dedupeKey: `k${Math.random()}`,
		at: ago(1),
		recordedAt: ago(1),
		source: "questions",
		entityKeys: ["graph:n_a"],
		outcome,
		mixedContext: true,
		...patch,
	};
}

describe("mastery analytics: timeline and series", () => {
	const transitions = [
		transition("a", ago(20), "not_started", "familiar"),
		transition("a", ago(10), "familiar", "proficient"),
		transition("b", ago(5), "proficient", "familiar", { overconfident: true }),
		transition("b", ago(40), "not_started", "proficient"),
	];

	it("filters by date, direction, overconfidence and entity, newest first", () => {
		assert.deepEqual(masteryTimeline(transitions).map((t) => t.at), [ago(5), ago(10), ago(20), ago(40)]);
		assert.deepEqual(masteryTimeline(transitions, { from: ago(15) }).map((t) => t.entityKey), ["b", "a"]);
		assert.deepEqual(masteryTimeline(transitions, { directions: ["down"] }).map((t) => t.at), [ago(5)]);
		assert.equal(masteryTimeline(transitions, { overconfidentOnly: true }).length, 1);
		assert.equal(masteryTimeline(transitions, { entityKeys: new Set(["a"]), limit: 1 })[0]?.at, ago(10));
	});

	it("counts each entity at its stage at the end of each period, from its first sighting", () => {
		const series = stageDistributionSeries(
			transitions,
			[
				{ key: "a", firstSeenAt: ago(30) },
				{ key: "b", firstSeenAt: ago(2) },
				{ key: "c", firstSeenAt: ago(3) },
			],
			{ nowMs: NOW, buckets: 4, periodDays: 7 },
		);
		assert.deepEqual(series.map((point) => point.at), [ago(21), ago(14), ago(7), ago(0)]);
		const pick = (index: number) => {
			const counts = series[index]!.counts;
			return Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 0));
		};
		// b's first transition (40 days ago) predates its snapshot: it counts from then.
		assert.deepEqual(pick(0), { not_started: 1, proficient: 1 });
		assert.deepEqual(pick(1), { familiar: 1, proficient: 1 });
		assert.deepEqual(pick(2), { proficient: 2 });
		assert.deepEqual(pick(3), { not_started: 1, familiar: 1, proficient: 1 });
	});

	it("stage counts per kind", () => {
		const counts = stageCountsByKind([
			{ kind: "plan", stage: "familiar" },
			{ kind: "plan", stage: "familiar" },
			{ kind: "graph", stage: "mastered" },
		]);
		assert.equal(counts.plan.familiar, 2);
		assert.equal(counts.graph.mastered, 1);
		assert.equal(counts.topic.not_started, 0);
	});
});

describe("mastery analytics: calibration, misses, retention", () => {
	it("sets stated confidence against outcomes, by band and by bin", () => {
		const report = calibrationOf([
			event("correct", { confidence: 90 }),
			event("incorrect", { confidence: 100 }),
			event("correct", { confidence: 30 }),
			event("partial", { confidence: 50 }),
			event("incorrect", { dontKnow: true, confidence: 90 }),
			event("ungraded", { confidence: 90 }),
			event("correct"),
		]);
		assert.deepEqual(report.bands.certain, { answered: 2, correct: 1, partial: 0, rate: 0.5 });
		assert.deepEqual(report.bands.guess, { answered: 1, correct: 1, partial: 0, rate: 1 });
		assert.deepEqual(report.bands.unsure, { answered: 1, correct: 0, partial: 1, rate: 0 });
		const top = report.bins.at(-1)!;
		assert.deepEqual([top.from, top.to, top.answered, top.meanConfidence], [90, 100, 2, 95]);
		assert.equal(report.bins.find((bin) => bin.from === 20)?.answered, 1);
		assert.equal(report.bins.find((bin) => bin.from === 0)?.rate, null);
	});

	it("profiles misses by class, \"I don't know\" and certainty", () => {
		const profile = missProfileOf(
			[
				event("incorrect", { missClass: "structural", confidence: 90 }),
				event("incorrect", { dontKnow: true }),
				event("incorrect", { missClass: "careless", at: ago(100) }),
				event("correct", { missClass: "cue" }),
			],
			{ from: ago(30) },
		);
		assert.equal(profile.misses, 2);
		assert.equal(profile.byClass.structural, 1);
		assert.equal(profile.byClass.unclassified, 1);
		assert.equal(profile.byClass.careless, 0);
		assert.equal(profile.dontKnow, 1);
		assert.equal(profile.overconfident, 1);
	});

	it("rates spaced retests by how long it had been", () => {
		const retest = (elapsedDays: number, held: boolean, at = ago(1)): MasteryRetest => ({ at, entityKey: "a", eventId: "e", stageBefore: "proficient", elapsedDays, held, stabilityBefore: 7, difficultyBefore: 5 });
		const report = retentionOf([retest(2, true), retest(5, false), retest(6, true), retest(45, true), retest(10, false, ago(400))], { from: ago(365) });
		assert.equal(report.retests, 4);
		assert.equal(report.rate, 0.75);
		assert.deepEqual(
			report.byElapsed.map((bucket) => [bucket.maxDays, bucket.retests, bucket.rate]),
			[
				[3, 1, 1],
				[7, 2, 0.5],
				[30, 0, null],
				[null, 1, 1],
			],
		);
	});
});
