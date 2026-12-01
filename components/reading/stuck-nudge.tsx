"use client";
/**
 * The stuck nudge (fork feature, docs/reading-flow.md): after a while on an
 * open teach check, a calm invitation to open the next hint or to ask for a
 * hint on the notebook's working.
 *
 * No timer is ever shown. Time counts per question, only while the tab is
 * visible; a long pause (a sleeping laptop) does not count. Once dismissed,
 * or once one of its actions is taken, the invitation does not come back for
 * that question. Settings → Reading turns it off or changes the minutes.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { LightbulbIcon, XIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/** How often the visible time is added up. */
export const STUCK_NUDGE_TICK_MS = 5_000;

export interface StuckNudgeOptions {
	/** The open question's identity (its tool call id); null when none. */
	key: string | null;
	/** True while the question waits for an answer, opened (not behind its invitation). */
	active: boolean;
	enabled: boolean;
	minutes: number;
}

/** Due once `minutes` of visible time have passed on `key` while active. */
export function useStuckNudge({ key, active, enabled, minutes }: StuckNudgeOptions): { due: boolean; dismiss: () => void } {
	const elapsed = useRef(new Map<string, number>());
	const [due, setDue] = useState<string | null>(null);
	const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
	const counting = !!key && active && enabled && !dismissed.has(key) && due !== key;
	useEffect(() => {
		if (!counting || !key) return;
		const limit = minutes * 60_000;
		const visible = () => typeof document === "undefined" || document.visibilityState === "visible";
		let last: number | null = visible() ? Date.now() : null;
		const add = () => {
			const now = Date.now();
			// A gap far longer than a tick is a suspended machine, not attention.
			if (last !== null) elapsed.current.set(key, (elapsed.current.get(key) ?? 0) + Math.min(now - last, STUCK_NUDGE_TICK_MS * 2));
			last = visible() ? now : null;
		};
		const step = () => {
			add();
			if ((elapsed.current.get(key) ?? 0) >= limit) setDue(key);
		};
		step();
		const timer = setInterval(step, STUCK_NUDGE_TICK_MS);
		document.addEventListener("visibilitychange", step);
		return () => {
			add();
			clearInterval(timer);
			document.removeEventListener("visibilitychange", step);
		};
	}, [counting, key, minutes]);
	const dismiss = useCallback(() => {
		if (!key) return;
		setDismissed((current) => new Set(current).add(key));
	}, [key]);
	return { due: !!key && active && enabled && due === key && !dismissed.has(key), dismiss };
}

export interface StuckNudgeBannerProps {
	/** Opens the question's next hint; absent when none is left. */
	onNextHint?: () => void;
	/** Asks for a hint on the notebook, or opens the side conversation. */
	onAskHint?: (anchor: HTMLElement) => void;
	/** The ask button's text: it says which of the two it does. */
	askLabel?: string;
	onDismiss: () => void;
	className?: string;
	testId?: string;
}

/** The invitation itself: one quiet line, its actions, and a close button. */
export function StuckNudgeBanner({ onNextHint, onAskHint, askLabel, onDismiss, className, testId = "stuck-nudge" }: StuckNudgeBannerProps) {
	const act = (action: () => void) => {
		onDismiss();
		action();
	};
	return (
		<div role="status" data-testid={testId} className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground", className)}>
			<LightbulbIcon aria-hidden className="size-3.5 shrink-0 text-primary/80" />
			<span className="min-w-0 flex-1">Stuck? A hint can show the next step.</span>
			{onNextHint && (
				<button type="button" data-testid="stuck-nudge-next-hint" onClick={() => act(onNextHint)} className="font-medium text-foreground underline-offset-2 hover:underline">
					Show the next hint
				</button>
			)}
			{onAskHint && askLabel && (
				<button type="button" data-testid="stuck-nudge-ask" onClick={(event) => { const anchor = event.currentTarget; act(() => onAskHint(anchor)); }} className="font-medium text-foreground underline-offset-2 hover:underline">
					{askLabel}
				</button>
			)}
			<button type="button" aria-label="Not now" title="Not now" data-testid="stuck-nudge-dismiss" onClick={onDismiss} className="flex size-5 items-center justify-center rounded-md hover:bg-accent/60 hover:text-foreground">
				<XIcon aria-hidden className="size-3" />
			</button>
		</div>
	);
}
