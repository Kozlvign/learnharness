"use client";
/**
 * Settings → Reading (fork feature, docs/reading-flow.md): the teaching
 * pace, display math alignment, block focus mode at session start, the stuck
 * nudge and the read-aloud voice. Self-contained over /api/reading, like
 * Study time.
 */
import { useEffect, useRef, useState } from "react";
import {
	bindingForAction,
	formatBinding,
	LOCAL_TTS_VOICES,
	STUCK_NUDGE_MAX_MINUTES,
	STUCK_NUDGE_MIN_MINUTES,
	TTS_PITCH_MAX,
	TTS_PITCH_MIN,
	TTS_RATE_MAX,
	TTS_RATE_MIN,
	type DeliveryMode,
	type ReadAloudPrefs,
	type ReadingPrefs,
	type ReadingPrefsPatch,
	type SpeechLocale,
	type TeachingPace,
	type TtsStatusSnapshot,
} from "@/src/core";
import { SettingsGroup, SettingsRow, SettingsSegmentedControl, ThinSelect, Toggle } from "@/components/settings/controls";
import { deleteTtsVoice, fetchTtsStatus, startTtsDownload, updateTtsSettings } from "@/components/explainers/api";
import { useSpeechLocale } from "./message-read-aloud";
import { pickVoice, stopReadAloud, testVoice, useReadAloudAvailable, useSpeakingId, useVoices, voicesForLocale, type VoiceLike } from "./read-aloud";
import { useReadingPrefs } from "./reading-prefs";

const PACE_OPTIONS: readonly { value: TeachingPace; label: string }[] = [
	{ value: "concise", label: "Concise" },
	{ value: "question-first", label: "Question first" },
];

const DELIVERY_MODE_OPTIONS: readonly { value: DeliveryMode; label: string }[] = [
	{ value: "auto", label: "Auto (match concept)" },
	{ value: "concise-text", label: "Direct reading" },
	{ value: "visual", label: "Visual / Slides" },
	{ value: "hands-on", label: "Hands-on (Play first)" },
	{ value: "chalkboard", label: "Chalkboard Audio" },
	{ value: "micro-chat", label: "Micro-chat (light)" },
];

/** A range that saves once, on release (or a keyboard step), not per tick. */
function CommitRange({ label, min, max, step, value, format, testid, onCommit }: {
	label: string;
	min: number;
	max: number;
	step: number;
	value: number;
	format: (value: number) => string;
	testid: string;
	onCommit: (value: number) => void;
}) {
	const [draft, setDraft] = useState(value);
	const inputRef = useRef<HTMLInputElement>(null);
	const commitRef = useRef(onCommit);
	commitRef.current = onCommit;
	useEffect(() => setDraft(value), [value]);
	useEffect(() => {
		const input = inputRef.current;
		if (!input) return;
		const onChange = () => commitRef.current(Number(input.value));
		input.addEventListener("change", onChange);
		return () => input.removeEventListener("change", onChange);
	}, []);
	return (
		<span className="flex items-center gap-2">
			<input
				ref={inputRef}
				type="range"
				aria-label={label}
				aria-valuetext={format(draft)}
				data-testid={testid}
				min={min}
				max={max}
				step={step}
				value={draft}
				onChange={(e) => setDraft(Number(e.target.value))}
				className="h-1.5 w-40 accent-primary"
			/>
			<span className="w-12 text-right text-[11px] tabular-nums text-muted-foreground">{format(draft)}</span>
		</span>
	);
}

export interface ReadingSettingsViewProps {
	prefs: ReadingPrefs;
	error?: string | null;
	onPatch: (patch: ReadingPrefsPatch) => void;
	/** Read aloud is available in this browser. */
	speechAvailable: boolean;
	voices: readonly VoiceLike[];
	locale: SpeechLocale;
	testing: boolean;
	onTestVoice: (tts: ReadAloudPrefs) => void;
	/** Optional local neural TTS status snapshot (Phase 3). */
	localTts?: TtsStatusSnapshot | null;
	onLocalTtsEngine?: (engine: "local-neural" | "system") => void;
	onDownloadVoice?: (voiceId: string) => void;
	onRemoveVoice?: (voiceId: string, cancelOnly?: boolean) => void;
}

export function ReadingSettingsView({
	prefs,
	error,
	onPatch,
	speechAvailable,
	voices,
	locale,
	testing,
	onTestVoice,
	localTts,
	onLocalTtsEngine,
	onDownloadVoice,
	onRemoveVoice,
}: ReadingSettingsViewProps) {
	const languageVoices = voicesForLocale(voices, locale);
	const otherVoices = voices.filter((voice) => !languageVoices.includes(voice));
	const automatic = pickVoice(voices, locale, "");
	const chosenMissing = prefs.tts.voiceURI !== "" && !voices.some((voice) => voice.voiceURI === prefs.tts.voiceURI);
	return (
		<div className="flex flex-col gap-1" data-testid="reading-settings">
			{error && (
				<p role="alert" className="mb-2 rounded-sm border border-error/40 px-3 py-2 text-xs text-error">
					{error}
				</p>
			)}

			<SettingsGroup label="Teaching pace">
				<SettingsRow
					label="Default explanation mode"
					hint="Controls how new lessons present explanations by default. Every session can switch on the fly from its top bar."
				>
					<ThinSelect
						value={prefs.defaultDeliveryMode}
						ariaLabel="Default explanation mode"
						testid="reading-delivery-mode"
						onChange={(value) => onPatch({ defaultDeliveryMode: value as DeliveryMode })}
					>
						{DELIVERY_MODE_OPTIONS.map((opt) => (
							<option key={opt.value} value={opt.value}>{opt.label}</option>
						))}
					</ThinSelect>
				</SettingsRow>
				<SettingsRow
					label="Default pace"
					hint="Concise: the core first, examples step by step, details on demand. Question first: the tutor asks before explaining. Each session can switch in its top bar."
				>
					<SettingsSegmentedControl
						label="Default pace"
						options={PACE_OPTIONS}
						value={prefs.defaultPace}
						testidPrefix="reading-pace"
						onChange={(pace) => onPatch({ defaultPace: pace })}
					/>
				</SettingsRow>
			</SettingsGroup>

			<SettingsGroup label="Reading">
				<SettingsRow label="Align display math left" hint="Equations on their own line start near the text instead of the middle of the column.">
					<Toggle checked={prefs.leftAlignMath} onChange={(on) => onPatch({ leftAlignMath: on })} label="Align display math left" />
				</SettingsRow>
				<SettingsRow label="Start sessions in block focus mode" hint={`The latest message reads one block at a time: ↓ / ↑ or J / K, or a click. Toggle it in a session with the focus button or ${formatBinding(bindingForAction("toggle-focus-mode"))}.`}>
					<Toggle checked={prefs.focusMode} onChange={(on) => onPatch({ focusMode: on })} label="Start sessions in block focus mode" />
				</SettingsRow>
				{/* Fork: the stuck nudge (docs/reading-flow.md). */}
				<SettingsRow label="Gentle hint nudge when stuck" hint="After a while on an open check, a quiet line offers the next hint or a hint on your notebook. No timer is shown; time counts only while the window is visible.">
					<Toggle checked={prefs.stuckNudge.enabled} onChange={(on) => onPatch({ stuckNudge: { enabled: on } })} label="Gentle hint nudge when stuck" />
				</SettingsRow>
				{prefs.stuckNudge.enabled && (
					<SettingsRow label="Nudge after">
						<CommitRange
							label="Nudge after"
							min={STUCK_NUDGE_MIN_MINUTES}
							max={STUCK_NUDGE_MAX_MINUTES}
							step={1}
							value={prefs.stuckNudge.minutes}
							format={(value) => `${value} min`}
							testid="reading-stuck-minutes"
							onCommit={(minutes) => onPatch({ stuckNudge: { minutes } })}
						/>
					</SettingsRow>
				)}
			</SettingsGroup>

			<SettingsGroup label="Focus & calculation">
				<SettingsRow
					label="Pre-submit checklist"
					hint="Shows a quiet, non-blocking 3-item self-check above Submit on multi-step open checks (rung 3+) and practice problems."
				>
					<Toggle
						checked={prefs.preSubmitChecklist}
						onChange={(on) => onPatch({ preSubmitChecklist: on })}
						label="Pre-submit checklist"
					/>
				</SettingsRow>
				<SettingsRow
					label="Notebook calculation guides"
					hint="Enables the 'Calculation blocks' paper layout in Sketch and a quick 'New page for this question' button in the Notebook."
				>
					<Toggle
						checked={prefs.calcBlocksGuide}
						onChange={(on) => onPatch({ calcBlocksGuide: on })}
						label="Notebook calculation guides"
					/>
				</SettingsRow>
			</SettingsGroup>

			<SettingsGroup label="Read aloud">
				{localTts && onLocalTtsEngine && (
					<>
						<SettingsRow
							label="Voice engine"
							hint="Offline neural Piper voices run locally on CPU with no API key (used by Chalkboard Audio and Listen), falling back to system voices when missing."
						>
							<SettingsSegmentedControl
								label="Voice engine"
								options={[
									{ value: "local-neural" as const, label: "Local neural" },
									{ value: "system" as const, label: "System" },
								]}
								value={localTts.settings.engine}
								testidPrefix="tts-engine"
								onChange={onLocalTtsEngine}
							/>
						</SettingsRow>
						{localTts.settings.engine === "local-neural" && LOCAL_TTS_VOICES.map((voice) => {
							const st = localTts.models[voice.id] ?? { state: "missing" as const };
							const pct = st.state === "downloading" && st.total > 0 ? Math.min(100, Math.floor((st.received / st.total) * 100)) : 0;
							return (
								<SettingsRow
									key={voice.id}
									label={voice.label}
									hint={st.state === "error" ? st.error : `${voice.attribution} · ~${voice.approxMb} MB`}
								>
									<div className="flex items-center gap-2">
										{st.state === "missing" || st.state === "error" ? (
											<button
												type="button"
												data-testid={`tts-download-${voice.id}`}
												onClick={() => onDownloadVoice?.(voice.id)}
												className="flex h-7 cursor-pointer items-center rounded-sm border border-border bg-background px-2 font-ui text-xs text-foreground hover:border-muted-foreground/50"
											>
												Download (~{voice.approxMb} MB)
											</button>
										) : st.state === "downloading" || st.state === "extracting" ? (
											<>
												<span className="text-xs tabular-nums text-muted-foreground">
													{st.state === "extracting" ? "Extracting…" : `${pct}%`}
												</span>
												<button
													type="button"
													onClick={() => onRemoveVoice?.(voice.id, true)}
													className="flex h-7 cursor-pointer items-center rounded-sm border border-border px-2 font-ui text-xs text-muted-foreground hover:text-foreground"
												>
													Cancel
												</button>
											</>
										) : (
											<>
												<span className="text-xs text-emerald-600 dark:text-emerald-400">Ready</span>
												<button
													type="button"
													data-testid={`tts-remove-${voice.id}`}
													onClick={() => onRemoveVoice?.(voice.id, false)}
													className="flex h-7 cursor-pointer items-center rounded-sm border border-border px-2 font-ui text-xs text-muted-foreground hover:text-foreground"
												>
													Remove
												</button>
											</>
										)}
									</div>
								</SettingsRow>
							);
						})}
					</>
				)}
				{!speechAvailable ? (
					<p className="text-xs text-muted-foreground">This browser has no speech voices.</p>
				) : (
					<>
						<SettingsRow label="Voice" hint={automatic ? `Automatic: ${automatic.name}` : "Automatic: the system's default voice"}>
							<ThinSelect
								value={chosenMissing ? "" : prefs.tts.voiceURI}
								ariaLabel="Voice"
								testid="reading-voice"
								onChange={(voiceURI) => onPatch({ tts: { voiceURI } })}
							>
								<option value="">Automatic</option>
								{languageVoices.length > 0 && (
									<optgroup label="Tutor's language">
										{languageVoices.map((voice) => <option key={voice.voiceURI} value={voice.voiceURI}>{voice.name}</option>)}
									</optgroup>
								)}
								{otherVoices.length > 0 && (
									<optgroup label="Other languages">
										{otherVoices.map((voice) => <option key={voice.voiceURI} value={voice.voiceURI}>{voice.name} ({voice.lang})</option>)}
									</optgroup>
								)}
							</ThinSelect>
						</SettingsRow>
						<SettingsRow label="Speed">
							<CommitRange
								label="Speed"
								min={TTS_RATE_MIN}
								max={TTS_RATE_MAX}
								step={0.05}
								value={prefs.tts.rate}
								format={(value) => `${value.toFixed(2)}×`}
								testid="reading-rate"
								onCommit={(rate) => onPatch({ tts: { rate } })}
							/>
						</SettingsRow>
						<SettingsRow label="Pitch" hint="Lower is deeper.">
							<CommitRange
								label="Pitch"
								min={TTS_PITCH_MIN}
								max={TTS_PITCH_MAX}
								step={0.01}
								value={prefs.tts.pitch}
								format={(value) => value.toFixed(2)}
								testid="reading-pitch"
								onCommit={(pitch) => onPatch({ tts: { pitch } })}
							/>
						</SettingsRow>
						<SettingsRow label="Test voice" hint="A short sentence with these settings. Nothing ever reads on its own.">
							<button
								type="button"
								data-testid="reading-test-voice"
								onClick={() => onTestVoice(prefs.tts)}
								className="flex h-7 items-center rounded-sm border border-border bg-background px-2 font-ui text-xs text-foreground transition-colors hover:border-muted-foreground/50"
							>
								{testing ? "Stop" : "Test voice"}
							</button>
						</SettingsRow>
					</>
				)}
			</SettingsGroup>
		</div>
	);
}

export function ReadingSettings() {
	const { prefs, error, update } = useReadingPrefs();
	const speechAvailable = useReadAloudAvailable();
	const voices = useVoices();
	const locale = useSpeechLocale();
	const testing = useSpeakingId() === "lh:test-voice";
	const [localTts, setLocalTts] = useState<TtsStatusSnapshot | null>(null);

	useEffect(() => {
		let cancelled = false;
		const load = () => {
			void fetchTtsStatus().then((snap) => {
				if (!cancelled && snap) setLocalTts(snap);
			});
		};
		load();
		const id = window.setInterval(() => {
			setLocalTts((current) => {
				const busy = current && Object.values(current.models).some((m) => m.state === "downloading" || m.state === "extracting");
				if (busy) load();
				return current;
			});
		}, 1000);
		return () => {
			cancelled = true;
			window.clearInterval(id);
		};
	}, []);

	return (
		<ReadingSettingsView
			prefs={prefs}
			error={error}
			onPatch={(patch) => void update(patch)}
			speechAvailable={speechAvailable}
			voices={voices}
			locale={locale}
			testing={testing}
			onTestVoice={(tts) => (testing ? stopReadAloud() : testVoice(tts, locale))}
			localTts={localTts}
			onLocalTtsEngine={(engine) => void updateTtsSettings({ engine }).then(setLocalTts).catch(() => {})}
			onDownloadVoice={(voiceId) => void startTtsDownload(voiceId).then(setLocalTts).catch(() => {})}
			onRemoveVoice={(voiceId, cancelOnly) => void deleteTtsVoice(voiceId, cancelOnly).then(setLocalTts).catch(() => {})}
		/>
	);
}
