"use client";
/**
 * Detail drawer for one mastery entity (fork feature,
 * docs/questions-and-mastery.md — M4): stage, retrievability R(t) and
 * fluency, open gaps, DAG prerequisites & dependents, the same idea in the
 * other universes (linked concepts, bridge.ts), root-cause suspects, direct
 * actions (Practice in bank, Fluency drill, Generate for the next gate,
 * Check prerequisites, Generate questions, Open session), and full
 * chronological evidence/transition log.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
	ArrowDownRightIcon,
	ArrowUpRightIcon,
	CheckCircle2Icon,
	CircleIcon,
	ExternalLinkIcon,
	GaugeIcon,
	GitForkIcon,
	HammerIcon,
	ListChecksIcon,
	Loader2Icon,
	RefreshCwIcon,
	SparklesIcon,
	TimerIcon,
	TriangleAlertIcon,
	XIcon,
	ZapIcon,
} from "lucide-react";
import { messageAnchorId, stageRank, type BugLibraryView, type MasteryEntityDetail } from "@/src/core";
import { startExecutionDrillApi, startFluencyDrillApi, startGateGenerateApi } from "@/components/questions/api";
import { useAppearance } from "@/components/settings/appearance";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { fetchMasteryEntity } from "./api";
import {
	CENTRALITY_TIER_LABEL,
	DIRECTION_LABEL,
	FLUENCY_LABEL,
	FRESHNESS_LABEL,
	KIND_LABEL,
	LINK_ORIGIN_LABEL,
	MISS_CLASS_LABEL,
	REASON_LABEL,
	ROOT_CAUSE_REASON_LABEL,
	SOURCE_LABEL,
	STAGE_LABEL,
	formatFluencyRatio,
	formatRetrievability,
	formatShortDate,
	gateRequirementLabel,
	retrievabilityHeatHex,
} from "./helpers";
import { MasteryStageGlyph } from "./mastery-strip";
import { EntityBugSection } from "./bug-library-panel";

export function MasteryEntityDrawer({
	entityKey,
	onClose,
	onSelectEntity,
	onPracticeEntity,
	onCheckPrerequisites,
	onGenerateForEntity,
	busyAction,
	bugLibrary,
	titleOf,
	onVaccine,
	busyPairId,
}: {
	entityKey: string;
	onClose(): void;
	onSelectEntity(key: string): void;
	onPracticeEntity(entityKey: string): void;
	onCheckPrerequisites(entityKey: string): void;
	onGenerateForEntity(entityKey: string, title: string): void;
	busyAction?: boolean;
	/** The Personal Bug Library and the confusable pairs (mastery/bugs.ts). */
	bugLibrary?: BugLibraryView;
	titleOf?(key: string): string;
	onVaccine?(pairId: string): void;
	busyPairId?: string | null;
}) {
	const router = useRouter();
	const [detail, setDetail] = useState<MasteryEntityDetail | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [drillBusy, setDrillBusy] = useState(false);
	const [drillNotice, setDrillNotice] = useState<string | null>(null);
	const { resolvedMode } = useAppearance();

	useEffect(() => {
		let cancelled = false;
		setLoading(true);
		setError(null);
		fetchMasteryEntity(entityKey)
			.then((data) => { if (!cancelled) setDetail(data); })
			.catch((err) => { if (!cancelled) setError(err instanceof Error ? err.message : "Could not load details."); })
			.finally(() => { if (!cancelled) setLoading(false); });
		return () => { cancelled = true; };
	}, [entityKey]);

	const entity = detail?.entity;
	const showExecutionDrill = Boolean(entity && ((entity.recentExecutiveSlips ?? 0) >= 2 || (entity.missClasses.execution ?? 0) >= 2));
	const fluency = entity?.fluency ?? null;
	const showFluencyDrill = Boolean(fluency && (fluency.state === "labored" || (fluency.isFundamental && fluency.state !== "automatic")));

	const handleFluencyDrill = async () => {
		if (!entity || drillBusy) return;
		setDrillBusy(true);
		setDrillNotice(null);
		try {
			const res = await startFluencyDrillApi({ entityKey: entity.key, title: entity.title });
			if (res.kind === "run") {
				router.push(`/questions?run=${encodeURIComponent(res.runId)}`);
			} else {
				setDrillNotice("Generating 5 quick fluency items…");
				router.push("/questions");
			}
		} catch (err) {
			setDrillNotice(err instanceof Error ? err.message : "Could not start the fluency drill.");
		} finally {
			setDrillBusy(false);
		}
	};

	const handleGateGenerate = async () => {
		if (!entity || drillBusy) return;
		setDrillBusy(true);
		setDrillNotice(null);
		try {
			await startGateGenerateApi({ entityKey: entity.key, title: entity.title });
			setDrillNotice("Generating questions for the next gate…");
			router.push("/questions");
		} catch (err) {
			setDrillNotice(err instanceof Error ? err.message : "Could not generate questions for this gate.");
		} finally {
			setDrillBusy(false);
		}
	};

	const handleExecutionDrill = async (forceGenerate = false) => {
		if (!entity || drillBusy) return;
		setDrillBusy(true);
		setDrillNotice(null);
		try {
			const res = await startExecutionDrillApi({
				entityKey: entity.key,
				title: entity.title,
				gaps: entity.openGaps,
				forceGenerate,
			});
			if (res.kind === "run") {
				router.push(`/questions?run=${encodeURIComponent(res.runId)}`);
			} else {
				setDrillNotice("Generating 5 short execution items…");
				router.push("/questions");
			}
		} catch (err) {
			setDrillNotice(err instanceof Error ? err.message : "Could not start micro-drill.");
		} finally {
			setDrillBusy(false);
		}
	};

	return (
		<aside
			data-testid="mastery-entity-drawer"
			className="flex h-full w-full max-w-md shrink-0 flex-col border-l border-border bg-card lg:w-[27rem]"
		>
			<div className="flex items-start gap-2.5 border-b border-border px-4 py-3.5">
				{entity && (
					<MasteryStageGlyph
						stage={entity.stage}
						size="md"
						freshnessState={entity.freshness?.state ?? null}
						regressed={Boolean(entity.regressedAt && stageRank(entity.stage) < stageRank(entity.peakStage))}
						overconfident={Boolean(entity.overconfidentMissAt)}
						challengePassed={entity.kind === "plan" && entity.challengePassed}
					/>
				)}
				<div className="min-w-0 flex-1">
					<p className="text-[11px] uppercase tracking-wider text-muted-foreground">
						{entity ? KIND_LABEL[entity.kind] : "Topic details"}
						{entity?.courseTitle || entity?.chatTitle ? ` · ${entity.courseTitle ?? entity.chatTitle}` : ""}
					</p>
					<h2 data-lh-i18n="off" className="truncate text-base font-semibold text-foreground">
						{entity?.title ?? entityKey}
					</h2>
				</div>
				<Button size="icon-sm" variant="ghost" aria-label="Close" onClick={onClose}>
					<XIcon className="size-4" />
				</Button>
			</div>

			<div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 py-4 text-sm">
				{loading && (
					<p className="flex items-center gap-2 text-xs text-muted-foreground">
						<Loader2Icon className="size-3.5 animate-spin" /> Loading history…
					</p>
				)}
				{error && <p role="alert" className="text-xs text-destructive">{error}</p>}

				{detail && entity && (
					<>
						{/* Status summary */}
						<section className="flex flex-col gap-2">
							<div className="flex flex-wrap items-center gap-1.5 text-xs">
								<span className="rounded-full border border-border bg-muted/40 px-2.5 py-0.5 font-medium text-foreground">
									{STAGE_LABEL[entity.stage]}
								</span>
								{entity.peakStage !== entity.stage && (
									<span className="rounded-full border border-border px-2 py-0.5 text-muted-foreground">
										Peak: {STAGE_LABEL[entity.peakStage]}
									</span>
								)}
								{entity.highestRung && (
									<span className="rounded-full border border-border px-2 py-0.5 text-muted-foreground">
										Max rung {entity.highestRung}
									</span>
								)}
								{entity.freshness && (
									<span
										className={cn(
											"rounded-full border px-2 py-0.5",
											entity.freshness.state === "due"
												? "border-[color:var(--lh-warning)] text-[color:var(--lh-warning)]"
												: entity.freshness.state === "aging"
													? "border-border text-foreground"
													: "border-border text-muted-foreground",
										)}
									>
										{FRESHNESS_LABEL[entity.freshness.state]} · {formatRetrievability(entity.freshness.retrievability)}
									</span>
								)}
								{fluency?.state === "labored" && (
									<span className="rounded-full border border-[color:var(--lh-warning)] px-2 py-0.5 text-[color:var(--lh-warning)]">
										Slow · {formatFluencyRatio(fluency.ratio)}
									</span>
								)}
								{entity.missing && (
									<span className="rounded-full border border-dashed border-border px-2 py-0.5 text-muted-foreground">
										History kept (source deleted)
									</span>
								)}
							</div>

							{entity.overconfidentMissAt && (
								<p className="flex items-center gap-1.5 text-xs text-[color:var(--lh-warning)]">
									<TriangleAlertIcon className="size-3.5 shrink-0" />
									Sure and wrong on {formatShortDate(entity.overconfidentMissAt)} — priority for review.
								</p>
							)}
							{entity.bridgedAlertAt && (
								<p data-testid="mastery-bridged-alert" className="flex items-center gap-1.5 text-xs text-[color:var(--lh-warning)]">
									<TriangleAlertIcon className="size-3.5 shrink-0" />
									Missed in a linked concept on {formatShortDate(entity.bridgedAlertAt)} — recheck it here.
								</p>
							)}
							{entity.prereqAlert && (
								<p data-testid="mastery-prereq-alert" className="flex flex-wrap items-center gap-1.5 text-xs text-[color:var(--lh-warning)]">
									<TriangleAlertIcon className="size-3.5 shrink-0" />
									{detail.prereqAlertSource ? (
										<>
											<span>{entity.prereqAlert.depth === 2 ? "A prerequisite two levels up slipped" : "A prerequisite slipped"}:</span>
											<button
												type="button"
												onClick={() => onSelectEntity(detail.prereqAlertSource!.key)}
												className="font-medium underline-offset-2 hover:underline"
											>
												<span data-lh-i18n="off">{detail.prereqAlertSource.title}</span>
											</button>
										</>
									) : (
										<span>A prerequisite slipped</span>
									)}
									<span>on {formatShortDate(entity.prereqAlert.at)} — recheck this before building on it.</span>
								</p>
							)}
							{entity.leechAt && (
								<p data-testid="mastery-leech" className="flex items-center gap-1.5 text-xs text-[color:var(--lh-warning)]">
									<TriangleAlertIcon className="size-3.5 shrink-0" />
									Flashcard leech: forgotten {entity.leechCount ?? 0} times in 14 days, last on {formatShortDate(entity.leechAt)} — rebuild the idea, don&apos;t just drill the card.
								</p>
							)}
							{entity.openGaps.length > 0 && (
								<p className="text-xs text-destructive">
									Open gaps: <span data-lh-i18n="off" className="font-mono">{entity.openGaps.join(", ")}</span>
								</p>
							)}

							{entity.freshness && (
								<div data-testid="mastery-retrievability" className="flex flex-col gap-1.5 rounded-md border border-border/70 bg-muted/20 p-3 text-xs">
									<div className="flex items-center justify-between gap-2">
										<span className="flex items-center gap-1.5 font-medium text-foreground">
											<GaugeIcon aria-hidden className="size-3.5" /> Retrievability R(t)
										</span>
										<span className="tabular-nums text-foreground">{formatRetrievability(entity.freshness.retrievability)}</span>
									</div>
									<div
										className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
										role="meter"
										aria-label="Retrievability"
										aria-valuemin={0}
										aria-valuemax={100}
										aria-valuenow={Math.round(entity.freshness.retrievability * 100)}
									>
										<div
											className="h-full rounded-full transition-all"
											style={{
												width: `${Math.round(entity.freshness.retrievability * 100)}%`,
												backgroundColor: retrievabilityHeatHex(entity.freshness.retrievability, resolvedMode),
											}}
										/>
									</div>
									<p className="text-[11px] text-muted-foreground">
										S = {Math.round(entity.freshness.stabilityDays)}d · D = {entity.freshness.difficulty.toFixed(1)} · {Math.round(entity.freshness.elapsedDays)}d since
										the last check · recheck {formatShortDate(entity.freshness.dueAt)}
									</p>
									<p className="text-[11px] text-muted-foreground">
										{entity.freshness.calibrated ? "Curve calibrated on your own spaced re-tests." : "Default memory curve (not yet calibrated on your re-tests)."}
									</p>
									{entity.centrality && (
										<p data-testid="mastery-centrality" className="text-[11px] text-muted-foreground">
											{entity.centrality.tier ? (
												<>
													<span className="font-medium text-foreground">{CENTRALITY_TIER_LABEL[entity.centrality.tier]}</span> ·{" "}
													{entity.centrality.transitiveDependents} topic{entity.centrality.transitiveDependents === 1 ? "" : "s"} build on it ({entity.centrality.directDependents} directly) ·{" "}
												</>
											) : (
												"Outside the prerequisite map · "
											)}
											kept fresh above {formatRetrievability(entity.centrality.rTargetFresh)}, recheck below {formatRetrievability(entity.centrality.rTargetDue)}.
										</p>
									)}
								</div>
							)}

							{fluency && (
								<div data-testid="mastery-fluency" className="flex flex-col gap-1 rounded-md border border-border/70 bg-muted/20 p-3 text-xs">
									<div className="flex items-center justify-between gap-2">
										<span className="flex items-center gap-1.5 font-medium text-foreground">
											<TimerIcon aria-hidden className="size-3.5" /> Fluency
										</span>
										<span
											className={cn(
												"tabular-nums",
												fluency.state === "labored"
													? "text-[color:var(--lh-warning)]"
													: fluency.state === "automatic"
														? "text-[color:var(--lh-success)]"
														: "text-foreground",
											)}
										>
											{FLUENCY_LABEL[fluency.state]} · {formatFluencyRatio(fluency.ratio)}
										</span>
									</div>
									<p className="text-[11px] text-muted-foreground">
										Median {Math.round(fluency.medianElapsedMs / 1000)}s per correct answer over {fluency.samples} timed answer
										{fluency.samples === 1 ? "" : "s"} ({formatFluencyRatio(fluency.ratio)} the time expected for their format and rung).
									</p>
									<p className="text-[11px] text-muted-foreground">
										{fluency.isFundamental ? "Fundamental: " : ""}
										{fluency.transitiveDependents} topic{fluency.transitiveDependents === 1 ? "" : "s"} build on it ({fluency.directDependents} directly).
									</p>
								</div>
							)}

							{entity.nextGate?.nextStage && entity.nextGate.requirements.length > 0 && (
								<div
									data-testid="mastery-next-gate"
									className="flex flex-col gap-2 rounded-md border border-border/70 bg-muted/20 p-3 text-xs"
								>
									<div className="flex items-center justify-between gap-2">
										<span className="font-medium text-foreground">
											Progress toward {STAGE_LABEL[entity.nextGate.nextStage]}
										</span>
										<span className="tabular-nums text-muted-foreground">
											{Math.round(entity.nextGate.progress * 100)}%
										</span>
									</div>
									<div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
										<div
											className="h-full rounded-full bg-primary transition-all"
											style={{ width: `${Math.round(entity.nextGate.progress * 100)}%` }}
										/>
									</div>
									<ul className="flex flex-col gap-1 pt-0.5">
										{entity.nextGate.requirements.map((req) => (
											<li
												key={req.code}
												className={cn(
													"flex items-start gap-1.5 text-[11px]",
													req.done ? "text-muted-foreground line-through" : "text-foreground/90",
												)}
											>
												{req.done ? (
													<CheckCircle2Icon aria-hidden className="mt-0.5 size-3 shrink-0 text-[color:var(--lh-success)]" />
												) : (
													<CircleIcon aria-hidden className="mt-0.5 size-3 shrink-0 text-muted-foreground" />
												)}
												<span>{gateRequirementLabel(req)}</span>
											</li>
										))}
									</ul>
									<div className="pt-0.5">
										<Button size="sm" variant="outline" disabled={busyAction || drillBusy} onClick={() => void handleGateGenerate()}>
											<SparklesIcon className="size-3.5" /> Generate for next gate
										</Button>
									</div>
								</div>
							)}

							<div className="grid grid-cols-4 gap-2 rounded-md border border-border bg-muted/20 p-2 text-center text-xs">
								<div>
									<div className="font-semibold tabular-nums text-foreground">{entity.counts.correct}</div>
									<div className="text-[11px] text-muted-foreground">Right</div>
								</div>
								<div>
									<div className="font-semibold tabular-nums text-foreground">{entity.counts.partial}</div>
									<div className="text-[11px] text-muted-foreground">Partial</div>
								</div>
								<div>
									<div className="font-semibold tabular-nums text-foreground">{entity.counts.incorrect}</div>
									<div className="text-[11px] text-muted-foreground">Missed</div>
								</div>
								<div>
									<div className="font-semibold tabular-nums text-foreground">{entity.counts.events}</div>
									<div className="text-[11px] text-muted-foreground">Total</div>
								</div>
							</div>

							{/* Direct actions */}
							<div className="flex flex-wrap gap-2 pt-1">
								<Button size="sm" variant="default" disabled={busyAction} onClick={() => onPracticeEntity(entity.key)}>
									<ListChecksIcon className="size-3.5" /> Practice in bank
								</Button>
								{showFluencyDrill && (
									<Button size="sm" variant="outline" disabled={busyAction || drillBusy} onClick={() => void handleFluencyDrill()}>
										{drillBusy ? <Loader2Icon className="size-3.5 animate-spin" /> : <TimerIcon className="size-3.5 text-[color:var(--lh-warning)]" />}
										Fluency drill (5)
									</Button>
								)}
								{showExecutionDrill && (
									<>
										<Button size="sm" variant="outline" disabled={busyAction || drillBusy} onClick={() => void handleExecutionDrill(false)}>
											{drillBusy ? <Loader2Icon className="size-3.5 animate-spin" /> : <ZapIcon className="size-3.5 text-[color:var(--lh-warning)]" />}
											Micro-drill (5)
										</Button>
										<Button size="sm" variant="ghost" disabled={busyAction || drillBusy} onClick={() => void handleExecutionDrill(true)}>
											Generate 5 short
										</Button>
									</>
								)}
								<Button size="sm" variant="outline" disabled={busyAction} onClick={() => onGenerateForEntity(entity.key, entity.title)}>
									<SparklesIcon className="size-3.5" /> Generate questions
								</Button>
								{/* Fork, Wave 3 (docs/wave3-synthesis-and-transfer.md): author at Rung 6 from proficient on. */}
								{!entity.missing && stageRank(entity.stage) >= stageRank("proficient") && (
									<Button size="sm" variant="outline" asChild>
										<Link href={`/questions?forge=${encodeURIComponent(entity.key)}`} data-testid="mastery-forge-problem">
											<HammerIcon className="size-3.5" /> Forge problem
										</Link>
									</Button>
								)}
								{detail.rootCause && (
									<Button size="sm" variant="outline" disabled={busyAction} onClick={() => onCheckPrerequisites(entity.key)}>
										<GitForkIcon className="size-3.5" /> Check prerequisites
									</Button>
								)}
								{entity.kind === "plan" && entity.chatId && !entity.missing && (
									<Button size="sm" variant="ghost" asChild>
										<Link href={`/chat/${encodeURIComponent(entity.chatId)}`}>
											<ExternalLinkIcon className="size-3.5" /> Open course
										</Link>
									</Button>
								)}
							</div>
							{drillNotice && <p className="text-xs text-muted-foreground">{drillNotice}</p>}
						</section>

						{/* Root-cause suspects for this entity */}
						{detail.rootCause && detail.rootCause.suspects.length > 0 && (
							<section className="flex flex-col gap-2 rounded-md border border-[color:var(--lh-warning)]/40 bg-[color:var(--lh-warning)]/5 p-3">
								<h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-[color:var(--lh-warning)]">
									<GitForkIcon className="size-3.5" /> Suspected root causes
								</h3>
								<ul className="flex flex-col gap-1.5 text-xs">
									{detail.rootCause.suspects.map((s) => {
										const linked = detail.prerequisites.find((p) => p.key === s.key) ?? (detail.suspects ?? []).find((p) => p.key === s.key);
										return (
											<li key={s.key} className="flex items-center justify-between gap-2">
												<button
													type="button"
													onClick={() => onSelectEntity(s.key)}
													className="truncate text-left font-medium text-foreground underline-offset-2 hover:underline"
												>
													<span data-lh-i18n="off">{linked?.title ?? s.key}</span>
												</button>
												<span className="shrink-0 text-[11px] text-muted-foreground">
													{s.reasons.map((r) => ROOT_CAUSE_REASON_LABEL[r]).join(" · ")}
												</span>
											</li>
										);
									})}
								</ul>
							</section>
						)}

						{bugLibrary && (
							<EntityBugSection
								library={bugLibrary}
								entityKey={entityKey}
								titleOf={titleOf ?? ((key) => key)}
								onSelectEntity={onSelectEntity}
								{...(onVaccine ? { onVaccine } : {})}
								{...(busyPairId !== undefined ? { busyPairId } : {})}
							/>
						)}

						{/* The same idea in the other universes (bridge.ts) */}
						{(detail.linked ?? []).length > 0 && (
							<section data-testid="mastery-linked-concepts" className="flex flex-col gap-1.5">
								<h3 className="text-xs uppercase tracking-wider text-muted-foreground">Linked concepts</h3>
								<div className="flex flex-wrap gap-1.5">
									{(detail.linked ?? []).map((l) => (
										<button
											key={l.key}
											type="button"
											onClick={() => onSelectEntity(l.key)}
											title={LINK_ORIGIN_LABEL[l.origin]}
											className="inline-flex items-center gap-1.5 rounded-full border border-border px-2 py-0.5 text-xs hover:border-foreground/40"
										>
											<MasteryStageGlyph stage={l.stage} size="sm" freshnessState={l.freshness} />
											<span className="text-[10px] uppercase tracking-wide text-muted-foreground">{KIND_LABEL[l.kind]}</span>
											<span data-lh-i18n="off" className="max-w-44 truncate">{l.title}</span>
										</button>
									))}
								</div>
							</section>
						)}

						{/* DAG links */}
						{(detail.prerequisites.length > 0 || detail.dependents.length > 0) && (
							<section className="flex flex-col gap-2.5">
								{detail.prerequisites.length > 0 && (
									<div>
										<h3 className="mb-1.5 text-xs uppercase tracking-wider text-muted-foreground">Prerequisites</h3>
										<div className="flex flex-wrap gap-1.5">
											{detail.prerequisites.map((p) => (
												<button
													key={p.key}
													type="button"
													onClick={() => onSelectEntity(p.key)}
													className="inline-flex items-center gap-1.5 rounded-full border border-border px-2 py-0.5 text-xs hover:border-foreground/40"
												>
													<MasteryStageGlyph stage={p.stage} size="sm" freshnessState={p.freshness} />
													<span data-lh-i18n="off" className="max-w-44 truncate">{p.title}</span>
												</button>
											))}
										</div>
									</div>
								)}
								{detail.dependents.length > 0 && (
									<div>
										<h3 className="mb-1.5 text-xs uppercase tracking-wider text-muted-foreground">Unlocks / feeds</h3>
										<div className="flex flex-wrap gap-1.5">
											{detail.dependents.map((d) => (
												<button
													key={d.key}
													type="button"
													onClick={() => onSelectEntity(d.key)}
													className="inline-flex items-center gap-1.5 rounded-full border border-border px-2 py-0.5 text-xs hover:border-foreground/40"
												>
													<MasteryStageGlyph stage={d.stage} size="sm" freshnessState={d.freshness} />
													<span data-lh-i18n="off" className="max-w-44 truncate">{d.title}</span>
												</button>
											))}
										</div>
									</div>
								)}
							</section>
						)}

						{/* Transitions */}
						{detail.transitions.length > 0 && (
							<section className="flex flex-col gap-2">
								<h3 className="text-xs uppercase tracking-wider text-muted-foreground">Stage changes</h3>
								<ul className="flex flex-col gap-1.5 text-xs">
									{detail.transitions.slice(0, 15).map((t) => (
										<li key={t.id} className="flex items-start gap-2 rounded-md border border-border/60 px-2.5 py-1.5">
											{t.direction === "down" ? (
												<ArrowDownRightIcon className="mt-0.5 size-3.5 shrink-0 text-destructive" />
											) : t.direction === "recovered" ? (
												<CheckCircle2Icon className="mt-0.5 size-3.5 shrink-0 text-[color:var(--lh-success)]" />
											) : t.direction === "reaffirmed" ? (
												<RefreshCwIcon className="mt-0.5 size-3.5 shrink-0 text-primary" />
											) : (
												<ArrowUpRightIcon className="mt-0.5 size-3.5 shrink-0 text-[color:var(--lh-success)]" />
											)}
											<div className="min-w-0 flex-1">
												<div className="font-medium text-foreground">
													{DIRECTION_LABEL[t.direction]}: {STAGE_LABEL[t.from]} → {STAGE_LABEL[t.to]}
												</div>
												<div className="text-[11px] text-muted-foreground">
													{formatShortDate(t.at)} · {REASON_LABEL[t.reason]} · {SOURCE_LABEL[t.source]}
													{t.missClass ? ` · ${MISS_CLASS_LABEL[t.missClass]}` : ""}
												</div>
											</div>
										</li>
									))}
								</ul>
							</section>
						)}

						{/* Evidence events */}
						<section className="flex flex-col gap-2">
							<h3 className="text-xs uppercase tracking-wider text-muted-foreground">
								Recent evidence ({detail.events.length})
							</h3>
							{detail.events.length === 0 ? (
								<p className="text-xs text-muted-foreground">No graded attempts recorded yet.</p>
							) : (
								<ul className="flex flex-col gap-1.5 text-xs">
									{detail.events.slice(0, 30).map((ev) => {
										const chatHref = ev.ref?.chatId
											? `/chat/${encodeURIComponent(ev.ref.chatId)}${ev.ref.callId ? `#${messageAnchorId(ev.ref.callId)}` : ""}`
											: null;
										const runHref = ev.ref?.runId
											? `/questions?run=${encodeURIComponent(ev.ref.runId)}${ev.ref.questionId ? `&q=${encodeURIComponent(ev.ref.questionId)}` : ""}`
											: null;
										return (
											<li key={ev.id} className="flex flex-col gap-0.5 rounded-md border border-border/50 px-2.5 py-1.5">
												<div className="flex items-center justify-between gap-2">
													<span className="font-medium text-foreground">
														{formatShortDate(ev.at)} · {SOURCE_LABEL[ev.source]} ·{" "}
														<span
															className={cn(
																ev.outcome === "correct" && "text-[color:var(--lh-success)]",
																ev.outcome === "partial" && "text-[color:var(--lh-warning)]",
																ev.outcome === "incorrect" && "text-destructive",
															)}
														>
															{ev.outcome}
														</span>
													</span>
													{(chatHref || runHref) && (
														<Link href={(runHref ?? chatHref)!} className="text-[11px] text-primary hover:underline">
															Open
														</Link>
													)}
												</div>
												<div className="text-[11px] text-muted-foreground">
													{[
														ev.format ? ev.format.toUpperCase() : null,
														ev.rung ? `Rung ${ev.rung}` : null,
														ev.mixedContext ? "Mixed context" : null,
														ev.hintsRevealed ? `${ev.hintsRevealed} hint(s)` : null,
														ev.glossaryReveals ? `${ev.glossaryReveals} glossary` : null,
														ev.givenAway ? "Topic revealed" : null,
														ev.missClass ? MISS_CLASS_LABEL[ev.missClass] : null,
														ev.dontKnow ? "Didn't know" : null,
														typeof ev.elapsedMs === "number" ? `${Math.round(ev.elapsedMs / 1000)}s` : null,
													].filter(Boolean).join(" · ")}
												</div>
												{ev.label && (
													<p data-lh-i18n="off" className="truncate text-[11px] text-muted-foreground/80">
														{ev.label}
													</p>
												)}
											</li>
										);
									})}
								</ul>
							)}
						</section>
					</>
				)}
			</div>
		</aside>
	);
}
