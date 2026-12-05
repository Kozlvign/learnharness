/**
 * Study time contracts (fork feature, docs/study-time.md):
 * pure types and constants shared by the server store, HTTP transport,
 * and browser UI. Browser-safe: no Node builtins.
 */

export const STUDY_TIME_HEADER = "x-lh-study-time";

// Fork: "questions" is the question bank (docs/questions-and-mastery.md).
export const STUDY_KINDS = ["teach", "practice", "flashcards", "questions", "general"] as const;
export type StudyKind = (typeof STUDY_KINDS)[number];

export const STUDY_DISPLAY_MODES = ["minutes", "seconds", "hidden"] as const;
export type StudyDisplayMode = (typeof STUDY_DISPLAY_MODES)[number];

export const STUDY_WEEK_STARTS = ["monday", "sunday"] as const;
export type StudyWeekStart = (typeof STUDY_WEEK_STARTS)[number];

export const STUDY_GRANULARITIES = ["day", "week", "month", "year", "all"] as const;
export type StudyGranularity = (typeof STUDY_GRANULARITIES)[number];

export const STUDY_TIME_OF_DAY_SLOTS = ["morning", "afternoon", "evening", "lateNight"] as const;
export type StudyTimeOfDaySlot = (typeof STUDY_TIME_OF_DAY_SLOTS)[number];

export type StudyBlockSource = "timer" | "manual";

export type StudyPauseReason = "manual" | "away" | "idle" | "sleep" | "break" | "recovery";

export type StudyAwayReason = "away" | "idle" | "sleep" | "recovery";

export interface StudyContext {
	kind: StudyKind;
	chatId: string | null;
	chatTitle: string | null;
	folderId: string | null;
	folderName: string | null;
	pluginId?: string | null;
	/** Active Atlas plan/node cursor when studying inside a structured course. */
	planId?: string | null;
	nodeId?: string | null;
}

export const GENERAL_STUDY_CONTEXT: StudyContext = {
	kind: "general",
	chatId: null,
	chatTitle: null,
	folderId: null,
	folderName: null,
	pluginId: null,
};

/** One persisted interval in `<data>/study-time/blocks.jsonl`. */
export interface StudyBlockRecord {
	id: string;
	startedAt: string;
	endedAt: string;
	durationMs: number;
	kind: StudyKind;
	chatId: string | null;
	chatTitle: string | null;
	folderId: string | null;
	folderName: string | null;
	planId?: string | null;
	nodeId?: string | null;
	source: StudyBlockSource;
	note?: string;
	createdAt: string;
	updatedAt: string;
}

/** An unattributed gap left by an automatic pause (away/idle/sleep/recovery)
 *  waiting for the learner's calm one-click reconciliation. */
export interface PendingAwayGap {
	startedAt: string;
	endedAt: string;
	reason: StudyAwayReason;
	context: StudyContext;
}

export type ActiveStudyTimerStatus = "idle" | "running" | "paused" | "break";

/** Server-owned live state persisted in `<data>/study-time/state.json`. */
export interface ActiveStudyTimer {
	version: 1;
	status: ActiveStudyTimerStatus;
	segmentId: string | null;
	startedAt: string | null;
	lastHeartbeatAt: string | null;
	/** Cumulative active ms already closed earlier in this unbroken sitting
	 *  (across pauses or session switches), reset when the learner stops. */
	sittingAccumulatedMs: number;
	context: StudyContext;
	/** True while the learner explicitly marks off-screen study (PDF/notebook),
	 *  suspending window-blur and in-app inactivity auto-pauses. */
	offScreen: boolean;
	/** Optional soft block target in minutes; never stops or interrupts. */
	softGoalMinutes: number | null;
	softGoalReachedAt: string | null;
	pauseReason: StudyPauseReason | null;
	pausedAt: string | null;
	breakEndsAt: string | null;
	breakDurationMinutes: number | null;
	pendingAway: PendingAwayGap | null;
	/** Last liveness pulse of the server while the timer was not idle (every
	 *  30s). A later gap of more than 3 minutes means the computer was off or
	 *  asleep, or the app was closed: the sitting ends at this moment. */
	lastAliveAt: string | null;
}

export interface StudyTimeSettings {
	version: 1;
	autoStartOnInteraction: boolean;
	displayMode: StudyDisplayMode;
	autoPauseOnAway: boolean;
	awayThresholdMinutes: number;
	autoPauseOnIdle: boolean;
	idleThresholdMinutes: number;
	notifyTutorReady: boolean;
	notifyAwayPause: boolean;
	notifyBreakEnd: boolean;
	soundEnabled: boolean;
	dayStartHour: number;
	weekStartsOn: StudyWeekStart;
	minBlockSeconds: number;
	defaultSoftGoalMinutes: number | null;
	defaultBreakMinutes: number;
}

/** Lightweight status payload returned by GET /api/study-time and action routes. */
export interface StudyTimeStatus {
	timer: ActiveStudyTimer;
	settings: StudyTimeSettings;
	todayTotalMs: number;
	sessionTotalMs: number | null;
	serverNow: string;
}

export interface StudyActivitySummary {
	problemsConcluded: number;
	problemsSolved: number;
	propositionsAdded: number;
	ankiCardsCreated: number;
}

export interface StudyBucketSegment {
	key: string;
	label: string;
	ms: number;
}

export interface StudyChartBucket {
	key: string;
	label: string;
	shortLabel: string;
	startIso: string;
	endIso: string;
	totalMs: number;
	byKind: Record<StudyKind, number>;
	byFolder: StudyBucketSegment[];
}

export interface StudyHeatmapCell {
	dayKey: string;
	totalMs: number;
	level: 0 | 1 | 2 | 3 | 4;
	blockCount: number;
	topFolderName: string | null;
	inRange: boolean;
}

export interface StudyTimeOfDayEntry {
	slot: StudyTimeOfDaySlot;
	totalMs: number;
	blockCount: number;
	avgBlockMs: number;
}

export interface StudyBreakdownItem {
	key: string;
	label: string;
	kind?: StudyKind;
	folderName?: string | null;
	chatId?: string | null;
	exists?: boolean;
	totalMs: number;
	blockCount: number;
}

export interface StudyPeriodSummary {
	totalMs: number;
	previousTotalMs: number | null;
	deltaMs: number | null;
	activeDays: number;
	calendarDays: number;
	avgPerActiveDayMs: number;
	avgPerCalendarDayMs: number;
	blockCount: number;
	avgBlockMs: number;
	longestBlockMs: number;
}

export interface StudyStatsMeta {
	folders: Array<{ id: string; name: string }>;
	sessions: Array<{ id: string; title: string; kind: "teach" | "practice"; folderId: string | null; folderName: string | null }>;
}

export interface StudyTimeStatsResponse {
	granularity: StudyGranularity;
	anchorDayKey: string;
	todayDayKey: string;
	periodStartIso: string;
	periodEndIso: string;
	summary: StudyPeriodSummary;
	buckets: StudyChartBucket[];
	heatmap: {
		year: number | null;
		startDayKey: string;
		endDayKey: string;
		cells: StudyHeatmapCell[];
	};
	timeOfDay: StudyTimeOfDayEntry[];
	byKind: Record<StudyKind, number>;
	byFolder: StudyBreakdownItem[];
	bySession: StudyBreakdownItem[];
	activity: StudyActivitySummary;
	blocks: StudyBlockRecord[];
	meta: StudyStatsMeta;
	settings: StudyTimeSettings;
}

export type StudyTimeActionPayload =
	| { action: "start"; context?: Partial<StudyContext>; softGoalMinutes?: number | null; offScreen?: boolean; source?: "manual" | "auto" }
	| { action: "pause"; reason?: StudyPauseReason; awayStartedAt?: string }
	| { action: "resume"; context?: Partial<StudyContext> }
	| { action: "stop" }
	| { action: "switch-context"; context: Partial<StudyContext> }
	| { action: "off-screen"; enabled: boolean }
	| { action: "soft-goal"; minutes: number | null }
	| { action: "start-break"; minutes?: number }
	| { action: "end-break"; resume?: boolean }
	| { action: "reconcile-away"; resolution: "discard" | "keep" | "adjust"; minutes?: number; resume?: boolean }
	| { action: "heartbeat" }
	| { action: "shutdown" }
	/** The computer is going to sleep (`at`): the sitting ends at that moment. */
	| { action: "offline"; at?: string };

export interface StudyManualBlockInput {
	startedAt: string;
	endedAt: string;
	kind: StudyKind;
	chatId?: string | null;
	chatTitle?: string | null;
	folderId?: string | null;
	folderName?: string | null;
	note?: string;
}

export type StudyBlockUpdateInput = Partial<StudyManualBlockInput>;
