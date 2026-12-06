/**
 * Mastery views (fork feature, docs/questions-and-mastery.md): what the API
 * returns, built from a replayed ledger. Entity snapshots joined with their
 * states, freshness (R(t), with the learner's calibrated curve) and fluency
 * at read time, the root-cause radar, the history of one entity, and the
 * evolution analytics. Pure; browser-safe.
 */

import {
	FRESHNESS_STATES,
	parseEntityKey,
	type FreshnessState,
	type MasteryCounts,
	type MasteryEntity,
	type MasteryEntityKind,
	type MasteryEntityState,
	type MasteryEvent,
	type MasteryFluency,
	type MasteryFreshness,
	type MasteryNextGate,
	type MasteryPerceptualFluency,
	type MasteryRetest,
	type MasteryStage,
	type MasteryTransition,
} from "./contract.ts";
import {
	calibrationOf,
	masteryTimeline,
	missProfileOf,
	retentionOf,
	stageCountsByKind,
	stageDistributionSeries,
	type CalibrationReport,
	type MissProfile,
	type RetentionReport,
	type StageCounts,
	type StageSeriesPoint,
} from "./analytics.ts";
import type { MasteryBridgeIndex, MasteryBridgeOrigin } from "./bridge.ts";
import { findRootCauseSuspects, type MasteryDag, type RootCauseReport } from "./dag.ts";
import { computeNextGate, emptyMasteryState } from "./engine.ts";
import { centralityProfileOf, type CentralityTier } from "./fire.ts";
import { computeFluency, computePerceptualFluency } from "./fluency.ts";
import { computeFreshness, DAY_MS, type FreshnessCalibration } from "./freshness.ts";
import { DEFAULT_FSRS_CALIBRATION, type FsrsCalibration } from "./fsrs.ts";

/** The replayed ledger a view is built from. */
export interface MasteryLedgerView {
	events: readonly MasteryEvent[];
	entities: Readonly<Record<string, MasteryEntity>>;
	states: ReadonlyMap<string, MasteryEntityState>;
	transitions: readonly MasteryTransition[];
	retests: readonly MasteryRetest[];
	dag: MasteryDag;
	/** Links between universes (bridge.ts). */
	bridges?: MasteryBridgeIndex;
	/** Optional study-day resolver matching the replay options. */
	dayKeyOf?: (ms: number) => string;
	/** The FSRS curve fitted on the learner's re-tests (default curve when absent). */
	calibration?: FsrsCalibration;
}

export interface MasteryEntityView extends MasteryEntity {
	stage: MasteryStage;
	stageSince: string | null;
	proficientAt: string | null;
	peakStage: MasteryStage;
	highestRung: number | null;
	lastEventAt: string | null;
	lastGradedAt: string | null;
	freshness: MasteryFreshness | null;
	/** How effortless its correct answers are (null without a timed answer). */
	fluency: MasteryFluency | null;
	/** How fast its structure is recognized (triage items); absent without
	 *  a timed triage answer. */
	perceptualFluency?: MasteryPerceptualFluency;
	openGaps: string[];
	counts: MasteryCounts;
	missClasses: MasteryEntityState["missClasses"];
	luckyGuessAt: string | null;
	overconfidentMissAt: string | null;
	regressedAt: string | null;
	challengePassed: boolean;
	/** Trailing consecutive careless/execution slips in recent graded checks (0 after a clean pass). */
	recentExecutiveSlips?: number;
	/** A conceptual or confident miss, or a regression, on a linked entity
	 *  not yet answered by a success here (bridge.ts). */
	bridgedAlertAt?: string;
	bridgedAlertSource?: string;
	/** A prerequisite it builds on was knocked out (fire.ts): a structural
	 *  miss, a regression from proficient, or a new gap. */
	prereqAlert?: { at: string; source?: string; depth?: number };
	/** Its place in the prerequisite DAG and the retrievability it is kept
	 *  at (fire.ts; present when the view had the DAG). */
	centrality?: MasteryCentralityView;
	/** Repeated flashcard lapses (flashcards). */
	leechAt?: string;
	leechCount?: number;
	/** Transparent progress and requirements for reaching the next stage. */
	nextGate: MasteryNextGate;
}

export interface MasteryCentralityView {
	directDependents: number;
	transitiveDependents: number;
	/** Null outside the DAG (the default bands). */
	tier: CentralityTier | null;
	rTargetFresh: number;
	rTargetDue: number;
}

function trailingExecutiveSlips(recentGraded: MasteryEntityState["recentGraded"]): number {
	let count = 0;
	for (let i = recentGraded.length - 1; i >= 0; i -= 1) {
		const entry = recentGraded[i]!;
		if (entry.outcome === "correct") break;
		if (entry.missClass === "careless" || entry.missClass === "execution") {
			count += 1;
		} else {
			break;
		}
	}
	return count;
}

/** An entity with no snapshot (its key alone). */
/** The view's perceptual fluency field, when there is a triage sample. */
function perceptualFluencyOf(state: MasteryEntityState): { perceptualFluency?: MasteryPerceptualFluency } {
	const perceptualFluency = computePerceptualFluency(state);
	return perceptualFluency ? { perceptualFluency } : {};
}

function fallbackEntity(key: string, state: MasteryEntityState | undefined): MasteryEntity {
	const parsed = parseEntityKey(key);
	const kind: MasteryEntityKind = parsed?.kind ?? "plan";
	const title = parsed?.kind === "plan" ? parsed.nodeId : parsed?.kind === "graph" ? parsed.propositionId : parsed?.kind === "topic" ? parsed.topicId : key;
	const at = state?.firstEventAt ?? new Date(0).toISOString();
	return {
		key,
		kind,
		title,
		...(parsed?.kind === "plan" ? { chatId: parsed.chatId, nodeId: parsed.nodeId } : {}),
		...(parsed?.kind === "graph" ? { propositionId: parsed.propositionId } : {}),
		...(parsed?.kind === "topic" ? { topicId: parsed.topicId } : {}),
		firstSeenAt: at,
		updatedAt: at,
	};
}

export interface MasteryEntityViewContext {
	/** The learner's calibrated curve, for freshness. */
	calibration?: FreshnessCalibration | null;
	/** The prerequisite DAG, for the fluency's out-degree. */
	dag?: MasteryDag | null;
}

export function masteryEntityView(
	entity: MasteryEntity,
	state: MasteryEntityState | undefined,
	nowMs: number,
	dayKeyOf?: (ms: number) => string,
	context: MasteryEntityViewContext = {},
): MasteryEntityView {
	const s = state ?? emptyMasteryState(entity.key);
	const recentExecutiveSlips = trailingExecutiveSlips(s.recentGraded);
	const profile = context.dag ? centralityProfileOf(context.dag, entity.key) : null;
	return {
		...entity,
		stage: s.stage,
		stageSince: s.stageSince,
		proficientAt: s.proficientAt,
		peakStage: s.peakStage,
		highestRung: s.highestRung,
		lastEventAt: s.lastEventAt,
		lastGradedAt: s.lastGradedAt,
		freshness: computeFreshness(s, nowMs, context.calibration, profile),
		fluency: computeFluency(s, context.dag),
		...perceptualFluencyOf(s),
		openGaps: [...s.openGaps],
		counts: { ...s.counts },
		missClasses: { ...s.missClasses },
		luckyGuessAt: s.luckyGuessAt,
		overconfidentMissAt: s.overconfidentMissAt,
		regressedAt: s.regressedAt,
		challengePassed: s.challengePassed,
		...(recentExecutiveSlips > 0 ? { recentExecutiveSlips } : {}),
		...(s.bridgedAlertAt ? { bridgedAlertAt: s.bridgedAlertAt, ...(s.bridgedAlertSource ? { bridgedAlertSource: s.bridgedAlertSource } : {}) } : {}),
		...(s.prereqAlertAt
			? {
					prereqAlert: {
						at: s.prereqAlertAt,
						...(s.prereqAlertSource ? { source: s.prereqAlertSource } : {}),
						...(typeof s.prereqAlertDepth === "number" ? { depth: s.prereqAlertDepth } : {}),
					},
				}
			: {}),
		...(profile
			? {
					centrality: {
						directDependents: profile.directDependents,
						transitiveDependents: profile.transitiveDependents,
						tier: profile.tier,
						rTargetFresh: profile.freshMin,
						rTargetDue: profile.dueBelow,
					},
				}
			: {}),
		...(s.leechAt && (s.leechCount ?? 0) > 0 ? { leechAt: s.leechAt, leechCount: s.leechCount } : {}),
		nextGate: computeNextGate(s, nowMs, dayKeyOf),
	};
}

function compareViews(a: MasteryEntityView, b: MasteryEntityView): number {
	const kinds: MasteryEntityKind[] = ["plan", "graph", "topic"];
	return (
		kinds.indexOf(a.kind) - kinds.indexOf(b.kind) ||
		(a.courseTitle ?? a.chatTitle ?? "").localeCompare(b.courseTitle ?? b.chatTitle ?? "") ||
		(a.chatId ?? "").localeCompare(b.chatId ?? "") ||
		(a.planOrder ?? -1) - (b.planOrder ?? -1) ||
		(a.nodeOrder ?? Number.MAX_SAFE_INTEGER) - (b.nodeOrder ?? Number.MAX_SAFE_INTEGER) ||
		a.title.localeCompare(b.title) ||
		a.key.localeCompare(b.key)
	);
}

/** Every entity: the snapshots and any key evidence names without one. */
function allEntities(ledger: MasteryLedgerView): MasteryEntity[] {
	const out = new Map<string, MasteryEntity>(Object.entries(ledger.entities));
	for (const [key, state] of ledger.states) if (!out.has(key)) out.set(key, fallbackEntity(key, state));
	return [...out.values()];
}

export interface MasteryOverviewFilter {
	kind?: MasteryEntityKind;
	chatId?: string;
	/** Only these entities. */
	keys?: ReadonlySet<string>;
}

export interface MasteryOverview {
	generatedAt: string;
	eventCount: number;
	counts: Record<MasteryEntityKind, StageCounts>;
	freshness: Record<FreshnessState, number>;
	entities: MasteryEntityView[];
	rootCauses: RootCauseReport[];
	/** The FSRS memory curve freshness was read with (fsrs.ts). */
	calibration: FsrsCalibration;
}

export function buildMasteryOverview(ledger: MasteryLedgerView, nowMs: number, filter: MasteryOverviewFilter = {}): MasteryOverview {
	const views = allEntities(ledger)
		.filter(
			(entity) =>
				(!filter.kind || entity.kind === filter.kind) &&
				(!filter.chatId || entity.chatId === filter.chatId) &&
				(!filter.keys || filter.keys.has(entity.key)),
		)
		.map((entity) =>
			masteryEntityView(entity, ledger.states.get(entity.key), nowMs, ledger.dayKeyOf, { calibration: ledger.calibration, dag: ledger.dag }),
		)
		.sort(compareViews);
	const keys = new Set(views.map((view) => view.key));
	const freshness = Object.fromEntries(FRESHNESS_STATES.map((state) => [state, 0])) as Record<FreshnessState, number>;
	for (const view of views) if (view.freshness) freshness[view.freshness.state] += 1;
	return {
		generatedAt: new Date(nowMs).toISOString(),
		eventCount: ledger.events.length,
		counts: stageCountsByKind(views),
		freshness,
		entities: views,
		rootCauses: findRootCauseSuspects(ledger.states, ledger.dag, nowMs, { calibration: ledger.calibration }).filter((report) =>
			keys.has(report.entityKey),
		),
		calibration: ledger.calibration ?? DEFAULT_FSRS_CALIBRATION,
	};
}

export interface MasteryEntityLink {
	key: string;
	kind: MasteryEntityKind;
	title: string;
	stage: MasteryStage;
	freshness: FreshnessState | null;
	missing?: MasteryEntity["missing"];
}

export interface MasteryLinkedEntity extends MasteryEntityLink {
	origin: MasteryBridgeOrigin;
}

export interface MasteryEntityDetail {
	entity: MasteryEntityView;
	/** Newest first. */
	events: MasteryEvent[];
	/** Newest first. */
	transitions: MasteryTransition[];
	prerequisites: MasteryEntityLink[];
	dependents: MasteryEntityLink[];
	/** The same idea in the other universes (bridge.ts). */
	linked: MasteryLinkedEntity[];
	rootCause: RootCauseReport | null;
	/** The root-cause suspects as links (they may be in other universes). */
	suspects: MasteryEntityLink[];
	/** The knocked-out prerequisite behind `entity.prereqAlert` (fire.ts). */
	prereqAlertSource?: MasteryEntityLink;
}

/** One entity's history; null when the ledger knows nothing about it. */
export function buildMasteryEntityDetail(ledger: MasteryLedgerView, key: string, nowMs: number, options: { limit?: number } = {}): MasteryEntityDetail | null {
	const state = ledger.states.get(key);
	const snapshot = ledger.entities[key];
	if (!state && !snapshot) return null;
	const entity = snapshot ?? fallbackEntity(key, state);
	const link = (other: string): MasteryEntityLink => {
		const otherState = ledger.states.get(other);
		const otherEntity = ledger.entities[other] ?? fallbackEntity(other, otherState);
		return {
			key: other,
			kind: otherEntity.kind,
			title: otherEntity.title,
			stage: otherState?.stage ?? "not_started",
			freshness: otherState ? (computeFreshness(otherState, nowMs, ledger.calibration, centralityProfileOf(ledger.dag, other))?.state ?? null) : null,
			...(otherEntity.missing ? { missing: otherEntity.missing } : {}),
		};
	};
	const limit = Math.max(1, Math.min(1000, options.limit ?? 200));
	const rootCause = state
		? (findRootCauseSuspects(ledger.states, ledger.dag, nowMs, { calibration: ledger.calibration }).find((report) => report.entityKey === key) ?? null)
		: null;
	return {
		entity: masteryEntityView(entity, state, nowMs, ledger.dayKeyOf, { calibration: ledger.calibration, dag: ledger.dag }),
		events: ledger.events
			.filter((event) => event.entityKeys.includes(key))
			.sort((a, b) => b.at.localeCompare(a.at) || b.recordedAt.localeCompare(a.recordedAt))
			.slice(0, limit),
		transitions: masteryTimeline(ledger.transitions, { entityKeys: new Set([key]), limit }),
		prerequisites: (ledger.dag.prerequisites.get(key) ?? []).map(link),
		dependents: (ledger.dag.dependents.get(key) ?? []).map(link),
		linked: (ledger.bridges?.equivalents.get(key) ?? []).map((equivalent) => ({ ...link(equivalent.key), origin: equivalent.origin })),
		rootCause,
		suspects: (rootCause?.suspects ?? []).map((suspect) => link(suspect.key)),
		...(state?.prereqAlertAt && state.prereqAlertSource ? { prereqAlertSource: link(state.prereqAlertSource) } : {}),
	};
}

export interface MasteryTimelineTransition extends MasteryTransition {
	title: string;
	kind: MasteryEntityKind;
	chatTitle?: string;
	courseTitle?: string;
	label?: string;
}

export interface MasteryTimelineQuery extends MasteryOverviewFilter {
	/** How far back, in days (default 90). */
	days?: number;
	directions?: MasteryTransition["direction"][];
	overconfidentOnly?: boolean;
	limit?: number;
	/** Weekly points in the stage series (default 12). */
	weeks?: number;
}

export interface MasteryTimelineView {
	generatedAt: string;
	from: string;
	transitions: MasteryTimelineTransition[];
	series: StageSeriesPoint[];
	calibration: CalibrationReport;
	misses: MissProfile;
	retention: RetentionReport;
}

export function buildMasteryTimeline(ledger: MasteryLedgerView, nowMs: number, query: MasteryTimelineQuery = {}): MasteryTimelineView {
	const from = new Date(nowMs - Math.max(1, query.days ?? 90) * DAY_MS).toISOString();
	const entities = allEntities(ledger).filter(
		(entity) => (!query.kind || entity.kind === query.kind) && (!query.chatId || entity.chatId === query.chatId),
	);
	const keys = new Set(entities.map((entity) => entity.key));
	const byKey = new Map(entities.map((entity) => [entity.key, entity]));
	const eventsById = new Map(ledger.events.map((event) => [event.id, event]));
	const scopedEvents = ledger.events.filter((event) => event.entityKeys.some((key) => keys.has(key)));
	const transitions = masteryTimeline(ledger.transitions, {
		from,
		...(query.directions ? { directions: query.directions } : {}),
		...(query.overconfidentOnly ? { overconfidentOnly: true } : {}),
		entityKeys: keys,
		limit: Math.max(1, Math.min(1000, query.limit ?? 200)),
	}).map((transition): MasteryTimelineTransition => {
		const entity = byKey.get(transition.entityKey)!;
		const label = eventsById.get(transition.eventId)?.label;
		return {
			...transition,
			title: entity.title,
			kind: entity.kind,
			...(entity.chatTitle ? { chatTitle: entity.chatTitle } : {}),
			...(entity.courseTitle ? { courseTitle: entity.courseTitle } : {}),
			...(label ? { label } : {}),
		};
	});
	return {
		generatedAt: new Date(nowMs).toISOString(),
		from,
		transitions,
		series: stageDistributionSeries(
			ledger.transitions.filter((transition) => keys.has(transition.entityKey)),
			entities,
			{ nowMs, buckets: query.weeks ?? 12, periodDays: 7 },
		),
		calibration: calibrationOf(scopedEvents.filter((event) => event.at >= from)),
		misses: missProfileOf(scopedEvents, { from }),
		retention: retentionOf(ledger.retests.filter((retest) => keys.has(retest.entityKey)), {
			from,
			calibration: ledger.calibration ?? DEFAULT_FSRS_CALIBRATION,
		}),
	};
}
