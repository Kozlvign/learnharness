/**
 * Mastery ledger contract (fork feature, docs/questions-and-mastery.md).
 *
 * One vocabulary for the learner's evidence across teaching, practice, the
 * question bank and flashcards: the events the ledger stores, the entities
 * they are about, and the derived per-entity state (stage, freshness,
 * gaps) the engine replays from them. Pure types, constants and parsers;
 * browser-safe.
 */

import { HINT_RUNGS, MISS_CLASSES, PRACTICE_MODES, type HintRung, type MissClass, type PracticeMode } from "../evidence.ts";
import type { CentralityTier } from "./fire.ts";
import { TRIAGE_SUBTYPES, type TriageSubtype } from "../questions/triage.ts";

/** The writes' guard header (the fork controls' same-origin pattern). */
export const MASTERY_HEADER = "x-learnharness-mastery";

/** Silent teacher tool that records the honest verdict of a free-response
 *  teach check (`explain`), so the Atlas and mastery ledger see real grades. */
export const CHECK_VERDICT_TOOL = "record_check_verdict";
export const CHECK_VERDICTS = ["correct", "partial", "incorrect"] as const;
export type CheckVerdict = (typeof CHECK_VERDICTS)[number];

export interface CheckVerdictRecord {
	toolCallId: string;
	verdict: CheckVerdict;
	missClass?: MissClass;
	note?: string;
	/** The miss's autopsy (bugs.ts): the recurring bug, the rule the learner
	 *  assumed, the idea they confused it with. Misses only. */
	bugSlug?: string;
	assumedRule?: string;
	confusedWithKey?: string;
}

/** Parse a `record_check_verdict` tool result's details/output; null if invalid. */
export function parseCheckVerdictDetails(raw: unknown): CheckVerdictRecord | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const r = raw as Record<string, unknown>;
	if (r.ok !== true) return null;
	const toolCallId = typeof r.toolCallId === "string" && r.toolCallId.trim().length > 0 && r.toolCallId.length <= 200 ? r.toolCallId.trim() : null;
	const verdict = typeof r.verdict === "string" && (CHECK_VERDICTS as readonly string[]).includes(r.verdict) ? (r.verdict as CheckVerdict) : null;
	if (!toolCallId || !verdict) return null;
	const missClass =
		verdict !== "correct" && typeof r.missClass === "string" && (MISS_CLASSES as readonly string[]).includes(r.missClass)
			? (r.missClass as MissClass)
			: undefined;
	const note = typeof r.note === "string" && r.note.trim().length > 0 ? r.note.trim().slice(0, 300) : undefined;
	const miss = verdict !== "correct";
	const bugSlug = miss ? normalizeBugSlug(r.bugSlug) : undefined;
	const assumedRule = miss ? clipAssumedRule(r.assumedRule) : undefined;
	const confusedWithKey = miss && parseEntityKey(r.confusedWithKey) ? (r.confusedWithKey as string) : undefined;
	return {
		toolCallId,
		verdict,
		...(missClass ? { missClass } : {}),
		...(note ? { note } : {}),
		...(bugSlug ? { bugSlug } : {}),
		...(assumedRule ? { assumedRule } : {}),
		...(confusedWithKey ? { confusedWithKey } : {}),
	};
}

// ─── the autopsy of a miss (bugs.ts) ────────────────────────────────────────

/** The learner's account of a miss, above all a confident one (the
 *  hypercorrection effect): the rule they assumed, the recurring bug it
 *  shows, the idea they confused it with. */
export interface MasteryAutopsy {
	/** The wrong rule assumed, in the learner's words (≤ 240 characters). */
	assumedRule?: string;
	/** A normalized slug of the recurring bug (`drop-domain-restriction`). */
	bugSlug?: string;
	/** The entity confused with, when the miss was an A↔B confusion. */
	confusedWithKey?: string;
	recordedAt: string;
}

export const MASTERY_ASSUMED_RULE_MAX = 240;
export const MASTERY_BUG_SLUG_MAX = 60;

/** `Drop the domain restriction!` → `drop-the-domain-restriction`; undefined
 *  when nothing is left. */
export function normalizeBugSlug(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const slug = raw
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, MASTERY_BUG_SLUG_MAX)
		.replace(/-+$/g, "");
	return slug || undefined;
}

function clipAssumedRule(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const clean = raw.replace(/\s+/g, " ").trim();
	if (!clean) return undefined;
	return clean.length > MASTERY_ASSUMED_RULE_MAX ? `${clean.slice(0, MASTERY_ASSUMED_RULE_MAX - 1).trimEnd()}…` : clean;
}

/** An autopsy as stored or sent; undefined without a rule, a bug or a
 *  confusion, or without a valid time. */
export function parseMasteryAutopsy(raw: unknown): MasteryAutopsy | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const r = raw as Record<string, unknown>;
	if (typeof r.recordedAt !== "string" || !Number.isFinite(Date.parse(r.recordedAt))) return undefined;
	const assumedRule = clipAssumedRule(r.assumedRule);
	const bugSlug = normalizeBugSlug(r.bugSlug);
	const confusedWithKey = parseEntityKey(r.confusedWithKey) ? (r.confusedWithKey as string) : undefined;
	if (!assumedRule && !bugSlug && !confusedWithKey) return undefined;
	return {
		...(assumedRule ? { assumedRule } : {}),
		...(bugSlug ? { bugSlug } : {}),
		...(confusedWithKey ? { confusedWithKey } : {}),
		recordedAt: r.recordedAt,
	};
}

/** The ledger's on-disk format versions. */
export const MASTERY_EVENTS_VERSION = 1;
export const MASTERY_ENTITIES_VERSION = 1;
export const MASTERY_SYNC_VERSION = 1;
export const MASTERY_SNAPSHOT_VERSION = 2;

// ─── stages ─────────────────────────────────────────────────────────────────

/** The five stages, lowest first. The order is the ladder: comparisons use
 *  `stageRank`. */
export const MASTERY_STAGES = ["not_started", "attempted", "familiar", "proficient", "mastered"] as const;
export type MasteryStage = (typeof MASTERY_STAGES)[number];

export function stageRank(stage: MasteryStage): number {
	return MASTERY_STAGES.indexOf(stage);
}

export function stageAt(rank: number): MasteryStage {
	return MASTERY_STAGES[Math.max(0, Math.min(MASTERY_STAGES.length - 1, rank))]!;
}

export function isMasteryStage(value: unknown): value is MasteryStage {
	return typeof value === "string" && (MASTERY_STAGES as readonly string[]).includes(value);
}

// ─── entities ───────────────────────────────────────────────────────────────

/**
 * What a piece of evidence is about:
 *  - `plan`: a node of a session's plan or Atlas plan,
 *    `plan:<chatId>:<nodeId>`. The plan id is metadata, not identity, so a
 *    node keeps its history when the Atlas splits, merges or adopts plans.
 *  - `graph`: a knowledge-graph proposition, `graph:<propositionId>`.
 *  - `topic`: a question-bank topic, `topic:<topicId>` (question bank).
 */
export const MASTERY_ENTITY_KINDS = ["plan", "graph", "topic"] as const;
export type MasteryEntityKind = (typeof MASTERY_ENTITY_KINDS)[number];

export function planEntityKey(chatId: string, nodeId: string): string {
	return `plan:${chatId}:${nodeId}`;
}

export function graphEntityKey(propositionId: string): string {
	return `graph:${propositionId}`;
}

export function topicEntityKey(topicId: string): string {
	return `topic:${topicId}`;
}

export type ParsedEntityKey =
	| { kind: "plan"; chatId: string; nodeId: string }
	| { kind: "graph"; propositionId: string }
	| { kind: "topic"; topicId: string };

const KEY_PART_RE = /^[A-Za-z0-9_.-]{1,160}$/;

/** A key's parts, or null when it is not a well-formed entity key. */
export function parseEntityKey(key: unknown): ParsedEntityKey | null {
	if (typeof key !== "string" || key.length > 400) return null;
	const parts = key.split(":");
	if (parts[0] === "plan" && parts.length === 3 && KEY_PART_RE.test(parts[1]!) && KEY_PART_RE.test(parts[2]!)) {
		return { kind: "plan", chatId: parts[1]!, nodeId: parts[2]! };
	}
	if (parts[0] === "graph" && parts.length === 2 && KEY_PART_RE.test(parts[1]!)) return { kind: "graph", propositionId: parts[1]! };
	if (parts[0] === "topic" && parts.length === 2 && KEY_PART_RE.test(parts[1]!)) return { kind: "topic", topicId: parts[1]! };
	return null;
}

/** Why an entity's source is gone. Its history stays in the ledger. */
export type MasteryEntityMissing = "chat-deleted" | "node-removed" | "proposition-deleted" | "topic-deleted";

/** An entity's display snapshot: kept after its source is deleted so the
 *  history still reads. */
export interface MasteryEntity {
	key: string;
	kind: MasteryEntityKind;
	title: string;
	/** A node's summary or a proposition's statement. */
	detail?: string;
	chatId?: string;
	chatTitle?: string;
	/** The course (Atlas) title, when the session has one. */
	courseTitle?: string;
	planId?: string;
	planTitle?: string;
	/** Position of the plan in the Atlas (0-based); absent outside an Atlas. */
	planOrder?: number;
	nodeId?: string;
	/** Position of the node in its plan's tree (0-based). */
	nodeOrder?: number;
	propositionId?: string;
	topicId?: string;
	firstSeenAt: string;
	updatedAt: string;
	missing?: MasteryEntityMissing;
}

// ─── events ─────────────────────────────────────────────────────────────────

/** Where a piece of evidence came from. */
export const MASTERY_SOURCES = [
	"teach",
	"practice",
	"questions",
	"flashcards",
	// Fork (Wave 3, docs/wave3-synthesis-and-transfer.md): systemic
	// consolidation and far transfer.
	"graph_recall",
	"synthesis",
	"problem_posing",
	"capstone",
] as const;
export type MasterySource = (typeof MASTERY_SOURCES)[number];

/** Wave 3 sources with no confidence control by design (like practice):
 *  an absent confidence is not penalized like an uncalibrated bank answer. */
export const MASTERY_SOURCES_WITHOUT_CONFIDENCE: readonly MasterySource[] = ["practice", "graph_recall", "synthesis", "problem_posing", "capstone"];

/** Format of the answered question: shapes epistemic weight (TF 50% chance,
 *  MCQ 25% chance, open/explain/practice active production). */
export const MASTERY_FORMATS = ["tf", "mcq", "open"] as const;
export type MasteryFormat = (typeof MASTERY_FORMATS)[number];

/** `ungraded`: answered, but nothing graded it (free-recall answers the
 *  tutor grades only in prose). Recorded in the history; moves no stage. */
export const MASTERY_OUTCOMES = ["correct", "partial", "incorrect", "ungraded"] as const;
export type MasteryOutcome = (typeof MASTERY_OUTCOMES)[number];

/** The learner's stated confidence, in three bands. */
export const CONFIDENCE_BANDS = ["guess", "unsure", "certain"] as const;
export type ConfidenceBand = (typeof CONFIDENCE_BANDS)[number];

/** Below this a stated probability is a guess (the slider's 0 and 30). */
export const CONFIDENCE_GUESS_BELOW = 40;
/** At or above this it is certainty (the slider's 90 and 100). */
export const CONFIDENCE_CERTAIN_FROM = 80;

export function confidenceBandOf(confidence: number): ConfidenceBand {
	if (confidence < CONFIDENCE_GUESS_BELOW) return "guess";
	if (confidence >= CONFIDENCE_CERTAIN_FROM) return "certain";
	return "unsure";
}

/** Links back to where the evidence happened. */
export interface MasteryEventRef {
	chatId?: string;
	/** The question or problem call. */
	callId?: string;
	/** The practice conclusion call. */
	concludeCallId?: string;
	/** Question bank (question bank milestone). */
	questionId?: string;
	attemptId?: string;
	/** A drill, exam or challenge run in the bank. */
	runId?: string;
	/** The flashcard cue reviewed (flashcards). */
	cueId?: string;
	/** Wave 3: a blank-canvas recall session (graph-recall). */
	recallSessionId?: string;
	/** Wave 3: a cross-course bridge attempt (synthesis). */
	bridgeId?: string;
	/** Wave 3: a problem-posing challenge (problem-posing). */
	posingId?: string;
	/** Wave 3: a Rung 6+ capstone (synthesis). */
	capstoneId?: string;
}

/** The ref fields the ledger keeps, in parse order. */
export const MASTERY_EVENT_REF_FIELDS = [
	"chatId",
	"callId",
	"concludeCallId",
	"questionId",
	"attemptId",
	"runId",
	"cueId",
	"recallSessionId",
	"bridgeId",
	"posingId",
	"capstoneId",
] as const satisfies readonly (keyof MasteryEventRef)[];

/** One piece of evidence, as the ledger stores it (one JSON line). */
export interface MasteryEvent {
	id: string;
	/** Stable identity of the evidence: ingesting it again is a no-op. */
	dedupeKey: string;
	/** When it happened (the answer or the conclusion). */
	at: string;
	/** When it entered the ledger. */
	recordedAt: string;
	source: MasterySource;
	/** The entities it is about (at least one). */
	entityKeys: string[];
	outcome: MasteryOutcome;
	/** Out of context: the learner had to recognize which idea applies
	 *  (an opening review, an exam, a mixed bank run, a practice problem
	 *  whose target was not given away). */
	mixedContext: boolean;
	/** Difficulty rung 1–6 (docs/rigor.md), when the source declares one. */
	rung?: number;
	/** Question format (`tf` | `mcq` | `open`), used for epistemic weighting. */
	format?: MasteryFormat;
	/** Whether the learner provided explicit reasoning (e.g. thinking field on
	 *  a teach quiz, or an open/explain/practice response). */
	reasoning?: boolean;
	/** Practice problem mode (`recall` | `discrimination` | `composition`). */
	practiceMode?: PracticeMode;
	/** Practice hint ladder rung (docs/evidence.md). */
	hintRung?: HintRung;
	/** Progressive hints opened before answering, of how many. */
	hintsRevealed?: number;
	hintsTotal?: number;
	/** Glossary definitions revealed before answering (counts as light help). */
	glossaryReveals?: number;
	/** Stated probability of being right, 0–100. */
	confidence?: number;
	/** The band, when the source asks for one directly (the bank). */
	confidenceBand?: ConfidenceBand;
	dontKnow?: boolean;
	missClass?: MissClass;
	/** Which idea to use was given away (practice's only-pick context). */
	givenAway?: boolean;
	/** The teach question's intent tag (docs/rigor.md). */
	intent?: string;
	/** The teach question's gap slug. */
	gap?: string;
	ref?: MasteryEventRef;
	/** A short snippet of the question, for the history. */
	label?: string;
	/** Time to answer, in milliseconds (the fluency axis). */
	elapsedMs?: number;
	/** A structural triage item (questions/triage.ts): light evidence, up to
	 *  familiar only, timed on the perceptual fluency axis. */
	triageSubtype?: TriageSubtype;
	/** The miss's autopsy (bugs.ts): never changes the replay, only the bug
	 *  library, the confusable pairs and the reconsolidation queue. */
	autopsy?: MasteryAutopsy;
	/** The deep-rigor activity the evidence came from (docs/deep-rigor.md);
	 *  never changes the replay. */
	activityTag?: MasteryActivityTag;
	/** An error hunt's planted first break (its line id, `L3`). */
	firstBreak?: string;
	/** An error hunt that flagged a solid solution as wrong. */
	falsePositive?: boolean;
}

/** The deep-rigor activities a piece of evidence can be tagged with. */
export const MASTERY_ACTIVITY_TAGS = ["error_hunt", "viva_voce", "protege"] as const;
export type MasteryActivityTag = (typeof MASTERY_ACTIVITY_TAGS)[number];

/** The longest answer time kept (an hour: anything longer is a forgotten tab). */
export const MASTERY_ELAPSED_MS_MAX = 3_600_000;

/** The longest label kept. */
export const MASTERY_LABEL_MAX = 160;

export function clipMasteryLabel(text: string | undefined): string | undefined {
	if (typeof text !== "string") return undefined;
	const clean = text.replace(/\s+/g, " ").trim();
	if (!clean) return undefined;
	return clean.length > MASTERY_LABEL_MAX ? `${clean.slice(0, MASTERY_LABEL_MAX - 1).trimEnd()}…` : clean;
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

function isIso(value: unknown): value is string {
	return typeof value === "string" && ISO_RE.test(value) && Number.isFinite(Date.parse(value));
}

function member<T extends string>(values: readonly T[], value: unknown): T | undefined {
	return typeof value === "string" && (values as readonly string[]).includes(value) ? (value as T) : undefined;
}

function shortString(value: unknown, max = 200): string | undefined {
	return typeof value === "string" && value.length > 0 && value.length <= max ? value : undefined;
}

/** A stored line, validated; null for anything malformed (skipped on read). */
export function parseMasteryEvent(raw: unknown): MasteryEvent | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const r = raw as Record<string, unknown>;
	const id = shortString(r.id);
	const dedupeKey = shortString(r.dedupeKey, 400);
	const source = member(MASTERY_SOURCES, r.source);
	const outcome = member(MASTERY_OUTCOMES, r.outcome);
	if (!id || !dedupeKey || !source || !outcome || !isIso(r.at) || !isIso(r.recordedAt)) return null;
	const entityKeys = Array.isArray(r.entityKeys) ? r.entityKeys.filter((key): key is string => parseEntityKey(key) !== null) : [];
	if (entityKeys.length === 0) return null;
	const event: MasteryEvent = {
		id,
		dedupeKey,
		at: r.at,
		recordedAt: r.recordedAt,
		source,
		entityKeys: [...new Set(entityKeys)],
		outcome,
		mixedContext: r.mixedContext === true,
	};
	if (typeof r.rung === "number" && Number.isInteger(r.rung) && r.rung >= 1 && r.rung <= 6) event.rung = r.rung;
	const format = member(MASTERY_FORMATS, r.format);
	if (format) event.format = format;
	if (r.reasoning === true) event.reasoning = true;
	const practiceMode = member(PRACTICE_MODES, r.practiceMode);
	if (practiceMode) event.practiceMode = practiceMode;
	const hintRung = member(HINT_RUNGS, r.hintRung);
	if (hintRung) event.hintRung = hintRung;
	if (typeof r.hintsRevealed === "number" && r.hintsRevealed >= 0) event.hintsRevealed = Math.floor(r.hintsRevealed);
	if (typeof r.hintsTotal === "number" && r.hintsTotal >= 0) event.hintsTotal = Math.floor(r.hintsTotal);
	if (typeof r.glossaryReveals === "number" && r.glossaryReveals > 0) event.glossaryReveals = Math.floor(r.glossaryReveals);
	if (typeof r.confidence === "number" && Number.isFinite(r.confidence)) event.confidence = Math.max(0, Math.min(100, r.confidence));
	const band = member(CONFIDENCE_BANDS, r.confidenceBand);
	if (band) event.confidenceBand = band;
	if (r.dontKnow === true) event.dontKnow = true;
	const missClass = member(MISS_CLASSES, r.missClass);
	if (missClass) event.missClass = missClass;
	if (r.givenAway === true) event.givenAway = true;
	const intent = shortString(r.intent, 40);
	if (intent) event.intent = intent;
	const gap = shortString(r.gap, 120);
	if (gap) event.gap = gap;
	if (r.ref && typeof r.ref === "object" && !Array.isArray(r.ref)) {
		const ref: MasteryEventRef = {};
		for (const field of MASTERY_EVENT_REF_FIELDS) {
			const value = shortString((r.ref as Record<string, unknown>)[field]);
			if (value) ref[field] = value;
		}
		if (Object.keys(ref).length > 0) event.ref = ref;
	}
	const label = clipMasteryLabel(typeof r.label === "string" ? r.label : undefined);
	if (label) event.label = label;
	if (typeof r.elapsedMs === "number" && Number.isInteger(r.elapsedMs) && r.elapsedMs >= 0 && r.elapsedMs <= MASTERY_ELAPSED_MS_MAX) {
		event.elapsedMs = r.elapsedMs;
	}
	const triageSubtype = member(TRIAGE_SUBTYPES, r.triageSubtype);
	if (triageSubtype) event.triageSubtype = triageSubtype;
	const autopsy = parseMasteryAutopsy(r.autopsy);
	if (autopsy) event.autopsy = autopsy;
	const activityTag = member(MASTERY_ACTIVITY_TAGS, r.activityTag);
	if (activityTag) event.activityTag = activityTag;
	const firstBreak = shortString(r.firstBreak, 20);
	if (firstBreak) event.firstBreak = firstBreak;
	if (r.falsePositive === true) event.falsePositive = true;
	return event;
}

/** The evidence a source folds out of its records, before the ledger stamps
 *  it with an id and a recorded time. */
export type MasteryEventDraft = Omit<MasteryEvent, "id" | "recordedAt">;

// ─── derived state ──────────────────────────────────────────────────────────

/** Orthogonal to the stage: how recently the entity was shown to hold. */
export const FRESHNESS_STATES = ["fresh", "aging", "due"] as const;
export type FreshnessState = (typeof FRESHNESS_STATES)[number];

export interface MasteryFreshness {
	/** From R(t): fresh while R ≥ 0.90, aging while R ≥ 0.78, then due (or
	 *  the entity's own targets by its place in the DAG, fire.ts). */
	state: FreshnessState;
	/** The chance of recalling it now, R(t) ∈ [0, 1] (fsrs.ts). */
	retrievability: number;
	/** The effective stability (calibrated): days until R drops to 0.90. */
	stabilityDays: number;
	/** The memory difficulty D ∈ [1, 10]. */
	difficulty: number;
	elapsedDays: number;
	/** Days until R drops to 0.50 (kept for older readers). */
	halfLifeDays: number;
	/** When it turns `due` ("recheck"): R crosses 0.78. */
	dueAt: string;
	/** Whether the curve was fitted on the learner's own re-tests. */
	calibrated: boolean;
	/** The dynamic R target it was read with (fire.ts): fresh from… */
	targetFreshMin?: number;
	/** …due below (`dueAt` is when R crosses it). */
	targetDueBelow?: number;
	/** Its place in the prerequisite DAG; absent outside the DAG. */
	centralityTier?: CentralityTier;
}

/** Orthogonal to the stage and to freshness: how effortless a correct answer is. */
export const FLUENCY_STATES = ["automatic", "developing", "labored"] as const;
export type FluencyState = (typeof FLUENCY_STATES)[number];

/** One timed independent correct answer. */
export interface MasteryFluencySample {
	at: string;
	elapsedMs: number;
	/** The time expected for its format and rung. */
	expectedMs: number;
	/** elapsedMs / expectedMs, winsorized to [0.1, 6]. */
	ratio: number;
}

export interface MasteryFluency {
	state: FluencyState;
	/** Median normalized time over the recent samples. */
	ratio: number;
	/** Median raw time over the recent samples, in milliseconds. */
	medianElapsedMs: number;
	samples: number;
	/** Entities that list it as a direct prerequisite. */
	directDependents: number;
	/** Entities that depend on it, directly or not. */
	transitiveDependents: number;
	/** A structural fundamental: many entities build on it. */
	isFundamental: boolean;
}

/** How fast its structure is recognized (triage items; fluency.ts), apart
 *  from how fast it is solved. */
export interface MasteryPerceptualFluency {
	state: FluencyState;
	/** Median time over the recent samples, against the triage target. */
	ratio: number;
	medianElapsedMs: number;
	samples: number;
	/** Median time of the newer half minus the older half (negative is
	 *  faster); from 4 samples on. */
	trendMs?: number;
}

export interface MasteryRecentGraded {
	eventId: string;
	at: string;
	outcome: Exclude<MasteryOutcome, "ungraded">;
	missClass?: MissClass;
}

export interface MasteryCounts {
	events: number;
	correct: number;
	partial: number;
	incorrect: number;
	ungraded: number;
	/** Correct without help, without a given-away target. */
	independent: number;
	/** Correct with hints. */
	assisted: number;
	/** Correct answers stated as a guess. */
	luckyGuesses: number;
	/** Wrong answers stated with certainty (illusions of competence). */
	overconfidentMisses: number;
	dontKnow: number;
}

export interface MasteryGateRequirement {
	code:
		| "valid-evidence"
		| "evidence-points"
		| "distinct-items"
		| "transfer-proof"
		| "plan-challenge"
		| "clean-recent"
		| "close-gaps"
		| "mixed-spaced-count"
		| "mixed-spaced-strong"
		| "mixed-spaced-spacing"
		| "wait-spacing";
	done: boolean;
	current?: number;
	target?: number;
}

/** Transparent progress toward the next mastery stage, computed by the core. */
export interface MasteryNextGate {
	nextStage: MasteryStage | null;
	/** 0..1 honest progress toward `nextStage` (1 when mastered). */
	progress: number;
	/** True when proficient, zero open gaps, and spaced enough to consolidate. */
	readyToMaster: boolean;
	requirements: MasteryGateRequirement[];
}

/** One entity's replayed state. */
export interface MasteryEntityState {
	key: string;
	stage: MasteryStage;
	/** When the current stage was reached (null while not started). */
	stageSince: string | null;
	/** The highest stage ever reached. */
	peakStage: MasteryStage;
	/** Highest rung answered independently. */
	highestRung: number | null;
	firstEventAt: string | null;
	lastEventAt: string | null;
	lastGradedAt: string | null;
	/** The evidence that reached proficient: the spacing reference for
	 *  mastered. */
	proficientAt: string | null;
	/** Freshness is measured from here. */
	freshnessAnchorAt: string | null;
	/** Mirrors `stabilityDays` (kept for older readers). */
	halfLifeDays: number | null;
	/** The FSRS stability S: days until R drops to 0.90 (fsrs.ts). */
	stabilityDays: number | null;
	/** The FSRS difficulty D ∈ [1, 10]. */
	memoryDifficulty: number;
	/** The last implicit refresh from a dependent's success (the DAG). */
	implicitRefreshAt: string | null;
	/** Gap slugs opened by repairs and not yet re-verified. */
	openGaps: string[];
	consecutiveCareless: number;
	consecutiveMisses: number;
	/** The last correct answer stated as a guess, until a confident one. */
	luckyGuessAt: string | null;
	overconfidentMissAt: string | null;
	/** Consecutive independent calibrated hits since `overconfidentMissAt`. */
	confidentRecoveryStreak: number;
	/** The last time the stage went down; cleared once peakStage is recovered. */
	regressedAt: string | null;
	/** Total historical regressions (scales adaptive half-life growth). */
	regressionCount: number;
	/** Total historical cue/structural misses (scales adaptive half-life growth). */
	conceptualMissCount: number;
	/** Cumulative valid non-guess evidence toward `familiar`. */
	familiarEvidence: number;
	/** Cumulative weighted independent non-guess evidence toward `proficient`. */
	proficientCredit: number;
	/** Distinct item keys that contributed independent non-guess evidence. */
	proficientDistinctItems: string[];
	/** At least one independent non-TF, non-unsure transfer/application proof. */
	hasTransferProof: boolean;
	/** For plan nodes (E7): passed a challenge/exam, R4+ independent, or 2+ reasoned/open R3+. */
	challengePassed: boolean;
	/** Count of independent non-guess reasoned/open R3+ hits (supports plan challenge gate). */
	reasonedTransferCount: number;
	/** Distinct item keys passed independently out of context after spacing from proficientAt. */
	masteredSpacedItems: string[];
	/** Distinct study days of spaced mixed successes after proficientAt. */
	masteredSpacedDays: string[];
	/** Whether at least one spaced mixed success was strong non-TF application/production. */
	masteredHasStrong: boolean;
	/** Whether at least one spaced mixed strong success occurred >=24h after proficientAt. */
	masteredHasDayStrong: boolean;
	/** Recent correct item hits (`itemKey -> lastSuccessIso`) to prevent repeat-question inflation. */
	recentItemHits: Record<string, string>;
	/** The last conceptual or confident miss, or regression, on a linked
	 *  entity (bridge.ts); cleared by an independent calibrated success on
	 *  this one. */
	bridgedAlertAt: string | null;
	/** The linked entity that raised `bridgedAlertAt`. */
	bridgedAlertSource: string | null;
	/** A prerequisite it builds on was knocked out (a structural miss, a
	 *  regression from proficient, a new gap; fire.ts); cleared by an
	 *  independent calibrated success here or the prerequisite's recovery.
	 *  Absent on states replayed before knockouts existed. */
	prereqAlertAt?: string | null;
	/** The prerequisite that raised it. */
	prereqAlertSource?: string | null;
	/** How many levels up that prerequisite is (1 or 2). */
	prereqAlertDepth?: number | null;
	/** When repeated flashcard lapses marked it a leech (flashcards). */
	leechAt: string | null;
	/** Flashcard lapses inside the leech window when it was last marked. */
	leechCount: number;
	/** Flashcard "Again" ratings inside the leech window. */
	flashcardLapses: string[];
	/** Consecutive "Again" ratings per flashcard cue. */
	flashcardAgainStreaks: Record<string, number>;
	/** Since the leech: independent successes outside flashcards… */
	leechRecoveryHits: number;
	/** …and spaced "Good" or "Easy" ratings, the last one at
	 *  `leechRecoveryGoodAt`. Two of either clear it. */
	leechRecoveryGoods: number;
	leechRecoveryGoodAt: string | null;
	counts: MasteryCounts;
	missClasses: Partial<Record<MissClass, number>>;
	/** The last graded events, newest last (at most MASTERY_RECENT_MAX). */
	recentGraded: MasteryRecentGraded[];
	/** The last timed independent correct answers, newest last (at most FLUENCY_RECENT_MAX). */
	recentFluency: MasteryFluencySample[];
	/** The same for triage items, kept apart (at most
	 *  PERCEPTUAL_FLUENCY_RECENT_MAX); absent until the first one. */
	recentPerceptualFluency?: MasteryFluencySample[];
}

export const MASTERY_RECENT_MAX = 6;
export const FLUENCY_RECENT_MAX = 8;
export const PERCEPTUAL_FLUENCY_RECENT_MAX = 12;

/** Why a stage changed (or a stage was reaffirmed). */
export const MASTERY_TRANSITION_REASONS = [
	"independent-transfer",
	"correct",
	"assisted",
	"heavy-help",
	"guess-capped",
	"spaced-mixed",
	"reaffirmed",
	"partial",
	"miss",
	"repeated-miss",
	"dont-know",
	"careless-repeat",
	"overconfident-miss",
	"conceptual-miss",
	"heavy-help-retest",
	"gap-opened",
	"flashcard",
	/** Credit from strong evidence on a linked entity (bridge.ts). */
	"bridged",
] as const;
export type MasteryTransitionReason = (typeof MASTERY_TRANSITION_REASONS)[number];

export type MasteryDirection = "up" | "down" | "recovered" | "reaffirmed";

export interface MasteryTransition {
	/** `<eventId>:<entityKey>`. */
	id: string;
	at: string;
	entityKey: string;
	eventId: string;
	source: MasterySource;
	from: MasteryStage;
	to: MasteryStage;
	direction: MasteryDirection;
	reason: MasteryTransitionReason;
	missClass?: MissClass;
	overconfident?: boolean;
	mixedContext: boolean;
}

/** A spaced re-test of something already proficient or mastered: did it
 *  hold? The retention analytics read these. */
export interface MasteryRetest {
	at: string;
	entityKey: string;
	eventId: string;
	stageBefore: MasteryStage;
	elapsedDays: number;
	held: boolean;
	/** The replayed stability and difficulty before the re-test (calibration). */
	stabilityBefore: number;
	difficultyBefore: number;
}

// ─── settings ───────────────────────────────────────────────────────────────

/**
 * An exam or deadline (fork feature, docs/questions-and-mastery.md, "Exam
 * deadlines"): the reviews of its scope are ordered to maximize the expected
 * retrievability on the day (deadline.ts).
 */
export interface MasteryDeadline {
	id: string;
	/** A course (a session with its Atlas) or a bank root topic. */
	scopeKind: "chat" | "topic";
	/** The session id or the topic id. */
	scopeId: string;
	title: string;
	/** The day, `YYYY-MM-DD` (local time). */
	targetDate: string;
	/** The retrievability wanted on the day (default 0.90, 0.75–0.97). */
	targetR?: number;
}

export const MASTERY_DEADLINES_MAX = 20;
export const MASTERY_DEADLINE_TITLE_MAX = 120;
export const DEADLINE_TARGET_R_DEFAULT = 0.9;
export const DEADLINE_TARGET_R_MIN = 0.75;
export const DEADLINE_TARGET_R_MAX = 0.97;

const DEADLINE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A deadline, validated; null for anything malformed. */
export function parseMasteryDeadline(raw: unknown): MasteryDeadline | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const r = raw as Record<string, unknown>;
	const id = typeof r.id === "string" && DEADLINE_ID_RE.test(r.id) ? r.id : null;
	const scopeKind = r.scopeKind === "chat" || r.scopeKind === "topic" ? r.scopeKind : null;
	const scopeId = typeof r.scopeId === "string" && KEY_PART_RE.test(r.scopeId) ? r.scopeId : null;
	const title = typeof r.title === "string" ? r.title.replace(/\s+/g, " ").trim() : "";
	const date = typeof r.targetDate === "string" ? DATE_RE.exec(r.targetDate) : null;
	if (!id || !scopeKind || !scopeId || !title || title.length > MASTERY_DEADLINE_TITLE_MAX || !date) return null;
	const [year, month, day] = [Number(date[1]), Number(date[2]), Number(date[3])];
	const check = new Date(Date.UTC(year, month - 1, day));
	if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
	const deadline: MasteryDeadline = { id, scopeKind, scopeId, title, targetDate: r.targetDate as string };
	if (typeof r.targetR === "number" && Number.isFinite(r.targetR)) {
		if (r.targetR < DEADLINE_TARGET_R_MIN || r.targetR > DEADLINE_TARGET_R_MAX) return null;
		deadline.targetR = Math.round(r.targetR * 100) / 100;
	}
	return deadline;
}

export interface MasterySettings {
	/** Record new evidence automatically. Off keeps the ledger as it is. */
	enabled: boolean;
	/** Exams and deadlines (absent when there are none). */
	deadlines?: MasteryDeadline[];
}

export const DEFAULT_MASTERY_SETTINGS: MasterySettings = { enabled: true };

export function parseMasterySettings(raw: unknown): MasterySettings {
	const r = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
	const settings: MasterySettings = { enabled: typeof r.enabled === "boolean" ? r.enabled : DEFAULT_MASTERY_SETTINGS.enabled };
	if (Array.isArray(r.deadlines)) {
		const seen = new Set<string>();
		const deadlines: MasteryDeadline[] = [];
		for (const item of r.deadlines) {
			const deadline = parseMasteryDeadline(item);
			if (!deadline || seen.has(deadline.id)) continue;
			seen.add(deadline.id);
			deadlines.push(deadline);
			if (deadlines.length >= MASTERY_DEADLINES_MAX) break;
		}
		if (deadlines.length > 0) settings.deadlines = deadlines;
	}
	return settings;
}
