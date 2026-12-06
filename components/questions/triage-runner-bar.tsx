"use client";
/**
 * Fork: the calm pace bar of a structural triage item (questions/triage.ts,
 * docs/questions-and-mastery.md, "Triage sprints"). It names the item's
 * subtype and shows the time on the item against its target: a thin bar
 * that fills up to the target, never a countdown, never red. The runner's
 * keys already pick (1–6 / A–F), check (Enter) and move on (Enter).
 */
import { useEffect, useState } from "react";
import { triageTargetMsOf, type QuestionTriageMeta } from "@/src/core";
import { cn } from "@/lib/utils";
import { TRIAGE_SUBTYPE_DETAIL, TRIAGE_SUBTYPE_LABEL } from "./labels";

/** "8.4 s", "12 s". */
export function formatTriageSeconds(ms: number): string {
	const seconds = Math.max(0, ms) / 1000;
	return `${seconds >= 10 || Number.isInteger(seconds) ? Math.round(seconds) : seconds.toFixed(1)} s`;
}

export function TriageRunnerBar({
	meta,
	answeredMs,
	priorMs = 0,
}: {
	meta: QuestionTriageMeta;
	/** The graded answer's time; the bar stops on it. */
	answeredMs?: number;
	/** Time already spent on the item in earlier visits (read once, when it shows). */
	priorMs?: number;
}) {
	const [startedAt] = useState(() => Date.now());
	const [prior] = useState(priorMs);
	const [now, setNow] = useState(() => Date.now());
	const live = answeredMs === undefined;
	useEffect(() => {
		if (!live) return;
		const id = setInterval(() => setNow(Date.now()), 250);
		return () => clearInterval(id);
	}, [live]);

	const target = triageTargetMsOf(meta);
	const elapsed = live ? prior + Math.max(0, now - startedAt) : answeredMs;
	const within = elapsed <= target;
	const fill = Math.min(1, elapsed / target);

	return (
		<div data-testid="triage-runner-bar" className="flex flex-col gap-1.5 rounded-md border border-border/70 bg-muted/20 px-3 py-2">
			<div className="flex flex-wrap items-center gap-2 text-xs">
				<span data-testid="triage-subtype" title={TRIAGE_SUBTYPE_DETAIL[meta.subtype]} className="rounded-full border border-border bg-background px-2 py-0.5 font-medium">
					{TRIAGE_SUBTYPE_LABEL[meta.subtype]}
				</span>
				<span className="text-muted-foreground">Recognize the structure: no need to solve it.</span>
				<span data-testid="triage-pace" className="ml-auto tabular-nums text-muted-foreground">
					{live ? `${formatTriageSeconds(elapsed)} / ${formatTriageSeconds(target)}` : `Answered in ${formatTriageSeconds(elapsed)}`}
				</span>
			</div>
			<div className="h-1 overflow-hidden rounded-full bg-muted" aria-hidden>
				<div className={cn("h-full rounded-full transition-[width] duration-200", within ? "bg-primary/60" : "bg-muted-foreground/40")} style={{ width: `${Math.round(fill * 100)}%` }} />
			</div>
			{live && <p className="text-[11px] text-muted-foreground">1–6 or A–F to pick · Enter to check · Enter again for the next</p>}
		</div>
	);
}
