/**
 * The mastery engine (fork feature, docs/questions-and-mastery.md): a pure,
 * deterministic replay of the ledger's events into one state per entity.
 *
 * Stages: not_started → attempted → familiar → proficient → mastered.
 *  - A correct answer with heavy help only reaches attempted.
 *  - A guess, a low rung or light help reaches familiar at most.
 *  - Proficient takes an independent answer at rung 3 or above (any
 *    practice problem counts) with no gap left open on the entity.
 *  - Mastered takes another independent success out of context (mixed),
 *    spaced from the one that reached proficient.
 *  - Misses lower the stage by how much they say: a first careless slip
 *    nothing, a cue or structural miss on mastered material two levels, a
 *    confident miss (an illusion of competence) on a cue or structure two.
 *    Misses on proficient or mastered entities count only out of context or
 *    at a rung the learner has already shown; harder climbs do not.
 *  - Time never lowers a stage: freshness (freshness.ts) says when to
 *    recheck.
 *
 * Browser-safe.
 */

import {
	confidenceBandOf,
	MASTERY_RECENT_MAX,
	stageAt,
	stageRank,
	type ConfidenceBand,
	type MasteryDirection,
	type MasteryEntityState,
	type MasteryEvent,
	type MasteryRetest,
	type MasteryStage,
	type MasteryTransition,
	type MasteryTransitionReason,
} from "./contract.ts";
import { applyImplicitRefresh, IMPLICIT_REFRESH_MIN_RUNG } from "./dag.ts";
import {
	baseHalfLifeOf,
	DAY_MS,
	defaultDayKeyOf,
	HALF_LIFE_AFTER_MISS_DAYS,
	HALF_LIFE_GROWTH,
	HALF_LIFE_MAX_DAYS,
	isSpaced,
} from "./freshness.ts";

export interface MasteryEngineOptions {
	/** The study day of an instant (spacing across days). Default: local
	 *  time with the 04:00 rollover. */
	dayKeyOf?: (ms: number) => string;
	/** Direct prerequisites of an entity, for the implicit refresh. */
	prerequisitesOf?: (key: string) => readonly string[];
}

export type MasteryAssistance = "none" | "light" | "heavy";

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
		implicitRefreshAt: null,
		openGaps: [],
		consecutiveCareless: 0,
		consecutiveMisses: 0,
		luckyGuessAt: null,
		overconfidentMissAt: null,
		regressedAt: null,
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
	};
}

function cloneState(state: MasteryEntityState): MasteryEntityState {
	return {
		...state,
		openGaps: [...state.openGaps],
		counts: { ...state.counts },
		missClasses: { ...state.missClasses },
		recentGraded: [...state.recentGraded],
	};
}

/** How much help the answer took. Practice: the hint ladder (R0 only
 *  redirects attention; R3 names the idea). Elsewhere: the progressive
 *  hints opened (one is light, two or more heavy). */
export function assistanceOf(event: Pick<MasteryEvent, "source" | "hintRung" | "hintsRevealed">): MasteryAssistance {
	if (event.source === "practice") {
		if (!event.hintRung || event.hintRung === "R0") return "none";
		return event.hintRung === "R1" || event.hintRung === "R2" ? "light" : "heavy";
	}
	const opened = event.hintsRevealed ?? 0;
	return opened <= 0 ? "none" : opened === 1 ? "light" : "heavy";
}

export function confidenceBandOfEvent(event: Pick<MasteryEvent, "confidence" | "confidenceBand" | "dontKnow">): ConfidenceBand | undefined {
	if (event.dontKnow) return undefined;
	if (event.confidenceBand) return event.confidenceBand;
	return typeof event.confidence === "number" ? confidenceBandOf(event.confidence) : undefined;
}

/** Practice problems are application by nature; elsewhere rung 3
 *  (transfer) and above. */
function isTransfer(event: MasteryEvent): boolean {
	return event.source === "practice" || (event.rung ?? 0) >= 3;
}

function later(a: string | null, b: string): string {
	return a && a > b ? a : b;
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
	const spaced = (from: string | null) => (from ? isSpaced(from, event.at, dayKeyOf) : false);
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
	const missCounted = () => {
		s.halfLifeDays = HALF_LIFE_AFTER_MISS_DAYS;
		s.freshnessAnchorAt = event.at;
	};

	// A spaced re-test of something already proficient or mastered.
	if (graded && event.source !== "flashcards" && stageRank(from) >= stageRank("proficient") && spaced(s.freshnessAnchorAt)) {
		retest = {
			at: event.at,
			entityKey: s.key,
			eventId: event.id,
			stageBefore: from,
			elapsedDays: Math.round(((Date.parse(event.at) - Date.parse(s.freshnessAnchorAt!)) / DAY_MS) * 100) / 100,
			held: event.outcome === "correct" && assistance !== "heavy",
		};
	}

	// Gaps: a repair opens one (the learner just showed it); a correct review
	// or exam on the same slug closes it (atlas.ts reads them the same way).
	if (event.gap) {
		if (event.intent === "repair") {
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
		// Recall of a fact: a complementary signal. It refreshes, and can
		// start an entity at familiar, but never proves application.
		if (event.outcome === "correct") {
			s.counts.correct += 1;
			if (stage === "not_started") promote("familiar", "flashcard");
			if (stageRank(stage) >= stageRank("familiar")) {
				s.halfLifeDays = Math.max(s.halfLifeDays ?? 0, baseHalfLifeOf(stage) ?? 0);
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
		const strong = independent && isTransfer(event) && !guess;
		s.counts.correct += 1;
		if (independent) s.counts.independent += 1;
		else if (assistance !== "none") s.counts.assisted += 1;
		if (guess) {
			s.counts.luckyGuesses += 1;
			s.luckyGuessAt = event.at;
		} else if (strong) {
			s.luckyGuessAt = null;
		}
		if (independent && !guess && typeof event.rung === "number") s.highestRung = Math.max(s.highestRung ?? 0, event.rung);
		const capped: MasteryTransitionReason = guess ? "guess-capped" : assistance === "light" ? "assisted" : "correct";

		if (assistance === "heavy") {
			if (stage === "not_started") promote("attempted", "heavy-help");
			else if (event.mixedContext && stageRank(stage) >= stageRank("proficient")) demote(1, "heavy-help-retest");
		} else if (stage === "not_started") {
			if (strong && s.openGaps.length === 0) promote("proficient", "independent-transfer");
			else promote("familiar", capped);
		} else if (stage === "attempted") {
			promote("familiar", capped);
		} else if (stage === "familiar") {
			if (strong && s.openGaps.length === 0) promote("proficient", "independent-transfer");
		} else if (stage === "proficient") {
			if (strong && event.mixedContext && spaced(s.proficientAt)) promote("mastered", "spaced-mixed");
		}

		if (stageRank(stage) > stageRank(from)) {
			const base = baseHalfLifeOf(stage);
			if (base !== null) {
				s.halfLifeDays = Math.max(base, s.halfLifeDays ?? 0);
				s.freshnessAnchorAt = event.at;
			}
		} else if (stageRank(stage) < stageRank(from)) {
			missCounted();
		} else if (strong && stageRank(stage) >= stageRank("familiar")) {
			if (stageRank(stage) >= stageRank("proficient") && s.halfLifeDays && spaced(s.freshnessAnchorAt)) {
				s.halfLifeDays = Math.min(HALF_LIFE_MAX_DAYS, s.halfLifeDays * HALF_LIFE_GROWTH);
				reaffirmed = true;
				reason = "reaffirmed";
			}
			s.freshnessAnchorAt = later(s.freshnessAnchorAt, event.at);
		}
		refreshesPrerequisites =
			independent && !guess && ((event.rung ?? 0) >= IMPLICIT_REFRESH_MIN_RUNG || stageRank(stage) >= stageRank("proficient"));
		s.consecutiveCareless = 0;
		s.consecutiveMisses = 0;
	} else if (event.outcome === "partial") {
		s.counts.partial += 1;
		if (stage === "not_started" || stage === "attempted") promote("familiar", "partial");
		else if (stage === "mastered" && event.mixedContext) demote(1, "partial");
		if (stageRank(stage) > stageRank(from)) {
			s.halfLifeDays = Math.max(baseHalfLifeOf(stage) ?? 0, s.halfLifeDays ?? 0);
			s.freshnessAnchorAt = event.at;
		} else if (stageRank(stage) < stageRank(from)) {
			missCounted();
		}
		s.consecutiveCareless = 0;
		s.consecutiveMisses = 0;
	} else {
		// incorrect
		s.counts.incorrect += 1;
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

		if (stage === "not_started") {
			promote("attempted", why);
		} else if (stage === "attempted") {
			// Stays: it is already the floor.
		} else if (stage === "familiar") {
			if (!carelessSlip) {
				if (event.dontKnow || event.missClass === "structural" || overconfident || s.consecutiveMisses >= 2) demote(1, why);
				missCounted();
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
				missCounted();
			}
		}
	}

	if (stage !== from) {
		s.stage = stage;
		s.stageSince = event.at;
		// The spacing reference for mastered: reaching proficient, from below
		// or by a regression (a recovery must be spaced from the miss).
		if (stage === "proficient") s.proficientAt = event.at;
		if (stageRank(stage) > stageRank(s.peakStage)) s.peakStage = stage;
		if (stageRank(stage) < stageRank(from)) s.regressedAt = event.at;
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

/** The ledger's replay order: by time, then by when it was recorded. */
export function compareMasteryEvents(a: MasteryEvent, b: MasteryEvent): number {
	return a.at.localeCompare(b.at) || a.recordedAt.localeCompare(b.recordedAt) || a.id.localeCompare(b.id);
}

export interface MasteryReplay {
	states: Map<string, MasteryEntityState>;
	/** Oldest first. */
	transitions: MasteryTransition[];
	retests: MasteryRetest[];
}

/** Every event, in order, into every entity it is about. */
export function replayMastery(events: readonly MasteryEvent[], options: MasteryEngineOptions = {}): MasteryReplay {
	const states = new Map<string, MasteryEntityState>();
	const transitions: MasteryTransition[] = [];
	const retests: MasteryRetest[] = [];
	const engineOptions: MasteryEngineOptions = { ...options, dayKeyOf: options.dayKeyOf ?? defaultDayKeyOf() };
	for (const event of [...events].sort(compareMasteryEvents)) {
		for (const key of event.entityKeys) {
			const applied = applyMasteryEvent(states.get(key) ?? emptyMasteryState(key), event, engineOptions);
			states.set(key, applied.state);
			if (applied.transition) transitions.push(applied.transition);
			if (applied.retest) retests.push(applied.retest);
			if (!applied.refreshesPrerequisites || !options.prerequisitesOf) continue;
			for (const prerequisite of options.prerequisitesOf(key)) {
				// Evidence about the prerequisite itself wins over the credit.
				if (event.entityKeys.includes(prerequisite)) continue;
				const current = states.get(prerequisite);
				const refreshed = current ? applyImplicitRefresh(current, event.at) : null;
				if (refreshed) states.set(prerequisite, refreshed);
			}
		}
	}
	return { states, transitions, retests };
}
