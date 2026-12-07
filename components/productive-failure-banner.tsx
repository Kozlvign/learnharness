"use client";
/**
 * Productive failure (fork, Wave 2 — docs/deep-rigor.md): the calm banner
 * above a prediction the tutor marked `productiveFailure`. It normalizes the
 * attempt ("propose your best hypothesis — missing here is part of it") and
 * shows a quiet suggested timebox. The bar is informative only: it never
 * locks the field, never submits, and can be paused; at zero it only
 * changes its wording.
 */
import { useEffect, useState } from "react";
import { PauseIcon, PlayIcon, SproutIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export function formatTimebox(seconds: number): string {
	const s = Math.max(0, Math.round(seconds));
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function ProductiveFailureBanner({
	timeboxSec,
	className,
	/** Test seam: seconds per tick (1000 ms in the app). */
	tickMs = 1000,
}: {
	timeboxSec: number;
	className?: string;
	tickMs?: number;
}) {
	const [elapsed, setElapsed] = useState(0);
	const [paused, setPaused] = useState(false);
	const remaining = Math.max(0, timeboxSec - elapsed);
	const finished = remaining === 0;

	useEffect(() => {
		if (paused || finished) return;
		const timer = setInterval(() => setElapsed((value) => value + 1), tickMs);
		return () => clearInterval(timer);
	}, [paused, finished, tickMs]);

	const progress = timeboxSec > 0 ? Math.min(1, elapsed / timeboxSec) : 1;

	return (
		<div
			data-testid="productive-failure-banner"
			data-state={finished ? "finished" : paused ? "paused" : "running"}
			className={cn("flex flex-col gap-1.5 rounded-md border border-warning/25 bg-warning/5 px-2.5 py-2 text-xs", className)}
		>
			<div className="flex items-start justify-between gap-2">
				<div className="flex min-w-0 items-start gap-1.5">
					<SproutIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-warning" />
					<div className="flex min-w-0 flex-col gap-0.5">
						<span className="font-medium text-foreground">{`Productive exploration (~${formatTimebox(timeboxSec)})`}</span>
						<span className="text-muted-foreground">
							{finished
								? "Suggested time is up — send your best hypothesis whenever you're ready."
								: "Propose your best hypothesis before we see the formal model. Missing here is part of it: the contrast that follows is what speeds learning."}
						</span>
					</div>
				</div>
				{!finished && (
					<button
						type="button"
						data-testid="productive-failure-pause"
						onClick={() => setPaused((value) => !value)}
						className="flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
					>
						{paused ? <PlayIcon aria-hidden className="size-3" /> : <PauseIcon aria-hidden className="size-3" />}
						{paused ? "Resume bar" : "Pause bar"}
					</button>
				)}
			</div>
			<div className="flex items-center gap-2">
				<div
					role="progressbar"
					aria-label="Suggested time"
					aria-valuemin={0}
					aria-valuemax={timeboxSec}
					aria-valuenow={Math.min(elapsed, timeboxSec)}
					className="h-1 flex-1 overflow-hidden rounded-full bg-muted"
				>
					<div className="h-full rounded-full bg-warning/60 transition-[width] duration-1000 ease-linear" style={{ width: `${progress * 100}%` }} />
				</div>
				<span data-testid="productive-failure-remaining" className="w-9 shrink-0 text-right font-mono text-[11px] tabular-nums text-muted-foreground">
					{formatTimebox(remaining)}
				</span>
			</div>
		</div>
	);
}
