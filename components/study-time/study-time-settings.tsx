"use client";
/**
 * Settings → Study time (fork feature, docs/study-time.md).
 * Self-contained over /api/study-time/settings, following AnkiSettings.
 */
import { useEffect, useState } from "react";
import {
	AWAY_THRESHOLD_PRESETS,
	BREAK_DURATION_PRESETS,
	DAY_START_HOURS,
	DEFAULT_STUDY_TIME_SETTINGS,
	IDLE_THRESHOLD_PRESETS,
	MIN_BLOCK_PRESETS,
	SOFT_GOAL_PRESETS,
	type StudyDisplayMode,
	type StudyTimeSettings,
	type StudyWeekStart,
} from "@/src/core";
import { SettingsGroup, SettingsRow, SettingsSegmentedControl, ThinSelect, Toggle } from "@/components/settings/controls";
import { fetchStudyTimeStatus, saveStudyTimeSettingsApi } from "./api";
import { playGentleStudyTone } from "./sound";
import { useOptionalStudyTime } from "./study-time-provider";
// Fork, Wave 3 (docs/wave3-synthesis-and-transfer.md): neuro-pacing.
import { NeuroPacingSettingsSection } from "@/components/neuro-pacing/neuro-pacing-settings";

export interface StudyTimeSettingsViewProps {
	settings: StudyTimeSettings;
	error?: string | null;
	onPatch: (patch: Partial<StudyTimeSettings>) => void;
	onTestSound?: () => void;
}

export function StudyTimeSettingsView({
	settings,
	error,
	onPatch,
	onTestSound = playGentleStudyTone,
}: StudyTimeSettingsViewProps) {
	return (
		<div className="flex flex-col gap-1" data-testid="study-time-settings">
			{error && (
				<p role="alert" className="mb-2 rounded-sm border border-error/40 px-3 py-2 text-xs text-error">
					{error}
				</p>
			)}

			<SettingsGroup label="Timer">
				<SettingsRow
					label="Start automatically in sessions"
					hint="Starts when you send a message or answer a question while the timer is stopped."
				>
					<Toggle
						checked={settings.autoStartOnInteraction}
						onChange={(v) => onPatch({ autoStartOnInteraction: v })}
						label="Start automatically in sessions"
					/>
				</SettingsRow>

				<SettingsRow
					label="Clock display"
					hint="Hiding seconds avoids clock pressure while keeping your time recorded."
				>
					<SettingsSegmentedControl<StudyDisplayMode>
						label="Clock display"
						testidPrefix="study-display"
						value={settings.displayMode}
						options={[
							{ value: "minutes", label: "Minutes" },
							{ value: "seconds", label: "Seconds" },
							{ value: "hidden", label: "Hidden" },
						]}
						onChange={(v) => onPatch({ displayMode: v })}
					/>
				</SettingsRow>

				<SettingsRow
					label="Default soft block goal"
					hint="Optional subtle progress bar; never stops or interrupts your flow."
				>
					<ThinSelect
						ariaLabel="Default soft block goal"
						testid="study-default-soft-goal"
						value={settings.defaultSoftGoalMinutes === null ? "0" : String(settings.defaultSoftGoalMinutes)}
						onChange={(v) => onPatch({ defaultSoftGoalMinutes: v === "0" ? null : Number(v) })}
					>
						<option value="0">Off</option>
						{SOFT_GOAL_PRESETS.map((m) => (
							<option key={m} value={String(m)}>
								{m} minutes
							</option>
						))}
					</ThinSelect>
				</SettingsRow>

				<SettingsRow label="Default break duration">
					<ThinSelect
						ariaLabel="Default break duration"
						testid="study-default-break"
						value={String(settings.defaultBreakMinutes)}
						onChange={(v) => onPatch({ defaultBreakMinutes: Number(v) })}
					>
						{BREAK_DURATION_PRESETS.map((m) => (
							<option key={m} value={String(m)}>
								{m} minutes
							</option>
						))}
					</ThinSelect>
				</SettingsRow>
			</SettingsGroup>

			<SettingsGroup label="Focus guard">
				<SettingsRow
					label="Pause when leaving the window"
					hint="Pauses when LearnHarness loses focus while you use another program. Suspended during off-screen study."
				>
					<Toggle
						checked={settings.autoPauseOnAway}
						onChange={(v) => onPatch({ autoPauseOnAway: v })}
						label="Pause when leaving the window"
					/>
				</SettingsRow>

				<SettingsRow label="Grace period outside window" dimmed={!settings.autoPauseOnAway}>
					<ThinSelect
						ariaLabel="Grace period outside window"
						testid="study-away-threshold"
						disabled={!settings.autoPauseOnAway}
						value={String(settings.awayThresholdMinutes)}
						onChange={(v) => onPatch({ awayThresholdMinutes: Number(v) })}
					>
						{AWAY_THRESHOLD_PRESETS.map((m) => (
							<option key={m} value={String(m)}>
								{m === 1 ? "1 minute" : `${m} minutes`}
							</option>
						))}
					</ThinSelect>
				</SettingsRow>

				<SettingsRow
					label="Pause on inactivity in app"
					hint="Pauses when idle while waiting on your input; never pauses while the tutor is generating a reply."
				>
					<Toggle
						checked={settings.autoPauseOnIdle}
						onChange={(v) => onPatch({ autoPauseOnIdle: v })}
						label="Pause on inactivity in app"
					/>
				</SettingsRow>

				<SettingsRow label="Inactivity threshold" dimmed={!settings.autoPauseOnIdle}>
					<ThinSelect
						ariaLabel="Inactivity threshold"
						testid="study-idle-threshold"
						disabled={!settings.autoPauseOnIdle}
						value={String(settings.idleThresholdMinutes)}
						onChange={(v) => onPatch({ idleThresholdMinutes: Number(v) })}
					>
						{IDLE_THRESHOLD_PRESETS.map((m) => (
							<option key={m} value={String(m)}>
								{m} minutes
							</option>
						))}
					</ThinSelect>
				</SettingsRow>
			</SettingsGroup>

			<SettingsGroup label="Notifications">
				<SettingsRow
					label="Notify when tutor finishes in background"
					hint="Silent desktop notification when a reply is ready while LearnHarness is unfocused."
				>
					<Toggle
						checked={settings.notifyTutorReady}
						onChange={(v) => onPatch({ notifyTutorReady: v })}
						label="Notify when tutor finishes in background"
					/>
				</SettingsRow>

				<SettingsRow
					label="Notify when paused after leaving window"
					hint="Silent reminder to bring you back to your session."
				>
					<Toggle
						checked={settings.notifyAwayPause}
						onChange={(v) => onPatch({ notifyAwayPause: v })}
						label="Notify when paused after leaving window"
					/>
				</SettingsRow>

				<SettingsRow label="Notify when a timed break ends">
					<Toggle
						checked={settings.notifyBreakEnd}
						onChange={(v) => onPatch({ notifyBreakEnd: v })}
						label="Notify when a timed break ends"
					/>
				</SettingsRow>

				<SettingsRow
					label="Gentle low-tone sound"
					hint="Off by default. Plays a quiet, low-pitched tone alongside desktop notifications."
				>
					<div className="flex items-center gap-2">
						<button
							type="button"
							data-testid="study-test-sound"
							onClick={onTestSound}
							className="rounded-sm border border-border px-2 py-1 font-ui text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
						>
							Test sound
						</button>
						<Toggle
							checked={settings.soundEnabled}
							onChange={(v) => onPatch({ soundEnabled: v })}
							label="Gentle low-tone sound"
						/>
					</div>
				</SettingsRow>
			</SettingsGroup>

			<SettingsGroup label="Calendar and history">
				<SettingsRow
					label="Study day starts at"
					hint="Late-night study before this hour counts toward the previous day."
				>
					<ThinSelect
						ariaLabel="Study day starts at"
						testid="study-day-start"
						value={String(settings.dayStartHour)}
						onChange={(v) => onPatch({ dayStartHour: Number(v) })}
					>
						{DAY_START_HOURS.map((h) => (
							<option key={h} value={String(h)}>
								{`${String(h).padStart(2, "0")}:00`}
							</option>
						))}
					</ThinSelect>
				</SettingsRow>

				<SettingsRow label="Week starts on">
					<SettingsSegmentedControl<StudyWeekStart>
						label="Week starts on"
						testidPrefix="study-week-start"
						value={settings.weekStartsOn}
						options={[
							{ value: "monday", label: "Monday" },
							{ value: "sunday", label: "Sunday" },
						]}
						onChange={(v) => onPatch({ weekStartsOn: v })}
					/>
				</SettingsRow>

				<SettingsRow
					label="Minimum automatic block"
					hint="Shorter segments are discarded automatically to keep history clean."
				>
					<ThinSelect
						ariaLabel="Minimum automatic block"
						testid="study-min-block"
						value={String(settings.minBlockSeconds)}
						onChange={(v) => onPatch({ minBlockSeconds: Number(v) })}
					>
						{MIN_BLOCK_PRESETS.map((s) => (
							<option key={s} value={String(s)}>
								{s < 60 ? `${s} seconds` : s === 60 ? "1 minute" : `${s / 60} minutes`}
							</option>
						))}
					</ThinSelect>
				</SettingsRow>
			</SettingsGroup>
		</div>
	);
}

export function StudyTimeSettings() {
	const ctx = useOptionalStudyTime();
	const [localSettings, setLocalSettings] = useState<StudyTimeSettings>(
		ctx?.settings ?? DEFAULT_STUDY_TIME_SETTINGS,
	);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		if (ctx) {
			setLocalSettings(ctx.settings);
			return;
		}
		let alive = true;
		void fetchStudyTimeStatus()
			.then((res) => {
				if (alive) setLocalSettings(res.settings);
			})
			.catch(() => undefined);
		return () => {
			alive = false;
		};
	}, [ctx]);

	const handlePatch = async (patch: Partial<StudyTimeSettings>) => {
		setError(null);
		setLocalSettings((prev) => ({ ...prev, ...patch }));
		try {
			if (ctx) {
				const saved = await ctx.updateSettings(patch);
				if (!saved) setError("Could not save study time settings.");
			} else {
				const res = await saveStudyTimeSettingsApi(patch);
				setLocalSettings(res.settings);
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not save study time settings.");
		}
	};

	return (
		<>
			<StudyTimeSettingsView settings={localSettings} error={error} onPatch={(p) => void handlePatch(p)} />
			<NeuroPacingSettingsSection />
		</>
	);
}
