"use client";
/**
 * Reusable Protégé ("Skeptical Learner with Causal Bugs") + Timed 3-Minute
 * Oral Defense (Viva Voce) + Automatic Taboo Mode Studio (fork, Wave 2 — Pillar 2.2).
 *
 * Launchable from:
 *  - Teaching session top bar ("Defend / Protégé")
 *  - Atlas plan closing / handover view ("3-min Oral Defense")
 *  - Inline tutor invitation (`ProtegeInviteCard`)
 *  - Wave 3 Capstone Rung 6+ closing (via `target: { kind: "capstone", ... }`)
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	AlertTriangleIcon,
	CheckCircle2Icon,
	ClockIcon,
	GraduationCapIcon,
	Loader2Icon,
	MicIcon,
	MicOffIcon,
	PlusIcon,
	SendIcon,
	ShieldBanIcon,
	SparklesIcon,
	Volume2Icon,
	VolumeXIcon,
	XIcon,
} from "lucide-react";
import {
	VIVA_VOCE_DURATION_SEC,
	VIVA_VOCE_FREE_EXPLANATION_SEC,
	tabooScanText,
	type ProtegeMode,
	type ProtegePhase,
	type ProtegeRubric,
	type ProtegeSessionRecord,
	type ProtegeTarget,
	type SpeechLocale,
} from "@/src/core";
import { HostDialog } from "@/components/host-dialog";
import { useReadingPrefs } from "@/components/reading/reading-prefs";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
	applyProtegeHandoverApi,
	createProtegeSessionApi,
	finishProtegeSessionApi,
	patchProtegeSessionApi,
	streamProtegeTurnApi,
} from "./api";
import { ProtegeMicController, ProtegeSpeaker, type ProtegeMicStatus } from "./voice-loop";

export interface ProtegeStudioDialogProps {
	open: boolean;
	target: ProtegeTarget;
	initialMode?: ProtegeMode;
	suggestedTaboo?: string[];
	locale?: SpeechLocale;
	/** True when linked to a session with a multi-plan Atlas (enables "Apply to handover"). */
	hasAtlas?: boolean;
	onClose(): void;
	onCompleted?(session: ProtegeSessionRecord): void;
}

function formatClock(sec: number): string {
	const clamped = Math.max(0, Math.floor(sec));
	const m = Math.floor(clamped / 60);
	const s = clamped % 60;
	return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function ProtegeStudioDialog({
	open,
	target,
	initialMode = "skeptical-learner",
	suggestedTaboo,
	locale = "pt-BR",
	hasAtlas = false,
	onClose,
	onCompleted,
}: ProtegeStudioDialogProps) {
	const { prefs } = useReadingPrefs();
	const [mode, setMode] = useState<ProtegeMode>(initialMode);
	const [session, setSession] = useState<ProtegeSessionRecord | null>(null);
	const [booting, setBooting] = useState(false);
	const [draft, setDraft] = useState("");
	const [usedVoice, setUsedVoice] = useState(false);
	const [streaming, setStreaming] = useState(false);
	const [streamText, setStreamText] = useState("");
	const [grading, setGrading] = useState(false);
	const [applyingHandover, setApplyingHandover] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [tabooConfirmBypass, setTabooConfirmBypass] = useState(false);

	// Voice state
	const [autoSpeak, setAutoSpeak] = useState(true);
	const [speaking, setSpeaking] = useState(false);
	const [micStatus, setMicStatus] = useState<ProtegeMicStatus>("idle");
	const [micMessage, setMicMessage] = useState<string | null>(null);

	// Calm 3-minute Viva Voce clock (never locks or auto-submits!)
	const [elapsedSec, setElapsedSec] = useState(0);
	const [targetDurationSec, setTargetDurationSec] = useState(VIVA_VOCE_DURATION_SEC);
	const [clockRunning, setClockRunning] = useState(false);

	const speakerRef = useRef<ProtegeSpeaker | null>(null);
	const micRef = useRef<ProtegeMicController | null>(null);
	const abortRef = useRef<AbortController | null>(null);
	const transcriptEndRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		speakerRef.current = new ProtegeSpeaker();
		micRef.current = new ProtegeMicController({
			onStatus: (status, detail) => {
				setMicStatus(status);
				setMicMessage(detail ?? null);
			},
			onTranscriptChunk: (chunk) => {
				setUsedVoice(true);
				setTabooConfirmBypass(false);
				setDraft((prev) => (prev.trim() ? `${prev.trim()} ${chunk}` : chunk));
			},
		});
		return () => {
			abortRef.current?.abort();
			speakerRef.current?.stop();
			micRef.current?.cancel();
		};
	}, []);

	// Sync initialMode when opening
	useEffect(() => {
		if (!open) return;
		setMode(initialMode);
		setSession(null);
		setDraft("");
		setStreamText("");
		setError(null);
		setElapsedSec(0);
		setTargetDurationSec(VIVA_VOCE_DURATION_SEC);
		setClockRunning(false);
		setTabooConfirmBypass(false);
	}, [open, initialMode, target.title]);

	// Calm timer tick for Viva Voce
	useEffect(() => {
		if (!clockRunning || session?.status !== "active" || session.mode !== "viva-voce") return;
		const id = setInterval(() => setElapsedSec((prev) => prev + 1), 1000);
		return () => clearInterval(id);
	}, [clockRunning, session?.status, session?.mode]);

	// Auto-scroll conversation
	useEffect(() => {
		transcriptEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
	}, [session?.turns.length, streamText]);

	const speakReply = useCallback((text: string) => {
		if (!autoSpeak || !text.trim()) return;
		void speakerRef.current?.speak({
			text,
			locale,
			speed: prefs.tts.rate,
			ttsPrefs: prefs.tts,
			onStateChange: (s) => setSpeaking(s.speaking),
		});
	}, [autoSpeak, locale, prefs.tts]);

	const startSession = useCallback(async (chosenMode: ProtegeMode) => {
		setBooting(true);
		setError(null);
		setStreamText("");
		setElapsedSec(0);
		setTargetDurationSec(VIVA_VOCE_DURATION_SEC);
		try {
			const created = await createProtegeSessionApi({
				mode: chosenMode,
				target,
				tabooEnabled: true,
				suggestedTaboo,
				...(chosenMode === "viva-voce" ? { durationTargetSec: VIVA_VOCE_DURATION_SEC } : {}),
			});
			setSession(created);
			if (chosenMode === "viva-voce") setClockRunning(true);

			// Kick off opening line from the Skeptical Learner or Examiner
			setStreaming(true);
			const ctrl = new AbortController();
			abortRef.current = ctrl;
			const res = await streamProtegeTurnApi(
				created.id,
				{ kickoff: true },
				{ signal: ctrl.signal, onDelta: setStreamText },
			);
			setStreamText("");
			if (res.session) setSession(res.session);
			if (res.text) speakReply(res.text);
		} catch (err) {
			if (!abortRef.current?.signal.aborted) {
				setError(err instanceof Error ? err.message : "Could not start the session.");
			}
		} finally {
			setBooting(false);
			setStreaming(false);
		}
	}, [target, suggestedTaboo, speakReply]);

	// Auto-create session when dialog opens
	useEffect(() => {
		if (!open || session || booting) return;
		void startSession(initialMode);
	}, [open, session, booting, initialMode, startSession]);

	// Live real-time Taboo scanner (0ms)
	const liveScan = useMemo(() => {
		if (!session || !session.tabooEnabled) return { violations: [], matches: [], totalCount: 0 };
		return tabooScanText(draft, session.tabooTerms);
	}, [draft, session]);

	const violatedIds = useMemo(() => new Set(liveScan.violations.map((v) => v.termId)), [liveScan.violations]);

	const currentPhase: ProtegePhase = useMemo(() => {
		if (!session) return "causal-probe";
		if (session.mode === "skeptical-learner") return "causal-probe";
		const learnerTurns = session.turns.filter((t) => t.role === "learner").length;
		return learnerTurns === 0 && elapsedSec < VIVA_VOCE_FREE_EXPLANATION_SEC ? "free-explanation" : "cross-exam";
	}, [session, elapsedSec]);

	const sendTurn = useCallback(async (force = false) => {
		if (!session || session.status !== "active" || streaming || grading) return;
		const text = draft.trim();
		if (!text) return;
		// Soft warning before sending when Taboo terms were detected
		if (session.tabooEnabled && liveScan.totalCount > 0 && !force && !tabooConfirmBypass) {
			setTabooConfirmBypass(true);
			return;
		}
		micRef.current?.stop();
		speakerRef.current?.stop();
		setTabooConfirmBypass(false);
		setError(null);
		setStreaming(true);
		setStreamText("");
		const channel = usedVoice ? "voice" : "text";
		setDraft("");
		setUsedVoice(false);

		// Optimistic learner turn display
		const optimisticId = `opt_${Date.now()}`;
		setSession((prev) => prev ? {
			...prev,
			turns: [
				...prev.turns,
				{
					id: optimisticId,
					role: "learner",
					phase: currentPhase,
					text,
					inputChannel: channel,
					...(liveScan.violations.length > 0 ? { tabooViolations: liveScan.violations } : {}),
					at: new Date().toISOString(),
				},
			],
		} : prev);

		try {
			const ctrl = new AbortController();
			abortRef.current = ctrl;
			const res = await streamProtegeTurnApi(
				session.id,
				{ text, phase: currentPhase, inputChannel: channel, elapsedSec },
				{ signal: ctrl.signal, onDelta: setStreamText },
			);
			setStreamText("");
			if (res.session) setSession(res.session);
			if (res.text) speakReply(res.text);
		} catch (err) {
			if (!abortRef.current?.signal.aborted) {
				setError(err instanceof Error ? err.message : "Could not send response.");
			}
		} finally {
			setStreaming(false);
		}
	}, [session, streaming, grading, draft, liveScan, tabooConfirmBypass, usedVoice, currentPhase, elapsedSec, speakReply]);

	const toggleMic = useCallback(() => {
		if (micStatus === "recording" || micStatus === "connecting") {
			micRef.current?.stop();
		} else {
			speakerRef.current?.stop();
			void micRef.current?.start();
		}
	}, [micStatus]);

	// Spacebar push-to-talk toggle when focus is outside text inputs
	useEffect(() => {
		if (!open || !session || session.status !== "active") return;
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.code !== "Space" || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
			const el = e.target as HTMLElement | null;
			if (el && (el.tagName === "TEXTAREA" || el.tagName === "INPUT" || el.tagName === "BUTTON" || el.isContentEditable)) return;
			e.preventDefault();
			toggleMic();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [open, session, toggleMic]);

	const toggleTaboo = async () => {
		if (!session || session.status !== "active") return;
		const next = !session.tabooEnabled;
		setSession({ ...session, tabooEnabled: next });
		setTabooConfirmBypass(false);
		try {
			const updated = await patchProtegeSessionApi(session.id, { tabooEnabled: next });
			setSession(updated);
		} catch {
			// keep optimistic state
		}
	};

	const removeTabooTerm = async (termId: string) => {
		if (!session || session.status !== "active" || session.turns.some((t) => t.role === "learner")) return;
		const nextTerms = session.tabooTerms.filter((t) => t.id !== termId);
		setSession({ ...session, tabooTerms: nextTerms });
		try {
			const updated = await patchProtegeSessionApi(session.id, { tabooTerms: nextTerms });
			setSession(updated);
		} catch {
			// ignore
		}
	};

	const finishAndGrade = async () => {
		if (!session || grading || streaming) return;
		micRef.current?.stop();
		speakerRef.current?.stop();
		setClockRunning(false);
		setGrading(true);
		setError(null);
		try {
			const completed = await finishProtegeSessionApi(session.id);
			setSession(completed);
			onCompleted?.(completed);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not grade the defense.");
		} finally {
			setGrading(false);
		}
	};

	const applyHandover = async () => {
		if (!session || applyingHandover) return;
		setApplyingHandover(true);
		setError(null);
		try {
			const updated = await applyProtegeHandoverApi(session.id);
			setSession(updated);
			onCompleted?.(updated);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not update Atlas handover.");
		} finally {
			setApplyingHandover(false);
		}
	};

	const learnerTurnCount = session?.turns.filter((t) => t.role === "learner").length ?? 0;
	const canSwitchMode = !booting && !streaming && learnerTurnCount === 0 && session?.status === "active";
	const overtime = session?.mode === "viva-voce" && elapsedSec >= targetDurationSec;
	const progressPct = session?.mode === "viva-voce" ? Math.min(100, Math.round((elapsedSec / Math.max(1, targetDurationSec)) * 100)) : 0;

	return (
		<HostDialog
			open={open}
			onClose={() => {
				abortRef.current?.abort();
				speakerRef.current?.stop();
				micRef.current?.cancel();
				onClose();
				return "closed";
			}}
			aria-label="Protégé and Oral Defense Studio"
			backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-[1px]" }}
			frame={
				<div
					data-testid="protege-studio-dialog"
					onClick={(e) => e.stopPropagation()}
					className="mx-4 flex h-[min(86dvh,760px)] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-border bg-card shadow-2xl"
				/>
			}
		>
			{/* Header */}
			<div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
				<GraduationCapIcon aria-hidden className="size-4 text-primary" />
				<div className="min-w-0 flex-1">
					<h2 className="truncate text-sm font-semibold">
						{mode === "viva-voce" ? "3-min Oral Defense (Viva Voce)" : "Protégé — Skeptical Learner"}
					</h2>
					<p data-lh-i18n="off" className="truncate text-xs text-muted-foreground">{target.title}</p>
				</div>

				{/* Mode switcher (before first learner turn) */}
				{canSwitchMode && (
					<div className="flex rounded-md border border-border bg-muted/30 p-0.5 text-xs">
						<button
							type="button"
							data-testid="protege-mode-skeptical"
							onClick={() => { setMode("skeptical-learner"); void startSession("skeptical-learner"); }}
							className={cn(
								"rounded px-2 py-1 transition-colors",
								mode === "skeptical-learner" ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
							)}
						>
							Skeptical Learner
						</button>
						<button
							type="button"
							data-testid="protege-mode-viva"
							onClick={() => { setMode("viva-voce"); void startSession("viva-voce"); }}
							className={cn(
								"rounded px-2 py-1 transition-colors",
								mode === "viva-voce" ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
							)}
						>
							Oral Defense (3m)
						</button>
					</div>
				)}

				{/* Auto-speak (Piper TTS) toggle */}
				<Button
					size="icon-sm"
					variant="ghost"
					data-testid="protege-audio-toggle"
					aria-label={autoSpeak ? "Mute voice replies" : "Unmute voice replies"}
					onClick={() => {
						if (autoSpeak) speakerRef.current?.stop();
						setAutoSpeak((v) => !v);
					}}
				>
					{autoSpeak ? <Volume2Icon className={cn("size-4", speaking && "text-primary")} /> : <VolumeXIcon className="size-4 text-muted-foreground" />}
				</Button>

				<Button size="icon-sm" variant="ghost" aria-label="Close" onClick={onClose}>
					<XIcon className="size-4" />
				</Button>
			</div>

			{/* Calm 3-minute Viva Voce progress bar (never locks or auto-submits) */}
			{session?.mode === "viva-voce" && session.status === "active" && (
				<div data-testid="protege-viva-timer" className="flex items-center gap-3 border-b border-border/70 bg-muted/20 px-4 py-2 text-xs">
					<ClockIcon aria-hidden className="size-3.5 shrink-0 text-primary" />
					<span className="font-mono tabular-nums text-foreground">
						{formatClock(elapsedSec)} / {formatClock(targetDurationSec)}
					</span>
					<span className="text-muted-foreground">
						{currentPhase === "free-explanation"
							? "Phase 1: 1-min unassisted explanation"
							: overtime
								? "Suggested time complete — wrap up or extend anytime"
								: "Phase 2: Cross-examination"}
					</span>
					<div className="h-1.5 min-w-16 flex-1 overflow-hidden rounded-full bg-muted">
						<div className="h-full bg-primary/70 transition-all duration-500" style={{ width: `${progressPct}%` }} />
					</div>
					<button
						type="button"
						data-testid="protege-extend-timer"
						onClick={() => setTargetDurationSec((prev) => prev + 30)}
						className="inline-flex items-center gap-0.5 rounded border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
					>
						<PlusIcon className="size-3" /> 30s
					</button>
				</div>
			)}

			{/* Automatic Living Glossary Taboo Bar */}
			{session && (
				<div data-testid="protege-taboo-bar" className="flex flex-wrap items-center gap-1.5 border-b border-border/70 bg-muted/10 px-4 py-2 text-xs">
					<button
						type="button"
						data-testid="protege-taboo-toggle"
						disabled={session.status !== "active"}
						onClick={() => void toggleTaboo()}
						className={cn(
							"inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-medium transition-colors",
							session.tabooEnabled
								? "border-primary/40 bg-primary/10 text-foreground"
								: "border-border text-muted-foreground",
						)}
					>
						<ShieldBanIcon className="size-3" />
						<span>{session.tabooEnabled ? "Taboo Mode: on" : "Taboo Mode: off"}</span>
					</button>

					{session.tabooEnabled && session.tabooTerms.map((term) => {
						const hit = violatedIds.has(term.id);
						const count = liveScan.violations.find((v) => v.termId === term.id)?.count ?? 0;
						return (
							<span
								key={term.id}
								data-testid={`protege-taboo-chip-${term.id}`}
								data-violated={hit ? "true" : "false"}
								className={cn(
									"inline-flex items-center gap-1 rounded-full border px-2 py-0.5 transition-colors",
									hit
										? "border-[color:var(--lh-error)] bg-[color:var(--lh-error)]/15 font-medium text-[color:var(--lh-error)]"
										: "border-border bg-background text-muted-foreground",
								)}
							>
								<span data-lh-i18n="off">{term.term}</span>
								{hit && <span className="font-mono text-[10px]">{count}×</span>}
								{learnerTurnCount === 0 && session.status === "active" && (
									<button
										type="button"
										aria-label={`Remove taboo term ${term.term}`}
										onClick={() => void removeTabooTerm(term.id)}
										className="opacity-60 hover:opacity-100"
									>
										<XIcon className="size-3" />
									</button>
								)}
							</span>
						);
					})}

					{session.tabooEnabled && session.tabooTerms.length === 0 && (
						<span className="text-muted-foreground">No glossary terms yet — explain causally in plain words.</span>
					)}
				</div>
			)}

			{/* Body: Active conversation OR Completed Rubric */}
			<div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4">
				{booting && !session && (
					<div className="flex items-center gap-2 text-sm text-muted-foreground">
						<Loader2Icon className="size-4 animate-spin" /> Preparing session and glossary taboo terms…
					</div>
				)}

				{session?.turns.map((turn) => (
					<div
						key={turn.id}
						data-testid={`protege-turn-${turn.role}`}
						className={cn(
							"max-w-[85%] rounded-xl border px-3.5 py-2.5 text-sm leading-relaxed",
							turn.role === "learner"
								? "ml-auto border-primary/30 bg-primary/10 text-foreground"
								: "mr-auto border-border bg-muted/40 text-foreground",
						)}
					>
						<div className="mb-1 flex items-center gap-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
							<span>
								{turn.role === "learner"
									? (turn.inputChannel === "voice" ? "You (voice)" : "You")
									: (session.mode === "viva-voce" ? "Examiner" : "Skeptical learner")}
							</span>
							{turn.tabooViolations && turn.tabooViolations.length > 0 && (
								<span className="text-[color:var(--lh-error)]">
									{`· taboo: ${turn.tabooViolations.map((v) => `${v.term} (${v.count}×)`).join(", ")}`}
								</span>
							)}
						</div>
						<div data-lh-i18n="off" className="whitespace-pre-wrap">{turn.text}</div>
					</div>
				))}

				{streaming && (
					<div className="mr-auto max-w-[85%] rounded-xl border border-border bg-muted/40 px-3.5 py-2.5 text-sm leading-relaxed">
						<div className="mb-1 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
							<Loader2Icon className="size-3 animate-spin" />
							<span>{mode === "viva-voce" ? "Examiner" : "Skeptical learner"}</span>
						</div>
						<div data-lh-i18n="off" className="whitespace-pre-wrap">{streamText || "…"}</div>
					</div>
				)}

				{session?.status === "completed" && session.rubric && (
					<RubricPanel
						rubric={session.rubric}
						handoverApplied={session.handoverApplied === true}
						showHandoverButton={hasAtlas && (target.kind === "atlas-plan" || target.kind === "plan-node")}
						applyingHandover={applyingHandover}
						onApplyHandover={() => void applyHandover()}
					/>
				)}

				{error && (
					<p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
						{error}
					</p>
				)}
				<div ref={transcriptEndRef} />
			</div>

			{/* Footer: Dual Voice + Text composer */}
			{session && session.status === "active" && (
				<div className="flex flex-col gap-2 border-t border-border bg-background/60 px-4 py-3">
					{/* Soft inline warning when Taboo terms are detected */}
					{tabooConfirmBypass && liveScan.totalCount > 0 && (
						<div data-testid="protege-taboo-warning" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[color:var(--lh-warning)]/50 bg-[color:var(--lh-warning)]/10 px-3 py-2 text-xs">
							<span className="flex items-center gap-1.5 text-foreground">
								<AlertTriangleIcon className="size-3.5 shrink-0 text-[color:var(--lh-warning)]" />
								{liveScan.totalCount === 1
									? `You used 1 taboo term (${liveScan.violations.map((v) => v.term).join(", ")}). Rephrase causally or send anyway?`
									: `You used ${liveScan.totalCount} taboo terms (${liveScan.violations.map((v) => v.term).join(", ")}). Rephrase causally or send anyway?`}
							</span>
							<div className="flex gap-1.5">
								<Button size="sm" variant="ghost" onClick={() => setTabooConfirmBypass(false)}>Rephrase</Button>
								<Button size="sm" variant="outline" data-testid="protege-send-anyway" onClick={() => void sendTurn(true)}>Send anyway</Button>
							</div>
						</div>
					)}

					{micStatus === "model-missing" && (
						<p data-testid="protege-mic-missing" className="text-xs text-muted-foreground">
							Local Parakeet dictation model is not downloaded yet (Settings → Providers → Dictation). You can keep defending by typing below.
						</p>
					)}
					{micStatus === "error" && micMessage && (
						<p className="text-xs text-destructive">{micMessage}</p>
					)}

					<div className="flex items-end gap-2">
						<Button
							type="button"
							size="icon"
							variant={micStatus === "recording" ? "destructive" : "outline"}
							data-testid="protege-mic-button"
							aria-label={micStatus === "recording" ? "Stop speaking" : "Speak with local Parakeet"}
							disabled={streaming || grading || micStatus === "finishing"}
							onClick={toggleMic}
							title="Toggle microphone (Space outside text field)"
						>
							{micStatus === "connecting" || micStatus === "finishing"
								? <Loader2Icon className="size-4 animate-spin" />
								: micStatus === "recording"
									? <MicOffIcon className="size-4" />
									: <MicIcon className="size-4" />}
						</Button>

						<Textarea
							data-testid="protege-draft"
							rows={2}
							value={draft}
							disabled={streaming || grading}
							onChange={(e) => {
								setDraft(e.target.value);
								setTabooConfirmBypass(false);
							}}
							onKeyDown={(e) => {
								if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
									e.preventDefault();
									void sendTurn();
								}
							}}
							placeholder={
								micStatus === "recording"
									? "Listening with local Parakeet… spoken stretches appear here live."
									: "Explain causally in your own words (or press mic to speak) · Ctrl+Enter to send"
							}
							className="min-h-11 flex-1 resize-none text-sm"
						/>

						<div className="flex flex-col gap-1.5">
							<Button
								type="button"
								size="sm"
								data-testid="protege-send"
								disabled={streaming || grading || !draft.trim()}
								onClick={() => void sendTurn()}
							>
								<SendIcon className="size-3.5" /> Send
							</Button>
							<Button
								type="button"
								size="sm"
								variant="outline"
								data-testid="protege-finish"
								disabled={streaming || grading || learnerTurnCount === 0}
								onClick={() => void finishAndGrade()}
							>
								{grading ? <Loader2Icon className="size-3.5 animate-spin" /> : <SparklesIcon className="size-3.5" />}
								{grading ? "Grading…" : "Finish & grade"}
							</Button>
						</div>
					</div>
				</div>
			)}

			{session?.status === "completed" && (
				<div className="flex items-center justify-end gap-2 border-t border-border px-4 py-3">
					<Button size="sm" onClick={onClose}>Done</Button>
				</div>
			)}
		</HostDialog>
	);
}

function RubricPanel({
	rubric,
	handoverApplied,
	showHandoverButton,
	applyingHandover,
	onApplyHandover,
}: {
	rubric: ProtegeRubric;
	handoverApplied: boolean;
	showHandoverButton: boolean;
	applyingHandover: boolean;
	onApplyHandover(): void;
}) {
	const dimensions: Array<{ label: string; score: number }> = [
		{ label: "Causal clarity", score: rubric.scores.causalClarity },
		{ label: "Hypothesis armor", score: rubric.scores.hypothesisArmor },
		{ label: "Original example", score: rubric.scores.originalExample },
		{ label: "Jargon independence", score: rubric.scores.jargonIndependence },
	];

	const verdictLabel =
		rubric.verdict === "passed" ? "Passed" : rubric.verdict === "partial" ? "Partial" : "Needs repair";
	const verdictColor =
		rubric.verdict === "passed"
			? "border-[color:var(--lh-success)]/50 bg-[color:var(--lh-success)]/10 text-[color:var(--lh-success)]"
			: rubric.verdict === "partial"
				? "border-[color:var(--lh-warning)]/50 bg-[color:var(--lh-warning)]/10 text-[color:var(--lh-warning)]"
				: "border-[color:var(--lh-error)]/50 bg-[color:var(--lh-error)]/10 text-[color:var(--lh-error)]";

	return (
		<div data-testid="protege-rubric" className="flex flex-col gap-3 rounded-xl border border-border bg-background p-4 text-sm">
			<div className="flex flex-wrap items-center gap-2">
				<CheckCircle2Icon className="size-4 text-primary" />
				<span className="font-semibold">Defense rubric</span>
				<span className={cn("rounded-full border px-2 py-0.5 text-xs font-medium", verdictColor)}>{verdictLabel}</span>
				<span className="rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">
					Rung {rubric.creditedRung} recorded in Mastery Ledger
				</span>
			</div>

			<p data-lh-i18n="off" className="text-muted-foreground">{rubric.summary}</p>

			<div className="grid grid-cols-2 gap-2.5">
				{dimensions.map((d) => (
					<div key={d.label} className="rounded-lg border border-border/70 bg-muted/20 p-2.5">
						<div className="flex items-center justify-between text-xs">
							<span className="text-muted-foreground">{d.label}</span>
							<span className="font-mono font-medium">{d.score}/4</span>
						</div>
						<div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
							<div className="h-full bg-primary" style={{ width: `${(d.score / 4) * 100}%` }} />
						</div>
					</div>
				))}
			</div>

			{rubric.solidPoints.length > 0 && (
				<div>
					<div className="text-xs font-medium uppercase tracking-wide text-[color:var(--lh-success)]">Solidly defended</div>
					<ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-foreground">
						{rubric.solidPoints.map((p, i) => <li key={i} data-lh-i18n="off">{p}</li>)}
					</ul>
				</div>
			)}

			{rubric.exposedGaps.length > 0 && (
				<div>
					<div className="text-xs font-medium uppercase tracking-wide text-[color:var(--lh-warning)]">Exposed gaps</div>
					<ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-foreground">
						{rubric.exposedGaps.map((g, i) => <li key={i} data-lh-i18n="off">{g}</li>)}
					</ul>
				</div>
			)}

			{showHandoverButton && (
				<div className="flex items-center justify-end border-t border-border/60 pt-2.5">
					{handoverApplied ? (
						<span data-testid="protege-handover-applied" className="text-xs font-medium text-[color:var(--lh-success)]">
							Applied to Atlas plan handover
						</span>
					) : (
						<Button size="sm" variant="outline" data-testid="protege-apply-handover" disabled={applyingHandover} onClick={onApplyHandover}>
							{applyingHandover ? "Applying…" : "Apply to Atlas handover"}
						</Button>
					)}
				</div>
			)}
		</div>
	);
}
