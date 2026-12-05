/**
 * Study time settings sanitization and defaults (fork feature, docs/study-time.md).
 * Pure and browser-safe.
 */
import {
	GENERAL_STUDY_CONTEXT,
	STUDY_DISPLAY_MODES,
	STUDY_KINDS,
	STUDY_WEEK_STARTS,
	type ActiveStudyTimer,
	type StudyContext,
	type StudyDisplayMode,
	type StudyKind,
	type StudyTimeSettings,
	type StudyWeekStart,
} from "./contract.ts";

export const DEFAULT_STUDY_TIME_SETTINGS: StudyTimeSettings = {
	version: 1,
	autoStartOnInteraction: true,
	displayMode: "minutes",
	autoPauseOnAway: true,
	awayThresholdMinutes: 3,
	autoPauseOnIdle: true,
	idleThresholdMinutes: 5,
	notifyTutorReady: true,
	notifyAwayPause: true,
	notifyBreakEnd: true,
	soundEnabled: false,
	dayStartHour: 4,
	weekStartsOn: "monday",
	minBlockSeconds: 60,
	defaultSoftGoalMinutes: null,
	defaultBreakMinutes: 5,
};

export const SOFT_GOAL_PRESETS = [20, 25, 40, 50] as const;
export const BREAK_DURATION_PRESETS = [5, 10, 15] as const;
export const AWAY_THRESHOLD_PRESETS = [1, 2, 3, 5, 10] as const;
export const IDLE_THRESHOLD_PRESETS = [3, 5, 10, 15] as const;
export const MIN_BLOCK_PRESETS = [30, 60, 120] as const;
export const DAY_START_HOURS = [0, 1, 2, 3, 4, 5, 6] as const;

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
	const rounded = Math.round(value);
	return Math.min(max, Math.max(min, rounded));
}

function asBool(value: unknown, fallback: boolean): boolean {
	return typeof value === "boolean" ? value : fallback;
}

function asDisplayMode(value: unknown, fallback: StudyDisplayMode): StudyDisplayMode {
	return typeof value === "string" && (STUDY_DISPLAY_MODES as readonly string[]).includes(value)
		? (value as StudyDisplayMode)
		: fallback;
}

function asWeekStart(value: unknown, fallback: StudyWeekStart): StudyWeekStart {
	return typeof value === "string" && (STUDY_WEEK_STARTS as readonly string[]).includes(value)
		? (value as StudyWeekStart)
		: fallback;
}

export function normalizeSoftGoalMinutes(value: unknown, fallback: number | null = null): number | null {
	if (value === null || value === 0 || value === "") return null;
	if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
	const rounded = Math.round(value);
	if (rounded <= 0) return null;
	return Math.min(240, Math.max(5, rounded));
}

export function normalizeStudyKind(value: unknown, fallback: StudyKind = "general"): StudyKind {
	return typeof value === "string" && (STUDY_KINDS as readonly string[]).includes(value)
		? (value as StudyKind)
		: fallback;
}

function cleanOptionalText(value: unknown, maxLength = 200): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return trimmed ? trimmed.slice(0, maxLength) : null;
}

export function normalizeStudyContext(raw: unknown, fallback: StudyContext = GENERAL_STUDY_CONTEXT): StudyContext {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...fallback };
	const record = raw as Record<string, unknown>;
	const kind = normalizeStudyKind(record.kind, fallback.kind);
	const chatId = record.chatId === undefined ? fallback.chatId : cleanOptionalText(record.chatId, 128);
	const chatTitle = record.chatTitle === undefined ? fallback.chatTitle : cleanOptionalText(record.chatTitle, 200);
	const folderId = record.folderId === undefined ? fallback.folderId : cleanOptionalText(record.folderId, 128);
	const folderName = record.folderName === undefined ? fallback.folderName : cleanOptionalText(record.folderName, 160);
	const pluginId = record.pluginId === undefined ? (fallback.pluginId ?? null) : cleanOptionalText(record.pluginId, 128);
	const planId = record.planId === undefined ? (fallback.planId ?? null) : cleanOptionalText(record.planId, 128);
	const nodeId = record.nodeId === undefined ? (fallback.nodeId ?? null) : cleanOptionalText(record.nodeId, 128);
	return {
		kind,
		chatId,
		chatTitle,
		folderId,
		folderName,
		pluginId,
		...(planId ? { planId } : {}),
		...(nodeId ? { nodeId } : {}),
	};
}

export function parseStudyTimeSettings(raw: unknown): StudyTimeSettings {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...DEFAULT_STUDY_TIME_SETTINGS };
	const record = raw as Record<string, unknown>;
	return {
		version: 1,
		autoStartOnInteraction: asBool(record.autoStartOnInteraction, DEFAULT_STUDY_TIME_SETTINGS.autoStartOnInteraction),
		displayMode: asDisplayMode(record.displayMode, DEFAULT_STUDY_TIME_SETTINGS.displayMode),
		autoPauseOnAway: asBool(record.autoPauseOnAway, DEFAULT_STUDY_TIME_SETTINGS.autoPauseOnAway),
		awayThresholdMinutes: clampInt(record.awayThresholdMinutes, DEFAULT_STUDY_TIME_SETTINGS.awayThresholdMinutes, 1, 60),
		autoPauseOnIdle: asBool(record.autoPauseOnIdle, DEFAULT_STUDY_TIME_SETTINGS.autoPauseOnIdle),
		idleThresholdMinutes: clampInt(record.idleThresholdMinutes, DEFAULT_STUDY_TIME_SETTINGS.idleThresholdMinutes, 1, 60),
		notifyTutorReady: asBool(record.notifyTutorReady, DEFAULT_STUDY_TIME_SETTINGS.notifyTutorReady),
		notifyAwayPause: asBool(record.notifyAwayPause, DEFAULT_STUDY_TIME_SETTINGS.notifyAwayPause),
		notifyBreakEnd: asBool(record.notifyBreakEnd, DEFAULT_STUDY_TIME_SETTINGS.notifyBreakEnd),
		soundEnabled: asBool(record.soundEnabled, DEFAULT_STUDY_TIME_SETTINGS.soundEnabled),
		dayStartHour: clampInt(record.dayStartHour, DEFAULT_STUDY_TIME_SETTINGS.dayStartHour, 0, 6),
		weekStartsOn: asWeekStart(record.weekStartsOn, DEFAULT_STUDY_TIME_SETTINGS.weekStartsOn),
		minBlockSeconds: clampInt(record.minBlockSeconds, DEFAULT_STUDY_TIME_SETTINGS.minBlockSeconds, 10, 600),
		defaultSoftGoalMinutes: normalizeSoftGoalMinutes(record.defaultSoftGoalMinutes, DEFAULT_STUDY_TIME_SETTINGS.defaultSoftGoalMinutes),
		defaultBreakMinutes: clampInt(record.defaultBreakMinutes, DEFAULT_STUDY_TIME_SETTINGS.defaultBreakMinutes, 1, 60),
	};
}

export function idleStudyTimer(settings: Pick<StudyTimeSettings, "defaultSoftGoalMinutes"> = DEFAULT_STUDY_TIME_SETTINGS): ActiveStudyTimer {
	return {
		version: 1,
		status: "idle",
		segmentId: null,
		startedAt: null,
		lastHeartbeatAt: null,
		sittingAccumulatedMs: 0,
		context: { ...GENERAL_STUDY_CONTEXT },
		offScreen: false,
		softGoalMinutes: settings.defaultSoftGoalMinutes,
		softGoalReachedAt: null,
		pauseReason: null,
		pausedAt: null,
		breakEndsAt: null,
		breakDurationMinutes: null,
		pendingAway: null,
		lastAliveAt: null,
	};
}

export function sameStudyContext(a: StudyContext, b: StudyContext): boolean {
	return (
		a.kind === b.kind
		&& a.chatId === b.chatId
		&& a.folderId === b.folderId
		&& (a.pluginId ?? null) === (b.pluginId ?? null)
		&& (a.planId ?? null) === (b.planId ?? null)
		&& (a.nodeId ?? null) === (b.nodeId ?? null)
	);
}
