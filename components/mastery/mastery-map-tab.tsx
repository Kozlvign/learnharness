"use client";
/**
 * Tab 1 of /mastery: Mastery Map (fork feature, docs/questions-and-mastery.md — M4):
 *  - Mastery Challenge banner (today's slipped, fragile, ready-to-master, fading counts),
 *    with the topics the last challenge could not serve and 1-click gate items
 *  - Exam deadlines card (countdown, E[R(T)], 1-click "Review for exam", inline editor)
 *  - Root-Cause Radar card (DAG prerequisite suspects + 1-click prerequisite check)
 *  - Khan-inspired Mastery Strips grouped by Courses/Atlas, Knowledge Graph, or Bank Topics
 */
import { useMemo, useState } from "react";
import { GitForkIcon, LayoutGridIcon, Rows3Icon, SearchIcon, SparklesIcon } from "lucide-react";
import type { MasteryEntityKind, MasteryEntityView, QuestionGap } from "@/src/core";
import { GateGapList } from "@/components/questions/gate-gap-list";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { MasteryOverviewResponse } from "./api";
import { DeadlineOptimizerCard } from "./deadline-optimizer-card";
import { HypercorrectionBanners } from "./bug-library-panel";
import {
	groupMasteryEntities,
	KIND_LABEL,
	matchesMasteryFilter,
	QUICK_FILTER_LABEL,
	ROOT_CAUSE_REASON_LABEL,
	STAGE_LABEL,
	summarizeChallengeReadiness,
	type MasteryQuickFilter,
} from "./helpers";
import { MasteryLegend, MasteryStrip } from "./mastery-strip";

const QUICK_FILTERS: readonly MasteryQuickFilter[] = [
	"all",
	"regressed",
	"attempted",
	"familiar",
	"proficient",
	"mastered",
	"recheck",
	"overconfident",
	"gaps",
	"fluency",
	"prereq-alert",
	"not_started",
];

export function MasteryMapTab({
	overview,
	kindScope,
	onKindScope,
	selectedKey,
	onSelectEntity,
	onStartChallenge,
	onReviewForExam,
	onDeadlinesChanged,
	onCheckPrerequisites,
	busyAction,
	gaps = [],
	onReconsolidate,
	onVaccine,
	busyPairId,
}: {
	overview: MasteryOverviewResponse;
	kindScope: MasteryEntityKind | "all";
	onKindScope(next: MasteryEntityKind | "all"): void;
	selectedKey: string | null;
	onSelectEntity(key: string): void;
	onStartChallenge(): void;
	/** A challenge aimed at one exam deadline. */
	onReviewForExam(deadlineId: string): void;
	/** The deadlines were saved: reload the overview. */
	onDeadlinesChanged(): void;
	onCheckPrerequisites(entityKey: string): void;
	busyAction?: boolean;
	/** Topics the last challenge or prerequisite check could not serve well. */
	gaps?: readonly QuestionGap[];
	/** A reconsolidation check over the due tasks (mastery/bugs.ts). */
	onReconsolidate?(): void;
	/** A discrimination vaccine for a confusable pair. */
	onVaccine?(pairId: string): void;
	busyPairId?: string | null;
}) {
	const [quickFilter, setQuickFilter] = useState<MasteryQuickFilter>("all");
	const [query, setQuery] = useState("");
	const [showLabels, setShowLabels] = useState(false);

	const nowMs = Date.parse(overview.generatedAt) || Date.now();
	const readiness = useMemo(() => summarizeChallengeReadiness(overview.entities, nowMs), [overview.entities, nowMs]);
	const byKey = useMemo(() => new Map(overview.entities.map((e) => [e.key, e])), [overview.entities]);

	const visibleEntities = useMemo(() => {
		return overview.entities.filter((entity) => {
			if (kindScope !== "all" && entity.kind !== kindScope) return false;
			return matchesMasteryFilter(entity, quickFilter, query);
		});
	}, [overview.entities, kindScope, quickFilter, query]);

	const sectionsByKind = useMemo(() => {
		const kinds: MasteryEntityKind[] = kindScope === "all" ? ["plan", "topic", "graph"] : [kindScope];
		return kinds.flatMap((k) => groupMasteryEntities(visibleEntities, k));
	}, [visibleEntities, kindScope]);

	return (
		<div className="flex flex-col gap-5">
			{/* Mastery Challenge Action Banner */}
			<section
				data-testid="mastery-challenge-banner"
				className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border bg-card px-5 py-4"
			>
				<div className="flex flex-col gap-1">
					<h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
						<SparklesIcon aria-hidden className="size-4 text-primary" /> Mastery challenge
					</h2>
					<p className="text-xs text-muted-foreground">
						{readiness.totalActionable > 0 ? (
							<>
								Today&apos;s mix: <strong className="text-foreground">{readiness.regressed}</strong> slipped ·{" "}
								<strong className="text-foreground">{readiness.fragile}</strong> fragile ·{" "}
								<strong className="text-foreground">{readiness.readyToMaster}</strong> ready to master ·{" "}
								<strong className="text-foreground">{readiness.fading}</strong> fading.
							</>
						) : (
							"Answer questions or teach checks to unlock targeted mixed mastery challenges."
						)}
					</p>
				</div>
				<Button size="sm" disabled={busyAction} data-testid="mastery-start-challenge" onClick={onStartChallenge}>
					<SparklesIcon aria-hidden className="size-4" /> Start mastery challenge
				</Button>
				{gaps.length > 0 && (
					<div className="flex w-full flex-col gap-1.5">
						<p className="text-xs text-muted-foreground">Topics that need questions able to move their next gate:</p>
						<GateGapList gaps={gaps} titleOf={(key) => byKey.get(key)?.title ?? key} />
					</div>
				)}
			</section>

			<DeadlineOptimizerCard
				projections={overview.deadlines ?? []}
				deadlines={overview.settings.deadlines ?? []}
				entities={overview.entities}
				titleOf={(key) => byKey.get(key)?.title ?? key}
				onSelectEntity={onSelectEntity}
				onReviewForExam={onReviewForExam}
				onChanged={onDeadlinesChanged}
				busyAction={busyAction}
			/>

			{overview.bugLibrary && onReconsolidate && onVaccine && (
				<HypercorrectionBanners
					library={overview.bugLibrary}
					titleOf={(key) => byKey.get(key)?.title ?? key}
					onReconsolidate={onReconsolidate}
					onVaccine={onVaccine}
					{...(busyAction !== undefined ? { busyAction } : {})}
					{...(busyPairId !== undefined ? { busyPairId } : {})}
				/>
			)}

			{/* Root-Cause Radar */}
			{overview.rootCauses.length > 0 && (
				<section
					data-testid="root-cause-radar"
					className="flex flex-col gap-3 rounded-xl border border-[color:var(--lh-warning)]/40 bg-[color:var(--lh-warning)]/5 px-5 py-4"
				>
					<div className="flex items-center justify-between gap-2">
						<h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
							<GitForkIcon aria-hidden className="size-4 text-[color:var(--lh-warning)]" /> Root-cause radar
						</h2>
						<span className="text-xs text-muted-foreground">
							Prerequisites behind recent misses
						</span>
					</div>
					<div className="flex flex-col gap-2.5">
						{overview.rootCauses.slice(0, 5).map((report) => {
							const target = byKey.get(report.entityKey);
							return (
								<div
									key={report.entityKey}
									className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/70 bg-card/90 px-3.5 py-2.5 text-xs"
								>
									<div className="min-w-0 flex-1">
										<button
											type="button"
											onClick={() => onSelectEntity(report.entityKey)}
											className="font-semibold text-foreground hover:underline"
										>
											<span data-lh-i18n="off">{target?.title ?? report.entityKey}</span>
										</button>
										<span className="ml-2 text-muted-foreground">
											{report.misses} recent {report.misses === 1 ? "miss" : "misses"}
											{report.conceptualMiss ? " · conceptual" : ""}
										</span>
										<div className="mt-1 flex flex-wrap items-center gap-1.5">
											<span className="text-muted-foreground">Check:</span>
											{report.suspects.slice(0, 4).map((s) => (
												<button
													key={s.key}
													type="button"
													onClick={() => onSelectEntity(s.key)}
													className="rounded-full border border-border bg-muted/40 px-2 py-0.5 hover:border-foreground/40"
												>
													<span data-lh-i18n="off" className="font-medium text-foreground">{byKey.get(s.key)?.title ?? s.key}</span>
													<span className="ml-1 text-[11px] text-muted-foreground">
														({s.reasons.map((r) => ROOT_CAUSE_REASON_LABEL[r]).join(", ")})
													</span>
												</button>
											))}
										</div>
									</div>
									<Button
										size="xs"
										variant="outline"
										disabled={busyAction}
										data-testid="radar-check-prereqs"
										onClick={() => onCheckPrerequisites(report.entityKey)}
									>
										<GitForkIcon aria-hidden className="size-3.5" /> Check prerequisites
									</Button>
								</div>
							);
						})}
					</div>
				</section>
			)}

			{/* Scope & Filter Controls */}
			<div className="flex flex-col gap-3">
				<div className="flex flex-wrap items-center gap-2">
					<div role="tablist" aria-label="Knowledge scope" className="flex rounded-md border border-border bg-muted/30 p-0.5 text-xs">
						{([
							["all", "All"],
							["plan", KIND_LABEL.plan],
							["topic", KIND_LABEL.topic],
							["graph", KIND_LABEL.graph],
						] as const).map(([key, label]) => (
							<button
								key={key}
								type="button"
								role="tab"
								aria-selected={kindScope === key}
								onClick={() => onKindScope(key)}
								className={cn(
									"rounded px-2.5 py-1 font-medium transition-colors",
									kindScope === key ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
								)}
							>
								{label}
							</button>
						))}
					</div>
					<div className="relative min-w-44 flex-1 sm:max-w-xs">
						<SearchIcon aria-hidden className="pointer-events-none absolute left-2.5 top-2.5 size-3.5 text-muted-foreground" />
						<Input
							value={query}
							onChange={(e) => setQuery(e.target.value)}
							placeholder="Filter topics or courses…"
							className="h-8 pl-8 text-xs"
						/>
					</div>
					<Button
						size="xs"
						variant="ghost"
						aria-pressed={showLabels}
						onClick={() => setShowLabels((v) => !v)}
						title={showLabels ? "Compact strip view" : "Detailed card view"}
					>
						{showLabels ? <Rows3Icon className="size-3.5" /> : <LayoutGridIcon className="size-3.5" />}
						{showLabels ? "Strips" : "Labels"}
					</Button>
				</div>

				<div className="flex flex-wrap items-center gap-1.5">
					{QUICK_FILTERS.map((f) => (
						<button
							key={f}
							type="button"
							aria-pressed={quickFilter === f}
							data-testid={`mastery-filter-${f}`}
							onClick={() => setQuickFilter(f)}
							className={cn(
								"rounded-full border px-2.5 py-0.5 text-xs transition-colors",
								quickFilter === f ? "border-primary bg-primary/15 text-foreground" : "border-border text-muted-foreground hover:text-foreground",
							)}
						>
							{QUICK_FILTER_LABEL[f]}
						</button>
					))}
				</div>

				<MasteryLegend />
			</div>

			{/* Grouped Mastery Strips */}
			{sectionsByKind.length === 0 ? (
				<div className="rounded-xl border border-dashed border-border px-6 py-10 text-center text-sm text-muted-foreground">
					{overview.entities.length === 0
						? "No mastery data yet. Complete checks in a teaching session, practice problems, or answer questions in the Question bank."
						: "No topics match the current filters."}
				</div>
			) : (
				<div className="flex flex-col gap-5">
					{sectionsByKind.map((section) => (
						<section key={section.id} className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
							<div className="flex flex-wrap items-center justify-between gap-2">
								<h3 data-lh-i18n="off" className="text-sm font-semibold text-foreground">
									{section.title}
									{section.deleted && <span className="ml-2 text-xs font-normal text-muted-foreground">(deleted session — history kept)</span>}
								</h3>
								<StageSummaryPills entities={section.groups.flatMap((g) => g.entities)} />
							</div>
							<div className="flex flex-col gap-3">
								{section.groups.map((group) => (
									<div key={group.id} className="flex flex-col gap-2 rounded-lg border border-border/60 bg-background/60 p-3">
										<div className="flex flex-wrap items-center justify-between gap-2 text-xs">
											<span data-lh-i18n="off" className="font-medium text-foreground/90">{group.title}</span>
											<span className="tabular-nums text-muted-foreground">
												{group.entities.filter((e) => e.stage === "mastered" || e.stage === "proficient").length}/{group.entities.length} solid
											</span>
										</div>
										<MasteryStrip
											entities={group.entities}
											selectedKey={selectedKey}
											showLabels={showLabels}
											onSelect={(e) => onSelectEntity(e.key)}
										/>
									</div>
								))}
							</div>
						</section>
					))}
				</div>
			)}
		</div>
	);
}

function StageSummaryPills({ entities }: { entities: readonly MasteryEntityView[] }) {
	const counts = { mastered: 0, proficient: 0, familiar: 0, attempted: 0 };
	for (const e of entities) {
		if (e.stage === "mastered") counts.mastered += 1;
		else if (e.stage === "proficient") counts.proficient += 1;
		else if (e.stage === "familiar") counts.familiar += 1;
		else if (e.stage === "attempted") counts.attempted += 1;
	}
	return (
		<div className="flex flex-wrap items-center gap-2 text-[11px] tabular-nums text-muted-foreground">
			{counts.mastered > 0 && <span className="font-medium text-primary">{counts.mastered} {STAGE_LABEL.mastered}</span>}
			{counts.proficient > 0 && <span>{counts.proficient} {STAGE_LABEL.proficient}</span>}
			{counts.familiar > 0 && <span>{counts.familiar} {STAGE_LABEL.familiar}</span>}
			{counts.attempted > 0 && <span className="text-[color:var(--lh-warning)]">{counts.attempted} {STAGE_LABEL.attempted}</span>}
		</div>
	);
}
