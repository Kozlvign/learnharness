"use client";
/**
 * Study Time Statistics modal (fork feature, docs/study-time.md).
 *
 * Opens via HostDialog over the active screen (preserving session scroll,
 * drafts, and side panel demos; Escape closes). Organized into 3 clean tabs
 * with clear visual hierarchy and zero punitive gamification:
 *   - Overview: factual summary, stackable bar chart, subjects/sessions, period activity
 *   - Patterns: annual calendar heatmap + time-of-day distribution
 *   - Log: manual entry, inline edit/delete, CSV/JSON export
 */
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import Link from "next/link";
import {
	ChevronLeftIcon,
	ChevronRightIcon,
	DownloadIcon,
	PencilIcon,
	PlusIcon,
	SettingsIcon,
	Trash2Icon,
	XIcon,
} from "lucide-react";
import {
	STUDY_GRANULARITIES,
	STUDY_KINDS,
	formatLocalTime,
	formatStudyDelta,
	formatStudyMinutes,
	monthShortName,
	parseDayKey,
	stepAnchorDay,
	studyDayKey,
	type StudyBlockRecord,
	type StudyChartBucket,
	type StudyGranularity,
	type StudyKind,
	type StudyTimeOfDaySlot,
	type StudyTimeStatsResponse,
} from "@/src/core";
import { cn } from "@/lib/utils";
import { HostDialog } from "@/components/host-dialog";
import { Hint } from "@/components/ui/hint";
import { useServerEvent } from "@/components/server-events";
import { useSettingsDialog } from "@/components/settings/settings-dialog";
import { createManualBlockApi, deleteStudyBlockApi, fetchStudyTimeStats, updateStudyBlockApi } from "./api";
import { useOptionalStudyTime } from "./study-time-provider";

type StatsTab = "overview" | "patterns" | "log";
type StackMode = "kind" | "folder";

const GRANULARITY_LABELS: Record<StudyGranularity, string> = {
	day: "Day",
	week: "Week",
	month: "Month",
	year: "Year",
	all: "All",
};

const KIND_LABELS: Record<StudyKind, string> = {
	teach: "Teaching",
	practice: "Practice",
	flashcards: "Flashcards",
	questions: "Questions",
	general: "General",
};

const KIND_COLORS: Record<StudyKind, string> = {
	teach: "var(--primary)",
	practice: "var(--lh-success)",
	flashcards: "var(--lh-warning)",
	questions: "#bb9af7",
	general: "var(--muted-foreground)",
};

const FOLDER_PALETTE = [
	"#7aa2f7",
	"#9ece6a",
	"#e0af68",
	"#bb9af7",
	"#7dcfff",
	"#f7768e",
	"#73daca",
	"#ff9e64",
] as const;

function folderColor(index: number): string {
	return FOLDER_PALETTE[index % FOLDER_PALETTE.length]!;
}

const TIME_OF_DAY_LABELS: Record<StudyTimeOfDaySlot, { label: string; hours: string }> = {
	morning: { label: "Morning", hours: "06:00 – 12:00" },
	afternoon: { label: "Afternoon", hours: "12:00 – 18:00" },
	evening: { label: "Evening", hours: "18:00 – 00:00" },
	lateNight: { label: "Late night", hours: "00:00 – 06:00" },
};

function formatPeriodHeading(granularity: StudyGranularity, anchorDayKey: string, stats: StudyTimeStatsResponse | null): string {
	const p = parseDayKey(anchorDayKey);
	if (!p) return anchorDayKey;
	if (granularity === "day") return `${String(p.day).padStart(2, "0")} ${monthShortName(p.month)} ${p.year}`;
	if (granularity === "week") {
		if (stats && stats.buckets.length >= 2) {
			return `${stats.buckets[0]!.label} – ${stats.buckets[stats.buckets.length - 1]!.label}`;
		}
		return `Week of ${anchorDayKey}`;
	}
	if (granularity === "month") return `${monthShortName(p.month)} ${p.year}`;
	if (granularity === "year") return String(p.year);
	return "All time";
}

function localDateTimeInputs(iso: string): { date: string; time: string } {
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return { date: "", time: "09:00" };
	const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
	const time = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
	return { date, time };
}

function buildIsoFromLocal(dateStr: string, timeStr: string): string | null {
	const dp = parseDayKey(dateStr);
	const m = /^(\d{2}):(\d{2})$/.exec(timeStr);
	if (!dp || !m) return null;
	const d = new Date(dp.year, dp.month - 1, dp.day, Number(m[1]), Number(m[2]), 0, 0);
	return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// ─── SVG Bar Chart ───────────────────────────────────────────────────────────

function StudyBarChart({
	buckets,
	stackMode,
	folderColorMap,
}: {
	buckets: readonly StudyChartBucket[];
	stackMode: StackMode;
	folderColorMap: ReadonlyMap<string, string>;
}) {
	const [hovered, setHovered] = useState<number | null>(null);
	const maxMs = Math.max(60_000, ...buckets.map((b) => b.totalMs));
	const width = 760;
	const height = 180;
	const padLeft = 42;
	const padRight = 10;
	const padTop = 14;
	const padBottom = 26;
	const plotW = width - padLeft - padRight;
	const plotH = height - padTop - padBottom;
	const slotW = buckets.length > 0 ? plotW / buckets.length : plotW;
	const barW = Math.max(4, Math.min(34, slotW * 0.66));

	const yTicks = [0, 0.5, 1];
	const activeBucket = hovered !== null ? buckets[hovered] : null;

	return (
		<div className="relative" data-testid="study-bar-chart">
			<div className="mb-1.5 flex h-5 items-center justify-between text-xs text-muted-foreground">
				{activeBucket ? (
					<span className="font-ui text-foreground tabular-nums">
						{activeBucket.label}: <strong>{formatStudyMinutes(activeBucket.totalMs)}</strong>
						{stackMode === "kind" && activeBucket.totalMs > 0 && (
							<span className="ml-2 text-muted-foreground">
								{STUDY_KINDS.filter((k) => activeBucket.byKind[k] > 0)
									.map((k) => `${KIND_LABELS[k]} ${formatStudyMinutes(activeBucket.byKind[k])}`)
									.join(" · ")}
							</span>
						)}
						{stackMode === "folder" && activeBucket.byFolder.length > 0 && (
							<span className="ml-2 text-muted-foreground" data-lh-i18n="off">
								{activeBucket.byFolder
									.slice(0, 3)
									.map((seg) => `${seg.label} ${formatStudyMinutes(seg.ms)}`)
									.join(" · ")}
							</span>
						)}
					</span>
				) : (
					<span>Hover a bar for details</span>
				)}
			</div>

			<svg viewBox={`0 0 ${width} ${height}`} className="h-44 w-full select-none" role="img" aria-label="Study time chart">
				{yTicks.map((ratio) => {
					const y = padTop + plotH * (1 - ratio);
					return (
						<g key={ratio}>
							<line
								x1={padLeft}
								x2={width - padRight}
								y1={y}
								y2={y}
								stroke="currentColor"
								strokeOpacity={ratio === 0 ? 0.25 : 0.1}
								strokeWidth={1}
							/>
							<text
								x={padLeft - 6}
								y={y + 3}
								textAnchor="end"
								className="fill-muted-foreground font-ui text-[10px]"
							>
								{formatStudyMinutes(maxMs * ratio)}
							</text>
						</g>
					);
				})}

				{buckets.map((bucket, idx) => {
					const cx = padLeft + slotW * idx + slotW / 2;
					const x = cx - barW / 2;
					const segments: Array<{ key: string; ms: number; color: string }> =
						stackMode === "kind"
							? STUDY_KINDS.filter((k) => bucket.byKind[k] > 0).map((k) => ({
									key: k,
									ms: bucket.byKind[k],
									color: KIND_COLORS[k],
								}))
							: bucket.byFolder.map((seg) => ({
									key: seg.key,
									ms: seg.ms,
									color: folderColorMap.get(seg.key) ?? "var(--primary)",
								}));

					let yCursor = padTop + plotH;
					return (
						<g
							key={bucket.key}
							onMouseEnter={() => setHovered(idx)}
							onMouseLeave={() => setHovered((cur) => (cur === idx ? null : cur))}
							className="cursor-default"
						>
							<rect
								x={padLeft + slotW * idx}
								y={padTop}
								width={slotW}
								height={plotH}
								fill={hovered === idx ? "var(--accent)" : "transparent"}
								fillOpacity={hovered === idx ? 0.35 : 0}
								rx={3}
							/>
							{segments.map((seg) => {
								const h = Math.max(1.5, (seg.ms / maxMs) * plotH);
								yCursor -= h;
								return (
									<rect
										key={seg.key}
										x={x}
										y={yCursor}
										width={barW}
										height={h}
										fill={seg.color}
										fillOpacity={hovered === idx ? 1 : 0.82}
										rx={1.5}
									/>
								);
							})}
							{bucket.shortLabel && (
								<text
									x={cx}
									y={height - 6}
									textAnchor="middle"
									className="fill-muted-foreground font-ui text-[10px]"
								>
									{bucket.shortLabel}
								</text>
							)}
						</g>
					);
				})}
			</svg>
		</div>
	);
}

// ─── SVG Annual Heatmap ──────────────────────────────────────────────────────

const HEATMAP_OPACITY = [0.06, 0.28, 0.5, 0.74, 0.96] as const;

function StudyHeatmap({
	heatmap,
	weekStartsOn,
}: {
	heatmap: StudyTimeStatsResponse["heatmap"];
	weekStartsOn: "monday" | "sunday";
}) {
	const [hoveredCell, setHoveredCell] = useState<StudyTimeStatsResponse["heatmap"]["cells"][number] | null>(null);
	const weeksCount = Math.ceil(heatmap.cells.length / 7);
	const cellSize = 11;
	const gap = 3;
	const step = cellSize + gap;
	const leftPad = 28;
	const topPad = 18;
	const width = leftPad + weeksCount * step + 4;
	const height = topPad + 7 * step + 4;

	const rowLabels = weekStartsOn === "monday" ? ["Mon", "", "Wed", "", "Fri", "", ""] : ["Sun", "", "Tue", "", "Thu", "", ""];

	const monthMarkers = useMemo(() => {
		const markers: Array<{ col: number; label: string }> = [];
		let lastMonth = -1;
		for (let col = 0; col < weeksCount; col++) {
			const cell = heatmap.cells[col * 7];
			if (!cell) continue;
			const p = parseDayKey(cell.dayKey);
			if (p && p.month !== lastMonth) {
				lastMonth = p.month;
				markers.push({ col, label: monthShortName(p.month) });
			}
		}
		return markers;
	}, [heatmap.cells, weeksCount]);

	return (
		<div data-testid="study-heatmap">
			<div className="mb-2 flex h-5 items-center justify-between text-xs text-muted-foreground">
				<span>
					{hoveredCell ? (
						<span className="font-ui text-foreground tabular-nums">
							{hoveredCell.dayKey}: <strong>{formatStudyMinutes(hoveredCell.totalMs)}</strong>
							{hoveredCell.topFolderName && (
								<span className="ml-2 text-muted-foreground" data-lh-i18n="off">
									· {hoveredCell.topFolderName}
								</span>
							)}
						</span>
					) : heatmap.year ? (
						`Calendar year ${heatmap.year}`
					) : (
						"Last 12 months"
					)}
				</span>
				<span className="flex items-center gap-1 text-[11px]">
					<span>Less</span>
					{HEATMAP_OPACITY.map((opacity, i) => (
						<span
							key={i}
							aria-hidden="true"
							className="inline-block size-2.5 rounded-[2px] bg-primary"
							style={{ opacity }}
						/>
					))}
					<span>More</span>
				</span>
			</div>

			<div className="overflow-x-auto">
				<svg viewBox={`0 0 ${width} ${height}`} className="h-32 w-full min-w-[680px] select-none" role="img" aria-label="Annual study heatmap">
					{monthMarkers.map((m) => (
						<text
							key={`${m.col}-${m.label}`}
							x={leftPad + m.col * step}
							y={11}
							className="fill-muted-foreground font-ui text-[10px]"
						>
							{m.label}
						</text>
					))}
					{rowLabels.map((label, row) =>
						label ? (
							<text
								key={row}
								x={0}
								y={topPad + row * step + cellSize - 2}
								className="fill-muted-foreground font-ui text-[10px]"
							>
								{label}
							</text>
						) : null,
					)}
					{heatmap.cells.map((cell, index) => {
						const col = Math.floor(index / 7);
						const row = index % 7;
						if (!cell.inRange) return null;
						return (
							<rect
								key={cell.dayKey}
								x={leftPad + col * step}
								y={topPad + row * step}
								width={cellSize}
								height={cellSize}
								rx={2}
								fill="var(--primary)"
								fillOpacity={HEATMAP_OPACITY[cell.level]}
								onMouseEnter={() => setHoveredCell(cell)}
								onMouseLeave={() => setHoveredCell((cur) => (cur?.dayKey === cell.dayKey ? null : cur))}
							/>
						);
					})}
				</svg>
			</div>
		</div>
	);
}

// ─── Pure Dialog Body (SSR-testable) ─────────────────────────────────────────

export interface StudyStatsDialogBodyProps {
	stats: StudyTimeStatsResponse | null;
	loading: boolean;
	error: string | null;
	granularity: StudyGranularity;
	anchorDayKey: string;
	tab: StatsTab;
	stackMode: StackMode;
	onGranularityChange: (g: StudyGranularity) => void;
	onStepPeriod: (dir: -1 | 1) => void;
	onJumpToday: () => void;
	onTabChange: (tab: StatsTab) => void;
	onStackModeChange: (mode: StackMode) => void;
	onOpenSettings: () => void;
	onClose: () => void;
	onCreateManual: (input: {
		startedAt: string;
		endedAt: string;
		kind: StudyKind;
		chatId: string | null;
		folderId: string | null;
		note: string;
	}) => Promise<void>;
	onUpdateBlock: (
		id: string,
		patch: {
			startedAt: string;
			endedAt: string;
			kind: StudyKind;
			chatId: string | null;
			folderId: string | null;
			note: string;
		},
	) => Promise<void>;
	onDeleteBlock: (id: string) => Promise<void>;
}

export function StudyStatsDialogBody({
	stats,
	loading,
	error,
	granularity,
	anchorDayKey,
	tab,
	stackMode,
	onGranularityChange,
	onStepPeriod,
	onJumpToday,
	onTabChange,
	onStackModeChange,
	onOpenSettings,
	onClose,
	onCreateManual,
	onUpdateBlock,
	onDeleteBlock,
}: StudyStatsDialogBodyProps) {
	const [addingManual, setAddingManual] = useState(false);
	const [formError, setFormError] = useState<string | null>(null);
	const [manualDate, setManualDate] = useState(() => anchorDayKey);
	const [manualStart, setManualStart] = useState("09:00");
	const [manualDuration, setManualDuration] = useState("30");
	const [manualKind, setManualKind] = useState<StudyKind>("teach");
	const [manualFolderId, setManualFolderId] = useState("");
	const [manualChatId, setManualChatId] = useState("");
	const [manualNote, setManualNote] = useState("");

	const [editingId, setEditingId] = useState<string | null>(null);
	const [editDate, setEditDate] = useState("");
	const [editStart, setEditStart] = useState("09:00");
	const [editDuration, setEditDuration] = useState("30");
	const [editKind, setEditKind] = useState<StudyKind>("teach");
	const [editFolderId, setEditFolderId] = useState("");
	const [editNote, setEditNote] = useState("");
	const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

	useEffect(() => {
		setManualDate(anchorDayKey);
	}, [anchorDayKey]);

	const folderColorMap = useMemo(() => {
		const map = new Map<string, string>();
		(stats?.byFolder ?? []).forEach((item, idx) => map.set(item.key, folderColor(idx)));
		return map;
	}, [stats?.byFolder]);

	const beginEdit = (block: StudyBlockRecord) => {
		const { date, time } = localDateTimeInputs(block.startedAt);
		setEditingId(block.id);
		setEditDate(date);
		setEditStart(time);
		setEditDuration(String(Math.max(1, Math.round(block.durationMs / 60_000))));
		setEditKind(block.kind);
		setEditFolderId(block.folderId ?? "");
		setEditNote(block.note ?? "");
		setFormError(null);
	};

	const submitManual = async (e: React.FormEvent) => {
		e.preventDefault();
		setFormError(null);
		const startIso = buildIsoFromLocal(manualDate, manualStart);
		const mins = Number(manualDuration);
		if (!startIso || !Number.isFinite(mins) || mins < 1) {
			setFormError("Enter a valid date, start time, and duration (at least 1 minute).");
			return;
		}
		const endIso = new Date(Date.parse(startIso) + Math.round(mins) * 60_000).toISOString();
		try {
			await onCreateManual({
				startedAt: startIso,
				endedAt: endIso,
				kind: manualKind,
				chatId: manualChatId || null,
				folderId: manualChatId ? null : (manualFolderId || null),
				note: manualNote.trim(),
			});
			setAddingManual(false);
			setManualNote("");
		} catch (err) {
			setFormError(err instanceof Error ? err.message : "Could not save study block.");
		}
	};

	const submitEdit = async (e: React.FormEvent, block: StudyBlockRecord) => {
		e.preventDefault();
		setFormError(null);
		const startIso = buildIsoFromLocal(editDate, editStart);
		const mins = Number(editDuration);
		if (!startIso || !Number.isFinite(mins) || mins < 1) {
			setFormError("Enter a valid date, start time, and duration.");
			return;
		}
		const endIso = new Date(Date.parse(startIso) + Math.round(mins) * 60_000).toISOString();
		try {
			await onUpdateBlock(block.id, {
				startedAt: startIso,
				endedAt: endIso,
				kind: editKind,
				chatId: block.chatId,
				folderId: editFolderId || null,
				note: editNote.trim(),
			});
			setEditingId(null);
		} catch (err) {
			setFormError(err instanceof Error ? err.message : "Could not update study block.");
		}
	};

	const triggerExport = (format: "csv" | "json") => {
		const a = document.createElement("a");
		a.href = `/api/study-time/export?format=${format}`;
		a.download = "";
		document.body.appendChild(a);
		a.click();
		a.remove();
	};

	const isCurrentPeriod = stats ? anchorDayKey === stats.todayDayKey : true;

	return (
		<div
			tabIndex={-1}
			role="dialog"
			aria-modal="true"
			aria-label="Study time statistics"
			data-testid="study-stats-dialog"
			className="settings-dialog-pop flex h-[680px] max-h-[88vh] w-[960px] max-w-[92vw] flex-col overflow-hidden rounded-md border border-border bg-card shadow-xl"
			onClick={(e) => e.stopPropagation()}
		>
			{/* Header */}
			<header className="flex h-15 shrink-0 items-center gap-3 border-b border-border px-5">
				<h2 className="font-title text-2xl tracking-tight">Study time</h2>

				{/* Period granularity switcher */}
				<div
					role="tablist"
					aria-label="Period"
					className="ml-2 flex items-center gap-0.5 rounded-md border border-border/60 bg-background p-0.5"
				>
					{STUDY_GRANULARITIES.map((g) => (
						<button
							key={g}
							type="button"
							role="tab"
							aria-selected={granularity === g}
							data-testid={`study-granularity-${g}`}
							onClick={() => onGranularityChange(g)}
							className={cn(
								"rounded-sm px-2.5 py-1 font-ui text-xs transition-colors",
								granularity === g
									? "bg-accent text-foreground"
									: "text-muted-foreground hover:text-foreground",
							)}
						>
							{GRANULARITY_LABELS[g]}
						</button>
					))}
				</div>

				{/* Period navigation */}
				{granularity !== "all" && (
					<div className="flex items-center gap-1 font-ui text-xs">
						<button
							type="button"
							aria-label="Previous period"
							data-testid="study-period-prev"
							onClick={() => onStepPeriod(-1)}
							className="flex size-7 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
						>
							<ChevronLeftIcon className="size-4" />
						</button>
						<span className="min-w-28 text-center text-foreground tabular-nums" data-testid="study-period-label">
							{formatPeriodHeading(granularity, anchorDayKey, stats)}
						</span>
						<button
							type="button"
							aria-label="Next period"
							data-testid="study-period-next"
							disabled={isCurrentPeriod}
							onClick={() => onStepPeriod(1)}
							className="flex size-7 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-35"
						>
							<ChevronRightIcon className="size-4" />
						</button>
						{!isCurrentPeriod && (
							<button
								type="button"
								onClick={onJumpToday}
								className="rounded-sm border border-border/70 px-2 py-1 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
							>
								Today
							</button>
						)}
					</div>
				)}

				<div className="ml-auto flex items-center gap-1">
					<Hint label="Study time settings" side="bottom">
						<button
							type="button"
							aria-label="Study time settings"
							data-testid="study-stats-open-settings"
							onClick={onOpenSettings}
							className="flex size-7 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
						>
							<SettingsIcon className="size-4" />
						</button>
					</Hint>
					<Hint label="Close" binding="escape" side="left">
						<button
							type="button"
							aria-label="Close study time statistics"
							data-testid="study-stats-close"
							onClick={onClose}
							className="flex size-7 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
						>
							<XIcon className="size-4" />
						</button>
					</Hint>
				</div>
			</header>

			{/* Clean 3-tab bar — keeps each view calm and focused */}
			<div className="flex shrink-0 items-center justify-between border-b border-border/70 px-5">
				<div className="flex items-center gap-1" role="tablist" aria-label="Statistics views">
					{(
						[
							{ id: "overview", label: "Overview" },
							{ id: "patterns", label: "Patterns" },
							{ id: "log", label: "History" },
						] as const
					).map((t) => (
						<button
							key={t.id}
							type="button"
							role="tab"
							aria-selected={tab === t.id}
							data-testid={`study-tab-${t.id}`}
							onClick={() => onTabChange(t.id)}
							className={cn(
								"border-b-2 px-3 py-2.5 font-ui text-xs uppercase tracking-wider transition-colors",
								tab === t.id
									? "border-primary text-foreground"
									: "border-transparent text-muted-foreground hover:text-foreground",
							)}
						>
							{t.label}
						</button>
					))}
				</div>

				{tab === "overview" && (
					<div className="flex items-center gap-1 text-xs">
						<span className="text-muted-foreground">Group bars by</span>
						{(["kind", "folder"] as const).map((m) => (
							<button
								key={m}
								type="button"
								data-testid={`study-stack-${m}`}
								onClick={() => onStackModeChange(m)}
								className={cn(
									"rounded-sm px-2 py-0.5 font-ui text-[11px] transition-colors",
									stackMode === m
										? "bg-accent text-foreground"
										: "text-muted-foreground hover:text-foreground",
								)}
							>
								{m === "kind" ? "Type" : "Subject"}
							</button>
						))}
					</div>
				)}
			</div>

			{/* Scrollable body */}
			<div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
				{error && (
					<p role="alert" className="mb-4 rounded-sm border border-error/40 px-3 py-2 text-xs text-error">
						{error}
					</p>
				)}

				{loading && !stats ? (
					<p className="text-xs text-muted-foreground">Loading study time…</p>
				) : !stats ? (
					<p className="text-xs text-muted-foreground">No study data available yet.</p>
				) : tab === "overview" ? (
					<div className="flex flex-col gap-6">
						{/* Factual KPI strip */}
						<div className="grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="study-summary-strip">
							<div className="rounded-lg border border-border/70 bg-background/60 p-3">
								<p className="font-ui text-[11px] uppercase tracking-wider text-muted-foreground">Total</p>
								<p className="mt-1 font-ui text-xl font-medium tabular-nums text-foreground" data-testid="study-total">
									{formatStudyMinutes(stats.summary.totalMs)}
								</p>
								{stats.summary.deltaMs !== null && (
									<p className="mt-0.5 text-[11px] text-muted-foreground tabular-nums">
										{formatStudyDelta(stats.summary.deltaMs)} vs previous
									</p>
								)}
							</div>

							<div className="rounded-lg border border-border/70 bg-background/60 p-3">
								<p className="font-ui text-[11px] uppercase tracking-wider text-muted-foreground">Active days</p>
								<p className="mt-1 font-ui text-xl font-medium tabular-nums text-foreground">
									{stats.summary.activeDays}
									<span className="text-xs font-normal text-muted-foreground"> / {stats.summary.calendarDays}</span>
								</p>
								<p className="mt-0.5 text-[11px] text-muted-foreground tabular-nums">
									{stats.summary.blockCount} {stats.summary.blockCount === 1 ? "block" : "blocks"}
								</p>
							</div>

							<div className="rounded-lg border border-border/70 bg-background/60 p-3">
								<p className="font-ui text-[11px] uppercase tracking-wider text-muted-foreground">Daily average</p>
								<p className="mt-1 font-ui text-xl font-medium tabular-nums text-foreground">
									{formatStudyMinutes(stats.summary.avgPerActiveDayMs)}
								</p>
								<p className="mt-0.5 text-[11px] text-muted-foreground tabular-nums">
									{`Per active day (${formatStudyMinutes(stats.summary.avgPerCalendarDayMs)} overall)`}
								</p>
							</div>

							<div className="rounded-lg border border-border/70 bg-background/60 p-3">
								<p className="font-ui text-[11px] uppercase tracking-wider text-muted-foreground">Average block</p>
								<p className="mt-1 font-ui text-xl font-medium tabular-nums text-foreground">
									{formatStudyMinutes(stats.summary.avgBlockMs)}
								</p>
								<p className="mt-0.5 text-[11px] text-muted-foreground tabular-nums">
									{`Longest: ${formatStudyMinutes(stats.summary.longestBlockMs)}`}
								</p>
							</div>
						</div>

						{/* Primary bar chart */}
						<div className="rounded-lg border border-border/70 bg-background/40 p-4">
							<StudyBarChart buckets={stats.buckets} stackMode={stackMode} folderColorMap={folderColorMap} />
							{/* Quiet legend */}
							<div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
								{stackMode === "kind"
									? STUDY_KINDS.filter((k) => stats.byKind[k] > 0 || k === "teach" || k === "practice").map((k) => (
											<span key={k} className="flex items-center gap-1.5">
												<span className="size-2 rounded-xs" style={{ backgroundColor: KIND_COLORS[k] }} />
												<span>{KIND_LABELS[k]}</span>
												<span className="tabular-nums text-foreground">{formatStudyMinutes(stats.byKind[k])}</span>
											</span>
										))
									: stats.byFolder.slice(0, 8).map((f) => (
											<span key={f.key} className="flex items-center gap-1.5">
												<span className="size-2 rounded-xs" style={{ backgroundColor: folderColorMap.get(f.key) }} />
												<span data-lh-i18n="off">{f.label}</span>
												<span className="tabular-nums text-foreground">{formatStudyMinutes(f.totalMs)}</span>
											</span>
										))}
							</div>
						</div>

						{/* Two clean columns: By subject & By session */}
						<div className="grid grid-cols-1 gap-4 md:grid-cols-2">
							<div className="rounded-lg border border-border/70 bg-background/40 p-4">
								<h3 className="mb-3 font-ui text-xs uppercase tracking-wider text-muted-foreground">By subject</h3>
								{stats.byFolder.length === 0 ? (
									<p className="text-xs text-muted-foreground">No study recorded in this period.</p>
								) : (
									<ul className="flex flex-col gap-2.5">
										{stats.byFolder.slice(0, 8).map((item) => {
											const pct = stats.summary.totalMs > 0 ? Math.round((item.totalMs / stats.summary.totalMs) * 100) : 0;
											return (
												<li key={item.key} className="text-xs">
													<div className="flex items-center justify-between gap-2">
														<span className="truncate text-foreground" data-lh-i18n="off">
															{item.label}
														</span>
														<span className="shrink-0 font-ui tabular-nums text-muted-foreground">
															{formatStudyMinutes(item.totalMs)} ({pct}%)
														</span>
													</div>
													<div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-muted">
														<div
															className="h-full rounded-full"
															style={{
																width: `${Math.max(2, pct)}%`,
																backgroundColor: folderColorMap.get(item.key) ?? "var(--primary)",
															}}
														/>
													</div>
												</li>
											);
										})}
									</ul>
								)}
							</div>

							<div className="rounded-lg border border-border/70 bg-background/40 p-4">
								<h3 className="mb-3 font-ui text-xs uppercase tracking-wider text-muted-foreground">By session</h3>
								{stats.bySession.length === 0 ? (
									<p className="text-xs text-muted-foreground">No sessions recorded in this period.</p>
								) : (
									<ul className="flex flex-col gap-2">
										{stats.bySession.slice(0, 8).map((item) => (
											<li key={item.key} className="flex items-center justify-between gap-2 text-xs">
												<span className="min-w-0 flex-1 truncate">
													{item.chatId && item.exists ? (
														<Link
															href={`/chat/${item.chatId}`}
															onClick={onClose}
															data-lh-i18n="off"
															className="truncate text-foreground underline-offset-2 hover:underline"
														>
															{item.label}
														</Link>
													) : (
														<span data-lh-i18n="off" className="truncate text-foreground">
															{item.label}
														</span>
													)}
													{item.kind && (
														<span className="ml-1.5 text-[11px] text-muted-foreground">
															· {KIND_LABELS[item.kind]}
														</span>
													)}
												</span>
												<span className="shrink-0 font-ui tabular-nums text-muted-foreground">
													{formatStudyMinutes(item.totalMs)}
												</span>
											</li>
										))}
									</ul>
								)}
							</div>
						</div>

						{/* Period activity cross-reference */}
						<div
							data-testid="study-activity-summary"
							className="rounded-lg border border-border/70 bg-background/40 px-4 py-3"
						>
							<h3 className="mb-2 font-ui text-xs uppercase tracking-wider text-muted-foreground">
								Learning activity in this period
							</h3>
							<div className="flex flex-wrap items-center gap-x-6 gap-y-1.5 font-ui text-xs text-muted-foreground tabular-nums">
								<span>
									Practice problems concluded:{" "}
									<strong className="text-foreground">{stats.activity.problemsConcluded}</strong>
									{stats.activity.problemsConcluded > 0 && (
										<span> {`(${stats.activity.problemsSolved} solved)`}</span>
									)}
								</span>
								<span>
									Graph propositions added:{" "}
									<strong className="text-foreground">{stats.activity.propositionsAdded}</strong>
								</span>
								<span>
									Anki cards created:{" "}
									<strong className="text-foreground">{stats.activity.ankiCardsCreated}</strong>
								</span>
							</div>
						</div>
					</div>
				) : tab === "patterns" ? (
					<div className="flex flex-col gap-6">
						{/* Annual heatmap */}
						<div className="rounded-lg border border-border/70 bg-background/40 p-4">
							<h3 className="mb-3 font-ui text-xs uppercase tracking-wider text-muted-foreground">
								Consistency heatmap
							</h3>
							<StudyHeatmap heatmap={stats.heatmap} weekStartsOn={stats.settings.weekStartsOn} />
						</div>

						{/* Time-of-day distribution */}
						<div className="rounded-lg border border-border/70 bg-background/40 p-4" data-testid="study-time-of-day">
							<h3 className="mb-3 font-ui text-xs uppercase tracking-wider text-muted-foreground">
								Time of day
							</h3>
							<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
								{stats.timeOfDay.map((entry) => {
									const info = TIME_OF_DAY_LABELS[entry.slot];
									const pct = stats.summary.totalMs > 0 ? Math.round((entry.totalMs / stats.summary.totalMs) * 100) : 0;
									return (
										<div key={entry.slot} className="rounded-md border border-border/60 bg-background/60 p-3 text-xs">
											<div className="flex items-baseline justify-between gap-2">
												<span className="font-medium text-foreground">{info.label}</span>
												<span className="font-ui text-sm tabular-nums text-foreground">
													{formatStudyMinutes(entry.totalMs)}
												</span>
											</div>
											<div className="mt-0.5 flex items-center justify-between text-[11px] text-muted-foreground tabular-nums">
												<span>{info.hours}</span>
												<span>
													{entry.blockCount > 0
														? `Avg block ${formatStudyMinutes(entry.avgBlockMs)} · ${pct}%`
														: "No blocks"}
												</span>
											</div>
											<div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted">
												<div className="h-full rounded-full bg-primary/70" style={{ width: `${pct}%` }} />
											</div>
										</div>
									);
								})}
							</div>
						</div>
					</div>
				) : (
					<div className="flex flex-col gap-4">
						{/* Log toolbar */}
						<div className="flex flex-wrap items-center justify-between gap-2">
							<button
								type="button"
								data-testid="study-add-manual-toggle"
								onClick={() => {
									setAddingManual((v) => !v);
									setFormError(null);
								}}
								className="flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 font-ui text-xs text-primary-foreground hover:opacity-90"
							>
								<PlusIcon className="size-3.5" aria-hidden />
								Log study time
							</button>

							<div className="flex items-center gap-1.5">
								<button
									type="button"
									data-testid="study-export-csv"
									onClick={() => triggerExport("csv")}
									className="flex items-center gap-1 rounded-md border border-border px-2.5 py-1.5 font-ui text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
								>
									<DownloadIcon className="size-3.5" aria-hidden />
									Export CSV
								</button>
								<button
									type="button"
									data-testid="study-export-json"
									onClick={() => triggerExport("json")}
									className="flex items-center gap-1 rounded-md border border-border px-2.5 py-1.5 font-ui text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
								>
									<DownloadIcon className="size-3.5" aria-hidden />
									Export JSON
								</button>
							</div>
						</div>

						{formError && (
							<p role="alert" className="rounded-sm border border-error/40 px-3 py-2 text-xs text-error">
								{formError}
							</p>
						)}

						{/* Manual entry form */}
						{addingManual && (
							<form
								onSubmit={(e) => void submitManual(e)}
								data-testid="study-manual-form"
								className="rounded-lg border border-border bg-background/60 p-4 text-xs"
							>
								<p className="mb-3 font-ui text-xs uppercase tracking-wider text-muted-foreground">
									Manual study entry
								</p>
								<div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
									<label className="flex flex-col gap-1">
										<span className="text-muted-foreground">Date</span>
										<input
											type="date"
											value={manualDate}
											onChange={(e) => setManualDate(e.target.value)}
											className="h-7 rounded-sm border border-border bg-background px-2 font-ui text-xs text-foreground"
										/>
									</label>
									<label className="flex flex-col gap-1">
										<span className="text-muted-foreground">Start time</span>
										<input
											type="time"
											value={manualStart}
											onChange={(e) => setManualStart(e.target.value)}
											className="h-7 rounded-sm border border-border bg-background px-2 font-ui text-xs text-foreground"
										/>
									</label>
									<label className="flex flex-col gap-1">
										<span className="text-muted-foreground">Duration (min)</span>
										<input
											type="number"
											min={1}
											max={1440}
											value={manualDuration}
											onChange={(e) => setManualDuration(e.target.value)}
											className="h-7 rounded-sm border border-border bg-background px-2 font-ui text-xs text-foreground tabular-nums"
										/>
									</label>
									<label className="flex flex-col gap-1">
										<span className="text-muted-foreground">Type</span>
										<select
											value={manualKind}
											onChange={(e) => setManualKind(e.target.value as StudyKind)}
											className="h-7 rounded-sm border border-border bg-background px-2 font-ui text-xs text-foreground"
										>
											{STUDY_KINDS.map((k) => (
												<option key={k} value={k}>
													{KIND_LABELS[k]}
												</option>
											))}
										</select>
									</label>
								</div>

								<div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
									<label className="flex flex-col gap-1">
										<span className="text-muted-foreground">Session (optional)</span>
										<select
											value={manualChatId}
											onChange={(e) => {
												const nextId = e.target.value;
												setManualChatId(nextId);
												const s = stats.meta.sessions.find((item) => item.id === nextId);
												if (s) {
													setManualKind(s.kind);
													setManualFolderId(s.folderId ?? "");
												}
											}}
											className="h-7 rounded-sm border border-border bg-background px-2 font-ui text-xs text-foreground"
										>
											<option value="">None</option>
											{stats.meta.sessions.map((s) => (
												<option key={s.id} value={s.id} data-lh-i18n="off">
													{s.title}
												</option>
											))}
										</select>
									</label>
									<label className="flex flex-col gap-1">
										<span className="text-muted-foreground">Subject folder (optional)</span>
										<select
											value={manualFolderId}
											disabled={Boolean(manualChatId)}
											onChange={(e) => setManualFolderId(e.target.value)}
											className="h-7 rounded-sm border border-border bg-background px-2 font-ui text-xs text-foreground disabled:opacity-50"
										>
											<option value="">Unfiled</option>
											{stats.meta.folders.map((f) => (
												<option key={f.id} value={f.id} data-lh-i18n="off">
													{f.name}
												</option>
											))}
										</select>
									</label>
								</div>

								<label className="mt-3 flex flex-col gap-1">
									<span className="text-muted-foreground">Note (optional)</span>
									<input
										type="text"
										value={manualNote}
										maxLength={500}
										placeholder="e.g., Stewart section 2.2 exercises on paper"
										onChange={(e) => setManualNote(e.target.value)}
										className="h-7 rounded-sm border border-border bg-background px-2 text-xs text-foreground placeholder:text-muted-foreground/60"
									/>
								</label>

								<div className="mt-3 flex items-center justify-end gap-2">
									<button
										type="button"
										onClick={() => setAddingManual(false)}
										className="rounded-md px-2.5 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
									>
										Cancel
									</button>
									<button
										type="submit"
										data-testid="study-manual-submit"
										className="rounded-md bg-primary px-3 py-1 text-xs text-primary-foreground hover:opacity-90"
									>
										Save entry
									</button>
								</div>
							</form>
						)}

						{/* Blocks list */}
						{stats.blocks.length === 0 ? (
							<p className="py-6 text-center text-xs text-muted-foreground">
								No study blocks recorded in this period.
							</p>
						) : (
							<ul className="flex flex-col divide-y divide-border/50 rounded-lg border border-border/70 bg-background/40" data-testid="study-blocks-list">
								{stats.blocks.map((block) => (
									<li key={block.id} className="px-4 py-3 text-xs">
										{editingId === block.id ? (
											<form onSubmit={(e) => void submitEdit(e, block)} className="flex flex-col gap-2.5">
												<div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
													<input
														type="date"
														value={editDate}
														onChange={(e) => setEditDate(e.target.value)}
														aria-label="Date"
														className="h-7 rounded-sm border border-border bg-background px-2 font-ui text-xs"
													/>
													<input
														type="time"
														value={editStart}
														onChange={(e) => setEditStart(e.target.value)}
														aria-label="Start time"
														className="h-7 rounded-sm border border-border bg-background px-2 font-ui text-xs"
													/>
													<input
														type="number"
														min={1}
														max={1440}
														value={editDuration}
														onChange={(e) => setEditDuration(e.target.value)}
														aria-label="Duration in minutes"
														className="h-7 rounded-sm border border-border bg-background px-2 font-ui text-xs tabular-nums"
													/>
													<select
														value={editKind}
														onChange={(e) => setEditKind(e.target.value as StudyKind)}
														aria-label="Study type"
														className="h-7 rounded-sm border border-border bg-background px-2 font-ui text-xs"
													>
														{STUDY_KINDS.map((k) => (
															<option key={k} value={k}>
																{KIND_LABELS[k]}
															</option>
														))}
													</select>
												</div>
												<div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
													<select
														value={editFolderId}
														onChange={(e) => setEditFolderId(e.target.value)}
														aria-label="Subject folder"
														className="h-7 rounded-sm border border-border bg-background px-2 font-ui text-xs"
													>
														<option value="">Unfiled</option>
														{stats.meta.folders.map((f) => (
															<option key={f.id} value={f.id} data-lh-i18n="off">
																{f.name}
															</option>
														))}
													</select>
													<input
														type="text"
														value={editNote}
														maxLength={500}
														placeholder="Note"
														onChange={(e) => setEditNote(e.target.value)}
														className="h-7 rounded-sm border border-border bg-background px-2 text-xs"
													/>
												</div>
												<div className="flex items-center justify-end gap-1.5">
													<button
														type="button"
														onClick={() => setEditingId(null)}
														className="rounded-sm px-2 py-1 text-muted-foreground hover:bg-accent hover:text-foreground"
													>
														Cancel
													</button>
													<button
														type="submit"
														className="rounded-sm bg-primary px-2.5 py-1 text-primary-foreground hover:opacity-90"
													>
														Save
													</button>
												</div>
											</form>
										) : (
											<div className="flex items-start justify-between gap-3">
												<div className="min-w-0">
													<div className="flex flex-wrap items-center gap-1.5">
														<span className="font-ui font-medium text-foreground tabular-nums">
															{formatStudyMinutes(block.durationMs)}
														</span>
														<span className="text-muted-foreground tabular-nums">
															· {studyDayKey(block.startedAt, stats.settings.dayStartHour)} ·{" "}
															{formatLocalTime(block.startedAt)} – {formatLocalTime(block.endedAt)}
														</span>
														<span className="rounded-sm border border-border/70 px-1.5 py-0.2 text-[10px] uppercase tracking-wider text-muted-foreground">
															{KIND_LABELS[block.kind]}
														</span>
														{block.source === "manual" && (
															<span className="text-[11px] text-muted-foreground/80">Manual</span>
														)}
													</div>
													<p className="mt-1 truncate text-foreground">
														{block.folderName && <span data-lh-i18n="off">{block.folderName} · </span>}
														<span data-lh-i18n={block.chatTitle ? "off" : undefined}>
															{block.chatTitle ?? (block.kind === "flashcards" ? "Flashcards" : block.kind === "questions" ? "Question bank" : "General study")}
														</span>
													</p>
													{block.note && (
														<p className="mt-0.5 text-muted-foreground" data-lh-i18n="off">
															{block.note}
														</p>
													)}
												</div>

												<div className="flex shrink-0 items-center gap-1">
													{confirmDeleteId === block.id ? (
														<>
															<button
																type="button"
																onClick={() => {
																	setConfirmDeleteId(null);
																	void onDeleteBlock(block.id);
																}}
																className="rounded-sm border border-error/50 px-2 py-0.5 text-[11px] text-error hover:bg-error/10"
															>
																Delete
															</button>
															<button
																type="button"
																onClick={() => setConfirmDeleteId(null)}
																className="rounded-sm px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-accent"
															>
																Cancel
															</button>
														</>
													) : (
														<>
															<button
																type="button"
																aria-label="Edit study block"
																onClick={() => beginEdit(block)}
																className="flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
															>
																<PencilIcon className="size-3.5" />
															</button>
															<button
																type="button"
																aria-label="Delete study block"
																onClick={() => setConfirmDeleteId(block.id)}
																className="flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
															>
																<Trash2Icon className="size-3.5" />
															</button>
														</>
													)}
												</div>
											</div>
										)}
									</li>
								))}
							</ul>
						)}
					</div>
				)}
			</div>
		</div>
	);
}

export function StudyStatsDialog() {
	const ctx = useOptionalStudyTime();
	const { open: openSettings } = useSettingsDialog();
	const layerId = useId();

	const [granularity, setGranularity] = useState<StudyGranularity>("week");
	const [anchorDayKey, setAnchorDayKey] = useState(() =>
		studyDayKey(new Date(), ctx?.settings.dayStartHour ?? 4),
	);
	const [tab, setTab] = useState<StatsTab>("overview");
	const [stackMode, setStackMode] = useState<StackMode>("kind");
	const [stats, setStats] = useState<StudyTimeStatsResponse | null>(null);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const open = Boolean(ctx?.statsOpen);
	const close = useCallback(() => {
		ctx?.closeStats();
		return "closed" as const;
	}, [ctx]);

	const load = useCallback(async () => {
		if (!open) return;
		setLoading(true);
		setError(null);
		try {
			const data = await fetchStudyTimeStats(granularity, anchorDayKey);
			setStats(data);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not load study statistics.");
		} finally {
			setLoading(false);
		}
	}, [open, granularity, anchorDayKey]);

	useEffect(() => {
		if (open) void load();
	}, [open, load]);

	useServerEvent("study-time-changed", () => {
		if (open) void load();
	});

	if (!ctx || !open) return null;

	const frame = (
		<StudyStatsDialogBody
			stats={stats}
			loading={loading}
			error={error}
			granularity={granularity}
			anchorDayKey={anchorDayKey}
			tab={tab}
			stackMode={stackMode}
			onGranularityChange={(next) => {
				setGranularity(next);
				setAnchorDayKey(stats?.todayDayKey ?? studyDayKey(new Date(), ctx.settings.dayStartHour));
			}}
			onStepPeriod={(dir) => setAnchorDayKey((cur) => stepAnchorDay(cur, granularity, dir))}
			onJumpToday={() => setAnchorDayKey(stats?.todayDayKey ?? studyDayKey(new Date(), ctx.settings.dayStartHour))}
			onTabChange={setTab}
			onStackModeChange={setStackMode}
			onOpenSettings={() => {
				ctx.closeStats();
				openSettings("study-time");
			}}
			onClose={() => ctx.closeStats()}
			onCreateManual={async (input) => {
				await createManualBlockApi(input);
				await load();
				await ctx.refresh();
			}}
			onUpdateBlock={async (id, patch) => {
				await updateStudyBlockApi(id, patch);
				await load();
				await ctx.refresh();
			}}
			onDeleteBlock={async (id) => {
				await deleteStudyBlockApi(id);
				await load();
				await ctx.refresh();
			}}
		/>
	);

	return (
		<HostDialog
			open
			layerId={layerId}
			ownerId={null}
			onClose={close}
			frame={frame}
			aria-label="Study time statistics"
			backdropProps={{
				className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80",
				"data-testid": "study-stats-backdrop",
			}}
		>
			{frame.props.children}
		</HostDialog>
	);
}
