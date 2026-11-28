// Fork: study time (docs/study-time.md). Pure domain tests: settings,
// study-day calendar math, interval splitting, analytics, heatmap, export.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	DEFAULT_STUDY_TIME_SETTINGS,
	computeStudyStats,
	formatStudyClock,
	formatStudyDelta,
	formatStudyMinutes,
	formatTimerPillElapsed,
	heatmapLevel,
	parseStudyTimeSettings,
	periodRange,
	serializeStudyBlocksCsv,
	serializeStudyBlocksJson,
	sessionTotalMs,
	splitByTimeOfDay,
	stepAnchorDay,
	studyDayKey,
	todayTotalMs,
	type StudyBlockRecord,
} from "../src/core/index.ts";

function localIso(year: number, month: number, day: number, hour: number, minute = 0, second = 0): string {
	return new Date(year, month - 1, day, hour, minute, second, 0).toISOString();
}

function makeBlock(over: Partial<StudyBlockRecord> & { startedAt: string; endedAt: string }): StudyBlockRecord {
	const startMs = Date.parse(over.startedAt);
	const endMs = Date.parse(over.endedAt);
	return {
		id: over.id ?? `stb_${Math.random().toString(36).slice(2, 8)}`,
		startedAt: over.startedAt,
		endedAt: over.endedAt,
		durationMs: endMs - startMs,
		kind: over.kind ?? "teach",
		chatId: over.chatId ?? null,
		chatTitle: over.chatTitle ?? null,
		folderId: over.folderId ?? null,
		folderName: over.folderName ?? null,
		source: over.source ?? "timer",
		...(over.note ? { note: over.note } : {}),
		createdAt: over.createdAt ?? over.startedAt,
		updatedAt: over.updatedAt ?? over.endedAt,
	};
}

describe("study-time settings", () => {
	it("returns safe calm defaults (minutes display, sound off, 04:00 day start, Monday week)", () => {
		const s = parseStudyTimeSettings(null);
		assert.deepEqual(s, DEFAULT_STUDY_TIME_SETTINGS);
		assert.equal(s.displayMode, "minutes");
		assert.equal(s.soundEnabled, false);
		assert.equal(s.dayStartHour, 4);
		assert.equal(s.weekStartsOn, "monday");
		assert.equal(s.awayThresholdMinutes, 3);
		assert.equal(s.idleThresholdMinutes, 5);
		assert.equal(s.minBlockSeconds, 60);
	});

	it("clamps out-of-range values and ignores unknown enum values", () => {
		const s = parseStudyTimeSettings({
			dayStartHour: 15,
			awayThresholdMinutes: 0,
			idleThresholdMinutes: 999,
			minBlockSeconds: 2,
			defaultSoftGoalMinutes: 500,
			displayMode: "neon",
			weekStartsOn: "friday",
			soundEnabled: true,
		});
		assert.equal(s.dayStartHour, 6);
		assert.equal(s.awayThresholdMinutes, 1);
		assert.equal(s.idleThresholdMinutes, 60);
		assert.equal(s.minBlockSeconds, 10);
		assert.equal(s.defaultSoftGoalMinutes, 240);
		assert.equal(s.displayMode, "minutes");
		assert.equal(s.weekStartsOn, "monday");
		assert.equal(s.soundEnabled, true);
	});
});

describe("study-time calendar", () => {
	it("assigns late-night hours before dayStartHour to the previous study day, including year rollover", () => {
		assert.equal(studyDayKey(localIso(2026, 1, 1, 2, 30), 4), "2025-12-31");
		assert.equal(studyDayKey(localIso(2026, 1, 1, 3, 59), 4), "2025-12-31");
		assert.equal(studyDayKey(localIso(2026, 1, 1, 4, 0), 4), "2026-01-01");
		assert.equal(studyDayKey(localIso(2026, 1, 1, 2, 30), 0), "2026-01-01");
	});

	it("builds Monday-start vs Sunday-start week buckets and steps periods cleanly", () => {
		// 2026-11-28 is a Saturday.
		const monWeek = periodRange("week", "2026-11-28", { dayStartHour: 4, weekStartsOn: "monday" });
		assert.equal(monWeek.buckets.length, 7);
		assert.equal(monWeek.buckets[0]!.key, "2026-11-23"); // Mon
		assert.equal(monWeek.buckets[6]!.key, "2026-11-29"); // Sun

		const sunWeek = periodRange("week", "2026-11-28", { dayStartHour: 4, weekStartsOn: "sunday" });
		assert.equal(sunWeek.buckets[0]!.key, "2026-11-22"); // Sun
		assert.equal(sunWeek.buckets[6]!.key, "2026-11-28"); // Sat

		assert.equal(stepAnchorDay("2026-03-31", "month", -1), "2026-02-28");
		assert.equal(stepAnchorDay("2026-11-28", "year", -1), "2025-11-28");
	});

	it("splits intervals across time-of-day boundaries accurately", () => {
		// 11:30 to 12:45 = 30m morning + 45m afternoon
		const start = Date.parse(localIso(2026, 11, 28, 11, 30));
		const end = Date.parse(localIso(2026, 11, 28, 12, 45));
		const slots = splitByTimeOfDay(start, end);
		assert.equal(slots.morning, 30 * 60_000);
		assert.equal(slots.afternoon, 45 * 60_000);
		assert.equal(slots.evening, 0);
		assert.equal(slots.lateNight, 0);
	});
});

describe("study-time analytics & export", () => {
	it("splits blocks across the 04:00 study day boundary and aggregates all breakdowns", () => {
		const settings = DEFAULT_STUDY_TIME_SETTINGS;
		const blocks: StudyBlockRecord[] = [
			// Previous week: 1h
			makeBlock({
				id: "b_prev",
				startedAt: localIso(2026, 11, 18, 10, 0),
				endedAt: localIso(2026, 11, 18, 11, 0),
				kind: "teach",
				chatId: "chat_calc",
				chatTitle: "Old Calc Title",
				folderId: "f_math",
				folderName: "Old Math",
			}),
			// Crosses 04:00 boundary from Nov 24 (03:30–04:00 = 30m on Nov 23 study day) to Nov 24 (04:00–04:20 = 20m on Nov 24 study day)
			makeBlock({
				id: "b_cross",
				startedAt: localIso(2026, 11, 24, 3, 30),
				endedAt: localIso(2026, 11, 24, 4, 20),
				kind: "teach",
				chatId: "chat_calc",
				chatTitle: "Old Calc Title",
				folderId: "f_math",
				folderName: "Old Math",
			}),
			// Deleted session (not in liveSessions) — must keep its snapshot name!
			makeBlock({
				id: "b_deleted",
				startedAt: localIso(2026, 11, 25, 14, 0),
				endedAt: localIso(2026, 11, 25, 14, 40),
				kind: "practice",
				chatId: "chat_gone",
				chatTitle: "Deleted Practice",
				folderId: "f_gone",
				folderName: "Deleted Folder",
				note: 'Solved "hard", tricky problems',
			}),
		];

		const stats = computeStudyStats({
			blocks,
			granularity: "week",
			anchorDayKey: "2026-11-28",
			todayDayKey: "2026-11-28",
			settings,
			activity: { problemsConcluded: 4, problemsSolved: 3, propositionsAdded: 6, ankiCardsCreated: 2 },
			meta: { folders: [{ id: "f_math", name: "Mathematics" }], sessions: [] },
			liveFolders: new Map([["f_math", "Mathematics"]]),
			liveSessions: new Map([["chat_calc", { title: "Calculus", kind: "teach", folderId: "f_math" }]]),
		});

		// Week total: 50m + 40m = 90m; previous week: 60m → delta +30m
		assert.equal(stats.summary.totalMs, 90 * 60_000);
		assert.equal(stats.summary.previousTotalMs, 60 * 60_000);
		assert.equal(stats.summary.deltaMs, 30 * 60_000);
		assert.equal(stats.summary.activeDays, 3); // Nov 23, Nov 24, Nov 25

		// Verify exact split across Nov 23 (30m) and Nov 24 (20m)
		const b23 = stats.buckets.find((b) => b.key === "2026-11-23");
		const b24 = stats.buckets.find((b) => b.key === "2026-11-24");
		assert.equal(b23?.totalMs, 30 * 60_000);
		assert.equal(b24?.totalMs, 20 * 60_000);

		// Live rename applied to surviving session/folder; deleted keeps snapshot
		assert.equal(stats.byFolder.find((f) => f.key === "f_math")?.label, "Mathematics");
		assert.equal(stats.byFolder.find((f) => f.key === "f_gone")?.label, "Deleted Folder");
		assert.equal(stats.bySession.find((s) => s.key === "chat_calc")?.label, "Calculus");
		assert.equal(stats.bySession.find((s) => s.key === "chat_calc")?.exists, true);
		assert.equal(stats.bySession.find((s) => s.key === "chat_gone")?.label, "Deleted Practice");
		assert.equal(stats.bySession.find((s) => s.key === "chat_gone")?.exists, false);

		// Session & today helpers
		assert.equal(sessionTotalMs(blocks, "chat_calc"), 110 * 60_000);
		assert.equal(todayTotalMs(blocks, Date.parse(localIso(2026, 11, 25, 16, 0)), 4), 40 * 60_000);

		// CSV escaping & JSON export
		const csv = serializeStudyBlocksCsv(blocks);
		assert.match(csv, /^id,startedAt,endedAt,durationMinutes,kind,folderName,chatTitle,source,note/);
		assert.match(csv, /"Solved ""hard"", tricky problems"/);
		const parsedJson = JSON.parse(serializeStudyBlocksJson(blocks)) as { version: number; blocks: StudyBlockRecord[] };
		assert.equal(parsedJson.version, 1);
		assert.equal(parsedJson.blocks.length, 3);
	});

	it("formats durations cleanly across display modes and heatmap intensity levels", () => {
		assert.equal(formatStudyMinutes(0), "0m");
		assert.equal(formatStudyMinutes(35 * 60_000), "35m");
		assert.equal(formatStudyMinutes(60 * 60_000), "1h");
		assert.equal(formatStudyMinutes(72 * 60_000), "1h 12m");
		assert.equal(formatStudyClock(72 * 60_000 + 5000), "1:12:05");
		assert.equal(formatTimerPillElapsed(35 * 60_000 + 12_000, "minutes"), "35m");
		assert.equal(formatTimerPillElapsed(35 * 60_000 + 12_000, "seconds"), "35:12");
		assert.equal(formatTimerPillElapsed(35 * 60_000 + 12_000, "hidden"), null);
		assert.equal(formatStudyDelta(80 * 60_000), "+1h 20m");
		assert.equal(formatStudyDelta(-30 * 60_000), "−30m");
		assert.equal(heatmapLevel(0), 0);
		assert.equal(heatmapLevel(15 * 60_000), 1);
		assert.equal(heatmapLevel(60 * 60_000), 2);
		assert.equal(heatmapLevel(120 * 60_000), 3);
		assert.equal(heatmapLevel(240 * 60_000), 4);
	});
});
