"use client";
/**
 * 1-click hybrid transmutation ("Explain differently") bar & in-place tab switcher
 * on tutor messages (fork feature, docs/multimodal-explainers.md):
 *
 *  - In-place recasts (Slides, Chalkboard Audio, Anatomy, Analogy, Contrast,
 *    Step trace, Mini-sandbox) attach as switchable tabs right on the same
 *    assistant message without polluting the chat transcript or cancelling a
 *    waiting check.
 *  - Pedagogical actions ("Let me play / Demo", "Skip to check") interact
 *    directly with the session / waiting check.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
	FlaskConicalIcon,
	LayersIcon,
	Loader2Icon,
	SparklesIcon,
	Volume2Icon,
	ZapIcon,
} from "lucide-react";
import type { RecastTargetKind } from "@/src/core";
import { cn } from "@/lib/utils";
import { useExplainerSession } from "./api";
import { ExplainerView } from "./explainer-card";

const RECAST_OPTIONS: ReadonlyArray<{ kind: RecastTargetKind; label: string; short: string }> = [
	{ kind: "storyboard", label: "Slides", short: "Slides" },
	{ kind: "chalkboard", label: "Listen on chalkboard", short: "Chalkboard" },
	{ kind: "anatomy", label: "Interactive anatomy", short: "Anatomy" },
	{ kind: "analogy", label: "Concrete analogy", short: "Analogy" },
	{ kind: "contrast", label: "Contrast (Right vs. Trap)", short: "Contrast" },
	{ kind: "stepper", label: "Step-by-step trace", short: "Step trace" },
	{ kind: "sandbox", label: "Mini-sandbox", short: "Sandbox" },
	// Fork, Wave 2 (docs/deep-rigor.md): minimal-pair variation sets.
	{ kind: "variation", label: "Minimal-pair variations", short: "Variations" },
];

/** Renders the tab switcher + either original message content or an in-place recasted explainer. */
export function MessageRecastBody({
	messageId,
	children,
}: {
	messageId: string;
	children: ReactNode;
}) {
	const session = useExplainerSession();
	const recasts = session?.state.recasts[messageId];
	const availableKinds = recasts ? (Object.keys(recasts) as RecastTargetKind[]) : [];
	const activeTab = session?.activeTabs[messageId] ?? "original";
	const activeRecast = activeTab !== "original" ? recasts?.[activeTab] : undefined;

	if (availableKinds.length === 0) return <>{children}</>;

	return (
		<div className="flex flex-col gap-2">
			<div
				data-testid="message-recast-tabs"
				className="flex flex-wrap items-center gap-1 border-b border-border/60 pb-1.5"
				role="tablist"
				aria-label="Explanation views"
			>
				<button
					type="button"
					role="tab"
					aria-selected={activeTab === "original"}
					onClick={() => session?.setActiveTab(messageId, "original")}
					className={cn(
						"cursor-pointer rounded-md px-2 py-0.5 text-xs font-medium transition-colors",
						activeTab === "original" ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
					)}
				>
					Original
				</button>
				{availableKinds.map((kind) => {
					const opt = RECAST_OPTIONS.find((o) => o.kind === kind);
					const selected = activeTab === kind;
					return (
						<button
							key={kind}
							type="button"
							role="tab"
							aria-selected={selected}
							onClick={() => session?.setActiveTab(messageId, kind)}
							className={cn(
								"flex cursor-pointer items-center gap-1 rounded-md px-2 py-0.5 text-xs font-medium transition-colors",
								selected ? "bg-primary/15 text-primary" : "text-muted-foreground hover:text-foreground",
							)}
						>
							{kind === "chalkboard" && <Volume2Icon className="size-3" aria-hidden />}
							<span>{opt?.short ?? kind}</span>
						</button>
					);
				})}
			</div>

			{activeRecast ? (
				<ExplainerView
					data={activeRecast.data}
					cardKey={`recast:${messageId}:${activeRecast.targetKind}`}
					autoPlayChalkboard={activeRecast.targetKind === "chalkboard"}
				/>
			) : (
				children
			)}
		</div>
	);
}

/** Compact footer action strip beside Listen ("Explain differently ▾"). */
export function MessageRecastActions({
	messageId,
	sourceText,
	hidden = false,
	onRequestDemo,
	onSkipToCheck,
}: {
	messageId: string;
	sourceText: string;
	hidden?: boolean;
	onRequestDemo?: () => void;
	onSkipToCheck?: () => void;
}) {
	const session = useExplainerSession();
	const [open, setOpen] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const containerRef = useRef<HTMLDivElement | null>(null);

	// While open, a press anywhere outside the strip (trigger + menu) or Esc
	// closes the menu. Capture phase: it closes even when the press lands on
	// something that stops propagation. Esc is claimed (preventDefault) so the
	// window-level fallback (stop dictation / reading, abort the turn) skips it.
	useEffect(() => {
		if (!open) return;
		const onPointerDown = (event: Event) => {
			if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			setOpen(false);
		};
		document.addEventListener("pointerdown", onPointerDown, true);
		document.addEventListener("mousedown", onPointerDown, true);
		document.addEventListener("keydown", onKeyDown, true);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown, true);
			document.removeEventListener("mousedown", onPointerDown, true);
			document.removeEventListener("keydown", onKeyDown, true);
		};
	}, [open]);

	if (!session || hidden || !sourceText.trim()) return null;

	const busyKind = RECAST_OPTIONS.find((o) => session.loadingRecasts.has(`${messageId}:${o.kind}`))?.kind;

	const trigger = async (kind: RecastTargetKind) => {
		setOpen(false);
		setError(null);
		try {
			await session.recast(messageId, kind, sourceText);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not recast explanation.");
		}
	};

	return (
		<div ref={containerRef} className="relative flex items-center gap-1">
			<button
				type="button"
				data-testid="message-recast-trigger"
				disabled={Boolean(busyKind)}
				aria-haspopup="menu"
				aria-expanded={open}
				onClick={() => setOpen((v) => !v)}
				className={cn(
					"lh-no-drag flex cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-0.5 font-ui text-xs text-muted-foreground transition-[opacity,color] hover:bg-accent hover:text-foreground focus-visible:opacity-100",
					open || busyKind ? "opacity-100 text-foreground" : "opacity-0 group-hover:opacity-100",
				)}
			>
				{busyKind ? <Loader2Icon className="size-3 animate-spin" aria-hidden /> : <SparklesIcon className="size-3.5" aria-hidden />}
				<span>{busyKind ? "Transforming…" : "Explain differently"}</span>
			</button>

			{error && <span className="text-[11px] text-error">{error}</span>}

			{open && (
				<div
					data-testid="message-recast-menu"
					role="menu"
					className="absolute bottom-full left-0 z-30 mb-1.5 w-56 rounded-lg border border-border bg-popover p-1.5 text-popover-foreground shadow-lg"
				>
					<div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
						In-place view
					</div>
					{RECAST_OPTIONS.map((opt) => (
						<button
							key={opt.kind}
							type="button"
							role="menuitem"
							data-testid={`recast-option-${opt.kind}`}
							onClick={() => void trigger(opt.kind)}
							className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent hover:text-accent-foreground"
						>
							{opt.kind === "chalkboard" ? <Volume2Icon className="size-3.5 text-primary" aria-hidden /> : <LayersIcon className="size-3.5 text-muted-foreground" aria-hidden />}
							<span>{opt.label}</span>
						</button>
					))}

					{(onRequestDemo || onSkipToCheck) && (
						<>
							<div className="my-1 border-t border-border/70" />
							{onRequestDemo && (
								<button
									type="button"
									role="menuitem"
									data-testid="recast-action-demo"
									onClick={() => { setOpen(false); onRequestDemo(); }}
									className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent hover:text-accent-foreground"
								>
									<FlaskConicalIcon className="size-3.5 text-primary" aria-hidden />
									<span>Let me play with a demo</span>
								</button>
							)}
							{onSkipToCheck && (
								<button
									type="button"
									role="menuitem"
									data-testid="recast-action-check"
									onClick={() => { setOpen(false); onSkipToCheck(); }}
									className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent hover:text-accent-foreground"
								>
									<ZapIcon className="size-3.5 text-warning" aria-hidden />
									<span>Test me now</span>
								</button>
							)}
						</>
					)}
				</div>
			)}
		</div>
	);
}
