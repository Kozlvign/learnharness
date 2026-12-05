/**
 * Study time server storage and state machine (fork feature, docs/study-time.md).
 *
 * Persists under `<data>/study-time/`:
 *   - settings.json  (StudyTimeSettings)
 *   - state.json     (ActiveStudyTimer)
 *   - blocks.jsonl   (one StudyBlockRecord JSON object per line)
 *
 * Writes use atomic temp-file renames with Windows sharing-violation retry,
 * serialized in-process through a globalThis-anchored promise chain.
 */
import crypto from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { PATHS } from "../../../config.ts";
import { emit } from "../../core/events.ts";
import {
	GENERAL_STUDY_CONTEXT,
	type ActiveStudyTimer,
	type PendingAwayGap,
	type StudyAwayReason,
	type StudyBlockRecord,
	type StudyBlockUpdateInput,
	type StudyContext,
	type StudyManualBlockInput,
	type StudyPauseReason,
	type StudyTimeActionPayload,
	type StudyTimeSettings,
} from "../../core/study-time/contract.ts";
import {
	DEFAULT_STUDY_TIME_SETTINGS,
	idleStudyTimer,
	normalizeSoftGoalMinutes,
	normalizeStudyContext,
	normalizeStudyKind,
	parseStudyTimeSettings,
	sameStudyContext,
} from "../../core/study-time/settings.ts";

const CHAIN_KEY = Symbol.for("lh.study-time.chain");
const SETTINGS_CACHE_KEY = Symbol.for("lh.study-time.settings");
const LIVENESS_KEY = Symbol.for("lh.study-time.liveness");
type SettingsCache = { file: string; mtimeMs: number; settings: StudyTimeSettings };
const globalState = globalThis as typeof globalThis & {
	[CHAIN_KEY]?: Promise<unknown>;
	[SETTINGS_CACHE_KEY]?: SettingsCache;
	[LIVENESS_KEY]?: ReturnType<typeof setInterval>;
};

/** How often the server stamps `lastAliveAt` while the timer is not idle. */
export const STUDY_TIME_ALIVE_TICK_MS = 30_000;
/** A longer silence since the last pulse means the computer was off or
 *  asleep, or the app was closed. The slack covers a busy event loop. */
export const STUDY_TIME_OFFLINE_GAP_MS = 3 * 60_000;

let tmpCounter = 0;
function tempFile(file: string): string {
	tmpCounter += 1;
	return `${file}.${process.pid}.${tmpCounter}.tmp`;
}

const RENAME_WINDOW_MS = 2000;
const RENAME_MAX_PAUSE_MS = 400;

async function writeAtomic(file: string, content: string): Promise<void> {
	mkdirSync(path.dirname(file), { recursive: true });
	const tmp = tempFile(file);
	try {
		await writeFile(tmp, content, "utf8");
		const deadline = Date.now() + RENAME_WINDOW_MS;
		for (let pause = 25; ; pause = Math.min(pause * 2, RENAME_MAX_PAUSE_MS)) {
			try {
				await rename(tmp, file);
				return;
			} catch (cause) {
				const code = (cause as NodeJS.ErrnoException | null)?.code;
				const transient = code === "EPERM" || code === "EACCES" || code === "EBUSY";
				if (!transient || Date.now() + pause > deadline) throw cause;
				await new Promise((resolve) => setTimeout(resolve, pause));
			}
		}
	} catch (cause) {
		await unlink(tmp).catch(() => undefined);
		throw cause;
	}
}

function writeAtomicSync(file: string, content: string): void {
	mkdirSync(path.dirname(file), { recursive: true });
	const tmp = tempFile(file);
	writeFileSync(tmp, content, "utf8");
	renameSync(tmp, file);
}

function prettyJson(value: unknown): string {
	return `${JSON.stringify(value, null, "\t")}\n`;
}

function newId(prefix: string): string {
	return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
}

export function studyTimeDir(): string {
	const root = process.env.LH_DATA_DIR ? path.resolve(process.env.LH_DATA_DIR) : PATHS.data;
	return path.join(root, "study-time");
}

export function studyTimeSettingsFile(): string {
	return path.join(studyTimeDir(), "settings.json");
}

export function studyTimeStateFile(): string {
	return path.join(studyTimeDir(), "state.json");
}

export function studyTimeBlocksFile(): string {
	return path.join(studyTimeDir(), "blocks.jsonl");
}

// ─── settings ────────────────────────────────────────────────────────────────

export function readStudyTimeSettings(): StudyTimeSettings {
	const file = studyTimeSettingsFile();
	let mtimeMs = -1;
	try {
		mtimeMs = statSync(file).mtimeMs;
	} catch {
		/* absent: defaults */
	}
	const cached = globalState[SETTINGS_CACHE_KEY];
	if (cached && cached.file === file && cached.mtimeMs === mtimeMs) return cached.settings;
	let settings: StudyTimeSettings = { ...DEFAULT_STUDY_TIME_SETTINGS };
	if (mtimeMs >= 0) {
		try {
			settings = parseStudyTimeSettings(JSON.parse(readFileSync(file, "utf8")));
		} catch {
			/* unreadable: defaults */
		}
	}
	globalState[SETTINGS_CACHE_KEY] = { file, mtimeMs, settings };
	return settings;
}

export async function saveStudyTimeSettings(patch: Partial<StudyTimeSettings>): Promise<StudyTimeSettings> {
	return serialize(async () => {
		const current = readStudyTimeSettings();
		const next = parseStudyTimeSettings({ ...current, ...patch, version: 1 });
		const file = studyTimeSettingsFile();
		await writeAtomic(file, prettyJson(next));
		try {
			globalState[SETTINGS_CACHE_KEY] = { file, mtimeMs: statSync(file).mtimeMs, settings: next };
		} catch {
			globalState[SETTINGS_CACHE_KEY] = undefined;
		}
		emit("study-time-changed", {});
		return next;
	});
}

// ─── blocks ledger (JSONL) ───────────────────────────────────────────────────

function normalizeBlock(raw: unknown): StudyBlockRecord | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const r = raw as Record<string, unknown>;
	if (typeof r.id !== "string" || !r.id.trim()) return null;
	if (typeof r.startedAt !== "string" || typeof r.endedAt !== "string") return null;
	const startMs = Date.parse(r.startedAt);
	const endMs = Date.parse(r.endedAt);
	if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return null;
	const durationMs = endMs - startMs;
	const kind = normalizeStudyKind(r.kind, "general");
	const source = r.source === "manual" ? "manual" : "timer";
	const note = typeof r.note === "string" && r.note.trim() ? r.note.trim().slice(0, 500) : undefined;
	const createdAt = typeof r.createdAt === "string" && Number.isFinite(Date.parse(r.createdAt)) ? r.createdAt : r.startedAt;
	const updatedAt = typeof r.updatedAt === "string" && Number.isFinite(Date.parse(r.updatedAt)) ? r.updatedAt : createdAt;
	return {
		id: r.id,
		startedAt: new Date(startMs).toISOString(),
		endedAt: new Date(endMs).toISOString(),
		durationMs,
		kind,
		chatId: typeof r.chatId === "string" && r.chatId.trim() ? r.chatId.trim() : null,
		chatTitle: typeof r.chatTitle === "string" && r.chatTitle.trim() ? r.chatTitle.trim().slice(0, 200) : null,
		folderId: typeof r.folderId === "string" && r.folderId.trim() ? r.folderId.trim() : null,
		folderName: typeof r.folderName === "string" && r.folderName.trim() ? r.folderName.trim().slice(0, 160) : null,
		...(typeof r.planId === "string" && r.planId.trim() ? { planId: r.planId.trim().slice(0, 128) } : {}),
		...(typeof r.nodeId === "string" && r.nodeId.trim() ? { nodeId: r.nodeId.trim().slice(0, 128) } : {}),
		source,
		...(note ? { note } : {}),
		createdAt,
		updatedAt,
	};
}

export function readStudyBlocks(): StudyBlockRecord[] {
	const file = studyTimeBlocksFile();
	let raw: string;
	try {
		raw = readFileSync(file, "utf8");
	} catch (cause) {
		if ((cause as NodeJS.ErrnoException | null)?.code === "ENOENT") return [];
		throw cause;
	}
	const out: StudyBlockRecord[] = [];
	const seen = new Set<string>();
	for (const line of raw.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		try {
			const block = normalizeBlock(JSON.parse(trimmed));
			if (block && !seen.has(block.id)) {
				seen.add(block.id);
				out.push(block);
			}
		} catch {
			/* tolerate corrupt lines */
		}
	}
	return out;
}

async function writeAllBlocks(blocks: readonly StudyBlockRecord[]): Promise<void> {
	const file = studyTimeBlocksFile();
	const body = blocks.length > 0 ? `${blocks.map((b) => JSON.stringify(b)).join("\n")}\n` : "";
	await writeAtomic(file, body);
}

function appendBlockSync(block: StudyBlockRecord): void {
	const file = studyTimeBlocksFile();
	mkdirSync(path.dirname(file), { recursive: true });
	appendFileSync(file, `${JSON.stringify(block)}\n`, "utf8");
}

// ─── active timer state ──────────────────────────────────────────────────────

function normalizePendingAway(raw: unknown): PendingAwayGap | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const r = raw as Record<string, unknown>;
	if (typeof r.startedAt !== "string" || typeof r.endedAt !== "string") return null;
	if (!Number.isFinite(Date.parse(r.startedAt)) || !Number.isFinite(Date.parse(r.endedAt))) return null;
	const reason: StudyAwayReason =
		r.reason === "away" || r.reason === "idle" || r.reason === "sleep" || r.reason === "recovery"
			? r.reason
			: "away";
	return {
		startedAt: r.startedAt,
		endedAt: r.endedAt,
		reason,
		context: normalizeStudyContext(r.context, GENERAL_STUDY_CONTEXT),
	};
}

function normalizeActiveTimer(raw: unknown, settings: StudyTimeSettings): ActiveStudyTimer {
	const fallback = idleStudyTimer(settings);
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fallback;
	const r = raw as Record<string, unknown>;
	const status =
		r.status === "idle" || r.status === "running" || r.status === "paused" || r.status === "break"
			? r.status
			: "idle";
	const startedAt = typeof r.startedAt === "string" && Number.isFinite(Date.parse(r.startedAt)) ? r.startedAt : null;
	const lastHeartbeatAt =
		typeof r.lastHeartbeatAt === "string" && Number.isFinite(Date.parse(r.lastHeartbeatAt))
			? r.lastHeartbeatAt
			: startedAt;
	const pausedAt = typeof r.pausedAt === "string" && Number.isFinite(Date.parse(r.pausedAt)) ? r.pausedAt : null;
	const lastAliveAt = typeof r.lastAliveAt === "string" && Number.isFinite(Date.parse(r.lastAliveAt)) ? r.lastAliveAt : null;
	const breakEndsAt = typeof r.breakEndsAt === "string" && Number.isFinite(Date.parse(r.breakEndsAt)) ? r.breakEndsAt : null;
	const softGoalReachedAt =
		typeof r.softGoalReachedAt === "string" && Number.isFinite(Date.parse(r.softGoalReachedAt))
			? r.softGoalReachedAt
			: null;
	const pauseReason: StudyPauseReason | null =
		r.pauseReason === "manual" ||
		r.pauseReason === "away" ||
		r.pauseReason === "idle" ||
		r.pauseReason === "sleep" ||
		r.pauseReason === "break" ||
		r.pauseReason === "recovery"
			? r.pauseReason
			: null;
	const sittingAccumulatedMs =
		typeof r.sittingAccumulatedMs === "number" && Number.isFinite(r.sittingAccumulatedMs) && r.sittingAccumulatedMs >= 0
			? Math.floor(r.sittingAccumulatedMs)
			: 0;
	const breakDurationMinutes =
		typeof r.breakDurationMinutes === "number" && Number.isFinite(r.breakDurationMinutes) && r.breakDurationMinutes > 0
			? Math.round(r.breakDurationMinutes)
			: null;

	// Guard against corrupt running state missing startedAt
	if (status === "running" && !startedAt) return fallback;

	return {
		version: 1,
		status,
		segmentId: typeof r.segmentId === "string" && r.segmentId.trim() ? r.segmentId : null,
		startedAt,
		lastHeartbeatAt,
		sittingAccumulatedMs,
		context: normalizeStudyContext(r.context, GENERAL_STUDY_CONTEXT),
		offScreen: typeof r.offScreen === "boolean" ? r.offScreen : false,
		softGoalMinutes: normalizeSoftGoalMinutes(r.softGoalMinutes, settings.defaultSoftGoalMinutes),
		softGoalReachedAt,
		pauseReason,
		pausedAt,
		breakEndsAt,
		breakDurationMinutes,
		pendingAway: normalizePendingAway(r.pendingAway),
		lastAliveAt: status === "idle" ? null : lastAliveAt,
	};
}

function readRawActiveTimer(settings: StudyTimeSettings): ActiveStudyTimer {
	const file = studyTimeStateFile();
	if (!existsSync(file)) return idleStudyTimer(settings);
	try {
		return normalizeActiveTimer(JSON.parse(readFileSync(file, "utf8")), settings);
	} catch {
		return idleStudyTimer(settings);
	}
}

async function writeActiveTimer(state: ActiveStudyTimer): Promise<void> {
	await writeAtomic(studyTimeStateFile(), prettyJson(state));
}

function serialize<T>(fn: () => Promise<T>): Promise<T> {
	const prev = globalState[CHAIN_KEY] ?? Promise.resolve();
	const run = prev.then(fn);
	globalState[CHAIN_KEY] = run.catch(() => undefined);
	return run;
}

function createRecordFromSegment(
	startMs: number,
	endMs: number,
	context: StudyContext,
	source: "timer" | "manual",
	nowIso: string,
	note?: string,
	id?: string,
): StudyBlockRecord {
	const cleanedNote = note?.trim() ? note.trim().slice(0, 500) : undefined;
	return {
		id: id ?? newId("stb"),
		startedAt: new Date(startMs).toISOString(),
		endedAt: new Date(endMs).toISOString(),
		durationMs: endMs - startMs,
		kind: context.kind,
		chatId: context.chatId,
		chatTitle: context.chatTitle,
		folderId: context.folderId,
		folderName: context.folderName,
		...(context.planId ? { planId: context.planId } : {}),
		...(context.nodeId ? { nodeId: context.nodeId } : {}),
		source,
		...(cleanedNote ? { note: cleanedNote } : {}),
		createdAt: nowIso,
		updatedAt: nowIso,
	};
}

function closeRunningSegmentIfValid(
	state: ActiveStudyTimer,
	endMs: number,
	settings: StudyTimeSettings,
	nowIso: string,
): { saved: StudyBlockRecord | null; elapsedMs: number } {
	if (state.status !== "running" || !state.startedAt) return { saved: null, elapsedMs: 0 };
	const startMs = Date.parse(state.startedAt);
	if (!Number.isFinite(startMs) || endMs <= startMs) return { saved: null, elapsedMs: 0 };
	const elapsedMs = endMs - startMs;
	const minMs = settings.minBlockSeconds * 1000;
	if (elapsedMs < minMs) return { saved: null, elapsedMs };
	const record = createRecordFromSegment(startMs, endMs, state.context, "timer", nowIso, undefined, state.segmentId ?? undefined);
	appendBlockSync(record);
	return { saved: record, elapsedMs };
}

/** While paused with an open away gap, expose live `endedAt = now` so the
 *  learner always sees the accurate total away duration upon return. */
function projectPendingAway(state: ActiveStudyTimer, nowMs: number): ActiveStudyTimer {
	if (state.status === "paused" && state.pendingAway) {
		const startMs = Date.parse(state.pendingAway.startedAt);
		if (Number.isFinite(startMs) && nowMs > startMs) {
			return {
				...state,
				pendingAway: { ...state.pendingAway, endedAt: new Date(nowMs).toISOString() },
			};
		}
	}
	return state;
}

/** Ends the sitting as of `endMs`, the way quitting the app does: the running
 *  segment is saved up to that moment, a pending away gap is dropped, and the
 *  timer returns to idle. Null when there is no sitting to end. */
function endSittingAt(
	state: ActiveStudyTimer,
	endMs: number,
	settings: StudyTimeSettings,
	nowIso: string,
): ActiveStudyTimer | null {
	if (state.status === "idle" && !state.pendingAway) return null;
	if (state.status === "running") closeRunningSegmentIfValid(state, endMs, settings, nowIso);
	return idleStudyTimer(settings);
}

/** The moment of the last liveness pulse when the server has been silent for
 *  longer than STUDY_TIME_OFFLINE_GAP_MS since: the computer was off or
 *  asleep, or the app was closed (even killed by a Windows shutdown). Null
 *  while alive, or before the first pulse of a sitting. */
function offlineSince(state: ActiveStudyTimer, nowMs: number): number | null {
	if (state.status === "idle" || !state.lastAliveAt) return null;
	const aliveMs = Date.parse(state.lastAliveAt);
	if (!Number.isFinite(aliveMs) || nowMs - aliveMs <= STUDY_TIME_OFFLINE_GAP_MS) return null;
	return aliveMs;
}

/** Time off the air never counts and is never offered on the away card: the
 *  sitting ends at the last pulse before the silence. */
async function endSittingIfOffline(state: ActiveStudyTimer, settings: StudyTimeSettings, nowMs: number): Promise<ActiveStudyTimer> {
	const aliveMs = offlineSince(state, nowMs);
	if (aliveMs === null) return state;
	const next = endSittingAt(state, aliveMs, settings, new Date(nowMs).toISOString()) ?? state;
	await writeActiveTimer(next);
	emit("study-time-changed", {});
	return next;
}

/** One liveness pulse: ends a sitting the computer or the app was away from,
 *  then stamps `lastAliveAt` while the timer is not idle. */
export async function tickStudyTimeLiveness(nowMs = Date.now()): Promise<void> {
	return serialize(async () => {
		const settings = readStudyTimeSettings();
		const state = await endSittingIfOffline(readRawActiveTimer(settings), settings, nowMs);
		if (state.status === "idle") return;
		await writeActiveTimer({ ...state, lastAliveAt: new Date(nowMs).toISOString() });
	});
}

/** Starts the liveness pulse once per server process (instrumentation.ts). */
export function startStudyTimeLiveness(): void {
	if (globalState[LIVENESS_KEY]) return;
	const pulse = setInterval(() => {
		tickStudyTimeLiveness().catch((cause) => console.error("[study-time] liveness pulse failed:", cause));
	}, STUDY_TIME_ALIVE_TICK_MS);
	pulse.unref?.();
	globalState[LIVENESS_KEY] = pulse;
}

/** Detect an orphaned running timer whose window stopped sending heartbeats
 *  while the server stayed up (a closed browser tab, a hung renderer): flush
 *  up to lastHeartbeatAt and expose a calm recovery reconciliation gap
 *  instead of silently inflating study hours. Time with the computer off or
 *  asleep never gets here: endSittingIfOffline ends that sitting first.
 *  Runs on reads (app launch / status poll), not before explicit live actions
 *  like stop/pause/heartbeat so background timer throttling never drops time. */
async function recoverStaleIfNeeded(state: ActiveStudyTimer, settings: StudyTimeSettings, nowMs: number): Promise<ActiveStudyTimer> {
	if (state.status !== "running" || !state.startedAt) return state;
	const startMs = Date.parse(state.startedAt);
	const beatMs = Date.parse(state.lastHeartbeatAt ?? state.startedAt);
	const staleThresholdMs = (state.offScreen ? 60 : Math.max(settings.awayThresholdMinutes, 10)) * 60_000;
	if (!Number.isFinite(beatMs) || nowMs - beatMs <= staleThresholdMs) return state;

	const nowIso = new Date(nowMs).toISOString();
	const effectiveEndMs = Math.max(startMs, beatMs);
	const { elapsedMs } = closeRunningSegmentIfValid(state, effectiveEndMs, settings, nowIso);
	const next: ActiveStudyTimer = {
		...state,
		status: "paused",
		segmentId: null,
		startedAt: null,
		lastHeartbeatAt: null,
		sittingAccumulatedMs: state.sittingAccumulatedMs + elapsedMs,
		pauseReason: "recovery",
		pausedAt: new Date(effectiveEndMs).toISOString(),
		breakEndsAt: null,
		breakDurationMinutes: null,
		pendingAway: {
			startedAt: new Date(effectiveEndMs).toISOString(),
			endedAt: nowIso,
			reason: "recovery",
			context: state.context,
		},
	};
	await writeActiveTimer(next);
	emit("study-time-changed", {});
	return next;
}

/** Read current timer state (running stale recovery when needed). */
export async function readActiveStudyTimer(nowMs = Date.now()): Promise<ActiveStudyTimer> {
	return serialize(async () => {
		const settings = readStudyTimeSettings();
		const raw = await endSittingIfOffline(readRawActiveTimer(settings), settings, nowMs);
		const recovered = await recoverStaleIfNeeded(raw, settings, nowMs);
		return projectPendingAway(recovered, nowMs);
	});
}

export type ContextResolver = (partial?: Partial<StudyContext>) => StudyContext;

export async function applyStudyTimeAction(
	payload: StudyTimeActionPayload,
	options: { nowMs?: number; resolveContext?: ContextResolver } = {},
): Promise<ActiveStudyTimer> {
	return serialize(async () => {
		const nowMs = options.nowMs ?? Date.now();
		const nowIso = new Date(nowMs).toISOString();
		const settings = readStudyTimeSettings();
		let state = readRawActiveTimer(settings);
		let changed = false;

		// The computer or the app was off the air since the last pulse: that
		// sitting ends first, so no action counts or offers the silence.
		const offlineAtMs = offlineSince(state, nowMs);
		if (offlineAtMs !== null) {
			state = endSittingAt(state, offlineAtMs, settings, nowIso) ?? state;
			changed = true;
		}

		const resolveCtx = (partial?: Partial<StudyContext>, fallback: StudyContext = state.context): StudyContext => {
			if (options.resolveContext) return options.resolveContext(partial);
			return normalizeStudyContext(partial, fallback);
		};

		switch (payload.action) {
			case "start": {
				const nextContext = resolveCtx(payload.context, state.status === "idle" ? GENERAL_STUDY_CONTEXT : state.context);
				if (state.status === "running") {
					if (!sameStudyContext(state.context, nextContext)) {
						const { elapsedMs } = closeRunningSegmentIfValid(state, nowMs, settings, nowIso);
						state = {
							...state,
							segmentId: newId("stb"),
							startedAt: nowIso,
							lastHeartbeatAt: nowIso,
							sittingAccumulatedMs: state.sittingAccumulatedMs + elapsedMs,
							context: nextContext,
						};
						changed = true;
					} else if (state.context.chatTitle !== nextContext.chatTitle || state.context.folderName !== nextContext.folderName) {
						state = { ...state, context: nextContext, lastHeartbeatAt: nowIso };
						changed = true;
					}
					break;
				}
				// Auto-start must never override an explicit manual pause, active break, or unresolved away pause.
				if (payload.source === "auto" && state.status !== "idle") break;
				const softGoal =
					payload.softGoalMinutes !== undefined
						? normalizeSoftGoalMinutes(payload.softGoalMinutes, null)
						: state.status === "idle"
							? settings.defaultSoftGoalMinutes
							: state.softGoalMinutes;
				state = {
					...state,
					status: "running",
					segmentId: newId("stb"),
					startedAt: nowIso,
					lastHeartbeatAt: nowIso,
					sittingAccumulatedMs: state.status === "idle" ? 0 : state.sittingAccumulatedMs,
					context: nextContext,
					offScreen: payload.offScreen !== undefined ? Boolean(payload.offScreen) : state.status === "idle" ? false : state.offScreen,
					softGoalMinutes: softGoal,
					softGoalReachedAt: state.status === "idle" ? null : state.softGoalReachedAt,
					pauseReason: null,
					pausedAt: null,
					breakEndsAt: null,
					breakDurationMinutes: null,
					pendingAway: state.status === "idle" ? null : state.pendingAway,
				};
				changed = true;
				break;
			}

			case "pause": {
				if (state.status !== "running" || !state.startedAt) break;
				const reason: StudyPauseReason = payload.reason ?? "manual";
				const startMs = Date.parse(state.startedAt);
				const awayMs = payload.awayStartedAt ? Date.parse(payload.awayStartedAt) : NaN;
				const isAutoAway = reason === "away" || reason === "idle" || reason === "sleep";
				const effectiveEndMs =
					isAutoAway && Number.isFinite(awayMs) && awayMs >= startMs && awayMs <= nowMs
						? awayMs
						: nowMs;
				const { elapsedMs } = closeRunningSegmentIfValid(state, effectiveEndMs, settings, nowIso);
				const pendingAway: PendingAwayGap | null = isAutoAway
					? {
							startedAt: new Date(effectiveEndMs).toISOString(),
							endedAt: nowIso,
							reason,
							context: state.context,
						}
					: state.pendingAway;
				state = {
					...state,
					status: "paused",
					segmentId: null,
					startedAt: null,
					lastHeartbeatAt: null,
					sittingAccumulatedMs: state.sittingAccumulatedMs + elapsedMs,
					pauseReason: reason,
					pausedAt: new Date(effectiveEndMs).toISOString(),
					breakEndsAt: null,
					breakDurationMinutes: null,
					pendingAway,
				};
				changed = true;
				break;
			}

			case "resume": {
				if (state.status !== "paused" && state.status !== "break") break;
				const nextContext = payload.context ? resolveCtx(payload.context, state.context) : state.context;
				const frozenPending =
					state.pendingAway && state.status === "paused"
						? { ...state.pendingAway, endedAt: nowIso }
						: state.pendingAway;
				state = {
					...state,
					status: "running",
					segmentId: newId("stb"),
					startedAt: nowIso,
					lastHeartbeatAt: nowIso,
					context: nextContext,
					pauseReason: null,
					pausedAt: null,
					breakEndsAt: null,
					breakDurationMinutes: null,
					pendingAway: frozenPending,
				};
				changed = true;
				break;
			}

			case "stop": {
				if (state.status === "idle" && !state.pendingAway) break;
				if (state.status === "running") {
					closeRunningSegmentIfValid(state, nowMs, settings, nowIso);
				}
				state = idleStudyTimer(settings);
				changed = true;
				break;
			}

			case "switch-context": {
				const nextContext = resolveCtx(payload.context, state.context);
				if (state.status === "running") {
					if (sameStudyContext(state.context, nextContext)) {
						if (state.context.chatTitle !== nextContext.chatTitle || state.context.folderName !== nextContext.folderName) {
							state = { ...state, context: nextContext };
							changed = true;
						}
						break;
					}
					const { elapsedMs } = closeRunningSegmentIfValid(state, nowMs, settings, nowIso);
					state = {
						...state,
						segmentId: newId("stb"),
						startedAt: nowIso,
						lastHeartbeatAt: nowIso,
						sittingAccumulatedMs: state.sittingAccumulatedMs + elapsedMs,
						context: nextContext,
					};
					changed = true;
				} else if (state.status === "paused" || state.status === "break") {
					if (!sameStudyContext(state.context, nextContext) || state.context.chatTitle !== nextContext.chatTitle) {
						state = { ...state, context: nextContext };
						changed = true;
					}
				}
				break;
			}

			case "off-screen": {
				const enabled = Boolean(payload.enabled);
				if (state.offScreen !== enabled) {
					state = { ...state, offScreen: enabled };
					changed = true;
				}
				break;
			}

			case "soft-goal": {
				const nextGoal = normalizeSoftGoalMinutes(payload.minutes, null);
				if (state.softGoalMinutes !== nextGoal) {
					const runningElapsed = state.status === "running" && state.startedAt ? Math.max(0, nowMs - Date.parse(state.startedAt)) : 0;
					const totalSitting = state.sittingAccumulatedMs + runningElapsed;
					const alreadyReached = nextGoal !== null && totalSitting >= nextGoal * 60_000;
					state = {
						...state,
						softGoalMinutes: nextGoal,
						softGoalReachedAt: alreadyReached ? (state.softGoalReachedAt ?? nowIso) : null,
					};
					changed = true;
				}
				break;
			}

			case "start-break": {
				const minutes = Math.min(60, Math.max(1, Math.round(payload.minutes ?? settings.defaultBreakMinutes)));
				let accumulated = state.sittingAccumulatedMs;
				if (state.status === "running") {
					const { elapsedMs } = closeRunningSegmentIfValid(state, nowMs, settings, nowIso);
					accumulated += elapsedMs;
				}
				state = {
					...state,
					status: "break",
					segmentId: null,
					startedAt: null,
					lastHeartbeatAt: null,
					sittingAccumulatedMs: accumulated,
					pauseReason: "break",
					pausedAt: nowIso,
					breakDurationMinutes: minutes,
					breakEndsAt: new Date(nowMs + minutes * 60_000).toISOString(),
					pendingAway: null,
				};
				changed = true;
				break;
			}

			case "end-break": {
				if (state.status !== "break") break;
				if (payload.resume) {
					state = {
						...state,
						status: "running",
						segmentId: newId("stb"),
						startedAt: nowIso,
						lastHeartbeatAt: nowIso,
						pauseReason: null,
						pausedAt: null,
						breakEndsAt: null,
						breakDurationMinutes: null,
					};
				} else {
					state = {
						...state,
						status: "paused",
						pauseReason: "manual",
						pausedAt: nowIso,
						breakEndsAt: null,
						breakDurationMinutes: null,
					};
				}
				changed = true;
				break;
			}

			case "reconcile-away": {
				if (!state.pendingAway) break;
				const gap = state.pendingAway;
				const gapStartMs = Date.parse(gap.startedAt);
				const gapEndMs = state.status === "paused" ? nowMs : Date.parse(gap.endedAt);
				const totalGapMs = Number.isFinite(gapStartMs) && Number.isFinite(gapEndMs) && gapEndMs > gapStartMs ? gapEndMs - gapStartMs : 0;
				let addedMs = 0;

				if (payload.resolution === "keep" && totalGapMs >= 1000) {
					const record = createRecordFromSegment(gapStartMs, gapEndMs, gap.context, "timer", nowIso);
					appendBlockSync(record);
					addedMs = totalGapMs;
				} else if (payload.resolution === "adjust" && totalGapMs >= 1000) {
					const requestedMs = Math.max(60_000, Math.round((payload.minutes ?? 0) * 60_000));
					const clampedMs = Math.min(totalGapMs, requestedMs);
					if (clampedMs >= 1000) {
						const record = createRecordFromSegment(gapStartMs, gapStartMs + clampedMs, gap.context, "timer", nowIso);
						appendBlockSync(record);
						addedMs = clampedMs;
					}
				}

				const shouldResume = payload.resume !== false && state.status === "paused";
				state = shouldResume
					? {
							...state,
							status: "running",
							segmentId: newId("stb"),
							startedAt: nowIso,
							lastHeartbeatAt: nowIso,
							sittingAccumulatedMs: state.sittingAccumulatedMs + addedMs,
							pauseReason: null,
							pausedAt: null,
							pendingAway: null,
						}
					: {
							...state,
							sittingAccumulatedMs: state.sittingAccumulatedMs + addedMs,
							pauseReason: state.status === "paused" ? "manual" : state.pauseReason,
							pendingAway: null,
						};
				changed = true;
				break;
			}

			case "heartbeat": {
				if (state.status !== "running" || !state.startedAt) break;
				const runningElapsed = Math.max(0, nowMs - Date.parse(state.startedAt));
				const totalSitting = state.sittingAccumulatedMs + runningElapsed;
				const reachedNow =
					state.softGoalMinutes !== null &&
					state.softGoalReachedAt === null &&
					totalSitting >= state.softGoalMinutes * 60_000;
				state = {
					...state,
					lastHeartbeatAt: nowIso,
					...(reachedNow ? { softGoalReachedAt: nowIso } : {}),
				};
				await writeActiveTimer(state);
				if (reachedNow) emit("study-time-changed", {});
				return projectPendingAway(state, nowMs);
			}

			case "shutdown": {
				const ended = endSittingAt(state, nowMs, settings, nowIso);
				if (ended) {
					state = ended;
					changed = true;
				}
				break;
			}

			case "offline": {
				// The renderer reports the suspend moment; a sleep that started
				// in the future (clock skew) ends the sitting now instead.
				const atMs = payload.at ? Date.parse(payload.at) : NaN;
				const endMs = Number.isFinite(atMs) && atMs <= nowMs ? atMs : nowMs;
				const ended = endSittingAt(state, endMs, settings, nowIso);
				if (ended) {
					state = ended;
					changed = true;
				}
				break;
			}
		}

		if (changed) {
			await writeActiveTimer(state);
			emit("study-time-changed", {});
		}
		return projectPendingAway(state, nowMs);
	});
}

/** Synchronous clean shutdown helper (used by graceful-shutdown hooks). */
export async function finalizeStudyTimeOnShutdown(nowMs = Date.now()): Promise<void> {
	try {
		await applyStudyTimeAction({ action: "shutdown" }, { nowMs });
	} catch {
		// Best-effort synchronous fallback if shutdown races exit.
		try {
			const settings = readStudyTimeSettings();
			const state = readRawActiveTimer(settings);
			if (state.status === "running") {
				closeRunningSegmentIfValid(state, nowMs, settings, new Date(nowMs).toISOString());
			}
			if (state.status !== "idle" || state.pendingAway) {
				writeAtomicSync(studyTimeStateFile(), prettyJson(idleStudyTimer(settings)));
			}
		} catch {
			/* ignore shutdown write errors */
		}
	}
}

// ─── manual block CRUD ───────────────────────────────────────────────────────

export async function createManualStudyBlock(
	input: StudyManualBlockInput,
	options: { nowMs?: number; resolveContext?: ContextResolver } = {},
): Promise<StudyBlockRecord> {
	return serialize(async () => {
		const startMs = Date.parse(input.startedAt);
		const endMs = Date.parse(input.endedAt);
		if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
			throw new Error("End time must be after start time.");
		}
		if (endMs - startMs < 60_000) {
			throw new Error("Manual study blocks must be at least 1 minute long.");
		}
		if (endMs - startMs > 24 * 60 * 60_000) {
			throw new Error("A single study block cannot exceed 24 hours.");
		}
		const nowIso = new Date(options.nowMs ?? Date.now()).toISOString();
		const context = options.resolveContext
			? options.resolveContext({
					kind: input.kind,
					chatId: input.chatId ?? null,
					chatTitle: input.chatTitle ?? null,
					folderId: input.folderId ?? null,
					folderName: input.folderName ?? null,
				})
			: normalizeStudyContext(input, GENERAL_STUDY_CONTEXT);
		const record = createRecordFromSegment(startMs, endMs, context, "manual", nowIso, input.note);
		appendBlockSync(record);
		emit("study-time-changed", {});
		return record;
	});
}

export async function updateStudyBlock(
	id: string,
	patch: StudyBlockUpdateInput,
	options: { nowMs?: number; resolveContext?: ContextResolver } = {},
): Promise<StudyBlockRecord | null> {
	return serialize(async () => {
		const blocks = readStudyBlocks();
		const index = blocks.findIndex((b) => b.id === id);
		if (index < 0) return null;
		const existing = blocks[index]!;
		const startMs = Date.parse(patch.startedAt ?? existing.startedAt);
		const endMs = Date.parse(patch.endedAt ?? existing.endedAt);
		if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
			throw new Error("End time must be after start time.");
		}
		if (endMs - startMs < 60_000) {
			throw new Error("Study blocks must be at least 1 minute long.");
		}
		if (endMs - startMs > 24 * 60 * 60_000) {
			throw new Error("A single study block cannot exceed 24 hours.");
		}
		const mergedPartial: Partial<StudyContext> = {
			kind: patch.kind ?? existing.kind,
			chatId: patch.chatId !== undefined ? patch.chatId : existing.chatId,
			chatTitle: patch.chatTitle !== undefined ? patch.chatTitle : existing.chatTitle,
			folderId: patch.folderId !== undefined ? patch.folderId : existing.folderId,
			folderName: patch.folderName !== undefined ? patch.folderName : existing.folderName,
		};
		const context = options.resolveContext
			? options.resolveContext(mergedPartial)
			: normalizeStudyContext(mergedPartial, GENERAL_STUDY_CONTEXT);
		const rawNote = patch.note !== undefined ? patch.note : existing.note;
		const note = rawNote?.trim() ? rawNote.trim().slice(0, 500) : undefined;
		const updated: StudyBlockRecord = {
			...existing,
			startedAt: new Date(startMs).toISOString(),
			endedAt: new Date(endMs).toISOString(),
			durationMs: endMs - startMs,
			kind: context.kind,
			chatId: context.chatId,
			chatTitle: context.chatTitle,
			folderId: context.folderId,
			folderName: context.folderName,
			...(note ? { note } : {}),
			updatedAt: new Date(options.nowMs ?? Date.now()).toISOString(),
		};
		if (!note) delete updated.note;
		blocks[index] = updated;
		await writeAllBlocks(blocks);
		emit("study-time-changed", {});
		return updated;
	});
}

export async function deleteStudyBlock(id: string): Promise<boolean> {
	return serialize(async () => {
		const blocks = readStudyBlocks();
		const filtered = blocks.filter((b) => b.id !== id);
		if (filtered.length === blocks.length) return false;
		await writeAllBlocks(filtered);
		emit("study-time-changed", {});
		return true;
	});
}
