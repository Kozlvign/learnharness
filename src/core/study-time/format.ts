/**
 * Human-readable duration formatting for study time (fork feature, docs/study-time.md).
 * Pure and browser-safe.
 */
import type { StudyDisplayMode } from "./contract.ts";

/** Calm duration label without seconds: "0m", "35m", "1h 12m", "12h 05m". */
export function formatStudyMinutes(ms: number): string {
	const safe = Math.max(0, Math.floor(ms / 1000));
	const totalMinutes = Math.floor(safe / 60);
	if (totalMinutes < 60) return `${totalMinutes}m`;
	const hours = Math.floor(totalMinutes / 60);
	const minutes = totalMinutes % 60;
	if (minutes === 0) return `${hours}h`;
	return `${hours}h ${String(minutes).padStart(2, "0")}m`;
}

/** Tabular clock with seconds: "04:32" or "1:12:05". */
export function formatStudyClock(ms: number): string {
	const totalSeconds = Math.max(0, Math.floor(ms / 1000));
	const hours = Math.floor(totalSeconds / 3600);
	const minutes = Math.floor((totalSeconds % 3600) / 60);
	const seconds = totalSeconds % 60;
	const mm = String(minutes).padStart(2, "0");
	const ss = String(seconds).padStart(2, "0");
	return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Pill display according to user's preference (`minutes` | `seconds` | `hidden`). */
export function formatTimerPillElapsed(ms: number, mode: StudyDisplayMode): string | null {
	if (mode === "hidden") return null;
	if (mode === "seconds") return formatStudyClock(ms);
	return formatStudyMinutes(ms);
}

/** Neutral delta vs previous period: "+1h 20m", "-30m", "0m". */
export function formatStudyDelta(deltaMs: number): string {
	if (Math.abs(deltaMs) < 60_000) return "0m";
	const sign = deltaMs > 0 ? "+" : "−";
	return `${sign}${formatStudyMinutes(Math.abs(deltaMs))}`;
}

/** Format an ISO timestamp as local HH:MM. */
export function formatLocalTime(iso: string): string {
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return "";
	return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
