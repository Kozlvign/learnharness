"use client";
/**
 * Settings → Study time → Neuro-pacing (fork, Wave 3 — Pillar 3.4b):
 * self-contained over /api/neuro-pacing/settings.
 */
import { useEffect, useState } from "react";
import { DEFAULT_NEURO_PACING_SETTINGS, WAKEFUL_REST_SECONDS, type NeuroPacingSettings, type WakefulRestSeconds } from "@/src/core";
import { SettingsGroup, SettingsRow, SettingsSegmentedControl, ThinSelect, Toggle } from "@/components/settings/controls";
import { fetchNeuroPacingSettings, saveNeuroPacingSettingsApi } from "./api";

const COOLDOWN_PRESETS = [5, 10, 20, 30, 60] as const;

export interface NeuroPacingSettingsViewProps {
	settings: NeuroPacingSettings;
	error?: string | null;
	onPatch(patch: Partial<NeuroPacingSettings>): void;
}

export function NeuroPacingSettingsView({ settings, error, onPatch }: NeuroPacingSettingsViewProps) {
	return (
		<div className="flex flex-col gap-1" data-testid="neuro-pacing-settings">
			{error && (
				<p role="alert" className="mb-2 rounded-sm border border-error/40 px-3 py-2 text-xs text-error">
					{error}
				</p>
			)}
			<SettingsGroup label="Neuro-pacing">
				<SettingsRow label="Wakeful rest" hint="A dismissible invitation to a short rest at natural stopping points: a finished run, a concluded problem, your soft goal.">
					<Toggle checked={settings.wakefulRestEnabled} onChange={(v) => onPatch({ wakefulRestEnabled: v })} label="Wakeful rest" />
				</SettingsRow>
				<SettingsRow label="Rest length" hint="Long enough for the brain to replay what you just practiced.">
					<SettingsSegmentedControl<string>
						label="Rest length"
						testidPrefix="neuro-rest-seconds"
						value={String(settings.wakefulRestSeconds)}
						options={WAKEFUL_REST_SECONDS.map((seconds) => ({ value: String(seconds), label: `${seconds}s` }))}
						onChange={(v) => onPatch({ wakefulRestSeconds: Number(v) as WakefulRestSeconds })}
					/>
				</SettingsRow>
				<SettingsRow label="Least time between invitations">
					<ThinSelect
						ariaLabel="Least time between invitations"
						testid="neuro-rest-cooldown"
						value={String(settings.wakefulRestCooldownMinutes)}
						onChange={(v) => onPatch({ wakefulRestCooldownMinutes: Number(v) })}
					>
						{[...new Set([...COOLDOWN_PRESETS, settings.wakefulRestCooldownMinutes])]
							.sort((a, b) => a - b)
							.map((minutes) => (
								<option key={minutes} value={String(minutes)}>
									{minutes} minutes
								</option>
							))}
					</ThinSelect>
				</SettingsRow>
				<SettingsRow label="Fatigue detector" hint="Reads your sitting length, slower answers, recent slips and help, and tells the tutor when you are tiring. No model calls.">
					<Toggle checked={settings.fatigueDetectorEnabled} onChange={(v) => onPatch({ fatigueDetectorEnabled: v })} label="Fatigue detector" />
				</SettingsRow>
				<SettingsRow label="Nightly 3-minute replay" hint="Closed-memory prompts on what you learned or repaired today, from the timer and Home. No model calls.">
					<Toggle checked={settings.nightlyReplayEnabled} onChange={(v) => onPatch({ nightlyReplayEnabled: v })} label="Nightly 3-minute replay" />
				</SettingsRow>
				<SettingsRow label="Silent reminder" hint="One silent notification when tonight's replay is ready.">
					<div className="flex items-center gap-2">
						<Toggle
							checked={settings.nightlyReminderEnabled}
							onChange={(v) => onPatch({ nightlyReminderEnabled: v })}
							label="Silent reminder"
						/>
						<ThinSelect
							ariaLabel="Reminder hour"
							testid="neuro-reminder-hour"
							value={String(settings.nightlyReminderHour)}
							onChange={(v) => onPatch({ nightlyReminderHour: Number(v) })}
						>
							{Array.from({ length: 24 }, (_, hour) => (
								<option key={hour} value={String(hour)}>
									{String(hour).padStart(2, "0")}:00
								</option>
							))}
						</ThinSelect>
					</div>
				</SettingsRow>
			</SettingsGroup>
		</div>
	);
}

export function NeuroPacingSettingsSection() {
	const [settings, setSettings] = useState<NeuroPacingSettings>(DEFAULT_NEURO_PACING_SETTINGS);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let alive = true;
		fetchNeuroPacingSettings()
			.then((res) => {
				if (alive) setSettings(res.settings);
			})
			.catch(() => undefined);
		return () => {
			alive = false;
		};
	}, []);

	const patch = async (next: Partial<NeuroPacingSettings>) => {
		setError(null);
		setSettings((prev) => ({ ...prev, ...next }));
		try {
			setSettings((await saveNeuroPacingSettingsApi(next)).settings);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not save the neuro-pacing settings.");
		}
	};

	return <NeuroPacingSettingsView settings={settings} error={error} onPatch={(next) => void patch(next)} />;
}
