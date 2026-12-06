"use client";
/**
 * The session top bar's reading & energy controls (fork features,
 * docs/reading-flow.md & docs/multimodal-explainers.md):
 *
 * - Unified Energy / Delivery Mode chip & popover (teaching sessions):
 *   6 delivery modes (Auto, Direct reading, Visual / Slides, Hands-on,
 *   Chalkboard Audio, Micro-chat) + orthogonal "Question first" toggle +
 *   opt-in "Voice conversation" toggle when in Chalkboard mode.
 * - The focus button: block focus mode on/off (Mod+Shift+O).
 */
import { useEffect, useRef, useState } from "react";
import {
	AlignLeftIcon,
	CheckIcon,
	ChevronDownIcon,
	ChevronUpIcon,
	FlaskConicalIcon,
	FocusIcon,
	LayersIcon,
	MessageCircleIcon,
	MessageCircleQuestionIcon,
	MicIcon,
	SparklesIcon,
	Volume2Icon,
	type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
	DELIVERY_MODES,
	effectiveDeliveryMode,
	effectiveTeachingPace,
	type DeliveryMode,
	type TeachingPace,
} from "@/src/core";
import { Hint } from "@/components/ui/hint";
import { useExplainerSession } from "@/components/explainers/api";
import { moveFocus, useFocusMode, useFocusPosition } from "./focus-mode";
import { useReadingPrefs } from "./reading-prefs";

interface DeliveryModeMeta {
	label: string;
	shortLabel: string;
	description: string;
	icon: LucideIcon;
}

const MODE_META: Record<DeliveryMode, DeliveryModeMeta> = {
	auto: {
		label: "Auto",
		shortLabel: "Auto",
		description: "Matches each concept to its best format automatically",
		icon: SparklesIcon,
	},
	"concise-text": {
		label: "Direct reading",
		shortLabel: "Reading",
		description: "Core first, worked examples step by step, details on demand",
		icon: AlignLeftIcon,
	},
	visual: {
		label: "Visual / Slides",
		shortLabel: "Visual",
		description: "Opens steps as slides, anatomy, contrast, or analogy cards",
		icon: LayersIcon,
	},
	"hands-on": {
		label: "Hands-on",
		shortLabel: "Hands-on",
		description: "Play first: mini-sandboxes, puzzles, and demos before rules",
		icon: FlaskConicalIcon,
	},
	chalkboard: {
		label: "Chalkboard Audio",
		shortLabel: "Chalkboard",
		description: "20–45s spoken mini-lessons synced with slides (low reading)",
		icon: Volume2Icon,
	},
	"micro-chat": {
		label: "Micro-chat",
		shortLabel: "Micro-chat",
		description: "Light 2–3 line exchanges, one tiny idea per turn",
		icon: MessageCircleIcon,
	},
};

/** Unified session Energy/Format + Question-first popover chip. */
export function TeachingPaceChip({ chatId }: { chatId: string }) {
	const { prefs, update } = useReadingPrefs();
	const explainerSession = useExplainerSession();
	const pace = effectiveTeachingPace(prefs, chatId);
	const mode = effectiveDeliveryMode(prefs, chatId);
	const [open, setOpen] = useState(false);
	const containerRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		if (!open) return;
		const onPointerDown = (e: MouseEvent) => {
			if (containerRef.current && !containerRef.current.contains(e.target as Node)) setOpen(false);
		};
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") setOpen(false);
		};
		document.addEventListener("mousedown", onPointerDown);
		document.addEventListener("keydown", onKey);
		return () => {
			document.removeEventListener("mousedown", onPointerDown);
			document.removeEventListener("keydown", onKey);
		};
	}, [open]);

	const meta = MODE_META[mode];
	const Icon = pace === "question-first" && mode === "concise-text" ? MessageCircleQuestionIcon : meta.icon;

	const selectMode = (nextMode: DeliveryMode) => {
		void update({
			session: {
				chatId,
				deliveryMode: nextMode === prefs.defaultDeliveryMode ? null : nextMode,
			},
		});
		if (nextMode !== "chalkboard" && explainerSession?.voiceLoopEnabled) {
			explainerSession.setVoiceLoopEnabled(false);
		}
		setOpen(false);
	};

	const toggleQuestionFirst = () => {
		const nextPace: TeachingPace = pace === "question-first" ? "concise" : "question-first";
		void update({
			session: {
				chatId,
				pace: nextPace === prefs.defaultPace ? null : nextPace,
			},
		});
	};

	return (
		<div ref={containerRef} className="relative shrink-0">
			<Hint label={`Explanation mode: ${meta.label}${pace === "question-first" ? " · Question first" : ""}`} side="bottom">
				<button
					type="button"
					data-testid="teaching-pace-chip"
					data-pace={pace}
					data-delivery-mode={mode}
					aria-expanded={open}
					onClick={(e) => {
						if (e.detail > 0) e.currentTarget.blur();
						setOpen((v) => !v);
					}}
					className="lh-no-drag flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-border/80 px-2 py-0.5 text-xs font-medium uppercase tracking-wide text-muted-foreground transition-colors hover:border-border hover:text-foreground"
				>
					<Icon className="size-3.5 text-primary" aria-hidden />
					<span>{meta.shortLabel}</span>
					{pace === "question-first" && (
						<span
							data-testid="pace-qf-indicator"
							className="inline-block size-1.5 rounded-full bg-primary"
							title="Question first"
						/>
					)}
					<ChevronDownIcon className="size-3 opacity-60" aria-hidden />
				</button>
			</Hint>

			{open && (
				<div
					data-testid="delivery-mode-popover"
					className="lh-no-drag absolute left-0 top-full z-40 mt-1.5 w-72 rounded-xl border border-border bg-popover p-2 text-popover-foreground shadow-lg"
				>
					<div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
						Explanation mode
					</div>
					<div className="flex flex-col gap-0.5">
						{DELIVERY_MODES.map((m) => {
							const item = MODE_META[m];
							const ItemIcon = item.icon;
							const selected = m === mode;
							return (
								<button
									key={m}
									type="button"
									data-testid={`delivery-mode-${m}`}
									aria-pressed={selected}
									onClick={() => selectMode(m)}
									className={cn(
										"flex w-full cursor-pointer items-start gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors",
										selected ? "bg-primary/12 text-foreground" : "hover:bg-accent text-foreground/90",
									)}
								>
									<ItemIcon className={cn("mt-0.5 size-3.5 shrink-0", selected ? "text-primary" : "text-muted-foreground")} aria-hidden />
									<div className="min-w-0 flex-1">
										<div className="flex items-center justify-between gap-1 text-xs font-medium">
											<span>{item.label}</span>
											{selected && <CheckIcon className="size-3.5 text-primary" aria-hidden />}
										</div>
										<p className="text-[11px] leading-snug text-muted-foreground">{item.description}</p>
									</div>
								</button>
							);
						})}
					</div>

					<div className="my-2 border-t border-border/70" />

					{/* Orthogonal pace toggle: Question first */}
					<button
						type="button"
						data-testid="pace-question-first-toggle"
						role="switch"
						aria-checked={pace === "question-first"}
						onClick={toggleQuestionFirst}
						className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-accent"
					>
						<div className="flex items-start gap-2">
							<MessageCircleQuestionIcon className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden />
							<div>
								<div className="text-xs font-medium text-foreground">Question first</div>
								<div className="text-[11px] text-muted-foreground">Predict before seeing the explanation</div>
							</div>
						</div>
						<span
							className={cn(
								"inline-flex h-4 w-7 shrink-0 items-center rounded-full p-0.5 transition-colors",
								pace === "question-first" ? "bg-primary" : "bg-muted-foreground/30",
							)}
						>
							<span className={cn("size-3 rounded-full bg-background transition-transform", pace === "question-first" && "translate-x-3")} />
						</span>
					</button>

					{/* Opt-in Voice Conversation toggle in Chalkboard mode */}
					{mode === "chalkboard" && explainerSession && (
						<button
							type="button"
							data-testid="voice-loop-toggle"
							role="switch"
							aria-checked={explainerSession.voiceLoopEnabled}
							onClick={() => explainerSession.setVoiceLoopEnabled(!explainerSession.voiceLoopEnabled)}
							className="mt-1 flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-accent"
						>
							<div className="flex items-start gap-2">
								<MicIcon className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden />
								<div>
									<div className="text-xs font-medium text-foreground">Voice conversation</div>
									<div className="text-[11px] text-muted-foreground">Auto-play chalkboard & answer by voice</div>
								</div>
							</div>
							<span
								className={cn(
									"inline-flex h-4 w-7 shrink-0 items-center rounded-full p-0.5 transition-colors",
									explainerSession.voiceLoopEnabled ? "bg-primary" : "bg-muted-foreground/30",
								)}
							>
								<span className={cn("size-3 rounded-full bg-background transition-transform", explainerSession.voiceLoopEnabled && "translate-x-3")} />
							</span>
						</button>
					)}
				</div>
			)}
		</div>
	);
}

export function FocusModeButton({ chatId }: { chatId: string }) {
	const { active, toggle } = useFocusMode(chatId);
	const { index, total } = useFocusPosition();
	return (
		<div className="flex shrink-0 items-center gap-0.5">
			{active && total > 0 && (
				<div data-testid="focus-mode-nav" className="lh-no-drag flex items-center gap-0.5 font-ui text-xs tabular-nums text-muted-foreground">
					<Hint label="Previous block" binding="arrowup" side="bottom">
						<button type="button" aria-label="Previous block" data-testid="focus-mode-prev" disabled={index === 0}
							onClick={() => moveFocus(-1)}
							className="flex size-6 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-accent hover:text-foreground disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent">
							<ChevronUpIcon className="size-3.5" aria-hidden />
						</button>
					</Hint>
					<span data-testid="focus-mode-position">{index + 1}/{total}</span>
					<Hint label="Next block" binding="arrowdown" side="bottom">
						<button type="button" aria-label="Next block" data-testid="focus-mode-next"
							onClick={() => moveFocus(1)}
							className="flex size-6 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-accent hover:text-foreground">
							<ChevronDownIcon className="size-3.5" aria-hidden />
						</button>
					</Hint>
				</div>
			)}
			<Hint label={active ? "Turn off block focus mode" : "Read one block at a time"} action="toggle-focus-mode" side="bottom">
				<button
					type="button"
					data-testid="focus-mode-toggle"
					aria-label="Block focus mode"
					aria-pressed={active}
					onClick={(e) => {
						if (e.detail > 0) e.currentTarget.blur();
						toggle();
					}}
					className={cn("lh-no-drag flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-accent hover:text-foreground",
						active ? "bg-accent text-foreground" : "text-muted-foreground")}
				>
					<FocusIcon className="size-4" aria-hidden />
				</button>
			</Hint>
		</div>
	);
}
