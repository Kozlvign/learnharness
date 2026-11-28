/**
 * Study-day calendar math (fork feature, docs/study-time.md).
 *
 * Uses local civil dates (noon-anchored when stepping days) so DST
 * transitions never duplicate or skip a study day. Hours before
 * `dayStartHour` (default 04:00) belong to the previous civil day.
 */
import type { StudyGranularity, StudyTimeOfDaySlot, StudyWeekStart } from "./contract.ts";

export interface StudyCalendarConfig {
	dayStartHour: number;
	weekStartsOn: StudyWeekStart;
}

export interface StudyBucketSpec {
	key: string;
	label: string;
	shortLabel: string;
	startMs: number;
	endMs: number;
}

export interface StudyPeriodBounds {
	granularity: StudyGranularity;
	anchorDayKey: string;
	startMs: number;
	endMs: number;
	prevStartMs: number | null;
	prevEndMs: number | null;
	calendarDays: number;
	buckets: StudyBucketSpec[];
}

const DAY_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function pad2(n: number): string {
	return String(n).padStart(2, "0");
}

export function formatCivilDate(year: number, month: number, day: number): string {
	return `${String(year).padStart(4, "0")}-${pad2(month)}-${pad2(day)}`;
}

export function parseDayKey(dayKey: string): { year: number; month: number; day: number } | null {
	const match = DAY_KEY_RE.exec(dayKey);
	if (!match) return null;
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	const check = new Date(year, month - 1, day, 12, 0, 0, 0);
	if (check.getFullYear() !== year || check.getMonth() + 1 !== month || check.getDate() !== day) return null;
	return { year, month, day };
}

export function toDate(value: Date | string | number): Date {
	return value instanceof Date ? value : new Date(value);
}

/** Study day key ("YYYY-MM-DD") for an instant in the local timezone. */
export function studyDayKey(value: Date | string | number, dayStartHour: number): string {
	const d = toDate(value);
	if (d.getHours() < dayStartHour) {
		const prev = new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1, 12, 0, 0, 0);
		return formatCivilDate(prev.getFullYear(), prev.getMonth() + 1, prev.getDate());
	}
	return formatCivilDate(d.getFullYear(), d.getMonth() + 1, d.getDate());
}

/** Exact local start timestamp (ms) of a study day. */
export function studyDayStartMs(dayKey: string, dayStartHour: number): number {
	const parts = parseDayKey(dayKey);
	if (!parts) return Date.now();
	return new Date(parts.year, parts.month - 1, parts.day, dayStartHour, 0, 0, 0).getTime();
}

export function addCivilDays(dayKey: string, delta: number): string {
	const parts = parseDayKey(dayKey);
	if (!parts) return dayKey;
	const d = new Date(parts.year, parts.month - 1, parts.day + delta, 12, 0, 0, 0);
	return formatCivilDate(d.getFullYear(), d.getMonth() + 1, d.getDate());
}

export function addCivilMonths(dayKey: string, delta: number): string {
	const parts = parseDayKey(dayKey);
	if (!parts) return dayKey;
	const targetMonthIndex = (parts.month - 1) + delta;
	const year = parts.year + Math.floor(targetMonthIndex / 12);
	const month = ((targetMonthIndex % 12) + 12) % 12 + 1;
	const lastDay = daysInMonth(year, month);
	return formatCivilDate(year, month, Math.min(parts.day, lastDay));
}

export function daysInMonth(year: number, month: number): number {
	return new Date(year, month, 0, 12, 0, 0, 0).getDate();
}

export function civilDayOfWeek(dayKey: string): number {
	const parts = parseDayKey(dayKey);
	if (!parts) return 0;
	return new Date(parts.year, parts.month - 1, parts.day, 12, 0, 0, 0).getDay(); // 0=Sun..6=Sat
}

export function startOfStudyWeek(dayKey: string, weekStartsOn: StudyWeekStart): string {
	const dow = civilDayOfWeek(dayKey);
	const offset = weekStartsOn === "monday" ? (dow + 6) % 7 : dow;
	return addCivilDays(dayKey, -offset);
}

/** Number of civil days between startKey (inclusive) and endKey (exclusive). */
export function diffCivilDays(startKey: string, endKey: string): number {
	const a = parseDayKey(startKey);
	const b = parseDayKey(endKey);
	if (!a || !b) return 0;
	const utcA = Date.UTC(a.year, a.month - 1, a.day);
	const utcB = Date.UTC(b.year, b.month - 1, b.day);
	return Math.round((utcB - utcA) / 86_400_000);
}

/** Overlap in milliseconds between two half-open intervals [aStart, aEnd) and [bStart, bEnd). */
export function overlapMs(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
	const start = Math.max(aStart, bStart);
	const end = Math.min(aEnd, bEnd);
	return end > start ? end - start : 0;
}

const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

export function monthShortName(month1Based: number): string {
	return MONTH_SHORT[month1Based - 1] ?? String(month1Based);
}

export function weekdayShortName(dayKey: string): string {
	return WEEKDAY_SHORT[civilDayOfWeek(dayKey)] ?? "";
}

/** Step an anchor day forward (+1) or backward (-1) by one period. */
export function stepAnchorDay(anchorDayKey: string, granularity: StudyGranularity, dir: -1 | 1): string {
	switch (granularity) {
		case "day":
			return addCivilDays(anchorDayKey, dir);
		case "week":
			return addCivilDays(anchorDayKey, dir * 7);
		case "month":
			return addCivilMonths(anchorDayKey, dir);
		case "year":
			return addCivilMonths(anchorDayKey, dir * 12);
		case "all":
			return anchorDayKey;
	}
}

/** Compute exact bounds, previous comparison bounds, and chart buckets for a period. */
export function periodRange(
	granularity: StudyGranularity,
	anchorDayKey: string,
	config: StudyCalendarConfig,
	options: { earliestDayKey?: string | null; todayDayKey?: string } = {},
): StudyPeriodBounds {
	const { dayStartHour, weekStartsOn } = config;
	const parsed = parseDayKey(anchorDayKey) ?? parseDayKey(studyDayKey(new Date(), dayStartHour))!;
	const safeAnchor = formatCivilDate(parsed.year, parsed.month, parsed.day);

	if (granularity === "day") {
		const startMs = studyDayStartMs(safeAnchor, dayStartHour);
		const nextDay = addCivilDays(safeAnchor, 1);
		const endMs = studyDayStartMs(nextDay, dayStartHour);
		const prevStartMs = studyDayStartMs(addCivilDays(safeAnchor, -1), dayStartHour);
		const buckets: StudyBucketSpec[] = [];
		for (let offset = 0; offset < 24; offset++) {
			const hour = (dayStartHour + offset) % 24;
			const bucketStart = new Date(parsed.year, parsed.month - 1, parsed.day, dayStartHour + offset, 0, 0, 0).getTime();
			const bucketEnd = new Date(parsed.year, parsed.month - 1, parsed.day, dayStartHour + offset + 1, 0, 0, 0).getTime();
			if (bucketStart >= endMs) break;
			const clippedEnd = Math.min(bucketEnd, endMs);
			const hLabel = `${pad2(hour)}:00`;
			buckets.push({
				key: `${safeAnchor}T${pad2(hour)}`,
				label: hLabel,
				shortLabel: offset % 3 === 0 ? `${pad2(hour)}h` : "",
				startMs: bucketStart,
				endMs: clippedEnd,
			});
		}
		return { granularity, anchorDayKey: safeAnchor, startMs, endMs, prevStartMs, prevEndMs: startMs, calendarDays: 1, buckets };
	}

	if (granularity === "week") {
		const weekStart = startOfStudyWeek(safeAnchor, weekStartsOn);
		const weekEnd = addCivilDays(weekStart, 7);
		const prevWeekStart = addCivilDays(weekStart, -7);
		const startMs = studyDayStartMs(weekStart, dayStartHour);
		const endMs = studyDayStartMs(weekEnd, dayStartHour);
		const prevStartMs = studyDayStartMs(prevWeekStart, dayStartHour);
		const buckets: StudyBucketSpec[] = [];
		for (let i = 0; i < 7; i++) {
			const dayKey = addCivilDays(weekStart, i);
			const nextKey = addCivilDays(dayKey, 1);
			const w = weekdayShortName(dayKey);
			const p = parseDayKey(dayKey)!;
			buckets.push({
				key: dayKey,
				label: `${w} ${pad2(p.day)}/${pad2(p.month)}`,
				shortLabel: w,
				startMs: studyDayStartMs(dayKey, dayStartHour),
				endMs: studyDayStartMs(nextKey, dayStartHour),
			});
		}
		return { granularity, anchorDayKey: safeAnchor, startMs, endMs, prevStartMs, prevEndMs: startMs, calendarDays: 7, buckets };
	}

	if (granularity === "month") {
		const firstDay = formatCivilDate(parsed.year, parsed.month, 1);
		const nextMonthFirst = addCivilMonths(firstDay, 1);
		const prevMonthFirst = addCivilMonths(firstDay, -1);
		const totalDays = daysInMonth(parsed.year, parsed.month);
		const startMs = studyDayStartMs(firstDay, dayStartHour);
		const endMs = studyDayStartMs(nextMonthFirst, dayStartHour);
		const prevStartMs = studyDayStartMs(prevMonthFirst, dayStartHour);
		const buckets: StudyBucketSpec[] = [];
		for (let day = 1; day <= totalDays; day++) {
			const dayKey = formatCivilDate(parsed.year, parsed.month, day);
			const nextKey = addCivilDays(dayKey, 1);
			buckets.push({
				key: dayKey,
				label: `${pad2(day)} ${monthShortName(parsed.month)}`,
				shortLabel: day === 1 || day % 5 === 0 || day === totalDays ? String(day) : "",
				startMs: studyDayStartMs(dayKey, dayStartHour),
				endMs: studyDayStartMs(nextKey, dayStartHour),
			});
		}
		return { granularity, anchorDayKey: safeAnchor, startMs, endMs, prevStartMs, prevEndMs: startMs, calendarDays: totalDays, buckets };
	}

	if (granularity === "year") {
		const firstDay = formatCivilDate(parsed.year, 1, 1);
		const nextYearFirst = formatCivilDate(parsed.year + 1, 1, 1);
		const prevYearFirst = formatCivilDate(parsed.year - 1, 1, 1);
		const startMs = studyDayStartMs(firstDay, dayStartHour);
		const endMs = studyDayStartMs(nextYearFirst, dayStartHour);
		const prevStartMs = studyDayStartMs(prevYearFirst, dayStartHour);
		const calendarDays = diffCivilDays(firstDay, nextYearFirst);
		const buckets: StudyBucketSpec[] = [];
		for (let month = 1; month <= 12; month++) {
			const mStart = formatCivilDate(parsed.year, month, 1);
			const mEnd = month === 12 ? nextYearFirst : formatCivilDate(parsed.year, month + 1, 1);
			buckets.push({
				key: `${parsed.year}-${pad2(month)}`,
				label: `${monthShortName(month)} ${parsed.year}`,
				shortLabel: monthShortName(month),
				startMs: studyDayStartMs(mStart, dayStartHour),
				endMs: studyDayStartMs(mEnd, dayStartHour),
			});
		}
		return { granularity, anchorDayKey: safeAnchor, startMs, endMs, prevStartMs, prevEndMs: startMs, calendarDays, buckets };
	}

	// "all"
	const todayKey = options.todayDayKey ?? safeAnchor;
	const earliestKey = options.earliestDayKey && options.earliestDayKey <= todayKey ? options.earliestDayKey : todayKey;
	const endDayExclusive = addCivilDays(todayKey, 1);
	const startMs = studyDayStartMs(earliestKey, dayStartHour);
	const endMs = studyDayStartMs(endDayExclusive, dayStartHour);
	const calendarDays = Math.max(1, diffCivilDays(earliestKey, endDayExclusive));
	const earliestParsed = parseDayKey(earliestKey)!;
	const todayParsed = parseDayKey(todayKey)!;
	const totalMonths = (todayParsed.year - earliestParsed.year) * 12 + (todayParsed.month - earliestParsed.month) + 1;
	const buckets: StudyBucketSpec[] = [];

	if (totalMonths <= 18) {
		for (let i = 0; i < totalMonths; i++) {
			const mStart = addCivilMonths(formatCivilDate(earliestParsed.year, earliestParsed.month, 1), i);
			const mEnd = addCivilMonths(mStart, 1);
			const mp = parseDayKey(mStart)!;
			buckets.push({
				key: `${mp.year}-${pad2(mp.month)}`,
				label: `${monthShortName(mp.month)} ${mp.year}`,
				shortLabel: totalMonths <= 12 || i % 2 === 0 ? monthShortName(mp.month) : "",
				startMs: studyDayStartMs(mStart, dayStartHour),
				endMs: studyDayStartMs(mEnd, dayStartHour),
			});
		}
	} else {
		for (let year = earliestParsed.year; year <= todayParsed.year; year++) {
			const yStart = formatCivilDate(year, 1, 1);
			const yEnd = formatCivilDate(year + 1, 1, 1);
			buckets.push({
				key: String(year),
				label: String(year),
				shortLabel: String(year),
				startMs: studyDayStartMs(yStart, dayStartHour),
				endMs: studyDayStartMs(yEnd, dayStartHour),
			});
		}
	}

	return {
		granularity,
		anchorDayKey: safeAnchor,
		startMs,
		endMs,
		prevStartMs: null,
		prevEndMs: null,
		calendarDays,
		buckets,
	};
}

/** Split an interval [startMs, endMs) across local time-of-day slots:
 *  lateNight (00–06), morning (06–12), afternoon (12–18), evening (18–24). */
export function splitByTimeOfDay(startMs: number, endMs: number): Record<StudyTimeOfDaySlot, number> {
	const totals: Record<StudyTimeOfDaySlot, number> = {
		morning: 0,
		afternoon: 0,
		evening: 0,
		lateNight: 0,
	};
	if (endMs <= startMs) return totals;

	const startDate = new Date(startMs);
	const endDate = new Date(endMs);
	let dayCursor = formatCivilDate(startDate.getFullYear(), startDate.getMonth() + 1, startDate.getDate());
	const lastCivilDay = formatCivilDate(endDate.getFullYear(), endDate.getMonth() + 1, endDate.getDate());

	// Guard against absurdly wide corrupt ranges (cap at 370 days per single block).
	for (let guard = 0; guard < 370 && dayCursor <= lastCivilDay; guard++) {
		const p = parseDayKey(dayCursor)!;
		const h0 = new Date(p.year, p.month - 1, p.day, 0, 0, 0, 0).getTime();
		const h6 = new Date(p.year, p.month - 1, p.day, 6, 0, 0, 0).getTime();
		const h12 = new Date(p.year, p.month - 1, p.day, 12, 0, 0, 0).getTime();
		const h18 = new Date(p.year, p.month - 1, p.day, 18, 0, 0, 0).getTime();
		const h24 = new Date(p.year, p.month - 1, p.day + 1, 0, 0, 0, 0).getTime();
		totals.lateNight += overlapMs(startMs, endMs, h0, h6);
		totals.morning += overlapMs(startMs, endMs, h6, h12);
		totals.afternoon += overlapMs(startMs, endMs, h12, h18);
		totals.evening += overlapMs(startMs, endMs, h18, h24);
		dayCursor = addCivilDays(dayCursor, 1);
	}
	return totals;
}
