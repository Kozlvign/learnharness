"use client";
/**
 * Interactive renderers for all 7 adaptive multimodal explainer formats
 * (fork feature, docs/multimodal-explainers.md):
 *   1. StoryboardView (with integrated Chalkboard Audio player)
 *   2. AnatomyView (clickable [[id:text]] tokens + What-If perturbation + click-part check)
 *   3. ContrastView (side-by-side aligned rows + Test-recall mask mode)
 *   4. StepperView (state timeline slider + changed diffs)
 *   5. AnalogyView (1-to-1 clickable mappings + mandatory Where It Breaks armor)
 *   6. PuzzleView (order & fill assembly with non-blocking reveal)
 *   7. SandboxView (0s declarative sliders + safe-math SVG plots/bars/tables/vectors + mission)
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
	AlertTriangleIcon,
	ArrowDownIcon,
	ArrowUpIcon,
	CheckCircle2Icon,
	ChevronLeftIcon,
	ChevronRightIcon,
	EyeIcon,
	EyeOffIcon,
	PauseIcon,
	PlayIcon,
	RotateCcwIcon,
	SparklesIcon,
	SubtitlesIcon,
	Volume2Icon,
} from "lucide-react";
import {
	deterministicShuffle,
	evaluateSafeMath,
	formatSandboxTemplate,
	parseSafeMath,
	storyboardSpeechFrames,
	type AnalogyExplainer,
	type AnatomyExplainer,
	type ContrastExplainer,
	type ExplainerMicroCheck,
	type PuzzleExplainer,
	type SandboxExplainer,
	type StepperExplainer,
	type StoryboardExplainer,
} from "@/src/core";
import { cn } from "@/lib/utils";
import { MessageResponse, ToolContentResponse } from "@/components/ai-elements/message";
import { useSpeechLocale } from "@/components/reading/message-read-aloud";
import { useReadingPrefs } from "@/components/reading/reading-prefs";
import { ChalkboardAudioController } from "./chalkboard-player";

export interface ExplainerInteractionCallbacks {
	onPartClick?: (partLabel: string) => void;
	onMicroCheck?: (ok: boolean, label: string) => void;
	onSandboxMission?: (completed: boolean, label: string) => void;
	onPuzzleOutcome?: (solved: boolean, attempts: number, label: string) => void;
	onChalkboardPlay?: (title: string) => void;
	onChalkboardComplete?: () => void;
}

function Prose({ children, className }: { children: string; className?: string }) {
	return <ToolContentResponse mode="static" className={cn("text-sm leading-relaxed", className)}>{children}</ToolContentResponse>;
}

// ─── Non-blocking Micro-Check Strip ─────────────────────────────────────────

export function MicroCheckStrip({
	check,
	selectedPartId,
	onAnswer,
}: {
	check: ExplainerMicroCheck;
	selectedPartId?: string | null;
	onAnswer?: (ok: boolean, label: string) => void;
}) {
	const [picked, setPicked] = useState<number | null>(null);
	const [partResult, setPartResult] = useState<boolean | null>(null);
	const [skipped, setSkipped] = useState(false);

	useEffect(() => {
		if (check.kind !== "part" || !selectedPartId || partResult !== null || skipped) return;
		const ok = selectedPartId === check.targetId;
		setPartResult(ok);
		onAnswer?.(ok, check.prompt);
	}, [check, selectedPartId, partResult, skipped, onAnswer]);

	const resolved = skipped || picked !== null || partResult !== null;
	const isCorrect = check.kind === "part" ? partResult === true : picked === check.answerIndex;

	return (
		<div
			data-testid="explainer-micro-check"
			className="mt-1 rounded-lg border border-border/70 bg-muted/35 px-3 py-2.5 text-xs"
		>
			<div className="flex items-start justify-between gap-2">
				<div className="font-medium text-foreground">
					<span className="mr-1.5 text-primary">✦</span>
					<Prose className="inline text-xs">{check.prompt}</Prose>
				</div>
				{!resolved && (
					<button
						type="button"
						onClick={() => setSkipped(true)}
						className="shrink-0 cursor-pointer text-[11px] text-muted-foreground hover:text-foreground"
					>
						Skip
					</button>
				)}
			</div>

			{check.kind !== "part" && check.options && (
				<div className="mt-2 flex flex-wrap gap-1.5">
					{check.options.map((opt, idx) => {
						const active = picked === idx;
						const right = resolved && idx === check.answerIndex;
						return (
							<button
								key={idx}
								type="button"
								disabled={resolved}
								onClick={() => {
									setPicked(idx);
									onAnswer?.(idx === check.answerIndex, check.prompt);
								}}
								className={cn(
									"cursor-pointer rounded-md border px-2.5 py-1 text-left text-xs transition-colors",
									!resolved && "border-border bg-card hover:border-primary/60 hover:bg-accent",
									right && "border-success/60 bg-success/10 text-foreground",
									active && !right && "border-warning/60 bg-warning/10 text-foreground",
									resolved && !active && !right && "border-border/50 opacity-55",
								)}
							>
								<Prose className="text-xs">{opt}</Prose>
							</button>
						);
					})}
				</div>
			)}

			{check.kind === "part" && !resolved && (
				<p className="mt-1 text-[11px] text-muted-foreground">Tap the matching piece above (optional).</p>
			)}

			{resolved && (
				<div className="mt-2 flex items-start gap-1.5 text-xs text-foreground/90">
					<CheckCircle2Icon
						className={cn("mt-0.5 size-3.5 shrink-0", skipped ? "text-muted-foreground" : isCorrect ? "text-success" : "text-warning")}
						aria-hidden
					/>
					<Prose className="text-xs">{check.feedback}</Prose>
				</div>
			)}
		</div>
	);
}

// ─── 1. Storyboard + Chalkboard Audio Player ────────────────────────────────

export function StoryboardView({
	data,
	frameIndex,
	onFrameChange,
	autoPlay = false,
	callbacks,
}: {
	data: StoryboardExplainer;
	frameIndex: number;
	onFrameChange: (index: number) => void;
	autoPlay?: boolean;
	callbacks?: ExplainerInteractionCallbacks;
}) {
	const safeIndex = Math.min(Math.max(0, frameIndex), data.frames.length - 1);
	const frame = data.frames[safeIndex]!;
	const locale = useSpeechLocale();
	const { prefs } = useReadingPrefs();
	const controllerRef = useRef<ChalkboardAudioController | null>(null);
	const [playing, setPlaying] = useState(false);
	const [audioEngine, setAudioEngine] = useState<"local-neural" | "system" | null>(null);
	const [speed, setSpeed] = useState(1.1);
	const [showCaption, setShowCaption] = useState(true);
	const autoPlayedRef = useRef(false);

	const beats = useMemo(() => storyboardSpeechFrames(data, locale), [data, locale]);

	useEffect(() => {
		const ctrl = new ChalkboardAudioController();
		controllerRef.current = ctrl;
		return () => ctrl.stop();
	}, []);

	const togglePlay = () => {
		const ctrl = controllerRef.current;
		if (!ctrl) return;
		if (playing) {
			ctrl.stop();
			setPlaying(false);
			setAudioEngine(null);
			return;
		}
		callbacks?.onChalkboardPlay?.(data.title);
		void ctrl.start({
			beats,
			startIndex: safeIndex >= data.frames.length - 1 ? 0 : safeIndex,
			locale,
			speed,
			ttsPrefs: prefs.tts,
			onFrame: (idx) => onFrameChange(idx),
			onStateChange: (st) => {
				setPlaying(st.playing);
				setAudioEngine(st.engine);
			},
			onComplete: callbacks?.onChalkboardComplete,
		});
	};

	useEffect(() => {
		if (!autoPlay || autoPlayedRef.current) return;
		autoPlayedRef.current = true;
		const ctrl = controllerRef.current;
		if (!ctrl) return;
		callbacks?.onChalkboardPlay?.(data.title);
		void ctrl.start({
			beats,
			startIndex: 0,
			locale,
			speed,
			ttsPrefs: prefs.tts,
			onFrame: (idx) => onFrameChange(idx),
			onStateChange: (st) => {
				setPlaying(st.playing);
				setAudioEngine(st.engine);
			},
			onComplete: callbacks?.onChalkboardComplete,
		});
	}, [autoPlay, beats, callbacks, data.title, locale, onFrameChange, prefs.tts, speed]);

	const renderHighlightedText = (text: string, highlight?: string) => {
		if (!highlight) return text;
		const idx = text.indexOf(highlight);
		if (idx < 0) return text;
		return (
			<>
				{text.slice(0, idx)}
				<mark className="rounded bg-primary/20 px-1 text-foreground ring-1 ring-primary/40">{highlight}</mark>
				{text.slice(idx + highlight.length)}
			</>
		);
	};

	return (
		<div
			data-testid="explainer-storyboard"
			tabIndex={0}
			onKeyDown={(e) => {
				if (e.key === "ArrowRight") { e.preventDefault(); onFrameChange(Math.min(data.frames.length - 1, safeIndex + 1)); }
				if (e.key === "ArrowLeft") { e.preventDefault(); onFrameChange(Math.max(0, safeIndex - 1)); }
			}}
			className="flex flex-col gap-3 outline-none"
		>
			{/* Beat progress pills + Chalkboard Audio bar */}
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex items-center gap-1" role="tablist" aria-label="Slides">
					{data.frames.map((f, idx) => (
						<button
							key={f.id}
							type="button"
							role="tab"
							aria-selected={idx === safeIndex}
							onClick={() => onFrameChange(idx)}
							className={cn(
								"h-1.5 cursor-pointer rounded-full transition-all",
								idx === safeIndex ? "w-7 bg-primary" : idx < safeIndex ? "w-3.5 bg-primary/45" : "w-3.5 bg-border hover:bg-muted-foreground/50",
							)}
							title={`${idx + 1}. ${f.headline}`}
						/>
					))}
					<span className="ml-1.5 font-ui text-[11px] tabular-nums text-muted-foreground">
						{safeIndex + 1}/{data.frames.length}
					</span>
				</div>

				<div className="flex items-center gap-1.5">
					<button
						type="button"
						data-testid="chalkboard-play-toggle"
						onClick={togglePlay}
						className={cn(
							"flex cursor-pointer items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium transition-colors",
							playing ? "border-primary bg-primary/15 text-primary" : "border-border bg-background hover:bg-accent text-foreground",
						)}
					>
						{playing ? <PauseIcon className="size-3" aria-hidden /> : <PlayIcon className="size-3" aria-hidden />}
						<span>{playing ? "Pause" : "Listen on chalkboard"}</span>
					</button>
					{playing && audioEngine && (
						<span className="text-[10px] text-muted-foreground">
							{audioEngine === "local-neural" ? "Neural" : "System"}
						</span>
					)}
					<button
						type="button"
						onClick={() => setSpeed((s) => (s >= 1.45 ? 0.9 : Math.round((s + 0.15) * 100) / 100))}
						className="cursor-pointer rounded border border-border/70 px-1.5 py-0.5 text-[11px] tabular-nums text-muted-foreground hover:text-foreground"
						title="Playback speed"
					>
						{speed.toFixed(1)}×
					</button>
					<button
						type="button"
						onClick={() => setShowCaption((v) => !v)}
						aria-pressed={showCaption}
						title={showCaption ? "Hide caption" : "Show caption"}
						className={cn(
							"cursor-pointer rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground",
							!showCaption && "opacity-50",
						)}
					>
						<SubtitlesIcon className="size-3.5" aria-hidden />
					</button>
				</div>
			</div>

			{/* Visual stage */}
			<div className="rounded-lg border border-border/80 bg-background/70 p-4">
				<div className="mb-2 flex items-center justify-between gap-2">
					<h4 className="text-sm font-semibold text-foreground">{frame.headline}</h4>
					{playing && <Volume2Icon className="size-3.5 animate-pulse text-primary" aria-hidden />}
				</div>

				<div className="my-2 overflow-x-auto rounded-md bg-muted/40 px-3 py-3">
					{frame.visual.type === "math" && (
						<MessageResponse>{frame.visual.content.includes("$") ? frame.visual.content : `$$\n${frame.visual.content}\n$$`}</MessageResponse>
					)}
					{frame.visual.type === "mermaid" && (
						<MessageResponse>{`\`\`\`mermaid\n${frame.visual.content}\n\`\`\``}</MessageResponse>
					)}
					{frame.visual.type === "code" && (
						<pre className="font-mono text-xs leading-relaxed text-foreground">
							<code>{renderHighlightedText(frame.visual.content, frame.visual.highlight)}</code>
						</pre>
					)}
					{frame.visual.type === "diagram-text" && (
						<div className="whitespace-pre-wrap text-sm leading-relaxed text-foreground">
							{renderHighlightedText(frame.visual.content, frame.visual.highlight)}
						</div>
					)}
					{frame.visual.highlight && (frame.visual.type === "math" || frame.visual.type === "mermaid") && (
						<div className="mt-2 inline-flex items-center gap-1 rounded bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
							<span>Focus:</span>
							<Prose className="inline text-[11px]">{frame.visual.highlight}</Prose>
						</div>
					)}
				</div>

				{showCaption && (
					<div className="mt-2.5 text-sm text-foreground/90">
						<Prose>{frame.caption}</Prose>
					</div>
				)}
			</div>

			{/* Frame navigation */}
			<div className="flex items-center justify-between">
				<button
					type="button"
					disabled={safeIndex === 0}
					onClick={() => onFrameChange(Math.max(0, safeIndex - 1))}
					className="flex cursor-pointer items-center gap-1 rounded-md border border-border px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-default disabled:opacity-40"
				>
					<ChevronLeftIcon className="size-3.5" aria-hidden />
					Previous
				</button>
				<button
					type="button"
					disabled={safeIndex >= data.frames.length - 1}
					onClick={() => onFrameChange(Math.min(data.frames.length - 1, safeIndex + 1))}
					className="flex cursor-pointer items-center gap-1 rounded-md border border-border bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary transition-colors hover:bg-primary/20 disabled:cursor-default disabled:opacity-40"
				>
					Next
					<ChevronRightIcon className="size-3.5" aria-hidden />
				</button>
			</div>
		</div>
	);
}

// ─── 2. Interactive Anatomy (Formula / Code / Concept + What-If) ────────────

function parseAnatomySegments(display: string): Array<{ type: "text"; text: string } | { type: "token"; id: string; text: string }> {
	const out: Array<{ type: "text"; text: string } | { type: "token"; id: string; text: string }> = [];
	const re = /\[\[([A-Za-z0-9_-]+):([^\]]+)\]\]/g;
	let last = 0;
	let m: RegExpExecArray | null;
	while ((m = re.exec(display)) !== null) {
		if (m.index > last) out.push({ type: "text", text: display.slice(last, m.index) });
		out.push({ type: "token", id: m[1]!, text: m[2]! });
		last = m.index + m[0].length;
	}
	if (last < display.length) out.push({ type: "text", text: display.slice(last) });
	return out;
}

export function AnatomyView({
	data,
	callbacks,
	onPartSelected,
}: {
	data: AnatomyExplainer;
	callbacks?: ExplainerInteractionCallbacks;
	onPartSelected?: (id: string) => void;
}) {
	const [activeId, setActiveId] = useState<string>(data.parts[0]!.id);
	const segments = useMemo(() => parseAnatomySegments(data.display), [data.display]);
	const activePart = data.parts.find((p) => p.id === activeId) ?? data.parts[0]!;

	const selectPart = (id: string) => {
		setActiveId(id);
		const part = data.parts.find((p) => p.id === id);
		if (part) callbacks?.onPartClick?.(part.label);
		onPartSelected?.(id);
	};

	return (
		<div data-testid="explainer-anatomy" className="flex flex-col gap-3">
			<div
				className={cn(
					"flex flex-wrap items-center gap-1 rounded-lg border border-border/80 bg-muted/35 px-3.5 py-3",
					data.subjectKind === "code" ? "font-mono text-sm" : "text-base",
				)}
			>
				{segments.map((seg, idx) => {
					if (seg.type === "text") {
						return (
							<span key={idx} className="whitespace-pre-wrap text-foreground/85">
								{data.subjectKind === "formula" && seg.text.includes("$") ? <Prose className="inline">{seg.text}</Prose> : seg.text}
							</span>
						);
					}
					const selected = seg.id === activeId;
					return (
						<button
							key={idx}
							type="button"
							data-testid={`anatomy-token-${seg.id}`}
							onClick={() => selectPart(seg.id)}
							className={cn(
								"cursor-pointer rounded-md border px-1.5 py-0.5 font-medium transition-all",
								selected
									? "border-primary bg-primary/15 text-primary shadow-xs ring-2 ring-primary/25"
									: "border-primary/30 bg-card text-foreground hover:border-primary/70 hover:bg-primary/10",
							)}
						>
							{data.subjectKind === "formula" ? <Prose className="inline">{seg.text.includes("$") ? seg.text : `$${seg.text}$`}</Prose> : seg.text}
						</button>
					);
				})}
			</div>

			{/* Part pills for easy scanning */}
			<div className="flex flex-wrap gap-1.5">
				{data.parts.map((part) => (
					<button
						key={part.id}
						type="button"
						onClick={() => selectPart(part.id)}
						className={cn(
							"cursor-pointer rounded-full border px-2.5 py-0.5 text-xs transition-colors",
							part.id === activeId
								? "border-primary bg-primary/15 font-medium text-primary"
								: "border-border text-muted-foreground hover:text-foreground",
						)}
					>
						{part.label}
					</button>
				))}
			</div>

			{/* Detail panel with Causal What-If */}
			<div className="grid gap-2.5 rounded-lg border border-border/80 bg-background/70 p-3.5 text-sm">
				<div className="font-semibold text-foreground">{activePart.label}</div>
				<div>
					<div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Role</div>
					<Prose>{activePart.role}</Prose>
				</div>
				<div className="grid gap-2 sm:grid-cols-2">
					<div className="rounded-md bg-muted/40 p-2.5">
						<div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Concrete example</div>
						<Prose className="mt-0.5 text-xs">{activePart.concreteExample}</Prose>
					</div>
					<div className="rounded-md border border-warning/30 bg-warning/8 p-2.5">
						<div className="text-[11px] font-medium uppercase tracking-wide text-warning">What if it changes?</div>
						<Prose className="mt-0.5 text-xs">{activePart.whatIf}</Prose>
					</div>
				</div>
			</div>
		</div>
	);
}

// ─── 3. Contrast Card (Side-by-Side Lens + Test Recall Mode) ──────────────────

export function ContrastView({ data }: { data: ContrastExplainer }) {
	const [maskRight, setMaskRight] = useState(false);
	const [revealedRows, setRevealedRows] = useState<Set<number>>(() => new Set());

	const isTrap = data.variant === "right-vs-trap";

	return (
		<div data-testid="explainer-contrast" className="flex flex-col gap-2.5">
			<div className="flex justify-end">
				<button
					type="button"
					onClick={() => {
						setMaskRight((m) => !m);
						setRevealedRows(new Set());
					}}
					className="flex cursor-pointer items-center gap-1 rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
				>
					{maskRight ? <EyeIcon className="size-3.5" aria-hidden /> : <EyeOffIcon className="size-3.5" aria-hidden />}
					<span>{maskRight ? "Show all" : "Test recall"}</span>
				</button>
			</div>

			<div className="overflow-hidden rounded-lg border border-border/80">
				<div className="grid grid-cols-2 border-b border-border/80 bg-muted/45 text-xs font-semibold">
					<div className={cn("px-3 py-2", isTrap && "text-success")}>{data.leftLabel}</div>
					<div className={cn("border-l border-border/80 px-3 py-2", isTrap && "text-warning")}>{data.rightLabel}</div>
				</div>
				{data.rows.map((row, idx) => {
					const hidden = maskRight && !revealedRows.has(idx);
					return (
						<div key={idx} className="border-t border-border/60 first:border-t-0">
							<div className="bg-muted/20 px-3 py-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
								{row.dimension}
							</div>
							<div className="grid grid-cols-2 text-sm">
								<div className="px-3 py-2">
									<Prose className="text-xs sm:text-sm">{row.left}</Prose>
								</div>
								<div className="border-l border-border/60 px-3 py-2">
									{hidden ? (
										<button
											type="button"
											onClick={() => setRevealedRows((prev) => new Set(prev).add(idx))}
											className="cursor-pointer rounded border border-dashed border-border px-2 py-1 text-xs text-muted-foreground hover:border-primary hover:text-foreground"
										>
											Reveal
										</button>
									) : (
										<Prose className="text-xs sm:text-sm">{row.right}</Prose>
									)}
								</div>
							</div>
							{row.whyItMatters && !hidden && (
								<div className="border-t border-border/40 bg-muted/15 px-3 py-1.5 text-xs text-muted-foreground">
									<Prose className="text-xs">{row.whyItMatters}</Prose>
								</div>
							)}
						</div>
					);
				})}
			</div>
		</div>
	);
}

// ─── 4. State Stepper / Trace ───────────────────────────────────────────────

export function StepperView({
	data,
	stepIndex,
	onStepChange,
}: {
	data: StepperExplainer;
	stepIndex: number;
	onStepChange: (index: number) => void;
}) {
	const idx = Math.min(Math.max(0, stepIndex), data.steps.length - 1);
	const step = data.steps[idx]!;

	return (
		<div data-testid="explainer-stepper" className="flex flex-col gap-3">
			<div className="flex items-center gap-2">
				<button
					type="button"
					disabled={idx === 0}
					onClick={() => onStepChange(idx - 1)}
					aria-label="Previous step"
					className="cursor-pointer rounded border border-border p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
				>
					<ChevronLeftIcon className="size-3.5" aria-hidden />
				</button>
				<input
					type="range"
					min={0}
					max={data.steps.length - 1}
					step={1}
					value={idx}
					aria-label="Step trace slider"
					onChange={(e) => onStepChange(Number(e.target.value))}
					className="h-1.5 flex-1 accent-primary"
				/>
				<button
					type="button"
					disabled={idx >= data.steps.length - 1}
					onClick={() => onStepChange(idx + 1)}
					aria-label="Next step"
					className="cursor-pointer rounded border border-border p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
				>
					<ChevronRightIcon className="size-3.5" aria-hidden />
				</button>
				<span className="w-10 text-right font-ui text-xs tabular-nums text-muted-foreground">
					{idx + 1}/{data.steps.length}
				</span>
			</div>

			<div className="rounded-lg border border-border/80 bg-background/70 p-3.5">
				<div className="text-xs font-semibold uppercase tracking-wide text-primary">{step.label}</div>
				<div className="mt-1"><Prose>{step.action}</Prose></div>

				<div className="mt-3 grid gap-1.5 sm:grid-cols-2">
					{step.state.map((entry, i) => (
						<div
							key={i}
							className={cn(
								"flex items-baseline justify-between gap-2 rounded-md border px-2.5 py-1.5 font-mono text-xs",
								entry.changed
									? "border-primary/60 bg-primary/10 text-foreground"
									: "border-border/60 bg-muted/30 text-muted-foreground",
							)}
						>
							<span className="font-semibold">{entry.key}</span>
							<span className={cn(entry.changed && "font-semibold text-primary")}>{entry.value}</span>
						</div>
					))}
				</div>

				{step.note && (
					<div className="mt-2.5 text-xs text-muted-foreground">
						<Prose className="text-xs">{step.note}</Prose>
					</div>
				)}
			</div>
		</div>
	);
}

// ─── 5. Analogy Bridge (Concrete <-> Formal + Where It Breaks) ──────────────

export function AnalogyView({ data }: { data: AnalogyExplainer }) {
	const [activeId, setActiveId] = useState<string>(data.mappings[0]!.id);
	const active = data.mappings.find((m) => m.id === activeId) ?? data.mappings[0]!;

	return (
		<div data-testid="explainer-analogy" className="flex flex-col gap-3">
			<div className="rounded-md bg-muted/35 px-3 py-2 text-sm text-foreground/90">
				<Prose>{data.scenario}</Prose>
			</div>

			<div className="grid grid-cols-2 gap-2">
				<div className="flex flex-col gap-1.5">
					<div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{data.concreteTitle}</div>
					{data.mappings.map((m) => (
						<button
							key={m.id}
							type="button"
							onClick={() => setActiveId(m.id)}
							className={cn(
								"cursor-pointer rounded-md border px-2.5 py-2 text-left text-xs transition-colors",
								m.id === activeId
									? "border-primary bg-primary/12 font-medium text-foreground"
									: "border-border/70 bg-background/60 text-muted-foreground hover:text-foreground",
							)}
						>
							<Prose className="text-xs">{m.concrete}</Prose>
						</button>
					))}
				</div>
				<div className="flex flex-col gap-1.5">
					<div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{data.formalTitle}</div>
					{data.mappings.map((m) => (
						<button
							key={m.id}
							type="button"
							onClick={() => setActiveId(m.id)}
							className={cn(
								"cursor-pointer rounded-md border px-2.5 py-2 text-left text-xs transition-colors",
								m.id === activeId
									? "border-primary bg-primary/12 font-medium text-foreground"
									: "border-border/70 bg-background/60 text-muted-foreground hover:text-foreground",
							)}
						>
							<Prose className="text-xs">{m.formal}</Prose>
						</button>
					))}
				</div>
			</div>

			<div className="rounded-md border border-primary/30 bg-primary/8 px-3 py-2 text-xs text-foreground">
				<span className="font-semibold text-primary">Bridge: </span>
				<Prose className="inline text-xs">{active.bridge}</Prose>
			</div>

			{/* Mandatory Anti-Misconception Armor */}
			<div data-testid="analogy-where-it-breaks" className="rounded-lg border border-warning/35 bg-warning/8 px-3 py-2.5 text-xs">
				<div className="flex items-center gap-1.5 font-semibold text-warning">
					<AlertTriangleIcon className="size-3.5 shrink-0" aria-hidden />
					<span>Where this analogy breaks</span>
				</div>
				<ul className="mt-1.5 list-disc space-y-1 pl-4 text-foreground/90">
					{data.whereItBreaks.map((item, i) => (
						<li key={i}><Prose className="text-xs">{item}</Prose></li>
					))}
				</ul>
			</div>
		</div>
	);
}

// ─── 6. Assembly Micro-Puzzle (Order & Fill — Non-blocking) ──────────────────

export function PuzzleView({
	data,
	seed,
	callbacks,
}: {
	data: PuzzleExplainer;
	seed: string;
	callbacks?: ExplainerInteractionCallbacks;
}) {
	if (data.mode === "order") {
		return <OrderPuzzle data={data} seed={seed} callbacks={callbacks} />;
	}
	return <FillPuzzle data={data} callbacks={callbacks} />;
}

function OrderPuzzle({
	data,
	seed,
	callbacks,
}: {
	data: Extract<PuzzleExplainer, { mode: "order" }>;
	seed: string;
	callbacks?: ExplainerInteractionCallbacks;
}) {
	const initial = useMemo(() => deterministicShuffle(data.items, seed), [data.items, seed]);
	const [order, setOrder] = useState(initial);
	const [attempts, setAttempts] = useState(0);
	const [status, setStatus] = useState<"idle" | "wrong" | "solved" | "revealed">("idle");

	const move = (idx: number, delta: -1 | 1) => {
		const target = idx + delta;
		if (target < 0 || target >= order.length) return;
		setOrder((prev) => {
			const next = [...prev];
			[next[idx], next[target]] = [next[target]!, next[idx]!];
			return next;
		});
		if (status === "wrong") setStatus("idle");
	};

	const check = () => {
		const nextAttempts = attempts + 1;
		setAttempts(nextAttempts);
		const ok = order.every((item, i) => item.id === data.items[i]!.id);
		if (ok) {
			setStatus("solved");
			callbacks?.onPuzzleOutcome?.(true, nextAttempts, data.title);
		} else {
			setStatus("wrong");
		}
	};

	const reveal = () => {
		setOrder([...data.items]);
		setStatus("revealed");
		callbacks?.onPuzzleOutcome?.(false, attempts, data.title);
	};

	return (
		<div data-testid="explainer-puzzle-order" className="flex flex-col gap-2.5">
			<Prose className="text-xs text-muted-foreground">{data.prompt}</Prose>
			<div className="flex flex-col gap-1.5">
				{order.map((item, idx) => {
					const rightSpot = (status === "wrong" || status === "solved" || status === "revealed") && item.id === data.items[idx]!.id;
					return (
						<div
							key={item.id}
							className={cn(
								"flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs",
								rightSpot ? "border-success/50 bg-success/10" : "border-border bg-background/70",
							)}
						>
							<div className="flex items-center gap-2">
								<span className="font-mono text-[11px] text-muted-foreground">{idx + 1}.</span>
								<Prose className="text-xs">{item.text}</Prose>
							</div>
							{status !== "solved" && status !== "revealed" && (
								<div className="flex shrink-0 items-center gap-0.5">
									<button
										type="button"
										disabled={idx === 0}
										aria-label="Move up"
										onClick={() => move(idx, -1)}
										className="cursor-pointer rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-30"
									>
										<ArrowUpIcon className="size-3.5" aria-hidden />
									</button>
									<button
										type="button"
										disabled={idx === order.length - 1}
										aria-label="Move down"
										onClick={() => move(idx, 1)}
										className="cursor-pointer rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-30"
									>
										<ArrowDownIcon className="size-3.5" aria-hidden />
									</button>
								</div>
							)}
						</div>
					);
				})}
			</div>
			<div className="flex items-center justify-between gap-2">
				<div className="flex items-center gap-2">
					{status !== "solved" && status !== "revealed" && (
						<button
							type="button"
							onClick={check}
							className="cursor-pointer rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground hover:opacity-90"
						>
							Check order
						</button>
					)}
					{status === "wrong" && <span className="text-xs text-warning">Almost — green steps are in place.</span>}
					{status === "solved" && <span className="text-xs font-medium text-success">Exact order!</span>}
				</div>
				{status !== "solved" && status !== "revealed" && (
					<button
						type="button"
						onClick={reveal}
						className="cursor-pointer text-xs text-muted-foreground hover:text-foreground"
					>
						Show order
					</button>
				)}
			</div>
		</div>
	);
}

function FillPuzzle({
	data,
	callbacks,
}: {
	data: Extract<PuzzleExplainer, { mode: "fill" }>;
	callbacks?: ExplainerInteractionCallbacks;
}) {
	const [slots, setSlots] = useState<Array<string | null>>(() => data.answers.map(() => null));
	const [activeSlot, setActiveSlot] = useState(0);
	const [attempts, setAttempts] = useState(0);
	const [status, setStatus] = useState<"idle" | "wrong" | "solved" | "revealed">("idle");

	const parts = useMemo(() => data.template.split(/(\{\{\d+\}\})/g), [data.template]);

	const pickChip = (chip: string) => {
		if (status === "solved" || status === "revealed") return;
		const next = [...slots];
		next[activeSlot] = chip;
		setSlots(next);
		const emptyNext = next.findIndex((s) => s === null);
		if (emptyNext >= 0) setActiveSlot(emptyNext);
		if (status === "wrong") setStatus("idle");
	};

	const verify = () => {
		const nextAttempts = attempts + 1;
		setAttempts(nextAttempts);
		const ok = data.answers.every((ans, i) => slots[i] === ans);
		if (ok) {
			setStatus("solved");
			callbacks?.onPuzzleOutcome?.(true, nextAttempts, data.title);
		} else {
			setStatus("wrong");
		}
	};

	const reveal = () => {
		setSlots([...data.answers]);
		setStatus("revealed");
		callbacks?.onPuzzleOutcome?.(false, attempts, data.title);
	};

	return (
		<div data-testid="explainer-puzzle-fill" className="flex flex-col gap-3">
			<Prose className="text-xs text-muted-foreground">{data.prompt}</Prose>
			<div className="rounded-lg border border-border/80 bg-background/70 p-3 text-sm leading-relaxed">
				{parts.map((part, idx) => {
					const m = /^\{\{(\d+)\}\}$/.exec(part);
					if (!m) return <span key={idx}>{part}</span>;
					const slotIdx = Number(m[1]);
					const value = slots[slotIdx];
					const right = (status === "solved" || status === "revealed" || status === "wrong") && value === data.answers[slotIdx];
					return (
						<button
							key={idx}
							type="button"
							onClick={() => setActiveSlot(slotIdx)}
							className={cn(
								"mx-1 inline-flex min-w-16 cursor-pointer items-center justify-center rounded border px-2 py-0.5 text-xs font-medium",
								activeSlot === slotIdx && status === "idle" && "border-primary ring-2 ring-primary/25",
								right && "border-success/60 bg-success/15 text-foreground",
								status === "wrong" && !right && "border-warning/60 bg-warning/15",
								!value && "border-dashed border-border text-muted-foreground",
							)}
						>
							{value ?? "____"}
						</button>
					);
				})}
			</div>

			{status !== "solved" && status !== "revealed" && (
				<div className="flex flex-wrap gap-1.5">
					{data.chips.map((chip, i) => (
						<button
							key={i}
							type="button"
							onClick={() => pickChip(chip)}
							className="cursor-pointer rounded-full border border-border bg-card px-2.5 py-1 text-xs hover:border-primary hover:bg-accent"
						>
							{chip}
						</button>
					))}
				</div>
			)}

			<div className="flex items-center justify-between">
				<div className="flex items-center gap-2">
					{status !== "solved" && status !== "revealed" && (
						<button
							type="button"
							disabled={slots.some((s) => s === null)}
							onClick={verify}
							className="cursor-pointer rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40"
						>
							Check
						</button>
					)}
					{status === "solved" && <span className="text-xs font-medium text-success">Spot on!</span>}
					{status === "wrong" && <span className="text-xs text-warning">Try swapping the highlighted slot.</span>}
				</div>
				{status !== "solved" && status !== "revealed" && (
					<button type="button" onClick={reveal} className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
						Reveal
					</button>
				)}
			</div>
		</div>
	);
}

// ─── 7. Declarative Mini-Sandbox (0s Interactive + Safe Math AST) ───────────

const SERIES_COLORS: Record<string, string> = {
	primary: "var(--primary, #3b82f6)",
	amber: "#f59e0b",
	emerald: "#10b981",
	rose: "#f43f5e",
};

export function SandboxView({
	data,
	callbacks,
}: {
	data: SandboxExplainer;
	callbacks?: ExplainerInteractionCallbacks;
}) {
	const initialValues = useMemo(
		() => Object.fromEntries(data.params.map((p) => [p.id, p.initial])),
		[data.params],
	);
	const [values, setValues] = useState<Record<string, number>>(initialValues);
	const [missionDone, setMissionDone] = useState(false);
	const [missionSkipped, setMissionSkipped] = useState(false);

	// Check discovery mission after 300ms dwell so dragging past doesn't false-fire
	const goalAst = useMemo(() => {
		if (!data.mission) return null;
		try { return parseSafeMath(data.mission.goalExpr); } catch { return null; }
	}, [data.mission]);

	useEffect(() => {
		if (!data.mission || !goalAst || missionDone || missionSkipped) return;
		const hit = evaluateSafeMath(data.mission.goalExpr, values) !== 0;
		if (!hit) return;
		const timer = setTimeout(() => {
			setMissionDone(true);
			callbacks?.onSandboxMission?.(true, data.mission!.prompt);
		}, 300);
		return () => clearTimeout(timer);
	}, [data.mission, goalAst, values, missionDone, missionSkipped, callbacks]);

	const readout = useMemo(
		() => formatSandboxTemplate(data.liveReadoutTemplate, values),
		[data.liveReadoutTemplate, values],
	);

	const revealMission = () => {
		if (data.mission?.revealParams) {
			setValues((prev) => ({ ...prev, ...data.mission!.revealParams }));
		}
		setMissionSkipped(true);
		callbacks?.onSandboxMission?.(false, data.mission?.prompt ?? data.title);
	};

	return (
		<div data-testid="explainer-sandbox" className="flex flex-col gap-3">
			{data.mission && (
				<div
					className={cn(
						"flex items-start justify-between gap-2 rounded-lg border px-3 py-2 text-xs",
						missionDone
							? "border-success/50 bg-success/10 text-foreground"
							: "border-primary/35 bg-primary/8 text-foreground",
					)}
				>
					<div className="flex items-start gap-1.5">
						<SparklesIcon className={cn("mt-0.5 size-3.5 shrink-0", missionDone ? "text-success" : "text-primary")} aria-hidden />
						<div>
							<div className="font-medium">{missionDone ? "Pattern spotted!" : data.mission.prompt}</div>
							{(missionDone || missionSkipped) && (
								<div className="mt-1 text-foreground/90"><Prose className="text-xs">{data.mission.insightOnComplete}</Prose></div>
							)}
						</div>
					</div>
					{!missionDone && !missionSkipped && (
						<button type="button" onClick={revealMission} className="shrink-0 cursor-pointer text-[11px] text-muted-foreground hover:text-foreground">
							Skip / Reveal
						</button>
					)}
				</div>
			)}

			{/* Visual stage by preset */}
			<div className="rounded-lg border border-border/80 bg-background/80 p-3">
				{data.preset === "function-plot" && <SandboxFunctionPlot data={data} values={values} />}
				{data.preset === "proportion-bars" && <SandboxProportionBars data={data} values={values} />}
				{data.preset === "reactive-table" && <SandboxReactiveTable data={data} values={values} />}
				{data.preset === "vector-2d" && <SandboxVector2D data={data} values={values} />}
			</div>

			{/* Live plain-language readout */}
			<div data-testid="sandbox-readout" className="rounded-md bg-muted/40 px-3 py-2 text-xs text-foreground">
				<Prose className="text-xs">{readout}</Prose>
			</div>

			{/* Sliders */}
			<div className="flex flex-col gap-2">
				{data.params.map((p) => (
					<label key={p.id} className="flex items-center gap-3 text-xs">
						<span className="w-24 shrink-0 font-medium text-foreground">{p.label}</span>
						<input
							type="range"
							data-testid={`sandbox-slider-${p.id}`}
							min={p.min}
							max={p.max}
							step={p.step}
							value={values[p.id] ?? p.initial}
							onChange={(e) => setValues((prev) => ({ ...prev, [p.id]: Number(e.target.value) }))}
							className="h-1.5 flex-1 accent-primary"
						/>
						<span className="w-16 shrink-0 text-right font-mono tabular-nums text-muted-foreground">
							{(values[p.id] ?? p.initial).toFixed(p.step < 1 ? 2 : 0)}{p.unit ? ` ${p.unit}` : ""}
						</span>
					</label>
				))}
				<div className="flex justify-end">
					<button
						type="button"
						onClick={() => setValues(initialValues)}
						className="flex cursor-pointer items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
					>
						<RotateCcwIcon className="size-3" aria-hidden />
						Reset
					</button>
				</div>
			</div>
		</div>
	);
}

function SandboxFunctionPlot({ data, values }: { data: SandboxExplainer; values: Record<string, number> }) {
	const [xMin, xMax] = data.xRange ?? [-5, 5];
	const [yMin, yMax] = data.yRange ?? [-5, 5];
	const W = 420;
	const H = 200;
	const toX = (x: number) => ((x - xMin) / (xMax - xMin)) * W;
	const toY = (y: number) => H - ((y - yMin) / (yMax - yMin)) * H;

	const paths = useMemo(() => {
		const samples = 96;
		return data.series.map((s, idx) => {
			let d = "";
			let penUp = true;
			for (let i = 0; i <= samples; i++) {
				const x = xMin + (i / samples) * (xMax - xMin);
				let y = Number.NaN;
				try { y = evaluateSafeMath(s.expr, { ...values, x }); } catch { y = Number.NaN; }
				if (!Number.isFinite(y) || y < yMin - 20 || y > yMax + 20) {
					penUp = true;
					continue;
				}
				const sx = toX(x).toFixed(1);
				const sy = Math.min(H + 10, Math.max(-10, toY(y))).toFixed(1);
				d += `${penUp ? "M" : "L"}${sx},${sy}`;
				penUp = false;
			}
			const palette = ["primary", "amber", "emerald", "rose"] as const;
			const color = SERIES_COLORS[s.color ?? palette[idx % palette.length]!] ?? SERIES_COLORS.primary!;
			return { label: s.label, d, color };
		});
	}, [data.series, values, xMin, xMax, yMin, yMax]);

	const axisY = toY(0);
	const axisX = toX(0);

	return (
		<div className="flex flex-col gap-1.5">
			<svg viewBox={`0 0 ${W} ${H}`} className="h-44 w-full overflow-visible" role="img" aria-label={data.title}>
				{axisY >= 0 && axisY <= H && <line x1={0} y1={axisY} x2={W} y2={axisY} stroke="currentColor" strokeOpacity={0.22} strokeWidth={1} />}
				{axisX >= 0 && axisX <= W && <line x1={axisX} y1={0} x2={axisX} y2={H} stroke="currentColor" strokeOpacity={0.22} strokeWidth={1} />}
				{paths.map((p, i) => (
					<path key={i} d={p.d} fill="none" stroke={p.color} strokeWidth={2.25} strokeLinecap="round" />
				))}
			</svg>
			<div className="flex flex-wrap gap-3 text-[11px] text-muted-foreground">
				{paths.map((p, i) => (
					<span key={i} className="flex items-center gap-1.5">
						<span className="inline-block size-2 rounded-full" style={{ backgroundColor: p.color }} />
						{p.label}
					</span>
				))}
			</div>
		</div>
	);
}

function SandboxProportionBars({ data, values }: { data: SandboxExplainer; values: Record<string, number> }) {
	const items = data.series.map((s, idx) => {
		let val = 0;
		try { val = evaluateSafeMath(s.expr, values); } catch { val = 0; }
		const palette = ["primary", "amber", "emerald", "rose"] as const;
		return {
			label: s.label,
			value: Number.isFinite(val) ? val : 0,
			color: SERIES_COLORS[s.color ?? palette[idx % palette.length]!] ?? SERIES_COLORS.primary!,
		};
	});
	const maxAbs = Math.max(1, ...items.map((it) => Math.abs(it.value)));

	return (
		<div className="flex flex-col gap-2">
			{items.map((it, i) => (
				<div key={i} className="flex flex-col gap-1">
					<div className="flex justify-between text-xs">
						<span className="text-foreground">{it.label}</span>
						<span className="font-mono tabular-nums text-muted-foreground">{Math.round(it.value * 100) / 100}</span>
					</div>
					<div className="h-2.5 w-full overflow-hidden rounded-full bg-muted">
						<div
							className="h-full rounded-full transition-all"
							style={{ width: `${Math.min(100, Math.max(2, (Math.abs(it.value) / maxAbs) * 100))}%`, backgroundColor: it.color }}
						/>
					</div>
				</div>
			))}
		</div>
	);
}

function SandboxReactiveTable({ data, values }: { data: SandboxExplainer; values: Record<string, number> }) {
	const xs = data.sampleXs ?? [0, 1, 2, 3, 4];
	return (
		<div className="overflow-x-auto">
			<table className="w-full text-left font-mono text-xs">
				<thead>
					<tr className="border-b border-border text-muted-foreground">
						<th className="px-2 py-1">x</th>
						{data.series.map((s, i) => <th key={i} className="px-2 py-1">{s.label}</th>)}
					</tr>
				</thead>
				<tbody>
					{xs.map((x) => (
						<tr key={x} className="border-b border-border/50 last:border-b-0">
							<td className="px-2 py-1 text-muted-foreground">{x}</td>
							{data.series.map((s, i) => {
								let v = Number.NaN;
								try { v = evaluateSafeMath(s.expr, { ...values, x }); } catch { v = Number.NaN; }
								return <td key={i} className="px-2 py-1 tabular-nums text-foreground">{Number.isFinite(v) ? Math.round(v * 100) / 100 : "—"}</td>;
							})}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

function SandboxVector2D({ data, values }: { data: SandboxExplainer; values: Record<string, number> }) {
	const [xMin, xMax] = data.xRange ?? [-5, 5];
	const [yMin, yMax] = data.yRange ?? [-5, 5];
	const W = 320;
	const H = 200;
	const toX = (x: number) => ((x - xMin) / (xMax - xMin)) * W;
	const toY = (y: number) => H - ((y - yMin) / (yMax - yMin)) * H;
	const ox = toX(0);
	const oy = toY(0);

	const vectors = data.series.map((s, idx) => {
		let vx = 0;
		let vy = 0;
		try { vx = evaluateSafeMath(s.expr, values); } catch { vx = 0; }
		try { vy = s.exprY ? evaluateSafeMath(s.exprY, values) : 0; } catch { vy = 0; }
		const palette = ["primary", "amber", "emerald", "rose"] as const;
		return {
			label: s.label,
			vx: Number.isFinite(vx) ? vx : 0,
			vy: Number.isFinite(vy) ? vy : 0,
			color: SERIES_COLORS[s.color ?? palette[idx % palette.length]!] ?? SERIES_COLORS.primary!,
		};
	});

	return (
		<div className="flex flex-col gap-1.5">
			<svg viewBox={`0 0 ${W} ${H}`} className="mx-auto h-44 w-full max-w-sm" role="img" aria-label={data.title}>
				<line x1={0} y1={oy} x2={W} y2={oy} stroke="currentColor" strokeOpacity={0.2} strokeWidth={1} />
				<line x1={ox} y1={0} x2={ox} y2={H} stroke="currentColor" strokeOpacity={0.2} strokeWidth={1} />
				{vectors.map((v, i) => {
					const tx = toX(v.vx);
					const ty = toY(v.vy);
					return (
						<g key={i}>
							<line x1={ox} y1={oy} x2={tx} y2={ty} stroke={v.color} strokeWidth={2.5} strokeLinecap="round" />
							<circle cx={tx} cy={ty} r={3.5} fill={v.color} />
						</g>
					);
				})}
			</svg>
			<div className="flex flex-wrap gap-3 text-[11px] text-muted-foreground">
				{vectors.map((v, i) => (
					<span key={i} className="flex items-center gap-1.5 font-mono">
						<span className="inline-block size-2 rounded-full" style={{ backgroundColor: v.color }} />
						{v.label} = ({Math.round(v.vx * 100) / 100}, {Math.round(v.vy * 100) / 100})
					</span>
				))}
			</div>
		</div>
	);
}
