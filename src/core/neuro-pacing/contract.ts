/**
 * Neuro-pacing (fork, Wave 3 — Pillar 3.4b,
 * docs/wave3-synthesis-and-transfer.md): calm by default, zero tokens.
 *
 *  - Wakeful rest: a dismissible invitation, at a natural boundary only, to
 *    a 15–30 s rest without new stimuli (Buch et al., 2021: the brain
 *    replays what it just practiced, compressed, during micro-rests).
 *  - Fatigue detector: a passive read of signals the app already has
 *    (sitting length, latency drift, recent slips, help escalation).
 *  - Nightly 3-minute replay: 3–5 closed-memory prompts on the generators
 *    learned or repaired today.
 *
 * Pure types, defaults and parsers; browser-safe.
 */

/** Writes carry this header (the fork controls' same-origin pattern). */
export const NEURO_PACING_HEADER = "x-learnharness-neuro-pacing";

export const WAKEFUL_REST_SECONDS = [15, 20, 30] as const;
export type WakefulRestSeconds = (typeof WAKEFUL_REST_SECONDS)[number];

/** Persisted in `<data>/neuro-pacing/settings.json`. */
export interface NeuroPacingSettings {
	version: 1;
	/** A dismissible micro-rest invitation at natural boundaries. */
	wakefulRestEnabled: boolean;
	wakefulRestSeconds: WakefulRestSeconds;
	/** The least time between two invitations. */
	wakefulRestCooldownMinutes: number;
	/** The passive fatigue read (timer pill + the tutor's note). */
	fatigueDetectorEnabled: boolean;
	/** The nightly 3-minute replay (timer popover, Home). */
	nightlyReplayEnabled: boolean;
	/** A silent reminder at the chosen local hour. */
	nightlyReminderEnabled: boolean;
	/** 0–23, local time. */
	nightlyReminderHour: number;
}

export const DEFAULT_NEURO_PACING_SETTINGS: NeuroPacingSettings = {
	version: 1,
	wakefulRestEnabled: true,
	wakefulRestSeconds: 20,
	wakefulRestCooldownMinutes: 10,
	fatigueDetectorEnabled: true,
	nightlyReplayEnabled: true,
	nightlyReminderEnabled: false,
	nightlyReminderHour: 21,
};

export const WAKEFUL_REST_COOLDOWN_MIN = 3;
export const WAKEFUL_REST_COOLDOWN_MAX = 120;

function isObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function boolOr(value: unknown, fallback: boolean): boolean {
	return typeof value === "boolean" ? value : fallback;
}

function intIn(value: unknown, min: number, max: number, fallback: number): number {
	return typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
}

/** A settings file (or a patch merged over the current one), normalized. */
export function parseNeuroPacingSettings(raw: unknown): NeuroPacingSettings {
	const r = isObject(raw) ? raw : {};
	const d = DEFAULT_NEURO_PACING_SETTINGS;
	return {
		version: 1,
		wakefulRestEnabled: boolOr(r.wakefulRestEnabled, d.wakefulRestEnabled),
		wakefulRestSeconds: (WAKEFUL_REST_SECONDS as readonly number[]).includes(r.wakefulRestSeconds as number) ? (r.wakefulRestSeconds as WakefulRestSeconds) : d.wakefulRestSeconds,
		wakefulRestCooldownMinutes: intIn(r.wakefulRestCooldownMinutes, WAKEFUL_REST_COOLDOWN_MIN, WAKEFUL_REST_COOLDOWN_MAX, d.wakefulRestCooldownMinutes),
		fatigueDetectorEnabled: boolOr(r.fatigueDetectorEnabled, d.fatigueDetectorEnabled),
		nightlyReplayEnabled: boolOr(r.nightlyReplayEnabled, d.nightlyReplayEnabled),
		nightlyReminderEnabled: boolOr(r.nightlyReminderEnabled, d.nightlyReminderEnabled),
		nightlyReminderHour: intIn(r.nightlyReminderHour, 0, 23, d.nightlyReminderHour),
	};
}

// ─── fatigue ────────────────────────────────────────────────────────────────

export const FATIGUE_LEVELS = ["fresh", "warming_down", "elevated", "saturated"] as const;
export type FatigueLevel = (typeof FATIGUE_LEVELS)[number];

/** One signal that weighed in, with its factual reason. */
export interface FatigueFactor {
	signal: "sitting" | "latency_drift" | "slips" | "assistance";
	weight: number;
	reason: string;
}

export interface FatigueSnapshot {
	level: FatigueLevel;
	score: number;
	factors: FatigueFactor[];
	/** The reasons, joined (`62 min without a break · answers 1.8× slower`). */
	summary: string;
	computedAt: string;
}

// ─── the events ─────────────────────────────────────────────────────────────

export const NEURO_PACING_EVENT_KINDS = ["rest_completed", "rest_skipped", "nightly_completed"] as const;
export type NeuroPacingEventKind = (typeof NEURO_PACING_EVENT_KINDS)[number];

/** A nightly card's calm mark: it came at once, or review it tomorrow. */
export type NightlyMark = "clear" | "review";

/** One line of `<data>/neuro-pacing/events.jsonl`. Never study time, never
 *  mastery evidence. */
export interface NeuroPacingEvent {
	id: string;
	at: string;
	kind: NeuroPacingEventKind;
	/** Rest: the seconds actually rested. */
	seconds?: number;
	/** Where the invitation came from. */
	boundary?: string;
	/** Nightly: each card's mark, by entity key. */
	marks?: Record<string, NightlyMark>;
	/** Nightly: the study day it replayed. */
	dayKey?: string;
}

const ENTITY_KEY_RE = /^[A-Za-z0-9_.:-]{1,400}$/;

/** An event as the browser posts it (no id, no time), or null. */
export function parseNeuroPacingEventInput(raw: unknown): Omit<NeuroPacingEvent, "id" | "at"> | null {
	if (!isObject(raw) || !(NEURO_PACING_EVENT_KINDS as readonly string[]).includes(raw.kind as string)) return null;
	const kind = raw.kind as NeuroPacingEventKind;
	const out: Omit<NeuroPacingEvent, "id" | "at"> = { kind };
	if (kind !== "nightly_completed" && typeof raw.seconds === "number" && Number.isFinite(raw.seconds)) out.seconds = Math.max(0, Math.min(120, Math.round(raw.seconds)));
	if (typeof raw.boundary === "string" && /^[a-z-]{1,40}$/.test(raw.boundary)) out.boundary = raw.boundary;
	if (kind === "nightly_completed") {
		if (isObject(raw.marks)) {
			const marks: Record<string, NightlyMark> = {};
			for (const [key, mark] of Object.entries(raw.marks).slice(0, 12)) {
				if (ENTITY_KEY_RE.test(key) && (mark === "clear" || mark === "review")) marks[key] = mark;
			}
			out.marks = marks;
		}
		if (typeof raw.dayKey === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.dayKey)) out.dayKey = raw.dayKey;
	}
	return out;
}

// ─── the nightly replay ─────────────────────────────────────────────────────

export const NIGHTLY_REPLAY_MIN = 3;
export const NIGHTLY_REPLAY_MAX = 5;

/** One closed-memory prompt of the nightly replay. */
export interface NightlyReplayItem {
	entityKey: string;
	kind: "graph" | "plan";
	title: string;
	/** What the reveal shows: the statement, or the plan node's summary. */
	reveal: string;
	/** What it generates (chain conclusions / dependent nodes), for the reveal. */
	generates: string[];
	/** Why it is tonight's: new today, repaired today, reached a stage today,
	 *  or flagged yesterday. */
	reason: "new" | "repaired" | "progressed" | "flagged";
	prompt: string;
}

export interface NightlyReplayPackage {
	dayKey: string;
	items: NightlyReplayItem[];
	/** Already replayed this study day. */
	completedToday: boolean;
}

/** The server's live read for the browser (GET /api/neuro-pacing/status). */
export interface NeuroPacingStatus {
	settings: NeuroPacingSettings;
	/** Null when the detector is off. */
	fatigue: FatigueSnapshot | null;
	nightlyAvailableCount: number;
	nightlyCompletedToday: boolean;
	/** The cooldown has passed (and the rest is on). */
	wakefulRestEligible: boolean;
	lastRestAt: string | null;
	serverNow: string;
}
