"use client";
/**
 * Compact top-bar / floating Study Timer pill + control popover + calm away
 * reconciliation prompt (fork feature, docs/study-time.md).
 *
 * Designed for low visual noise: count-up without seconds by default, calm
 * status cues, never flashes or uses punitive red alerts.
 */
import { useRef, useState } from "react";
import {
	BarChart3Icon,
	BookOpenIcon,
	ClockIcon,
	CoffeeIcon,
	PauseIcon,
	PlayIcon,
	SquareIcon,
} from "lucide-react";
import {
	BREAK_DURATION_PRESETS,
	SOFT_GOAL_PRESETS,
	formatLocalTime,
	formatStudyMinutes,
	formatTimerPillElapsed,
	type ActiveStudyTimer,
	type FatigueSnapshot,
	type StudyContext,
	type StudyTimeSettings,
} from "@/src/core";
import { cn } from "@/lib/utils";
import { INTERACTION_LAYER_Z_BASE } from "@/components/host-dialog";
import { usePopoverDismiss } from "@/components/popover-dismiss";
import { Hint } from "@/components/ui/hint";
import { useOptionalStudyTime } from "./study-time-provider";
// Fork, Wave 3 (docs/wave3-synthesis-and-transfer.md): neuro-pacing.
import { useOptionalNeuroPacing } from "@/components/neuro-pacing/neuro-pacing-provider";

/** Fork, Wave 3: the pill's neuro-pacing read (fatigue, rest, tonight's replay). */
export interface TimerPillNeuroPacing {
	fatigue: FatigueSnapshot | null;
	restSeconds: number;
	restEnabled: boolean;
	nightlyAvailable: number;
	nightlyCompletedToday: boolean;
	onRest: () => void;
	onNightly: () => void;
}

export interface StudyTimerPillViewProps {
	variant?: "topbar" | "floating";
	timer: ActiveStudyTimer;
	settings: StudyTimeSettings;
	todayTotalMs: number;
	sittingElapsedMs: number;
	breakRemainingMs: number;
	routeContext: StudyContext;
	folders: ReadonlyArray<{ id: string; name: string }>;
	popoverOpen: boolean;
	onTogglePopover: () => void;
	onClosePopover: () => void;
	onStart: (opts?: { context?: Partial<StudyContext> }) => void;
	onPause: () => void;
	onResume: () => void;
	onStop: () => void;
	onToggleOffScreen: (enabled: boolean) => void;
	onSetSoftGoal: (minutes: number | null) => void;
	onStartBreak: (minutes: number) => void;
	onEndBreak: (resume: boolean) => void;
	onReconcileAway: (resolution: "discard" | "keep" | "adjust", minutes?: number) => void;
	onSwitchFolder: (folderId: string | null) => void;
	onOpenStats: () => void;
	/** Fork, Wave 3: neuro-pacing (absent without its provider). */
	neuroPacing?: TimerPillNeuroPacing;
}

function awayHeading(reason: "away" | "idle" | "sleep" | "recovery", minutesLabel: string): string {
	switch (reason) {
		case "away":
			return `Away for ${minutesLabel}`;
		case "idle":
			return `Inactive for ${minutesLabel}`;
		// "sleep" is the stored reason for a locked screen: sleep itself ends
		// the sitting and never reaches this card.
		case "sleep":
			return `Screen locked for ${minutesLabel}`;
		case "recovery":
			return `Unrecorded gap (${minutesLabel})`;
	}
}

function contextDisplayLabel(context: StudyContext): string {
	if (context.chatTitle) {
		return context.folderName ? `${context.folderName} · ${context.chatTitle}` : context.chatTitle;
	}
	if (context.kind === "flashcards") return "Flashcards";
	if (context.kind === "questions") return "Question bank";
	if (context.folderName) return context.folderName;
	return "General study";
}

export function StudyTimerPillView({
	variant = "topbar",
	timer,
	settings,
	todayTotalMs,
	sittingElapsedMs,
	breakRemainingMs,
	routeContext,
	folders,
	popoverOpen,
	onTogglePopover,
	onClosePopover,
	onStart,
	onPause,
	onResume,
	onStop,
	onToggleOffScreen,
	onSetSoftGoal,
	onStartBreak,
	onEndBreak,
	onReconcileAway,
	onSwitchFolder,
	onOpenStats,
	neuroPacing,
}: StudyTimerPillViewProps) {
	const rootRef = useRef<HTMLDivElement>(null);
	const panelRef = useRef<HTMLDivElement>(null);
	const popupLayer = usePopoverDismiss(rootRef, popoverOpen, onClosePopover, { layerRootRef: panelRef });
	const [adjusting, setAdjusting] = useState(false);
	const [adjustMinutes, setAdjustMinutes] = useState("10");

	const isRunning = timer.status === "running";
	const isPaused = timer.status === "paused";
	const isBreak = timer.status === "break";
	const isIdle = timer.status === "idle";
	const pendingAway = timer.pendingAway;

	const elapsedText = formatTimerPillElapsed(sittingElapsedMs, settings.displayMode);
	const breakText = formatStudyMinutes(Math.max(60_000, breakRemainingMs));

	const pillLabel = isRunning
		? (elapsedText ?? "Studying")
		: isBreak
			? `Break · ${breakText}`
			: isPaused
				? (elapsedText ? `Paused · ${elapsedText}` : "Paused")
				: todayTotalMs >= 60_000
					? formatStudyMinutes(todayTotalMs)
					: "Timer";

	const softGoalProgress =
		(isRunning || isPaused) && timer.softGoalMinutes && timer.softGoalMinutes > 0
			? Math.min(1, sittingElapsedMs / (timer.softGoalMinutes * 60_000))
			: null;
	const softGoalReached = softGoalProgress !== null && softGoalProgress >= 1;

	const pendingMs = pendingAway
		? Math.max(0, Date.parse(pendingAway.endedAt) - Date.parse(pendingAway.startedAt))
		: 0;
	const pendingMinutes = Math.max(1, Math.round(pendingMs / 60_000));
	const showReconcileCard = Boolean(pendingAway) && !popoverOpen;

	const activeContext = isIdle ? routeContext : timer.context;
	const canPickFolder = activeContext.chatId === null && activeContext.kind !== "flashcards" && activeContext.kind !== "questions" && folders.length > 0;

	const alignRight = variant === "topbar";
	const tiring = neuroPacing?.fatigue && (neuroPacing.fatigue.level === "elevated" || neuroPacing.fatigue.level === "saturated") ? neuroPacing.fatigue : null;

	return (
		<div ref={rootRef} className="lh-no-drag relative shrink-0" data-testid="study-timer-root">
			<Hint label="Study timer" action="toggle-study-timer" side="bottom">
				<button
					type="button"
					data-testid="study-timer-pill"
					data-status={timer.status}
					aria-expanded={popoverOpen}
					aria-haspopup="dialog"
					onClick={onTogglePopover}
					className={cn(
						"relative flex items-center gap-1.5 overflow-hidden font-ui text-xs tabular-nums transition-colors cursor-pointer",
						variant === "floating"
							? "h-8 rounded-xl border bg-card/85 px-2.5 shadow-lg backdrop-blur hover:bg-accent"
							: "h-7 rounded-md border border-border/70 px-2 hover:border-border hover:bg-accent",
						isRunning
							? "text-foreground"
							: "text-muted-foreground hover:text-foreground",
					)}
				>
					{isRunning ? (
						<span
							aria-hidden="true"
							className="size-1.5 shrink-0 rounded-full bg-primary"
							data-testid="study-timer-running-dot"
						/>
					) : isBreak ? (
						<CoffeeIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
					) : isPaused ? (
						<PauseIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
					) : (
						<ClockIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
					)}

					<span data-testid="study-timer-label" className="whitespace-nowrap">
						{pillLabel}
					</span>

					{timer.offScreen && (isRunning || isPaused) && (
						<BookOpenIcon
							className="size-3 shrink-0 text-muted-foreground"
							aria-label="Off-screen study"
							data-testid="study-timer-offscreen-badge"
						/>
					)}

					{tiring && (
						<span
							aria-label={`Tiring: ${tiring.summary}`}
							title={tiring.summary}
							className="size-1.5 shrink-0 rounded-full bg-(--lh-warning)/70"
							data-testid="study-timer-fatigue-dot"
						/>
					)}

					{pendingAway && (
						<span
							aria-label="Pending away time"
							className="size-1.5 shrink-0 rounded-full bg-(--lh-warning)"
							data-testid="study-timer-pending-dot"
						/>
					)}

					{softGoalProgress !== null && (
						<span
							aria-hidden="true"
							className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] bg-border/40"
						>
							<span
								className={cn(
									"block h-full transition-[width] duration-300",
									softGoalReached ? "bg-(--lh-success)/70" : "bg-primary/50",
								)}
								style={{ width: `${Math.round(softGoalProgress * 100)}%` }}
							/>
						</span>
					)}
				</button>
			</Hint>

			{/* Calm away-reconciliation card (anchored below pill when returning) */}
			{showReconcileCard && pendingAway && (
				<div
					data-testid="study-timer-reconcile"
					role="status"
					style={{ zIndex: INTERACTION_LAYER_Z_BASE + 5 }}
					className={cn(
						"absolute top-full mt-2 w-72 rounded-xl border border-border bg-card p-3 text-xs shadow-xl",
						alignRight ? "right-0" : "left-0",
					)}
				>
					<p className="font-medium text-card-foreground">
						{awayHeading(pendingAway.reason, formatStudyMinutes(Math.max(60_000, pendingMs)))}
					</p>
					<p className="mt-0.5 text-muted-foreground tabular-nums">
						{formatLocalTime(pendingAway.startedAt)} – {formatLocalTime(pendingAway.endedAt)}
					</p>

					{adjusting ? (
						<form
							className="mt-2.5 flex items-center gap-1.5"
							onSubmit={(e) => {
								e.preventDefault();
								const mins = Math.max(1, Math.min(pendingMinutes, Number(adjustMinutes) || 1));
								setAdjusting(false);
								onReconcileAway("adjust", mins);
							}}
						>
							<input
								type="number"
								min={1}
								max={pendingMinutes}
								value={adjustMinutes}
								onChange={(e) => setAdjustMinutes(e.target.value)}
								aria-label="Minutes to count"
								className="h-7 w-16 rounded-sm border border-border bg-background px-2 font-ui text-xs text-foreground tabular-nums"
							/>
							<span className="text-muted-foreground">min</span>
							<button
								type="submit"
								className="ml-auto rounded-md bg-primary px-2.5 py-1 text-xs text-primary-foreground hover:opacity-90"
							>
								Save
							</button>
							<button
								type="button"
								onClick={() => setAdjusting(false)}
								className="rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
							>
								Cancel
							</button>
						</form>
					) : (
						<div className="mt-2.5 flex flex-wrap items-center gap-1.5">
							<button
								type="button"
								data-testid="reconcile-discard"
								onClick={() => onReconcileAway("discard")}
								className="rounded-md bg-primary px-2.5 py-1 text-xs text-primary-foreground hover:opacity-90"
							>
								Discard
							</button>
							<button
								type="button"
								data-testid="reconcile-keep"
								onClick={() => onReconcileAway("keep")}
								className="rounded-md border border-border px-2.5 py-1 text-xs text-foreground hover:bg-accent"
							>
								Count as study
							</button>
							<button
								type="button"
								data-testid="reconcile-adjust"
								onClick={() => {
									setAdjustMinutes(String(Math.max(1, Math.floor(pendingMinutes / 2))));
									setAdjusting(true);
								}}
								className="rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
							>
								Adjust
							</button>
						</div>
					)}
				</div>
			)}

			{/* Main control popover */}
			{popoverOpen && (
				<div
					ref={panelRef}
					data-testid="study-timer-popover"
					style={{ zIndex: INTERACTION_LAYER_Z_BASE + popupLayer.order }}
					className={cn(
						"absolute top-full mt-2 w-72 rounded-xl border border-border bg-card p-3 text-xs shadow-xl",
						alignRight ? "right-0" : "left-0",
					)}
				>
					{/* Context header */}
					<div className="flex items-start justify-between gap-2">
						<div className="min-w-0">
							<p className="text-[11px] uppercase tracking-wider text-muted-foreground">
								{isRunning ? "Studying" : isBreak ? "On break" : isPaused ? "Paused" : "Ready"}
							</p>
							<p
								data-lh-i18n="off"
								className="mt-0.5 truncate font-ui text-xs text-card-foreground"
								title={contextDisplayLabel(activeContext)}
							>
								{contextDisplayLabel(activeContext)}
							</p>
						</div>
						<span className="shrink-0 font-ui text-sm tabular-nums text-card-foreground">
							{isBreak
								? breakText
								: formatStudyMinutes(isIdle ? todayTotalMs : sittingElapsedMs)}
						</span>
					</div>

					{/* Soft goal reached calm message */}
					{softGoalReached && isRunning && (
						<div className="mt-2 rounded-md border border-border/70 bg-accent/40 px-2.5 py-1.5 text-muted-foreground">
							Block goal reached. Keep going or take a short break.
						</div>
					)}

					{/* Pending away quick actions if popover opened directly */}
					{pendingAway && (
						<div className="mt-2 rounded-md border border-border/70 bg-accent/40 p-2">
							<p className="text-card-foreground">
								{awayHeading(pendingAway.reason, formatStudyMinutes(Math.max(60_000, pendingMs)))}
							</p>
							<div className="mt-1.5 flex items-center gap-1.5">
								<button
									type="button"
									onClick={() => onReconcileAway("discard")}
									className="rounded-sm bg-primary px-2 py-0.5 text-[11px] text-primary-foreground"
								>
									Discard
								</button>
								<button
									type="button"
									onClick={() => onReconcileAway("keep")}
									className="rounded-sm border border-border px-2 py-0.5 text-[11px] text-foreground hover:bg-accent"
								>
									Count as study
								</button>
							</div>
						</div>
					)}

					{/* Primary controls */}
					<div className="mt-3 flex items-center gap-1.5">
						{isIdle ? (
							<button
								type="button"
								data-testid="study-timer-start"
								onClick={() => onStart()}
								className="flex flex-1 items-center justify-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90"
							>
								<PlayIcon className="size-3.5" aria-hidden />
								Start
							</button>
						) : isRunning ? (
							<>
								<button
									type="button"
									data-testid="study-timer-pause"
									onClick={onPause}
									className="flex flex-1 items-center justify-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs text-foreground transition-colors hover:bg-accent"
								>
									<PauseIcon className="size-3.5" aria-hidden />
									Pause
								</button>
								<button
									type="button"
									data-testid="study-timer-stop"
									onClick={onStop}
									className="flex items-center justify-center gap-1 rounded-md border border-border px-2.5 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
								>
									<SquareIcon className="size-3" aria-hidden />
									Finish
								</button>
							</>
						) : isBreak ? (
							<>
								<button
									type="button"
									data-testid="study-timer-resume-from-break"
									onClick={() => onEndBreak(true)}
									className="flex flex-1 items-center justify-center gap-1.5 rounded-md bg-primary px-2.5 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90"
								>
									<PlayIcon className="size-3.5" aria-hidden />
									Resume study
								</button>
								<button
									type="button"
									data-testid="study-timer-stop"
									onClick={onStop}
									className="flex items-center justify-center gap-1 rounded-md border border-border px-2.5 py-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
								>
									<SquareIcon className="size-3" aria-hidden />
									Finish
								</button>
							</>
						) : (
							<>
								<button
									type="button"
									data-testid="study-timer-resume"
									onClick={onResume}
									className="flex flex-1 items-center justify-center gap-1.5 rounded-md bg-primary px-2.5 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90"
								>
									<PlayIcon className="size-3.5" aria-hidden />
									Resume
								</button>
								<button
									type="button"
									data-testid="study-timer-stop"
									onClick={onStop}
									className="flex items-center justify-center gap-1 rounded-md border border-border px-2.5 py-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
								>
									<SquareIcon className="size-3" aria-hidden />
									Finish
								</button>
							</>
						)}
					</div>

					{/* Folder attribution when studying outside a chat (Home / PDF / notebook) */}
					{canPickFolder && (
						<div className="mt-2.5 flex items-center justify-between gap-2 border-t border-border/50 pt-2.5">
							<span className="text-muted-foreground">Subject</span>
							<select
								aria-label="Study subject folder"
								value={activeContext.folderId ?? ""}
								onChange={(e) => onSwitchFolder(e.target.value || null)}
								className="h-6 max-w-40 rounded-sm border border-border bg-background px-1.5 font-ui text-xs text-foreground"
							>
								<option value="">General study</option>
								{folders.map((f) => (
									<option key={f.id} value={f.id} data-lh-i18n="off">
										{f.name}
									</option>
								))}
							</select>
						</div>
					)}

					{/* Off-screen study toggle */}
					<div className="mt-2.5 flex items-center justify-between gap-2 border-t border-border/50 pt-2.5">
						<span className="min-w-0">
							<span className="block text-card-foreground">Off-screen (PDF / notebook)</span>
							<span className="block text-[11px] text-muted-foreground/80">
								Keeps counting while outside the window
							</span>
						</span>
						<button
							type="button"
							role="switch"
							aria-checked={timer.offScreen}
							aria-label="Off-screen study"
							data-testid="study-timer-offscreen-toggle"
							onClick={() => onToggleOffScreen(!timer.offScreen)}
							className={cn(
								"relative h-4.5 w-8 shrink-0 rounded-full border border-border transition-colors",
								timer.offScreen ? "bg-(--lh-accent)" : "bg-muted",
							)}
						>
							<span
								className={cn(
									"absolute left-0 top-0.5 size-3 rounded-full transition-transform",
									timer.offScreen ? "translate-x-4 bg-foreground" : "translate-x-0.5 bg-muted-foreground",
								)}
							/>
						</button>
					</div>

					{/* Soft block goal chips */}
					<div className="mt-2.5 border-t border-border/50 pt-2.5">
						<div className="mb-1.5 flex items-center justify-between text-[11px] text-muted-foreground">
							<span>Soft block goal</span>
							<span>{timer.softGoalMinutes ? `${timer.softGoalMinutes}m` : "Off"}</span>
						</div>
						<div className="flex items-center gap-1">
							<button
								type="button"
								onClick={() => onSetSoftGoal(null)}
								className={cn(
									"flex-1 rounded-sm border px-1.5 py-1 text-[11px] transition-colors",
									timer.softGoalMinutes === null
										? "border-border bg-accent text-foreground"
										: "border-transparent text-muted-foreground hover:bg-accent/50 hover:text-foreground",
								)}
							>
								Off
							</button>
							{SOFT_GOAL_PRESETS.map((mins) => (
								<button
									key={mins}
									type="button"
									onClick={() => onSetSoftGoal(mins)}
									className={cn(
										"flex-1 rounded-sm border px-1.5 py-1 text-[11px] tabular-nums transition-colors",
										timer.softGoalMinutes === mins
											? "border-border bg-accent text-foreground"
											: "border-transparent text-muted-foreground hover:bg-accent/50 hover:text-foreground",
									)}
								>
									{mins}m
								</button>
							))}
						</div>
					</div>

					{/* Timed break quick buttons */}
					{!isBreak && (
						<div className="mt-2.5 border-t border-border/50 pt-2.5">
							<div className="mb-1.5 text-[11px] text-muted-foreground">Take a timed break</div>
							<div className="flex items-center gap-1">
								{BREAK_DURATION_PRESETS.map((mins) => (
									<button
										key={mins}
										type="button"
										data-testid={`study-timer-break-${mins}`}
										onClick={() => onStartBreak(mins)}
										className="flex-1 rounded-sm border border-border/60 py-1 text-[11px] tabular-nums text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
									>
										{mins}m
									</button>
								))}
							</div>
						</div>
					)}

					{/* Fork, Wave 3: neuro-pacing — the fatigue read, a wakeful rest, tonight's replay. */}
					{neuroPacing && (tiring || neuroPacing.restEnabled || (neuroPacing.nightlyAvailable > 0 && !neuroPacing.nightlyCompletedToday)) && (
						<div className="mt-2.5 space-y-1.5 border-t border-border/50 pt-2.5" data-testid="study-timer-neuro-pacing">
							{tiring && (
								<p className="text-muted-foreground">
									<span className="font-medium text-(--lh-warning)">{tiring.level === "saturated" ? "Saturated" : "Tiring"}</span> · {tiring.summary}
								</p>
							)}
							<div className="flex flex-wrap gap-1.5">
								{neuroPacing.restEnabled && (
									<button
										type="button"
										data-testid="study-timer-wakeful-rest"
										onClick={() => {
											onClosePopover();
											neuroPacing.onRest();
										}}
										className="rounded-sm border border-border/60 px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
									>
										{neuroPacing.restSeconds}s wakeful rest
									</button>
								)}
								{neuroPacing.nightlyAvailable > 0 && !neuroPacing.nightlyCompletedToday && (
									<button
										type="button"
										data-testid="study-timer-nightly-replay"
										onClick={() => {
											onClosePopover();
											neuroPacing.onNightly();
										}}
										className="rounded-sm border border-border/60 px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
									>
										Nightly 3-min replay ({neuroPacing.nightlyAvailable})
									</button>
								)}
							</div>
						</div>
					)}

					{/* Footer: today total + open stats modal */}
					<div className="mt-2.5 flex items-center justify-between border-t border-border/50 pt-2.5">
						<span className="text-muted-foreground tabular-nums">
							Today: <strong className="font-medium text-card-foreground">{formatStudyMinutes(todayTotalMs)}</strong>
						</span>
						<button
							type="button"
							data-testid="study-timer-open-stats"
							onClick={() => {
								onClosePopover();
								onOpenStats();
							}}
							className="flex items-center gap-1 rounded-md px-2 py-1 text-xs text-foreground transition-colors hover:bg-accent"
						>
							<BarChart3Icon className="size-3.5" aria-hidden />
							Statistics
						</button>
					</div>
				</div>
			)}
		</div>
	);
}

export function StudyTimerPill({ variant = "topbar" }: { variant?: "topbar" | "floating" }) {
	const ctx = useOptionalStudyTime();
	const neuro = useOptionalNeuroPacing();
	const [open, setOpen] = useState(false);

	if (!ctx) return null;
	const neuroStatus = neuro?.status ?? null;

	return (
		<StudyTimerPillView
			variant={variant}
			timer={ctx.timer}
			settings={ctx.settings}
			todayTotalMs={ctx.todayTotalMs}
			sittingElapsedMs={ctx.sittingElapsedMs}
			breakRemainingMs={ctx.breakRemainingMs}
			routeContext={ctx.routeContext}
			folders={ctx.folders}
			popoverOpen={open}
			onTogglePopover={() => setOpen((v) => !v)}
			onClosePopover={() => setOpen(false)}
			onStart={(opts) => void ctx.start(opts)}
			onPause={() => void ctx.pause("manual")}
			onResume={() => void ctx.resume()}
			onStop={() => void ctx.stop()}
			onToggleOffScreen={(enabled) => void ctx.setOffScreen(enabled)}
			onSetSoftGoal={(mins) => void ctx.setSoftGoal(mins)}
			onStartBreak={(mins) => {
				void ctx.startBreak(mins);
				setOpen(false);
			}}
			onEndBreak={(resume) => void ctx.endBreak(resume)}
			onReconcileAway={(resolution, minutes) => void ctx.reconcileAway(resolution, { minutes, resume: true })}
			onSwitchFolder={(folderId) => {
				const folder = folderId ? ctx.folders.find((f) => f.id === folderId) : null;
				const nextContext: Partial<StudyContext> = {
					kind: "general",
					chatId: null,
					chatTitle: null,
					folderId: folder?.id ?? null,
					folderName: folder?.name ?? null,
				};
				if (ctx.timer.status === "idle") void ctx.start({ context: nextContext });
				else void ctx.switchContext(nextContext);
			}}
			onOpenStats={ctx.openStats}
			{...(neuro && neuroStatus
				? {
						neuroPacing: {
							fatigue: neuroStatus.fatigue,
							restSeconds: neuroStatus.settings.wakefulRestSeconds,
							restEnabled: neuroStatus.settings.wakefulRestEnabled,
							nightlyAvailable: neuroStatus.nightlyAvailableCount,
							nightlyCompletedToday: neuroStatus.nightlyCompletedToday,
							onRest: neuro.startRest,
							onNightly: neuro.openNightly,
						},
					}
				: {})}
		/>
	);
}
