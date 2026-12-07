/**
 * The mastery engine (fork feature, docs/questions-and-mastery.md): a pure,
 * deterministic replay of the ledger's events into one state per entity.
 *
 * Stages: not_started → attempted → familiar → proficient → mastered.
 *  - A single answer never jumps straight to proficient.
 *  - Familiar takes 1.0 weighted point of valid (non-guess, not heavily
 *    helped) evidence; a counted miss makes the learner earn it again.
 *  - Evidence is weighted by format (TF < bare MCQ < reasoned MCQ < open /
 *    explain / practice), difficulty rung, stated confidence (guess = 0,
 *    unsure = 0.55×, certain = 1.0×), assistance (hints or glossary reveals),
 *    repeat-question attenuation (same questionId within 14d refreshes only),
 *    and multi-entity attenuation (secondary links receive partial credit).
 *  - Proficient requires cumulative independent evidence (≥ 2.5 points across
 *    ≥ 2 distinct items), real transfer proof (non-TF, non-unsure R3+ or
 *    non-recall practice), clean recent record, zero open gaps, and (for plan
 *    nodes) passing a challenge/exam, R4+ independent, or 2+ reasoned/open R3+.
 *  - Mastered requires ≥ 2 distinct independent non-unsure out-of-context
 *    (mixed) successes spaced from proficientAt (≥ 24h, or ≥ 12h on a new
 *    study day), with ≥ 1 strong non-TF item and either 2 distinct study days
 *    or a ≥ 24h strong R4+/open/exam/practice item.
 *  - Misses lower the stage by what they show and partially roll back progress;
 *    recovering peakStage clears `regressedAt`, and 2 independent calibrated
 *    successes clear `overconfidentMissAt`.
 *  - Time never lowers a stage: the FSRS-4.5 memory model (fsrs.ts) keeps a
 *    stability S and a difficulty D per entity. Reaching a stage sets S to
 *    at least its base (3/7/14 days); only strong spaced successes at
 *    proficient or mastered grow it (rated `good`, or `easy` when fluent);
 *    a counted miss is a lapse. Freshness (freshness.ts) reads R(t) from S.
 *  - Timed independent correct answers feed the fluency axis (fluency.ts),
 *    which never changes a stage or an evidence weight.
 *  - FIRe and knockout (fire.ts): an advanced calibrated success credits
 *    the prerequisites (weighted paths up to four levels, capped at 65%;
 *    a small stability bonus when spaced); a structural miss, a regression
 *    from proficient or a new gap alerts the dependents two levels down
 *    (`prereqAlertAt`, a stability cap). Neither moves a stage.
 *  - Flashcards: 3 "Again" ratings within 14 days, or 2 in a row on one
 *    cue, make the entity a leech; 2 independent successes elsewhere, or
 *    2 spaced "Good"/"Easy" ratings, clear it.
 *  - Linked entities (bridge.ts) share evidence asymmetrically: a strong
 *    independent success credits each linked entity at half weight
 *    (never toward mastered), and a conceptual or confident miss, or a
 *    regression, raises an alert on them and shortens their half-life;
 *    see `applyBridgedEvidence`. The ledger holds each event once.
 *
 * Browser-safe.
 */

import {
	confidenceBandOf,
	FLUENCY_RECENT_MAX,
	MASTERY_RECENT_MAX,
	MASTERY_SOURCES_WITHOUT_CONFIDENCE,
	stageAt,
	stageRank,
	type ConfidenceBand,
	type MasteryDirection,
	type MasteryEntityState,
	type MasteryEvent,
	type MasteryGateRequirement,
	type MasteryNextGate,
	type MasteryRetest,
	type MasteryStage,
	type MasteryTransition,
	type MasteryTransitionReason,
} from "./contract.ts";
import { extendFreshnessBy, IMPLICIT_REFRESH_MIN_RUNG } from "./dag.ts";
import {
	applyFireImplicitCredit,
	applyKnockout,
	clearPrereqAlert,
	computeFireWeights,
	knockoutRecovered,
	knockoutTargets,
	knockoutTriggered,
} from "./fire.ts";
import {
	FLUENCY_AUTOMATIC_MAX_RATIO,
	fluencySampleOf,
	perceptualFluencySampleOf,
	pushFluencySample,
	pushPerceptualFluencySample,
} from "./fluency.ts";
import {
	baseHalfLifeOf,
	DAY_MS,
	defaultDayKeyOf,
	isMasterySpaced,
	isSpaced,
	MASTERY_SPACING_MIN_HOURS,
	stabilityOf,
} from "./freshness.ts";
import {
	FSRS_DEFAULT_DIFFICULTY,
	FSRS_LAPSE_FLOOR_DAYS,
	stabilityAfterLapse,
	stabilityAfterSuccess,
	type FsrsRating,
} from "./fsrs.ts";

export interface MasteryEngineOptions {
	/** The study day of an instant (spacing across days). Default: local
	 *  time with the 04:00 rollover. */
	dayKeyOf?: (ms: number) => string;
	/** Direct prerequisites of an entity, for the implicit refresh. */
	prerequisitesOf?: (key: string) => readonly string[];
	/** The FIRe weight of the edge `from` (a prerequisite) → `to` (fire.ts
	 *  `fireEdgeWeight`); the default weight without it. */
	edgeWeightOf?: (from: string, to: string) => number;
	/** Direct dependents of an entity, for the knockout alerts (none
	 *  without it). */
	dependentsOf?: (key: string) => readonly string[];
	/** Multi-entity attenuation (1.0 for primary target, lower for secondary links). */
	entityWeight?: number;
	/** Entities linked to an entity (bridge.ts), for the propagation. */
	equivalentsOf?: (key: string) => readonly string[];
}

export type MasteryAssistance = "none" | "light" | "heavy";

// ─── gate constants (shared by engine, views, UI & tests) ────────────────────

/** Weighted points that reach familiar: one bare multiple-choice answer is
 *  not enough; an open answer or two multiple-choice answers are. After a
 *  counted miss the points start over (see the incorrect branch). */
export const FAMILIAR_THRESHOLD = 1.0;
export const PROFICIENT_CREDIT_TARGET = 2.5;
export const PROFICIENT_DISTINCT_TARGET = 2;
export const MASTERED_SPACED_ITEMS_TARGET = 2;
export const REPEAT_QUESTION_WINDOW_DAYS = 14;
const OVERCONFIDENT_RECOVERY_STREAK = 2;
const HOUR_MS = 3_600_000;
/** A linked entity's share of a strong success's evidence weight. */
export const BRIDGE_PROPAGATION_WEIGHT = 0.5;
/** The prefix of a linked success's item key: it counts as its own item. */
export const BRIDGE_ITEM_PREFIX = "bridge:";
/** A verbatim repeat refreshes by this share of the half-life. */
const REPEAT_REFRESH_SHARE = 0.35;
/** A triage hit's base weight toward familiar (questions/triage.ts): it
 *  never counts toward proficient or mastered. */
export const TRIAGE_FAMILIAR_WEIGHT = 0.45;
/** A triage hit on an entity familiar or above refreshes by this share. */
export const TRIAGE_REFRESH_SHARE = 0.25;
/** Flashcard lapses this recent count toward a leech… */
export const LEECH_WINDOW_DAYS = 14;
/** …this many make one… */
export const LEECH_AGAIN_THRESHOLD = 3;
/** …or this many in a row on one cue. */
export const LEECH_CONSECUTIVE_AGAIN = 2;
/** Independent successes elsewhere, or spaced good flashcard ratings, that
 *  clear a leech. */
export const LEECH_RECOVERY_TARGET = 2;

export function emptyMasteryState(key: string): MasteryEntityState {
	return {
		key,
		stage: "not_started",
		stageSince: null,
		peakStage: "not_started",
		highestRung: null,
		firstEventAt: null,
		lastEventAt: null,
		lastGradedAt: null,
		proficientAt: null,
		freshnessAnchorAt: null,
		halfLifeDays: null,
		stabilityDays: null,
		memoryDifficulty: FSRS_DEFAULT_DIFFICULTY,
		implicitRefreshAt: null,
		openGaps: [],
		consecutiveCareless: 0,
		consecutiveMisses: 0,
		luckyGuessAt: null,
		overconfidentMissAt: null,
		confidentRecoveryStreak: 0,
		regressedAt: null,
		regressionCount: 0,
		conceptualMissCount: 0,
		familiarEvidence: 0,
		proficientCredit: 0,
		proficientDistinctItems: [],
		hasTransferProof: false,
		challengePassed: false,
		reasonedTransferCount: 0,
		masteredSpacedItems: [],
		masteredSpacedDays: [],
		masteredHasStrong: false,
		masteredHasDayStrong: false,
		recentItemHits: {},
		bridgedAlertAt: null,
		bridgedAlertSource: null,
		leechAt: null,
		leechCount: 0,
		flashcardLapses: [],
		flashcardAgainStreaks: {},
		leechRecoveryHits: 0,
		leechRecoveryGoods: 0,
		leechRecoveryGoodAt: null,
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
		missClasses: {},
		recentGraded: [],
		recentFluency: [],
	};
}

function cloneState(state: MasteryEntityState): MasteryEntityState {
	return {
		...state,
		openGaps: [...state.openGaps],
		proficientDistinctItems: [...state.proficientDistinctItems],
		masteredSpacedItems: [...state.masteredSpacedItems],
		masteredSpacedDays: [...state.masteredSpacedDays],
		recentItemHits: { ...state.recentItemHits },
		flashcardLapses: [...(state.flashcardLapses ?? [])],
		flashcardAgainStreaks: { ...(state.flashcardAgainStreaks ?? {}) },
		counts: { ...state.counts },
		missClasses: { ...state.missClasses },
		recentGraded: [...state.recentGraded],
		recentFluency: [...(state.recentFluency ?? [])],
		...(state.recentPerceptualFluency ? { recentPerceptualFluency: [...state.recentPerceptualFluency] } : {}),
	};
}

/** How much help the answer took. Practice: the hint ladder (R0 only
 *  redirects attention; R3 names the idea). Elsewhere: progressive hints
 *  opened (1 is light, 2+ heavy) or glossary definitions revealed (light). */
export function assistanceOf(
	event: Pick<MasteryEvent, "source" | "hintRung" | "hintsRevealed" | "glossaryReveals">,
): MasteryAssistance {
	if (event.source === "practice") {
		if (!event.hintRung || event.hintRung === "R0") return (event.glossaryReveals ?? 0) > 0 ? "light" : "none";
		return event.hintRung === "R1" || event.hintRung === "R2" ? "light" : "heavy";
	}
	const opened = event.hintsRevealed ?? 0;
	if (opened >= 2) return "heavy";
	if (opened === 1 || (event.glossaryReveals ?? 0) > 0) return "light";
	return "none";
}

export function confidenceBandOfEvent(
	event: Pick<MasteryEvent, "confidence" | "confidenceBand" | "dontKnow">,
): ConfidenceBand | undefined {
	if (event.dontKnow) return undefined;
	if (event.confidenceBand) return event.confidenceBand;
	return typeof event.confidence === "number" ? confidenceBandOf(event.confidence) : undefined;
}

/** Practice problems (outside pure recall) are application by nature;
 *  elsewhere rung 3 (transfer) and above, excluding pure true/false coin flips. */
function isTransfer(event: MasteryEvent): boolean {
	if (event.format === "tf") return false;
	if (event.source === "practice") return event.practiceMode !== "recall";
	return (event.rung ?? 0) >= 3;
}

/** Stable identity of the underlying question/check, for distinctness and repeat detection. */
export function itemKeyOf(event: Pick<MasteryEvent, "id" | "ref">): string {
	if (event.ref?.questionId) return `q:${event.ref.questionId}`;
	if (event.ref?.callId) return `c:${event.ref.chatId ?? ""}:${event.ref.callId}`;
	// Wave 3 (docs/wave3-synthesis-and-transfer.md): one recall session,
	// bridge, posing challenge or capstone is one item.
	if (event.ref?.recallSessionId) return `r:${event.ref.recallSessionId}`;
	if (event.ref?.bridgeId) return `b:${event.ref.bridgeId}`;
	if (event.ref?.posingId) return `p:${event.ref.posingId}`;
	if (event.ref?.capstoneId) return `k:${event.ref.capstoneId}`;
	return `e:${event.id}`;
}

/** Multi-entity attenuation: primary target gets 1.0; secondary links get
 *  partial credit so a single multi-linked question cannot inflate many entities. */
export function entityWeightFor(index: number, totalEntities: number): number {
	if (index <= 0 || totalEntities <= 1) return 1;
	return totalEntities <= 2 ? 0.85 : 0.55;
}

/** Epistemic weight of a correct answer before repeat checks. */
export function evidenceWeightOf(
	event: MasteryEvent,
	band: ConfidenceBand | undefined,
	assistance: MasteryAssistance,
	entityWeight = 1,
): { familiarWeight: number; independentWeight: number } {
	if (band === "guess" || assistance === "heavy" || event.dontKnow) {
		return { familiarWeight: 0, independentWeight: 0 };
	}

	// A triage hit (recognizing the structure, not producing the solution):
	// light evidence toward familiar only.
	if (event.triageSubtype) {
		const confMult = band === "unsure" ? 0.55 : band === "certain" ? 1.0 : 0.85;
		const weighted = TRIAGE_FAMILIAR_WEIGHT * confMult * entityWeight;
		const helped = assistance === "light" || event.givenAway;
		return { familiarWeight: round2(helped ? weighted * 0.55 : weighted), independentWeight: 0 };
	}

	const rung = event.rung;
	let base: number;
	if (event.format === "tf") {
		base = 0.35;
	} else if (event.format === "mcq") {
		if (rung !== undefined && rung <= 2) base = 0.5;
		else if (event.reasoning) base = (rung ?? 3) >= 4 ? 1.15 : 0.95;
		else base = (rung ?? 3) >= 4 ? 0.8 : 0.65;
	} else if (event.format === "open") {
		if (event.source === "practice") {
			base = event.practiceMode === "recall" ? 0.75 : (rung ?? 3) >= 4 ? 1.4 : 1.25;
		} else if (rung !== undefined && rung <= 2) {
			base = 0.75;
		} else if ((rung ?? 3) >= 5) {
			base = 1.6;
		} else if ((rung ?? 3) === 4) {
			base = 1.4;
		} else {
			base = 1.2;
		}
	} else {
		// Legacy events written before `format` existed.
		if (event.source === "practice") base = event.practiceMode === "recall" ? 0.75 : 1.25;
		else if ((rung ?? 0) >= 4) base = 1.25;
		else if ((rung ?? 0) === 3) base = 0.95;
		else base = 0.55;
	}

	// Practice has no confidence control by design (docs/evidence.md), so absent
	// confidence on practice should not be penalized like an uncalibrated bank answer.
	// Neither do Wave 3's blank-canvas recall, problem posing and capstones.
	const confMult =
		band === "unsure"
			? 0.55
			: band === "certain" || (band === undefined && MASTERY_SOURCES_WITHOUT_CONFIDENCE.includes(event.source))
				? 1.0
				: 0.85;
	const weighted = base * confMult * entityWeight;

	if (assistance === "light") {
		return { familiarWeight: round2(weighted * 0.55), independentWeight: 0 };
	}
	if (event.givenAway) {
		return { familiarWeight: round2(weighted * 0.55), independentWeight: 0 };
	}
	return { familiarWeight: round2(weighted), independentWeight: round2(weighted) };
}

function round2(n: number): number {
	return Math.round(n * 100) / 100;
}

function later(a: string | null, b: string): string {
	return a && a > b ? a : b;
}

function hasRecentNonCarelessMiss(recentGraded: readonly MasteryEntityState["recentGraded"][number][]): boolean {
	// Look at the immediately preceding graded event (when current event is correct,
	// requiring the previous graded event not to be a non-careless miss guarantees
	// at least 2 consecutive non-miss graded events).
	const last = recentGraded.at(-1);
	if (!last) return false;
	return last.outcome === "incorrect" && last.missClass !== "careless";
}

function isPlanEntity(key: string): boolean {
	return key.startsWith("plan:");
}

function satisfiesPlanChallenge(event: MasteryEvent): boolean {
	if (event.format === "tf") return false;
	if ((event.intent === "challenge" || event.intent === "exam") && (event.rung === undefined || event.rung >= 3)) {
		return true;
	}
	if ((event.rung ?? 0) >= 4) return true;
	return false;
}

function isReasonedOrOpenTransfer(event: MasteryEvent): boolean {
	if (event.format === "tf") return false;
	if (event.source === "practice") return event.practiceMode !== "recall";
	if ((event.rung ?? 0) < 3) return false;
	return event.format === "open" || event.reasoning === true;
}

function isStrongMasteredEvidence(event: MasteryEvent): boolean {
	if (event.format === "tf") return false;
	if (event.source === "practice") return event.practiceMode !== "recall";
	return (event.rung ?? 0) >= 3;
}

function isDayStrongMasteredEvidence(event: MasteryEvent, proficientAt: string): boolean {
	const elapsed = Date.parse(event.at) - Date.parse(proficientAt);
	if (!Number.isFinite(elapsed) || elapsed < MASTERY_SPACING_MIN_HOURS * HOUR_MS) return false;
	if (event.format === "tf") return false;
	return (
		event.format === "open" ||
		event.source === "practice" ||
		event.intent === "exam" ||
		event.intent === "challenge" ||
		(event.rung ?? 0) >= 4
	);
}

/**
 * Compute transparent progress toward the next stage for any entity state at `nowMs`.
 * Single source of truth for views, UI, challenge readiness, and `<learner_mastery>`.
 */
export function computeNextGate(
	state: MasteryEntityState,
	nowMs: number,
	dayKeyOf: (ms: number) => string = defaultDayKeyOf(),
): MasteryNextGate {
	const nowIso = new Date(nowMs).toISOString();
	if (state.stage === "mastered") {
		return { nextStage: null, progress: 1, readyToMaster: false, requirements: [] };
	}

	if (state.stage === "not_started" || state.stage === "attempted") {
		const target = FAMILIAR_THRESHOLD;
		const current = round2(Math.min(target, state.familiarEvidence));
		const progress = target > 0 ? Math.min(0.99, Math.max(0, state.familiarEvidence / target)) : 0;
		return {
			nextStage: "familiar",
			progress: round2(progress),
			readyToMaster: false,
			requirements: [
				{
					code: "valid-evidence",
					done: state.familiarEvidence >= target,
					current,
					target,
				},
			],
		};
	}

	if (state.stage === "familiar") {
		const needsPlanChallenge = isPlanEntity(state.key);
		const cleanRecent = !hasRecentNonCarelessMiss(state.recentGraded);
		const reqs: MasteryGateRequirement[] = [
			{
				code: "evidence-points",
				done: state.proficientCredit >= PROFICIENT_CREDIT_TARGET,
				current: round2(Math.min(PROFICIENT_CREDIT_TARGET, state.proficientCredit)),
				target: PROFICIENT_CREDIT_TARGET,
			},
			{
				code: "distinct-items",
				done: state.proficientDistinctItems.length >= PROFICIENT_DISTINCT_TARGET,
				current: Math.min(PROFICIENT_DISTINCT_TARGET, state.proficientDistinctItems.length),
				target: PROFICIENT_DISTINCT_TARGET,
			},
			{
				code: "transfer-proof",
				done: state.hasTransferProof,
			},
		];
		if (needsPlanChallenge) {
			reqs.push({ code: "plan-challenge", done: state.challengePassed });
		}
		if (!cleanRecent) {
			reqs.push({ code: "clean-recent", done: false });
		}
		if (state.openGaps.length > 0) {
			reqs.push({ code: "close-gaps", done: false, current: 0, target: state.openGaps.length });
		}
		const ratioSum = reqs.reduce((acc, req) => {
			if (req.done) return acc + 1;
			if (typeof req.current === "number" && typeof req.target === "number" && req.target > 0) {
				return acc + Math.max(0, Math.min(0.95, req.current / req.target));
			}
			return acc;
		}, 0);
		return {
			nextStage: "proficient",
			progress: round2(Math.min(0.99, ratioSum / reqs.length)),
			readyToMaster: false,
			requirements: reqs,
		};
	}

	// stage === "proficient"
	const spacedNow = state.proficientAt !== null && isMasterySpaced(state.proficientAt, nowIso, dayKeyOf);
	const readyToMaster = state.openGaps.length === 0 && spacedNow;
	const spacingSatisfied = state.masteredSpacedDays.length >= 2 || state.masteredHasDayStrong;
	const reqs: MasteryGateRequirement[] = [];
	if (!spacedNow) {
		reqs.push({ code: "wait-spacing", done: false });
	}
	reqs.push(
		{
			code: "mixed-spaced-count",
			done: state.masteredSpacedItems.length >= MASTERED_SPACED_ITEMS_TARGET,
			current: Math.min(MASTERED_SPACED_ITEMS_TARGET, state.masteredSpacedItems.length),
			target: MASTERED_SPACED_ITEMS_TARGET,
		},
		{
			code: "mixed-spaced-strong",
			done: state.masteredHasStrong,
		},
		{
			code: "mixed-spaced-spacing",
			done: spacingSatisfied,
		},
	);
	if (state.openGaps.length > 0) {
		reqs.push({ code: "close-gaps", done: false, current: 0, target: state.openGaps.length });
	}
	const ratioSum = reqs.reduce((acc, req) => {
		if (req.done) return acc + 1;
		if (typeof req.current === "number" && typeof req.target === "number" && req.target > 0) {
			return acc + Math.max(0, Math.min(0.95, req.current / req.target));
		}
		return acc;
	}, 0);
	return {
		nextStage: "mastered",
		progress: round2(Math.min(0.99, ratioSum / reqs.length)),
		readyToMaster,
		requirements: reqs,
	};
}

export interface AppliedMasteryEvent {
	state: MasteryEntityState;
	transition: MasteryTransition | null;
	retest: MasteryRetest | null;
	/** An independent success that refreshes the entity's prerequisites. */
	refreshesPrerequisites: boolean;
}

/** One event applied to one of its entities. */
export function applyMasteryEvent(
	previous: MasteryEntityState,
	event: MasteryEvent,
	options: MasteryEngineOptions = {},
): AppliedMasteryEvent {
	const dayKeyOf = options.dayKeyOf ?? defaultDayKeyOf();
	const entityWeight = options.entityWeight ?? 1;
	const spaced = (from: string | null) => (from ? isSpaced(from, event.at, dayKeyOf) : false);
	const masterySpaced = (from: string | null) => (from ? isMasterySpaced(from, event.at, dayKeyOf) : false);
	const s = cloneState(previous);
	const from = s.stage;
	let stage: MasteryStage = from;
	let reason: MasteryTransitionReason | null = null;
	let reaffirmed = false;
	let refreshesPrerequisites = false;
	let retest: MasteryRetest | null = null;
	let overconfident = false;

	s.counts.events += 1;
	s.firstEventAt ??= event.at;
	s.lastEventAt = later(s.lastEventAt, event.at);

	const graded = event.outcome !== "ungraded";
	const band = confidenceBandOfEvent(event);
	const assistance = assistanceOf(event);
	const itemKey = itemKeyOf(event);

	// Detect verbatim repeat of the same bank question within 14 days.
	const isRecentRepeat = isRecentRepeatOf(s, event, itemKey);

	const demote = (levels: number, why: MasteryTransitionReason) => {
		const target = stageAt(Math.max(stageRank("attempted"), stageRank(stage) - levels));
		if (stageRank(target) < stageRank(stage)) {
			stage = target;
			reason = why;
		}
	};
	const promote = (target: MasteryStage, why: MasteryTransitionReason) => {
		if (stageRank(target) > stageRank(stage)) {
			stage = target;
			reason = why;
		}
	};
	const setStability = (days: number) => {
		s.stabilityDays = days;
		s.halfLifeDays = days;
	};
	const daysSinceAnchor = (): number => {
		const anchor = s.freshnessAnchorAt ? Date.parse(s.freshnessAnchorAt) : Number.NaN;
		const at = Date.parse(event.at);
		return Number.isFinite(anchor) && Number.isFinite(at) ? Math.max(0, (at - anchor) / DAY_MS) : 0;
	};
	/** Reaching a stage: the stability is at least the stage's base. */
	const stageReached = (reached: MasteryStage) => {
		const base = baseHalfLifeOf(reached);
		if (base === null) return;
		setStability(Math.max(base, stabilityOf(s) ?? 0));
		s.freshnessAnchorAt = event.at;
	};
	/** A counted miss is an FSRS lapse: the stability drops (floored at 3
	 *  days, 2 when conceptual or overconfident) and the difficulty rises. */
	const missCounted = (severe = false) => {
		const next = stabilityAfterLapse(
			{ stability: stabilityOf(s) ?? FSRS_LAPSE_FLOOR_DAYS, difficulty: s.memoryDifficulty ?? FSRS_DEFAULT_DIFFICULTY },
			daysSinceAnchor(),
			{ severe },
		);
		setStability(next.stability);
		s.memoryDifficulty = next.difficulty;
		s.freshnessAnchorAt = event.at;
	};
	const resetMasteredProgress = () => {
		s.masteredSpacedItems = [];
		s.masteredSpacedDays = [];
		s.masteredHasStrong = false;
		s.masteredHasDayStrong = false;
	};

	// A spaced re-test of something already proficient or mastered (a
	// triage item tests recognition, not the memory being re-tested).
	if (graded && event.source !== "flashcards" && !event.triageSubtype && stageRank(from) >= stageRank("proficient") && spaced(s.freshnessAnchorAt)) {
		retest = {
			at: event.at,
			entityKey: s.key,
			eventId: event.id,
			stageBefore: from,
			elapsedDays: Math.round(((Date.parse(event.at) - Date.parse(s.freshnessAnchorAt!)) / DAY_MS) * 100) / 100,
			held: event.outcome === "correct" && assistance !== "heavy",
			stabilityBefore: stabilityOf(s) ?? baseHalfLifeOf(from) ?? FSRS_LAPSE_FLOOR_DAYS,
			difficultyBefore: s.memoryDifficulty ?? FSRS_DEFAULT_DIFFICULTY,
		};
	}

	// Gaps: a repair opens one when it did not pass cleanly (partial/incorrect/
	// ungraded, excluding pure careless slips); a correct repair never opens or
	// reopens a gap. A correct review or exam on the same slug closes it (and
	// replayMastery propagates that closure across all entities of the same course).
	if (event.gap) {
		if (event.intent === "repair" && event.outcome !== "correct" && event.missClass !== "careless") {
			if (!s.openGaps.includes(event.gap)) {
				s.openGaps.push(event.gap);
				if (stage === "not_started") promote("attempted", "gap-opened");
				else if (stageRank(stage) >= stageRank("proficient")) demote(1, "gap-opened");
			}
		} else if ((event.intent === "review" || event.intent === "exam") && event.outcome === "correct") {
			s.openGaps = s.openGaps.filter((gap) => gap !== event.gap);
		}
	}

	if (event.source === "flashcards") {
		trackLeech(s, event, dayKeyOf);
		// Recall of a fact: a complementary signal. It refreshes, and can
		// start an entity at familiar, but never proves application.
		if (event.outcome === "correct") {
			s.counts.correct += 1;
			if (stage === "not_started") {
				s.familiarEvidence = Math.max(s.familiarEvidence, FAMILIAR_THRESHOLD);
				promote("familiar", "flashcard");
			}
			if (stageRank(stage) >= stageRank("familiar")) {
				setStability(Math.max(stabilityOf(s) ?? 0, baseHalfLifeOf(stage) ?? 0));
				s.freshnessAnchorAt = later(s.freshnessAnchorAt, event.at);
			}
		} else if (event.outcome === "incorrect") {
			s.counts.incorrect += 1;
			if (stageRank(stage) >= stageRank("familiar")) missCounted();
		} else if (event.outcome === "partial") {
			s.counts.partial += 1;
		} else {
			s.counts.ungraded += 1;
		}
	} else if (event.outcome === "ungraded") {
		s.counts.ungraded += 1;
	} else if (event.outcome === "correct") {
		const independent = assistance === "none" && !event.givenAway && !event.dontKnow;
		const guess = band === "guess";
		const unsure = band === "unsure";
		const calibrated = independent && !guess && !unsure;
		// A triage hit is light evidence (questions/triage.ts): toward familiar,
		// a small refresh and the perceptual fluency axis; never production.
		const triage = event.triageSubtype !== undefined;
		const production = !triage;
		const strongTransfer = calibrated && production && isTransfer(event);
		const { familiarWeight, independentWeight } = isRecentRepeat
			? { familiarWeight: 0, independentWeight: 0 }
			: evidenceWeightOf(event, band, assistance, entityWeight);

		s.counts.correct += 1;
		if (independent) s.counts.independent += 1;
		else if (assistance !== "none") s.counts.assisted += 1;
		// Fluency: timed independent non-guess answers (never changes a stage);
		// a triage answer's time goes to the perceptual axis.
		const fluencySample = independent && !guess && production ? fluencySampleOf(event) : null;
		if (fluencySample) s.recentFluency = pushFluencySample(s.recentFluency, fluencySample);
		const perceptualSample = independent && !guess && triage ? perceptualFluencySampleOf(event) : null;
		if (perceptualSample) s.recentPerceptualFluency = pushPerceptualFluencySample(s.recentPerceptualFluency ?? [], perceptualSample);
		if (guess) {
			s.counts.luckyGuesses += 1;
			s.luckyGuessAt = event.at;
		} else if (strongTransfer && !isRecentRepeat) {
			s.luckyGuessAt = null;
		}
		if (calibrated && production && !isRecentRepeat && typeof event.rung === "number") {
			s.highestRung = Math.max(s.highestRung ?? 0, event.rung);
		}

		// A calibrated success here answers a linked entity's alert, and a
		// knocked-out prerequisite's (fire.ts).
		if (calibrated && production && !isRecentRepeat) {
			s.bridgedAlertAt = null;
			s.bridgedAlertSource = null;
			if (s.prereqAlertAt) {
				s.prereqAlertAt = null;
				s.prereqAlertSource = null;
				s.prereqAlertDepth = null;
			}
		}
		// Independent successes outside flashcards clear a leech.
		if (s.leechAt && independent && !guess && production) {
			s.leechRecoveryHits = (s.leechRecoveryHits ?? 0) + 1;
			if (s.leechRecoveryHits >= LEECH_RECOVERY_TARGET) clearLeech(s);
		}

		// Recovery streak for clearing overconfidentMissAt after 2 calibrated hits.
		if (calibrated && production && !isRecentRepeat) {
			s.confidentRecoveryStreak += 1;
			if (s.overconfidentMissAt !== null && s.confidentRecoveryStreak >= OVERCONFIDENT_RECOVERY_STREAK) {
				s.overconfidentMissAt = null;
			}
		}

		// Accumulate evidence when not a verbatim recent repeat.
		if (!isRecentRepeat) {
			if (familiarWeight > 0) s.familiarEvidence = round2(s.familiarEvidence + familiarWeight);
			if (independentWeight > 0 && !guess) {
				s.proficientCredit = round2(s.proficientCredit + independentWeight);
				if (!s.proficientDistinctItems.includes(itemKey)) {
					s.proficientDistinctItems.push(itemKey);
				}
				if (strongTransfer) s.hasTransferProof = true;
				if (calibrated && isReasonedOrOpenTransfer(event)) {
					s.reasonedTransferCount += 1;
				}
				if (calibrated && (satisfiesPlanChallenge(event) || s.reasonedTransferCount >= 2)) {
					s.challengePassed = true;
				}
			}
		}

		// Track last hit of this item (after checking isRecentRepeat).
		if (event.ref?.questionId && !guess && assistance !== "heavy") {
			s.recentItemHits[itemKey] = event.at;
		}

		const capped: MasteryTransitionReason = guess
			? "guess-capped"
			: assistance === "light"
				? "assisted"
				: "correct";

		const cleanRecent = !hasRecentNonCarelessMiss(previous.recentGraded);
		const planGateOk = !isPlanEntity(s.key) || s.challengePassed;
		const meetsProficientGate =
			!isRecentRepeat &&
			s.proficientCredit >= PROFICIENT_CREDIT_TARGET &&
			s.proficientDistinctItems.length >= PROFICIENT_DISTINCT_TARGET &&
			s.hasTransferProof &&
			planGateOk &&
			cleanRecent &&
			s.openGaps.length === 0;

		if (assistance === "heavy") {
			if (stage === "not_started") promote("attempted", "heavy-help");
			else if (event.mixedContext && stageRank(stage) >= stageRank("proficient")) demote(1, "heavy-help-retest");
		} else if (guess) {
			// A lucky guess only logs contact at attempted — never familiar or higher.
			if (stage === "not_started") promote("attempted", "guess-capped");
		} else if (isRecentRepeat) {
			// Verbatim repeat within 14d: gentle freshness nudge only, never promotes.
			if (stageRank(stage) >= stageRank("familiar") && s.freshnessAnchorAt && stabilityOf(s) !== null) {
				const nudged = extendFreshnessBy(s, event.at, REPEAT_REFRESH_SHARE);
				if (nudged) s.freshnessAnchorAt = nudged.freshnessAnchorAt;
			}
		} else if (stage === "not_started") {
			// Never jump straight from not_started to proficient in a single answer.
			if (s.familiarEvidence >= FAMILIAR_THRESHOLD) promote("familiar", capped);
			else promote("attempted", capped);
		} else if (stage === "attempted") {
			if (s.familiarEvidence >= FAMILIAR_THRESHOLD) promote("familiar", capped);
		} else if (stage === "familiar") {
			if (meetsProficientGate && production) promote("proficient", "independent-transfer");
		} else if (stage === "proficient") {
			if (
				calibrated &&
				production &&
				event.mixedContext &&
				s.openGaps.length === 0 &&
				masterySpaced(s.proficientAt)
			) {
				if (!s.masteredSpacedItems.includes(itemKey)) {
					s.masteredSpacedItems.push(itemKey);
				}
				const dayKey = dayKeyOf(Date.parse(event.at));
				if (!s.masteredSpacedDays.includes(dayKey)) {
					s.masteredSpacedDays.push(dayKey);
				}
				if (isStrongMasteredEvidence(event)) s.masteredHasStrong = true;
				if (s.proficientAt && isDayStrongMasteredEvidence(event, s.proficientAt)) {
					s.masteredHasDayStrong = true;
				}
				const spacingSatisfied = s.masteredSpacedDays.length >= 2 || s.masteredHasDayStrong;
				if (
					s.masteredSpacedItems.length >= MASTERED_SPACED_ITEMS_TARGET &&
					s.masteredHasStrong &&
					spacingSatisfied
				) {
					promote("mastered", "spaced-mixed");
				}
			}
		}

		if (stageRank(stage) > stageRank(from)) {
			stageReached(stage);
		} else if (stageRank(stage) < stageRank(from)) {
			missCounted();
		} else if (!isRecentRepeat && strongTransfer && stageRank(stage) >= stageRank("familiar")) {
			const stability = stabilityOf(s);
			if (stageRank(stage) >= stageRank("proficient") && stability !== null && s.freshnessAnchorAt && spaced(s.freshnessAnchorAt)) {
				// A strong spaced success: FSRS growth, `easy` when also fluent.
				const rating: Exclude<FsrsRating, "again"> =
					fluencySample && fluencySample.ratio <= FLUENCY_AUTOMATIC_MAX_RATIO ? "easy" : "good";
				const next = stabilityAfterSuccess(
					{ stability, difficulty: s.memoryDifficulty ?? FSRS_DEFAULT_DIFFICULTY },
					daysSinceAnchor(),
					rating,
				);
				if (next.stability > stability) setStability(next.stability);
				s.memoryDifficulty = next.difficulty;
				reaffirmed = true;
				reason = "reaffirmed";
			}
			s.freshnessAnchorAt = later(s.freshnessAnchorAt, event.at);
		} else if (triage && !isRecentRepeat && !guess && assistance !== "heavy" && stageRank(stage) >= stageRank("familiar")) {
			// A triage hit: a small freshness nudge, never FSRS growth.
			const nudged = extendFreshnessBy(s, event.at, TRIAGE_REFRESH_SHARE);
			if (nudged) s.freshnessAnchorAt = nudged.freshnessAnchorAt;
		}
		refreshesPrerequisites =
			!isRecentRepeat &&
			production &&
			calibrated &&
			((event.rung ?? 0) >= IMPLICIT_REFRESH_MIN_RUNG || stageRank(stage) >= stageRank("proficient"));
		s.consecutiveCareless = 0;
		s.consecutiveMisses = 0;
	} else if (event.outcome === "partial") {
		s.counts.partial += 1;
		if (event.missClass) s.missClasses[event.missClass] = (s.missClasses[event.missClass] ?? 0) + 1;
		if (!isRecentRepeat) {
			s.familiarEvidence = round2(s.familiarEvidence + 0.3 * entityWeight);
		}
		if (stage === "not_started") {
			promote("attempted", "partial");
		} else if (stage === "attempted") {
			if (s.familiarEvidence >= FAMILIAR_THRESHOLD) promote("familiar", "partial");
		} else if (stage === "mastered" && event.mixedContext && event.missClass !== "careless") {
			demote(1, "partial");
		}
		if (stageRank(stage) > stageRank(from)) {
			stageReached(stage);
		} else if (stageRank(stage) < stageRank(from)) {
			missCounted(event.missClass === "cue" || event.missClass === "structural");
		}
		s.consecutiveCareless = event.missClass === "careless" ? s.consecutiveCareless + 1 : 0;
		s.consecutiveMisses = 0;
	} else {
		// incorrect
		s.counts.incorrect += 1;
		s.confidentRecoveryStreak = 0;
		if (event.dontKnow) s.counts.dontKnow += 1;
		if (event.missClass) s.missClasses[event.missClass] = (s.missClasses[event.missClass] ?? 0) + 1;
		overconfident = band === "certain";
		if (overconfident) {
			s.counts.overconfidentMisses += 1;
			s.overconfidentMissAt = event.at;
		}
		s.consecutiveCareless = event.missClass === "careless" ? s.consecutiveCareless + 1 : 0;
		s.consecutiveMisses += 1;
		const conceptual = event.missClass === "cue" || event.missClass === "structural";
		if (conceptual) s.conceptualMissCount += 1;
		const carelessSlip = event.missClass === "careless" && s.consecutiveCareless < 2;
		const why: MasteryTransitionReason = event.dontKnow
			? "dont-know"
			: overconfident
				? "overconfident-miss"
				: conceptual
					? "conceptual-miss"
					: event.missClass === "careless"
						? "careless-repeat"
						: s.consecutiveMisses >= 2
							? "repeated-miss"
							: "miss";

		if (!carelessSlip) {
			s.familiarEvidence = round2(Math.min(s.familiarEvidence, 0.35));
			s.proficientCredit = round2(Math.max(0, s.proficientCredit - 0.8));
		}

		if (stage === "not_started") {
			promote("attempted", why);
		} else if (stage === "attempted") {
			s.familiarEvidence = 0;
		} else if (stage === "familiar") {
			if (!carelessSlip) {
				if (event.dontKnow || event.missClass === "structural" || overconfident || s.consecutiveMisses >= 2) {
					demote(1, why);
				}
				missCounted(conceptual || overconfident);
			}
		} else {
			// proficient or mastered: a miss above the rung already shown is a
			// climb, not a regression, unless the question was out of context.
			const withinLevel =
				event.mixedContext || typeof event.rung !== "number" || s.highestRung === null || event.rung <= s.highestRung;
			const levels = carelessSlip
				? 0
				: overconfident && conceptual
					? 2
					: stage === "mastered" && (overconfident || conceptual)
						? 2
						: 1;
			if (withinLevel && levels > 0) {
				demote(levels, why);
				missCounted(conceptual || overconfident);
			}
		}
	}

	if (stage !== from) {
		s.stage = stage;
		s.stageSince = event.at;
		// The spacing reference for mastered: reaching proficient, from below
		// or by a regression (a recovery must be spaced from the miss).
		if (stage === "proficient") {
			s.proficientAt = event.at;
			resetMasteredProgress();
		}
		if (stageRank(stage) > stageRank(s.peakStage)) s.peakStage = stage;
		if (stageRank(stage) < stageRank(from)) {
			s.regressedAt = event.at;
			s.regressionCount += 1;
			resetMasteredProgress();
			if (stageRank(stage) < stageRank("proficient")) {
				s.proficientCredit = round2(Math.min(s.proficientCredit * 0.5, 1.0));
				s.proficientDistinctItems = [];
				if (stage === "attempted") s.familiarEvidence = 0;
			}
		} else if (stageRank(stage) >= stageRank(s.peakStage)) {
			// Recovered back to or past previous peak: clear active regression flag.
			s.regressedAt = null;
		}
	}
	if (graded) {
		s.lastGradedAt = later(s.lastGradedAt, event.at);
		s.recentGraded.push({
			eventId: event.id,
			at: event.at,
			outcome: event.outcome as "correct" | "partial" | "incorrect",
			...(event.missClass ? { missClass: event.missClass } : {}),
		});
		if (s.recentGraded.length > MASTERY_RECENT_MAX) s.recentGraded.splice(0, s.recentGraded.length - MASTERY_RECENT_MAX);
	}

	let transition: MasteryTransition | null = null;
	if (stage !== from || reaffirmed) {
		let direction: MasteryDirection;
		if (stage === from) direction = "reaffirmed";
		else if (stageRank(stage) < stageRank(from)) direction = "down";
		else direction = previous.regressedAt !== null && stageRank(stage) <= stageRank(previous.peakStage) ? "recovered" : "up";
		transition = {
			id: `${event.id}:${s.key}`,
			at: event.at,
			entityKey: s.key,
			eventId: event.id,
			source: event.source,
			from,
			to: stage,
			direction,
			reason: reason ?? "correct",
			...(event.missClass ? { missClass: event.missClass } : {}),
			...(overconfident ? { overconfident: true } : {}),
			mixedContext: event.mixedContext,
		};
	}
	return { state: s, transition, retest, refreshesPrerequisites };
}

function clearLeech(s: MasteryEntityState): void {
	s.leechAt = null;
	s.leechCount = 0;
	s.leechRecoveryHits = 0;
	s.leechRecoveryGoods = 0;
	s.leechRecoveryGoodAt = null;
}

/** A flashcard rating's part in the leech record: "Again" (incorrect)
 *  counts a lapse, any other rating breaks its cue's run, and a spaced
 *  "Good"/"Easy" (correct) counts toward clearing a leech. */
function trackLeech(s: MasteryEntityState, event: MasteryEvent, dayKeyOf: (ms: number) => string): void {
	const at = Date.parse(event.at);
	const cue = event.ref?.cueId;
	s.flashcardLapses = (s.flashcardLapses ?? []).filter((lapse) => at - Date.parse(lapse) < LEECH_WINDOW_DAYS * DAY_MS);
	s.flashcardAgainStreaks ??= {};
	if (event.outcome === "incorrect") {
		s.flashcardLapses.push(event.at);
		const streak = cue ? (s.flashcardAgainStreaks[cue] = (s.flashcardAgainStreaks[cue] ?? 0) + 1) : 0;
		if (s.leechAt || s.flashcardLapses.length >= LEECH_AGAIN_THRESHOLD || streak >= LEECH_CONSECUTIVE_AGAIN) {
			s.leechAt = event.at;
			s.leechCount = s.flashcardLapses.length;
			s.leechRecoveryHits = 0;
			s.leechRecoveryGoods = 0;
			s.leechRecoveryGoodAt = null;
		}
		return;
	}
	if (cue) delete s.flashcardAgainStreaks[cue];
	if (event.outcome !== "correct" || !s.leechAt) return;
	if (!s.leechRecoveryGoodAt) s.leechRecoveryGoods = 1;
	else if (isSpaced(s.leechRecoveryGoodAt, event.at, dayKeyOf)) s.leechRecoveryGoods = (s.leechRecoveryGoods ?? 0) + 1;
	s.leechRecoveryGoodAt = event.at;
	if (s.leechRecoveryGoods >= LEECH_RECOVERY_TARGET) clearLeech(s);
}

/** Whether the event repeats a bank question this entity got right within
 *  the repeat window (it refreshes, never counts again). */
function isRecentRepeatOf(state: Pick<MasteryEntityState, "recentItemHits">, event: MasteryEvent, itemKey: string): boolean {
	const prevHitIso = event.ref?.questionId ? state.recentItemHits[itemKey] : undefined;
	return Boolean(
		prevHitIso &&
			Number.isFinite(Date.parse(prevHitIso)) &&
			Number.isFinite(Date.parse(event.at)) &&
			Date.parse(event.at) - Date.parse(prevHitIso) < REPEAT_QUESTION_WINDOW_DAYS * DAY_MS,
	);
}

/** How an event on one entity reaches a linked one: `credit` for a strong
 *  independent success, `alert` for a conceptual or confident miss or a
 *  regression, `null` for anything else. */
export function bridgedEffectOf(
	event: MasteryEvent,
	source: { before: MasteryEntityState; after: MasteryEntityState },
): "credit" | "alert" | null {
	if (stageRank(source.after.stage) < stageRank(source.before.stage)) return "alert";
	const band = confidenceBandOfEvent(event);
	if (event.outcome === "incorrect") {
		if (event.missClass === "careless" || event.dontKnow) return null;
		const conceptual = event.missClass === "cue" || event.missClass === "structural";
		return conceptual || band === "certain" ? "alert" : null;
	}
	if (event.outcome !== "correct" || event.source === "flashcards") return null;
	const independent = assistanceOf(event) === "none" && !event.givenAway && !event.dontKnow;
	const calibrated = independent && band !== "guess" && band !== "unsure";
	if (!calibrated || !isTransfer(event) || event.triageSubtype) return null;
	if (isRecentRepeatOf(source.before, event, itemKeyOf(event))) return null;
	return "credit";
}

/**
 * An event on `sourceKey` applied to a linked entity (bridge.ts), or null
 * when it changes nothing. The linked entity's history (counts, recent
 * answers, last event) is untouched: it did not answer anything.
 *
 *  - credit: half the evidence weight toward familiar and proficient, as
 *    its own item (`bridge:<item>`), with transfer proof; a plan node's
 *    challenge only from an R4+, open or practice success. It never counts
 *    toward mastered, which needs the entity's own spaced successes. An
 *    entity already familiar or above is refreshed.
 *  - alert: `bridgedAlertAt`, and a half-life of at most 3 days, so it
 *    comes back for a recheck soon. The stage is left alone, and an entity
 *    not started yet is not touched.
 */
export function applyBridgedEvidence(
	previous: MasteryEntityState,
	event: MasteryEvent,
	sourceKey: string,
	effect: "credit" | "alert",
	options: MasteryEngineOptions = {},
): { state: MasteryEntityState; transition: MasteryTransition | null } | null {
	if (effect === "alert") {
		if (previous.stage === "not_started") return null;
		const s = cloneState(previous);
		s.bridgedAlertAt = event.at;
		s.bridgedAlertSource = sourceKey;
		const alertCapDays = baseHalfLifeOf("familiar") ?? 3;
		if (stageRank(s.stage) >= stageRank("familiar")) {
			if (s.halfLifeDays !== null) s.halfLifeDays = Math.min(s.halfLifeDays, alertCapDays);
			if (s.stabilityDays !== null) s.stabilityDays = Math.min(s.stabilityDays, alertCapDays);
		}
		return { state: s, transition: null };
	}

	const itemKey = `${BRIDGE_ITEM_PREFIX}${itemKeyOf(event)}`;
	if (isRecentRepeatOf(previous, event, itemKey)) return null;
	const { familiarWeight, independentWeight } = evidenceWeightOf(event, confidenceBandOfEvent(event), "none", BRIDGE_PROPAGATION_WEIGHT * (options.entityWeight ?? 1));
	if (familiarWeight <= 0 && independentWeight <= 0) return null;
	const s = cloneState(previous);
	const from = s.stage;
	s.familiarEvidence = round2(s.familiarEvidence + familiarWeight);
	if (independentWeight > 0) {
		s.proficientCredit = round2(s.proficientCredit + independentWeight);
		if (!s.proficientDistinctItems.includes(itemKey)) s.proficientDistinctItems.push(itemKey);
		s.hasTransferProof = true;
		if (event.format !== "tf" && ((event.rung ?? 0) >= 4 || event.format === "open" || event.source === "practice")) {
			s.challengePassed = true;
		}
	}
	if (event.ref?.questionId) s.recentItemHits[itemKey] = event.at;

	let stage: MasteryStage = from;
	if ((stage === "not_started" || stage === "attempted") && s.familiarEvidence >= FAMILIAR_THRESHOLD) stage = "familiar";
	if (
		stage === "familiar" &&
		s.proficientCredit >= PROFICIENT_CREDIT_TARGET &&
		s.proficientDistinctItems.length >= PROFICIENT_DISTINCT_TARGET &&
		s.hasTransferProof &&
		(!isPlanEntity(s.key) || s.challengePassed) &&
		!hasRecentNonCarelessMiss(s.recentGraded) &&
		s.openGaps.length === 0
	) {
		stage = "proficient";
	}

	let transition: MasteryTransition | null = null;
	if (stage !== from) {
		s.stage = stage;
		s.stageSince = event.at;
		if (stage === "proficient") {
			s.proficientAt = event.at;
			s.masteredSpacedItems = [];
			s.masteredSpacedDays = [];
			s.masteredHasStrong = false;
			s.masteredHasDayStrong = false;
		}
		if (stageRank(stage) > stageRank(s.peakStage)) s.peakStage = stage;
		if (stageRank(stage) >= stageRank(s.peakStage)) s.regressedAt = null;
		const base = baseHalfLifeOf(stage);
		if (base !== null) {
			s.halfLifeDays = Math.max(base, s.halfLifeDays ?? 0);
			s.freshnessAnchorAt = later(s.freshnessAnchorAt, event.at);
		}
		transition = {
			id: `${event.id}:${s.key}`,
			at: event.at,
			entityKey: s.key,
			eventId: event.id,
			source: event.source,
			from,
			to: stage,
			direction: previous.regressedAt !== null && stageRank(stage) <= stageRank(previous.peakStage) ? "recovered" : "up",
			reason: "bridged",
			mixedContext: event.mixedContext,
		};
	} else if (stageRank(stage) >= stageRank("familiar") && s.freshnessAnchorAt) {
		s.freshnessAnchorAt = later(s.freshnessAnchorAt, event.at);
	}
	return { state: s, transition };
}

/** The ledger's replay order: by time, then by when it was recorded. */
export function compareMasteryEvents(a: MasteryEvent, b: MasteryEvent): number {
	return a.at.localeCompare(b.at) || a.recordedAt.localeCompare(b.recordedAt) || a.id.localeCompare(b.id);
}

export interface MasteryReplay {
	states: Map<string, MasteryEntityState>;
	/** Oldest first. */
	transitions: MasteryTransition[];
	retests: MasteryRetest[];
	/** The last event applied, in replay order (extendMasteryReplay). */
	last?: MasteryEvent;
}

/** Extract the owning chatId from a plan entity key (`plan:<chatId>:<nodeId>`). */
function planChatIdOf(key: string): string | null {
	if (!key.startsWith("plan:")) return null;
	const secondColon = key.indexOf(":", 5);
	return secondColon > 5 ? key.slice(5, secondColon) : null;
}

/** Check whether a familiar entity now satisfies all proficient gates once its last gap closes. */
function canPromoteOnGapClosure(state: MasteryEntityState): boolean {
	if (state.stage !== "familiar" || state.openGaps.length > 0) return false;
	const cleanRecent = !hasRecentNonCarelessMiss(state.recentGraded);
	const planGateOk = !isPlanEntity(state.key) || state.challengePassed;
	return (
		state.proficientCredit >= PROFICIENT_CREDIT_TARGET &&
		state.proficientDistinctItems.length >= PROFICIENT_DISTINCT_TARGET &&
		state.hasTransferProof &&
		planGateOk &&
		cleanRecent
	);
}

/** Every event, in order, into every entity it is about. */
export function replayMastery(events: readonly MasteryEvent[], options: MasteryEngineOptions = {}): MasteryReplay {
	const replay: MasteryReplay = { states: new Map(), transitions: [], retests: [] };
	const engineOptions: MasteryEngineOptions = { ...options, dayKeyOf: options.dayKeyOf ?? defaultDayKeyOf() };
	for (const event of [...events].sort(compareMasteryEvents)) applyToReplay(replay, event, engineOptions, options);
	return replay;
}

/**
 * The replay extended by events that happened after everything it holds
 * (docs/performance.md): the same result `replayMastery` gives for all the
 * events together, in O(new events). Null when a new event sorts before
 * the replay's last one (a backfilled answer, a regrade): replay in full.
 * The base replay is never changed.
 */
export function extendMasteryReplay(base: MasteryReplay, events: readonly MasteryEvent[], options: MasteryEngineOptions = {}): MasteryReplay | null {
	if (events.length === 0) return base;
	const sorted = [...events].sort(compareMasteryEvents);
	if (base.last && compareMasteryEvents(base.last, sorted[0]!) >= 0) return null;
	const replay: MasteryReplay = {
		states: new Map(base.states),
		transitions: [...base.transitions],
		retests: [...base.retests],
		...(base.last ? { last: base.last } : {}),
	};
	const engineOptions: MasteryEngineOptions = { ...options, dayKeyOf: options.dayKeyOf ?? defaultDayKeyOf() };
	for (const event of sorted) applyToReplay(replay, event, engineOptions, options);
	return replay;
}

/** One event (in replay order) into the replay: its entities, their
 *  prerequisites' implicit refresh, and the course-wide gap closure. */
function applyToReplay(replay: MasteryReplay, event: MasteryEvent, engineOptions: MasteryEngineOptions, options: MasteryEngineOptions): void {
	const { states, transitions, retests } = replay;
	replay.last = event;
	{
		const totalEntities = event.entityKeys.length;
		const sources: Array<{ key: string; before: MasteryEntityState; after: MasteryEntityState }> = [];
		const refreshing: string[] = [];
		for (const [index, key] of event.entityKeys.entries()) {
			const entityWeight = entityWeightFor(index, totalEntities);
			const before = states.get(key) ?? emptyMasteryState(key);
			const applied = applyMasteryEvent(before, event, {
				...engineOptions,
				entityWeight,
			});
			states.set(key, applied.state);
			sources.push({ key, before, after: applied.state });
			if (applied.transition) transitions.push(applied.transition);
			if (applied.retest) retests.push(applied.retest);
			if (applied.refreshesPrerequisites) refreshing.push(key);
		}

		// FIRe (fire.ts): the prerequisites up to four levels up, each once,
		// by the combined weight of the paths that reach it. Evidence about a
		// prerequisite itself wins over the credit.
		if (refreshing.length > 0 && options.prerequisitesOf) {
			const credits = computeFireWeights(refreshing, {
				prerequisitesOf: options.prerequisitesOf,
				...(options.edgeWeightOf ? { edgeWeightOf: options.edgeWeightOf } : {}),
			});
			for (const [prerequisite, credit] of credits) {
				if (event.entityKeys.includes(prerequisite)) continue;
				const current = states.get(prerequisite);
				const refreshed = current ? applyFireImplicitCredit(current, event.at, credit.weight, { dayKeyOf: engineOptions.dayKeyOf }) : null;
				if (refreshed) states.set(prerequisite, refreshed);
			}
		}

		// Knockout (fire.ts): a prerequisite knocked out alerts what builds on
		// it; its recovery clears the alerts it raised. Never an entity the
		// event names (its own evidence speaks for it).
		if (options.dependentsOf) {
			for (const source of sources) {
				const triggered = knockoutTriggered(event, source.before, source.after);
				const recovered = !triggered && knockoutRecovered(source.before, source.after);
				if (!triggered && !recovered) continue;
				for (const [dependent, depth] of knockoutTargets(source.key, options.dependentsOf)) {
					if (event.entityKeys.includes(dependent)) continue;
					const current = states.get(dependent);
					if (!current) continue;
					const next = triggered ? applyKnockout(current, event.at, source.key, depth) : clearPrereqAlert(current, source.key);
					if (next) states.set(dependent, next);
				}
			}
		}

		// Linked entities (bridge.ts): each one once per event, from the first
		// of the event's entities that reaches it, never one the event names.
		if (options.equivalentsOf) {
			const reached = new Set(event.entityKeys);
			for (const source of sources) {
				const effect = bridgedEffectOf(event, source);
				if (!effect) continue;
				for (const linked of options.equivalentsOf(source.key)) {
					if (reached.has(linked)) continue;
					reached.add(linked);
					const current = states.get(linked);
					const applied = applyBridgedEvidence(current ?? emptyMasteryState(linked), event, source.key, effect, engineOptions);
					if (!applied) continue;
					states.set(linked, applied.state);
					if (applied.transition) transitions.push(applied.transition);
				}
			}
		}

		// Cross-node gap closure: a passing review/exam on a gap slug closes that
		// slug on every sibling plan entity of the same course/chat, even when the
		// tutor logged the check under the active cursor node instead of the origin node.
		if (event.gap && (event.intent === "review" || event.intent === "exam") && event.outcome === "correct") {
			const chatIds = new Set<string>();
			for (const key of event.entityKeys) {
				const chatId = planChatIdOf(key);
				if (chatId) chatIds.add(chatId);
			}
			if (chatIds.size > 0) {
				for (const [candidateKey, current] of states.entries()) {
					if (event.entityKeys.includes(candidateKey)) continue;
					const candidateChatId = planChatIdOf(candidateKey);
					if (!candidateChatId || !chatIds.has(candidateChatId)) continue;
					if (!current.openGaps.includes(event.gap)) continue;

					const next = cloneState(current);
					next.openGaps = next.openGaps.filter((gap) => gap !== event.gap);
					if (canPromoteOnGapClosure(next)) {
						const from = next.stage;
						next.stage = "proficient";
						next.stageSince = event.at;
						next.proficientAt = event.at;
						next.masteredSpacedItems = [];
						next.masteredSpacedDays = [];
						next.masteredHasStrong = false;
						next.masteredHasDayStrong = false;
						if (stageRank("proficient") > stageRank(next.peakStage)) next.peakStage = "proficient";
						if (stageRank("proficient") >= stageRank(next.peakStage)) next.regressedAt = null;
						const base = baseHalfLifeOf("proficient");
						if (base !== null) {
							const stability = Math.max(base, stabilityOf(next) ?? 0);
							next.stabilityDays = stability;
							next.halfLifeDays = stability;
							next.freshnessAnchorAt = later(next.freshnessAnchorAt, event.at);
						}
						transitions.push({
							id: `${event.id}:${candidateKey}:gap-closed`,
							at: event.at,
							entityKey: candidateKey,
							eventId: event.id,
							source: event.source,
							from,
							to: "proficient",
							direction: current.regressedAt !== null && stageRank("proficient") <= stageRank(current.peakStage) ? "recovered" : "up",
							reason: "independent-transfer",
							mixedContext: event.mixedContext,
						});
					}
					states.set(candidateKey, next);
				}
			}
		}
	}
}
