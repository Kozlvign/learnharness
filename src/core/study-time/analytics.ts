/**
 * Pure study-time analytics, heatmap derivation, and CSV/JSON export
 * (fork feature, docs/study-time.md). Browser-safe: no IO.
 */
import {
	STUDY_KINDS,
	STUDY_TIME_OF_DAY_SLOTS,
	type StudyActivitySummary,
	type StudyBlockRecord,
	type StudyBreakdownItem,
	type StudyBucketSegment,
	type StudyChartBucket,
	type StudyGranularity,
	type StudyHeatmapCell,
	type StudyKind,
	type StudyStatsMeta,
	type StudyTimeOfDayEntry,
	type StudyTimeOfDaySlot,
	type StudyTimeSettings,
	type StudyTimeStatsResponse,
} from "./contract.ts";
import {
	addCivilDays,
	formatCivilDate,
	overlapMs,
	parseDayKey,
	periodRange,
	splitByTimeOfDay,
	startOfStudyWeek,
	studyDayKey,
	studyDayStartMs,
} from "./calendar.ts";

export const UNFILED_FOLDER_KEY = "__unfiled__";

interface ParsedBlock {
	record: StudyBlockRecord;
	startMs: number;
	endMs: number;
	folderKey: string;
	folderLabel: string;
	sessionKey: string | null;
	sessionLabel: string | null;
	sessionExists: boolean;
}

export interface StudyAnalyticsInput {
	blocks: readonly StudyBlockRecord[];
	granularity: StudyGranularity;
	anchorDayKey: string;
	todayDayKey: string;
	settings: StudyTimeSettings;
	activity: StudyActivitySummary;
	meta: StudyStatsMeta;
	/** Optional live session/folder resolvers so renames reflect cleanly while
	 *  deleted items fall back to their persisted snapshot name. */
	liveFolders?: ReadonlyMap<string, string>;
	liveSessions?: ReadonlyMap<string, { title: string; kind: "teach" | "practice"; folderId: string | null }>;
}

function emptyByKind(): Record<StudyKind, number> {
	return { teach: 0, practice: 0, flashcards: 0, questions: 0, general: 0 };
}

function resolveBlock(
	record: StudyBlockRecord,
	liveFolders?: ReadonlyMap<string, string>,
	liveSessions?: ReadonlyMap<string, { title: string; kind: "teach" | "practice"; folderId: string | null }>,
): ParsedBlock | null {
	const startMs = Date.parse(record.startedAt);
	const endMs = Date.parse(record.endedAt);
	if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return null;

	const liveChat = record.chatId ? liveSessions?.get(record.chatId) : undefined;
	const effectiveFolderId = liveChat ? liveChat.folderId : record.folderId;
	const liveFolderName = effectiveFolderId ? liveFolders?.get(effectiveFolderId) : undefined;
	const folderKey = effectiveFolderId ?? UNFILED_FOLDER_KEY;
	const folderLabel = liveFolderName ?? record.folderName ?? "Unfiled";

	const sessionKey = record.chatId ?? null;
	const sessionLabel = liveChat?.title ?? record.chatTitle ?? (record.kind === "flashcards" ? "Flashcards" : record.kind === "questions" ? "Question bank" : null);

	return {
		record,
		startMs,
		endMs,
		folderKey,
		folderLabel,
		sessionKey,
		sessionLabel,
		sessionExists: Boolean(liveChat),
	};
}

/** Heatmap intensity level using calm, predictable thresholds. */
export function heatmapLevel(ms: number): 0 | 1 | 2 | 3 | 4 {
	if (ms <= 0) return 0;
	const minutes = ms / 60_000;
	if (minutes < 30) return 1;
	if (minutes < 90) return 2;
	if (minutes < 180) return 3;
	return 4;
}

export function buildAnnualHeatmap(
	parsedBlocks: readonly ParsedBlock[],
	granularity: StudyGranularity,
	anchorDayKey: string,
	todayDayKey: string,
	settings: Pick<StudyTimeSettings, "dayStartHour" | "weekStartsOn">,
): StudyTimeStatsResponse["heatmap"] {
	const anchorParsed = parseDayKey(anchorDayKey) ?? parseDayKey(todayDayKey)!;
	const isCalendarYear = granularity === "year";
	const year = isCalendarYear ? anchorParsed.year : null;

	const rangeStartDay = isCalendarYear
		? formatCivilDate(anchorParsed.year, 1, 1)
		: addCivilDays(todayDayKey, -364);
	const rangeEndDay = isCalendarYear
		? formatCivilDate(anchorParsed.year, 12, 31)
		: todayDayKey;

	const gridStartDay = startOfStudyWeek(rangeStartDay, settings.weekStartsOn);
	const endWeekStart = startOfStudyWeek(rangeEndDay, settings.weekStartsOn);
	const gridEndDay = addCivilDays(endWeekStart, 6);

	const gridStartMs = studyDayStartMs(gridStartDay, settings.dayStartHour);
	const gridEndExclusiveMs = studyDayStartMs(addCivilDays(gridEndDay, 1), settings.dayStartHour);

	// Pre-filter blocks overlapping the heatmap window.
	const relevant = parsedBlocks.filter((b) => b.endMs > gridStartMs && b.startMs < gridEndExclusiveMs);

	const cells: StudyHeatmapCell[] = [];
	for (let dayKey = gridStartDay; dayKey <= gridEndDay; dayKey = addCivilDays(dayKey, 1)) {
		const dStart = studyDayStartMs(dayKey, settings.dayStartHour);
		const dEnd = studyDayStartMs(addCivilDays(dayKey, 1), settings.dayStartHour);
		const inRange = dayKey >= rangeStartDay && dayKey <= rangeEndDay;
		let totalMs = 0;
		let blockCount = 0;
		const folderMs = new Map<string, number>();

		if (inRange) {
			for (const b of relevant) {
				const ms = overlapMs(b.startMs, b.endMs, dStart, dEnd);
				if (ms <= 0) continue;
				totalMs += ms;
				blockCount += 1;
				folderMs.set(b.folderLabel, (folderMs.get(b.folderLabel) ?? 0) + ms);
			}
		}

		let topFolderName: string | null = null;
		let topFolderMs = 0;
		for (const [name, ms] of folderMs) {
			if (ms > topFolderMs) {
				topFolderMs = ms;
				topFolderName = name;
			}
		}

		cells.push({
			dayKey,
			totalMs,
			level: inRange ? heatmapLevel(totalMs) : 0,
			blockCount,
			topFolderName,
			inRange,
		});
	}

	return {
		year,
		startDayKey: rangeStartDay,
		endDayKey: rangeEndDay,
		cells,
	};
}

export function computeStudyStats(input: StudyAnalyticsInput): StudyTimeStatsResponse {
	const parsed = input.blocks
		.map((record) => resolveBlock(record, input.liveFolders, input.liveSessions))
		.filter((b): b is ParsedBlock => b !== null);

	let earliestDayKey: string | null = null;
	for (const b of parsed) {
		const dk = studyDayKey(b.startMs, input.settings.dayStartHour);
		if (earliestDayKey === null || dk < earliestDayKey) earliestDayKey = dk;
	}

	const bounds = periodRange(input.granularity, input.anchorDayKey, input.settings, {
		earliestDayKey,
		todayDayKey: input.todayDayKey,
	});

	const inPeriod = parsed.filter((b) => b.endMs > bounds.startMs && b.startMs < bounds.endMs);

	let totalMs = 0;
	let longestBlockMs = 0;
	const byKind = emptyByKind();
	const folderMap = new Map<string, StudyBreakdownItem>();
	const sessionMap = new Map<string, StudyBreakdownItem>();
	const todTotals: Record<StudyTimeOfDaySlot, { totalMs: number; blockCount: number }> = {
		morning: { totalMs: 0, blockCount: 0 },
		afternoon: { totalMs: 0, blockCount: 0 },
		evening: { totalMs: 0, blockCount: 0 },
		lateNight: { totalMs: 0, blockCount: 0 },
	};
	const activeDaySet = new Set<string>();

	for (const b of inPeriod) {
		const cStart = Math.max(b.startMs, bounds.startMs);
		const cEnd = Math.min(b.endMs, bounds.endMs);
		const ms = cEnd - cStart;
		if (ms <= 0) continue;

		totalMs += ms;
		if (ms > longestBlockMs) longestBlockMs = ms;
		byKind[b.record.kind] += ms;

		// Folder aggregation
		const fEntry = folderMap.get(b.folderKey) ?? {
			key: b.folderKey,
			label: b.folderLabel,
			totalMs: 0,
			blockCount: 0,
		};
		fEntry.totalMs += ms;
		fEntry.blockCount += 1;
		folderMap.set(b.folderKey, fEntry);

		// Session aggregation (named chats + flashcards + question bank + general bucket)
		const sKey = b.sessionKey ?? `__kind_${b.record.kind}`;
		const sLabel = b.sessionLabel ?? (b.record.kind === "flashcards" ? "Flashcards" : b.record.kind === "questions" ? "Question bank" : "General study");
		const sEntry = sessionMap.get(sKey) ?? {
			key: sKey,
			label: sLabel,
			kind: b.record.kind,
			folderName: b.folderKey === UNFILED_FOLDER_KEY ? null : b.folderLabel,
			chatId: b.sessionKey,
			exists: b.sessionExists,
			totalMs: 0,
			blockCount: 0,
		};
		sEntry.totalMs += ms;
		sEntry.blockCount += 1;
		sessionMap.set(sKey, sEntry);

		// Time-of-day distribution
		const slots = splitByTimeOfDay(cStart, cEnd);
		let dominantSlot: StudyTimeOfDaySlot = "morning";
		let dominantMs = -1;
		for (const slot of STUDY_TIME_OF_DAY_SLOTS) {
			todTotals[slot].totalMs += slots[slot];
			if (slots[slot] > dominantMs) {
				dominantMs = slots[slot];
				dominantSlot = slot;
			}
		}
		if (dominantMs > 0) todTotals[dominantSlot].blockCount += 1;

		// Active study days touched by this block
		const startDk = studyDayKey(cStart, input.settings.dayStartHour);
		const endDk = studyDayKey(cEnd - 1, input.settings.dayStartHour);
		for (let dk = startDk; dk <= endDk; dk = addCivilDays(dk, 1)) {
			activeDaySet.add(dk);
		}
	}

	// Previous period total for neutral comparison
	let previousTotalMs: number | null = null;
	if (bounds.prevStartMs !== null && bounds.prevEndMs !== null) {
		let prev = 0;
		for (const b of parsed) {
			prev += overlapMs(b.startMs, b.endMs, bounds.prevStartMs, bounds.prevEndMs);
		}
		previousTotalMs = prev;
	}

	// Chart buckets
	const buckets: StudyChartBucket[] = bounds.buckets.map((spec) => {
		const bucketKind = emptyByKind();
		const bucketFolderMap = new Map<string, { label: string; ms: number }>();
		let bucketTotal = 0;
		for (const b of inPeriod) {
			const ms = overlapMs(b.startMs, b.endMs, spec.startMs, spec.endMs);
			if (ms <= 0) continue;
			bucketTotal += ms;
			bucketKind[b.record.kind] += ms;
			const cur = bucketFolderMap.get(b.folderKey) ?? { label: b.folderLabel, ms: 0 };
			cur.ms += ms;
			bucketFolderMap.set(b.folderKey, cur);
		}
		const byFolder: StudyBucketSegment[] = [...bucketFolderMap.entries()]
			.map(([key, value]) => ({ key, label: value.label, ms: value.ms }))
			.sort((a, b) => b.ms - a.ms || a.label.localeCompare(b.label));
		return {
			key: spec.key,
			label: spec.label,
			shortLabel: spec.shortLabel,
			startIso: new Date(spec.startMs).toISOString(),
			endIso: new Date(spec.endMs).toISOString(),
			totalMs: bucketTotal,
			byKind: bucketKind,
			byFolder,
		};
	});

	const blockCount = inPeriod.length;
	const activeDays = activeDaySet.size;
	const elapsedCalendarDays = Math.max(
		1,
		input.granularity === "day"
			? 1
			: bounds.calendarDays,
	);

	const timeOfDay: StudyTimeOfDayEntry[] = STUDY_TIME_OF_DAY_SLOTS.map((slot) => ({
		slot,
		totalMs: todTotals[slot].totalMs,
		blockCount: todTotals[slot].blockCount,
		avgBlockMs: todTotals[slot].blockCount > 0 ? Math.round(todTotals[slot].totalMs / todTotals[slot].blockCount) : 0,
	}));

	const byFolder = [...folderMap.values()].sort((a, b) => b.totalMs - a.totalMs || a.label.localeCompare(b.label));
	const bySession = [...sessionMap.values()].sort((a, b) => b.totalMs - a.totalMs || a.label.localeCompare(b.label));

	const blocksNewestFirst = inPeriod
		.map((b) => ({
			...b.record,
			// Expose live display names for cleaner UI without mutating stored snapshots.
			chatTitle: b.sessionLabel ?? b.record.chatTitle,
			folderName: b.folderKey === UNFILED_FOLDER_KEY ? null : b.folderLabel,
		}))
		.sort((a, b) => b.startedAt.localeCompare(a.startedAt));

	const heatmap = buildAnnualHeatmap(parsed, input.granularity, bounds.anchorDayKey, input.todayDayKey, input.settings);

	return {
		granularity: input.granularity,
		anchorDayKey: bounds.anchorDayKey,
		todayDayKey: input.todayDayKey,
		periodStartIso: new Date(bounds.startMs).toISOString(),
		periodEndIso: new Date(bounds.endMs).toISOString(),
		summary: {
			totalMs,
			previousTotalMs,
			deltaMs: previousTotalMs === null ? null : totalMs - previousTotalMs,
			activeDays,
			calendarDays: elapsedCalendarDays,
			avgPerActiveDayMs: activeDays > 0 ? Math.round(totalMs / activeDays) : 0,
			avgPerCalendarDayMs: Math.round(totalMs / elapsedCalendarDays),
			blockCount,
			avgBlockMs: blockCount > 0 ? Math.round(totalMs / blockCount) : 0,
			longestBlockMs,
		},
		buckets,
		heatmap,
		timeOfDay,
		byKind,
		byFolder,
		bySession,
		activity: input.activity,
		blocks: blocksNewestFirst,
		meta: input.meta,
		settings: input.settings,
	};
}

/** Total recorded study milliseconds for one chat session (for StatsBar). */
export function sessionTotalMs(blocks: readonly StudyBlockRecord[], chatId: string): number {
	let sum = 0;
	for (const block of blocks) {
		if (block.chatId === chatId && Number.isFinite(block.durationMs) && block.durationMs > 0) {
			sum += block.durationMs;
		}
	}
	return sum;
}

/** Total recorded study milliseconds for the current study day. */
export function todayTotalMs(
	blocks: readonly StudyBlockRecord[],
	now: Date | number,
	dayStartHour: number,
): number {
	const todayKey = studyDayKey(now, dayStartHour);
	const startMs = studyDayStartMs(todayKey, dayStartHour);
	const endMs = studyDayStartMs(addCivilDays(todayKey, 1), dayStartHour);
	let sum = 0;
	for (const block of blocks) {
		const s = Date.parse(block.startedAt);
		const e = Date.parse(block.endedAt);
		if (Number.isFinite(s) && Number.isFinite(e) && e > s) {
			sum += overlapMs(s, e, startMs, endMs);
		}
	}
	return sum;
}

function csvEscape(value: string): string {
	if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
	return value;
}

export function serializeStudyBlocksCsv(blocks: readonly StudyBlockRecord[]): string {
	const header = ["id", "startedAt", "endedAt", "durationMinutes", "kind", "folderName", "chatTitle", "source", "note"];
	const sorted = [...blocks].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
	const lines = [header.join(",")];
	for (const b of sorted) {
		lines.push(
			[
				b.id,
				b.startedAt,
				b.endedAt,
				(b.durationMs / 60_000).toFixed(2),
				b.kind,
				b.folderName ?? "",
				b.chatTitle ?? "",
				b.source,
				b.note ?? "",
			]
				.map((cell) => csvEscape(String(cell)))
				.join(","),
		);
	}
	return `${lines.join("\n")}\n`;
}

export function serializeStudyBlocksJson(blocks: readonly StudyBlockRecord[]): string {
	const sorted = [...blocks].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
	return `${JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), blocks: sorted }, null, "\t")}\n`;
}

export { STUDY_KINDS };
