"use client";
/**
 * Tab 3 of /mastery: Honest Diagnosis & Trends (fork feature,
 * docs/questions-and-mastery.md — M4):
 *  - Weekly stage distribution SVG stacked bar/area chart
 *  - Confidence calibration matrix (Guess / Unsure / Certain + 0–100% bins)
 *  - Miss class breakdown (cue, discrimination, execution, careless, structural)
 *  - Spaced retention across elapsed intervals, paired with Study Time hours,
 *    and the continuous forgetting curve R(t) fitted on the learner's own
 *    re-tests (FSRS) against the default curve
 */
import type {
	BugLibraryView,
	ConfidenceBand,
	FsrsCalibration,
	MasteryStage,
	MasteryTimelineView,
	MissClass,
	RetentionStabilityBucket,
	StageSeriesPoint,
	StudyTimeStatsResponse,
} from "@/src/core";
import {
	CONFIDENCE_BANDS,
	FSRS_CALIBRATION_MIN_RETESTS,
	FSRS_DEFAULT_DECAY,
	MISS_CLASSES,
	RETRIEVABILITY_AGING_MIN,
	RETRIEVABILITY_FRESH_MIN,
	formatStudyMinutes,
	retrievabilityAt,
} from "@/src/core";
import { MISS_CLASS_LABEL, STAGE_LABEL, formatPercent, formatShortDate } from "./helpers";
import { BugLibraryPanel } from "./bug-library-panel";

const BAND_LABEL: Record<ConfidenceBand, string> = {
	guess: "Guess (<40%)",
	unsure: "Unsure (40–79%)",
	certain: "Certain (80–100%)",
};

const STAGE_ORDER: readonly MasteryStage[] = ["mastered", "proficient", "familiar", "attempted", "not_started"];

const STAGE_FILL: Record<MasteryStage, string> = {
	mastered: "var(--primary)",
	proficient: "color-mix(in srgb, var(--primary) 55%, transparent)",
	familiar: "var(--lh-warning, #d97706)",
	attempted: "color-mix(in srgb, var(--lh-warning, #d97706) 45%, transparent)",
	not_started: "var(--muted)",
};

export function MasteryAnalyticsTab({
	timeline,
	studyStats,
	days,
	bugLibrary,
	titleOf,
	onSelectEntity,
	onVaccine,
	busyPairId,
}: {
	timeline: MasteryTimelineView;
	studyStats: StudyTimeStatsResponse | null;
	days: number;
	/** The Personal Bug Library and the confusable pairs (absent on older servers). */
	bugLibrary?: BugLibraryView;
	titleOf?(key: string): string;
	onSelectEntity?(key: string): void;
	onVaccine?(pairId: string): void;
	busyPairId?: string | null;
}) {
	const { series, calibration, misses, retention } = timeline;
	const totalMisses = misses.misses;
	const missRows: Array<{ key: MissClass | "unclassified"; count: number }> = [
		...MISS_CLASSES.map((k) => ({ key: k as MissClass | "unclassified", count: misses.byClass[k] })),
		{ key: "unclassified" as const, count: misses.byClass.unclassified },
	].sort((a, b) => b.count - a.count);

	return (
		<div className="flex flex-col gap-5" data-testid="mastery-analytics-tab">
			{/* 1. Weekly stage progression chart */}
			<section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-5">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<div>
						<h2 className="text-sm font-semibold text-foreground">Stage progression over time</h2>
						<p className="text-xs text-muted-foreground">Weekly count of tracked topics at each mastery stage.</p>
					</div>
					<div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
						{STAGE_ORDER.map((stage) => (
							<span key={stage} className="inline-flex items-center gap-1.5">
								<span className="size-2.5 rounded-xs border border-border/60" style={{ background: STAGE_FILL[stage] }} />
								{STAGE_LABEL[stage]}
							</span>
						))}
					</div>
				</div>
				<StageSeriesSvg series={series} />
			</section>

			<div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
				{/* 2. Confidence calibration */}
				<section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-5">
					<div>
						<h2 className="text-sm font-semibold text-foreground">Confidence calibration</h2>
						<p className="text-xs text-muted-foreground">
							Actual accuracy by how sure you felt (last {days} days). Certainty with low accuracy reveals illusions of competence.
						</p>
					</div>
					<div className="flex flex-col gap-2.5 text-xs">
						{CONFIDENCE_BANDS.map((band) => {
							const cell = calibration.bands[band];
							const pct = cell.rate !== null ? Math.round(cell.rate * 100) : 0;
							return (
								<div key={band} className="flex flex-col gap-1">
									<div className="flex items-center justify-between">
										<span className="font-medium text-foreground">{BAND_LABEL[band]}</span>
										<span className="tabular-nums text-muted-foreground">
											{cell.answered > 0 ? `${formatPercent(cell.rate)} (${cell.correct}/${cell.answered})` : "No data"}
										</span>
									</div>
									<div className="h-2 overflow-hidden rounded-full bg-muted">
										<div
											className="h-full rounded-full bg-primary transition-all"
											style={{ width: `${cell.answered > 0 ? pct : 0}%` }}
										/>
									</div>
								</div>
							);
						})}
					</div>
					{calibration.bins.some((b) => b.answered > 0) && (
						<div className="mt-1 border-t border-border/60 pt-2.5">
							<p className="mb-1.5 text-[11px] uppercase tracking-wider text-muted-foreground">Slider bins (Teaching)</p>
							<div className="grid grid-cols-3 gap-1.5 text-[11px]">
								{calibration.bins.filter((b) => b.answered > 0).map((bin) => (
									<div key={`${bin.from}-${bin.to}`} className="rounded border border-border/60 bg-muted/20 px-2 py-1">
										<div className="font-medium tabular-nums text-foreground">{bin.from}–{bin.to}%</div>
										<div className="tabular-nums text-muted-foreground">
											{formatPercent(bin.rate)} ({bin.correct}/{bin.answered})
										</div>
									</div>
								))}
							</div>
						</div>
					)}
				</section>

				{/* 3. Miss profile */}
				<section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-5">
					<div>
						<h2 className="text-sm font-semibold text-foreground">Why mistakes happen</h2>
						<p className="text-xs text-muted-foreground">
							Distribution of incorrect answers over the last {days} days ({totalMisses} total).
						</p>
					</div>
					{totalMisses === 0 ? (
						<p className="py-4 text-xs text-muted-foreground">No misses recorded in this period.</p>
					) : (
						<>
							<div className="flex flex-wrap gap-3 text-xs">
								<span className="rounded-md border border-border bg-muted/20 px-2.5 py-1">
									Sure and wrong: <strong className="tabular-nums text-[color:var(--lh-warning)]">{misses.overconfident}</strong>
								</span>
								<span className="rounded-md border border-border bg-muted/20 px-2.5 py-1">
									Didn&apos;t know: <strong className="tabular-nums text-foreground">{misses.dontKnow}</strong>
								</span>
							</div>
							<div className="flex flex-col gap-2 text-xs">
								{missRows.filter((r) => r.count > 0).map((row) => {
									const pct = Math.round((row.count / totalMisses) * 100);
									return (
										<div key={row.key} className="flex flex-col gap-1">
											<div className="flex items-center justify-between">
												<span className="text-foreground">{MISS_CLASS_LABEL[row.key]}</span>
												<span className="tabular-nums text-muted-foreground">{row.count} ({pct}%)</span>
											</div>
											<div className="h-2 overflow-hidden rounded-full bg-muted">
												<div className="h-full rounded-full bg-destructive/70" style={{ width: `${pct}%` }} />
											</div>
										</div>
									);
								})}
							</div>
						</>
					)}
				</section>
			</div>

			{/* 4. Spaced retention × Study time */}
			<section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-5">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<div>
						<h2 className="text-sm font-semibold text-foreground">Spaced retention & study effort</h2>
						<p className="text-xs text-muted-foreground">
							How often proficient and mastered topics held when retested days later.
						</p>
					</div>
					<div className="flex flex-wrap items-center gap-3 text-xs">
						<span className="rounded-md border border-border bg-muted/20 px-2.5 py-1">
							Overall retention:{" "}
							<strong className="tabular-nums text-foreground">
								{retention.retests > 0 ? `${formatPercent(retention.rate)} (${retention.held}/${retention.retests})` : "—"}
							</strong>
						</span>
						{studyStats && (
							<span className="rounded-md border border-border bg-muted/20 px-2.5 py-1">
								Study time (month):{" "}
								<strong className="tabular-nums text-foreground">
									{formatStudyMinutes(studyStats.summary.totalMs)}
								</strong>
							</span>
						)}
					</div>
				</div>

				{retention.retests === 0 ? (
					<p className="text-xs text-muted-foreground">
						No spaced retests yet. Revisit proficient or mastered topics after 12+ hours to measure real retention.
					</p>
				) : (
					<div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
						{retention.byElapsed.map((bucket, idx) => {
							const prev = idx > 0 ? retention.byElapsed[idx - 1]!.maxDays : 0;
							const label = bucket.maxDays === null
								? `> ${prev} days`
								: prev
									? `${prev + 1}–${bucket.maxDays} days`
									: `≤ ${bucket.maxDays} days`;
							return (
								<div key={label} className="flex flex-col gap-1 rounded-lg border border-border/70 bg-muted/20 p-3 text-xs">
									<span className="text-muted-foreground">{label}</span>
									<span className="text-lg font-semibold tabular-nums text-foreground">{formatPercent(bucket.rate)}</span>
									<span className="text-[11px] tabular-nums text-muted-foreground">
										{bucket.held}/{bucket.retests} held
									</span>
								</div>
							);
						})}
					</div>
				)}

				<RetentionCurve calibration={retention.calibration} buckets={retention.byStability} />
			</section>

			{bugLibrary && (
				<BugLibraryPanel
					library={bugLibrary}
					titleOf={titleOf ?? ((key) => key)}
					{...(onSelectEntity ? { onSelectEntity } : {})}
					{...(onVaccine ? { onVaccine } : {})}
					{...(busyPairId !== undefined ? { busyPairId } : {})}
				/>
			)}
		</div>
	);
}

/** The forgetting curve R(t) over t / S: the learner's fitted curve, the
 *  default FSRS curve, and the re-tests' observed retention. */
function RetentionCurve({ calibration, buckets }: { calibration: FsrsCalibration; buckets: readonly RetentionStabilityBucket[] }) {
	const width = 640;
	const height = 190;
	const pad = { left: 34, right: 12, top: 10, bottom: 26 };
	const points = buckets.filter((bucket) => bucket.retests > 0 && bucket.meanRatio !== null && bucket.rate !== null);
	const maxX = Math.max(5, Math.ceil(Math.max(0, ...points.map((bucket) => bucket.meanRatio!)) + 0.5));
	const minY = 0.4;
	const x = (ratio: number) => pad.left + (Math.min(ratio, maxX) / maxX) * (width - pad.left - pad.right);
	const y = (r: number) => pad.top + ((1 - Math.max(minY, r)) / (1 - minY)) * (height - pad.top - pad.bottom);
	const path = (decay: number, scale: number) =>
		Array.from({ length: 61 }, (_, i) => {
			const ratio = (i / 60) * maxX;
			return `${i === 0 ? "M" : "L"}${x(ratio).toFixed(1)},${y(retrievabilityAt(ratio, scale, decay)).toFixed(1)}`;
		}).join(" ");
	const maxRetests = Math.max(1, ...points.map((bucket) => bucket.retests));

	return (
		<div data-testid="retention-curve" className="flex flex-col gap-2 border-t border-border/60 pt-3">
			<div className="flex flex-wrap items-center justify-between gap-2 text-xs">
				<span className="font-medium text-foreground">Forgetting curve R(t)</span>
				<span className="text-muted-foreground">
					{calibration.calibrated
						? `Calibrated on ${calibration.sampleCount} re-tests · decay ${calibration.decay.toFixed(2)} · stability ×${calibration.stabilityScale.toFixed(2)}`
						: `Collecting re-tests: ${Math.min(calibration.sampleCount, FSRS_CALIBRATION_MIN_RETESTS)}/${FSRS_CALIBRATION_MIN_RETESTS} (default curve)`}
				</span>
			</div>
			<div className="w-full overflow-x-auto">
				<svg viewBox={`0 0 ${width} ${height}`} className="h-48 w-full min-w-[420px]" role="img" aria-label="Forgetting curve">
					{[1, RETRIEVABILITY_FRESH_MIN, RETRIEVABILITY_AGING_MIN, 0.5].map((r) => (
						<g key={r}>
							<line x1={pad.left} x2={width - pad.right} y1={y(r)} y2={y(r)} stroke="var(--border)" strokeDasharray={r === 1 ? undefined : "2 3"} />
							<text x={pad.left - 4} y={y(r) + 3} textAnchor="end" className="fill-muted-foreground text-[10px]">
								{Math.round(r * 100)}%
							</text>
						</g>
					))}
					{Array.from({ length: maxX + 1 }, (_, i) => (
						<text key={i} x={x(i)} y={height - 8} textAnchor="middle" className="fill-muted-foreground text-[10px]">
							{i === 0 ? "0" : `${i}S`}
						</text>
					))}
					<path d={path(FSRS_DEFAULT_DECAY, 1)} fill="none" stroke="var(--muted-foreground)" strokeWidth={1.5} strokeDasharray="5 4">
						<title>Default FSRS curve</title>
					</path>
					{calibration.calibrated && (
						<path d={path(calibration.decay, calibration.stabilityScale)} fill="none" stroke="var(--primary)" strokeWidth={2}>
							<title>Your fitted curve</title>
						</path>
					)}
					{points.map((bucket) => (
						<circle
							key={bucket.maxRatio ?? "max"}
							cx={x(bucket.meanRatio!)}
							cy={y(bucket.rate!)}
							r={3 + 4 * Math.sqrt(bucket.retests / maxRetests)}
							fill="var(--primary)"
							fillOpacity={0.35}
							stroke="var(--primary)"
						>
							<title>{`t ≈ ${bucket.meanRatio!.toFixed(1)}S · ${Math.round(bucket.rate! * 100)}% held (${bucket.held}/${bucket.retests})`}</title>
						</circle>
					))}
				</svg>
			</div>
			<p className="text-[11px] text-muted-foreground">
				Time since the last check, in units of each topic&apos;s stability S (R = 90% at 1S). Dashed: the default curve
				{calibration.calibrated ? "; solid: yours" : ""}; dots: how often re-tests held. Fresh above 90%, due below 78%.
			</p>
		</div>
	);
}

function StageSeriesSvg({ series }: { series: readonly StageSeriesPoint[] }) {
	const totals = series.map((p) => STAGE_ORDER.reduce((sum, s) => sum + p.counts[s], 0));
	const maxTotal = Math.max(1, ...totals);
	const hasAny = totals.some((t) => t > 0);
	if (!hasAny) {
		return <p className="py-6 text-center text-xs text-muted-foreground">Not enough weekly history yet to draw the progression chart.</p>;
	}

	const width = 640;
	const height = 170;
	const padBottom = 24;
	const padTop = 8;
	const chartH = height - padBottom - padTop;
	const step = width / Math.max(1, series.length);
	const barW = Math.max(10, Math.min(34, step * 0.62));

	return (
		<div className="w-full overflow-x-auto">
			<svg viewBox={`0 0 ${width} ${height}`} className="h-44 w-full min-w-[420px]" role="img" aria-label="Weekly mastery stage distribution">
				{series.map((point, idx) => {
					const x = idx * step + (step - barW) / 2;
					let yCursor = padTop + chartH;
					const rects = [...STAGE_ORDER].reverse().map((stage) => {
						const count = point.counts[stage];
						const h = (count / maxTotal) * chartH;
						yCursor -= h;
						return h > 0 ? (
							<rect
								key={stage}
								x={x}
								y={yCursor}
								width={barW}
								height={h}
								rx={1.5}
								fill={STAGE_FILL[stage]}
							>
								<title>{`${formatShortDate(point.at)} · ${STAGE_LABEL[stage]}: ${count}`}</title>
							</rect>
						) : null;
					});
					const showTick = idx === 0 || idx === series.length - 1 || idx % Math.max(1, Math.floor(series.length / 5)) === 0;
					return (
						<g key={point.at}>
							{rects}
							{showTick && (
								<text
									x={x + barW / 2}
									y={height - 6}
									textAnchor="middle"
									className="fill-muted-foreground text-[10px]"
								>
									{formatShortDate(point.at)}
								</text>
							)}
						</g>
					);
				})}
			</svg>
		</div>
	);
}
