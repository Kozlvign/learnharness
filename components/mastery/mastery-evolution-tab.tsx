"use client";
/**
 * Tab 2 of /mastery: Evolution timeline (fork feature,
 * docs/questions-and-mastery.md — M4): chronological feed of real stage
 * transitions (↑ Moved up, ↓ Slipped back, ✓ Recovered, ↻ Reaffirmed),
 * grouped by date, with period and direction filters.
 */
import { useMemo } from "react";
import {
	ArrowDownRightIcon,
	ArrowUpRightIcon,
	CheckCircle2Icon,
	RefreshCwIcon,
	TriangleAlertIcon,
} from "lucide-react";
import type { MasteryDirection, MasteryTimelineTransition } from "@/src/core";
import { cn } from "@/lib/utils";
import {
	DIRECTION_LABEL,
	KIND_LABEL,
	MISS_CLASS_LABEL,
	REASON_LABEL,
	SOURCE_LABEL,
	STAGE_LABEL,
	formatShortDate,
} from "./helpers";

export type EvolutionFilter = "all" | MasteryDirection | "overconfident";

const FILTERS: ReadonlyArray<[EvolutionFilter, string]> = [
	["all", "All changes"],
	["up", "Moved up"],
	["down", "Slipped back"],
	["recovered", "Recovered"],
	["reaffirmed", "Reaffirmed"],
	["overconfident", "Sure and wrong"],
];

const PERIODS: ReadonlyArray<[number, string]> = [
	[14, "14 days"],
	[30, "30 days"],
	[90, "90 days"],
	[365, "1 year"],
];

export function MasteryEvolutionTab({
	transitions,
	days,
	onDays,
	filter,
	onFilter,
	onSelectEntity,
	loading,
}: {
	transitions: readonly MasteryTimelineTransition[];
	days: number;
	onDays(next: number): void;
	filter: EvolutionFilter;
	onFilter(next: EvolutionFilter): void;
	onSelectEntity(key: string): void;
	loading?: boolean;
}) {
	const grouped = useMemo(() => {
		const map = new Map<string, MasteryTimelineTransition[]>();
		for (const item of transitions) {
			const dayKey = item.at.slice(0, 10);
			const list = map.get(dayKey);
			if (list) list.push(item);
			else map.set(dayKey, [item]);
		}
		return [...map.entries()];
	}, [transitions]);

	const summary = useMemo(() => {
		let up = 0;
		let down = 0;
		let recovered = 0;
		let reaffirmed = 0;
		for (const t of transitions) {
			if (t.direction === "up") up += 1;
			else if (t.direction === "down") down += 1;
			else if (t.direction === "recovered") recovered += 1;
			else reaffirmed += 1;
		}
		return { up, down, recovered, reaffirmed };
	}, [transitions]);

	return (
		<div className="flex flex-col gap-5" data-testid="mastery-evolution-tab">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div className="flex flex-wrap items-center gap-1.5">
					{FILTERS.map(([key, label]) => (
						<button
							key={key}
							type="button"
							aria-pressed={filter === key}
							data-testid={`evolution-filter-${key}`}
							onClick={() => onFilter(key)}
							className={cn(
								"rounded-full border px-2.5 py-0.5 text-xs transition-colors",
								filter === key ? "border-primary bg-primary/15 text-foreground" : "border-border text-muted-foreground hover:text-foreground",
							)}
						>
							{label}
						</button>
					))}
				</div>
				<div className="flex items-center gap-1 rounded-md border border-border bg-muted/30 p-0.5 text-xs">
					{PERIODS.map(([d, label]) => (
						<button
							key={d}
							type="button"
							aria-pressed={days === d}
							onClick={() => onDays(d)}
							className={cn(
								"rounded px-2 py-0.5 transition-colors",
								days === d ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
							)}
						>
							{label}
						</button>
					))}
				</div>
			</div>

			{/* Period summary bar */}
			<div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
				<SummaryBox label="Moved up" count={summary.up} tone="success" />
				<SummaryBox label="Recovered" count={summary.recovered} tone="success" />
				<SummaryBox label="Slipped back" count={summary.down} tone="danger" />
				<SummaryBox label="Reaffirmed" count={summary.reaffirmed} tone="primary" />
			</div>

			{loading ? (
				<p className="py-6 text-xs text-muted-foreground">Loading timeline…</p>
			) : grouped.length === 0 ? (
				<div className="rounded-xl border border-dashed border-border px-6 py-10 text-center text-sm text-muted-foreground">
					No mastery transitions recorded in this window.
				</div>
			) : (
				<div className="flex flex-col gap-5">
					{grouped.map(([dayKey, items]) => (
						<section key={dayKey} className="flex flex-col gap-2">
							<h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
								{formatShortDate(`${dayKey}T12:00:00Z`)} · {items.length} {items.length === 1 ? "change" : "changes"}
							</h3>
							<ul className="flex flex-col gap-1.5">
								{items.map((t) => (
									<li
										key={t.id}
										className="flex flex-wrap items-start gap-2.5 rounded-lg border border-border bg-card px-3.5 py-2.5 text-xs"
									>
										{t.direction === "down" ? (
											<ArrowDownRightIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
										) : t.direction === "recovered" ? (
											<CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-[color:var(--lh-success)]" />
										) : t.direction === "reaffirmed" ? (
											<RefreshCwIcon className="mt-0.5 size-4 shrink-0 text-primary" />
										) : (
											<ArrowUpRightIcon className="mt-0.5 size-4 shrink-0 text-[color:var(--lh-success)]" />
										)}
										<div className="min-w-0 flex-1">
											<div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
												<button
													type="button"
													onClick={() => onSelectEntity(t.entityKey)}
													className="font-semibold text-foreground hover:underline"
												>
													<span data-lh-i18n="off">{t.title}</span>
												</button>
												<span className="text-muted-foreground">
													{STAGE_LABEL[t.from]} → <strong className="text-foreground">{STAGE_LABEL[t.to]}</strong>
												</span>
												<span className="rounded-full border border-border px-1.5 py-0 text-[10px] text-muted-foreground">
													{DIRECTION_LABEL[t.direction]}
												</span>
												{t.overconfident && (
													<span className="inline-flex items-center gap-1 rounded-full bg-[color:var(--lh-warning)]/15 px-1.5 py-0 text-[10px] text-[color:var(--lh-warning)]">
														<TriangleAlertIcon className="size-2.5" /> Sure and wrong
													</span>
												)}
											</div>
											<div className="mt-0.5 text-[11px] text-muted-foreground">
												{[
													REASON_LABEL[t.reason],
													SOURCE_LABEL[t.source],
													t.courseTitle ?? t.chatTitle ?? KIND_LABEL[t.kind],
													t.mixedContext ? "Mixed context" : null,
													t.missClass ? MISS_CLASS_LABEL[t.missClass] : null,
												].filter(Boolean).join(" · ")}
											</div>
											{t.label && (
												<p data-lh-i18n="off" className="mt-0.5 truncate text-[11px] text-muted-foreground/80">
													{t.label}
												</p>
											)}
										</div>
									</li>
								))}
							</ul>
						</section>
					))}
				</div>
			)}
		</div>
	);
}

function SummaryBox({ label, count, tone }: { label: string; count: number; tone: "success" | "danger" | "primary" }) {
	return (
		<div className="rounded-lg border border-border bg-card px-3.5 py-2.5">
			<div
				className={cn(
					"text-xl font-semibold tabular-nums",
					tone === "success" && "text-[color:var(--lh-success)]",
					tone === "danger" && "text-destructive",
					tone === "primary" && "text-primary",
				)}
			>
				{count}
			</div>
			<div className="text-xs text-muted-foreground">{label}</div>
		</div>
	);
}
