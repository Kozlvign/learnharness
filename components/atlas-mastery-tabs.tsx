"use client";
/**
 * Fork (docs/questions-and-mastery.md — M5): Mastery & Questions panels inside
 * the Atlas Level-2 Micro Plan view, plus the pure helper that aligns plan
 * nodes with live mastery states.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { AwardIcon, ExternalLinkIcon, FileUpIcon, ListChecksIcon, Loader2Icon, SparklesIcon, TimerIcon, TriangleAlertIcon, ZapIcon } from "lucide-react";
import { computeNextGate, emptyMasteryState, planEntityKey, type AtlasPageRange, type AtlasPlan, type AtlasPlanPacing, type MasteryEntityView, type MasteryStage, type QuestionNotebook, type QuestionTopic } from "@/src/core";
import { MasteryStageGlyph } from "@/components/mastery/mastery-strip";
import { FRESHNESS_LABEL, STAGE_LABEL, formatFluencyRatio, formatRetrievability } from "@/components/mastery/helpers";
import { fetchQuestionBank, queryQuestionsApi, startExecutionDrillApi, startFluencyDrillApi, type QuestionListItem } from "@/components/questions/api";
import { QuestionExtractDialog } from "@/components/questions/question-extract-dialog";
import { DIFFICULTY_LABEL, KIND_LABEL as QUESTION_KIND_LABEL } from "@/components/questions/labels";
import { QuestionSnippet } from "@/components/question-preview";
import { cn } from "@/lib/utils";

const STAGE_GROUPS: readonly MasteryStage[] = ["attempted", "familiar", "proficient", "mastered", "not_started"];

/** Align every node of a crystallized plan with its live MasteryEntityView
 *  (falling back to a clean not_started view so strips match node order 1:1). */
export function planMasteryEntitiesOf(
	chatId: string,
	plan: AtlasPlan,
	byKey: ReadonlyMap<string, MasteryEntityView>,
): MasteryEntityView[] {
	const nodes = plan.tree?.nodes ?? [];
	const now = new Date(0).toISOString();
	return nodes.map((node, nodeOrder) => {
		const key = planEntityKey(chatId, node.id);
		const existing = byKey.get(key);
		if (existing) return existing;
		return {
			key,
			kind: "plan",
			title: node.title || node.id,
			...(node.summary ? { detail: node.summary } : {}),
			chatId,
			planId: plan.id,
			planTitle: plan.title,
			nodeId: node.id,
			nodeOrder,
			firstSeenAt: now,
			updatedAt: now,
			stage: "not_started",
			stageSince: null,
			proficientAt: null,
			peakStage: "not_started",
			highestRung: null,
			lastEventAt: null,
			lastGradedAt: null,
			freshness: null,
			fluency: null,
			openGaps: [],
			counts: {
				events: 0,
				correct: 0,
				partial: 0,
				incorrect: 0,
				ungraded: 0,
				independent: 0,
				assisted: 0,
				luckyGuesses: 0,
				overconfidentMisses: 0,
				dontKnow: 0,
			},
			missClasses: {},
			luckyGuessAt: null,
			overconfidentMissAt: null,
			regressedAt: null,
			challengePassed: false,
			nextGate: computeNextGate(emptyMasteryState(key), 0),
		};
	});
}

export function MicroPlanMasteryPanel({
	entities,
	planPacing,
}: {
	entities: readonly MasteryEntityView[];
	planPacing?: AtlasPlanPacing;
}) {
	const router = useRouter();
	const [drillBusyKey, setDrillBusyKey] = useState<string | null>(null);
	const [drillFeedback, setDrillFeedback] = useState<string | null>(null);

	const pacingByNodeId = useMemo(
		() => new Map((planPacing?.nodes ?? []).map((n) => [n.nodeId, n])),
		[planPacing],
	);

	const grouped = useMemo(() => {
		const buckets = new Map<MasteryStage, MasteryEntityView[]>();
		for (const stage of STAGE_GROUPS) buckets.set(stage, []);
		for (const entity of entities) {
			buckets.get(entity.stage)?.push(entity);
		}
		return STAGE_GROUPS.map((stage) => ({ stage, items: buckets.get(stage) ?? [] })).filter((g) => g.items.length > 0);
	}, [entities]);

	const handleFluencyDrill = async (e: MasteryEntityView) => {
		if (drillBusyKey) return;
		setDrillBusyKey(e.key);
		setDrillFeedback(null);
		try {
			const res = await startFluencyDrillApi({ entityKey: e.key, title: e.title });
			if (res.kind === "run") {
				router.push(`/questions?run=${encodeURIComponent(res.runId)}`);
			} else {
				setDrillFeedback(`Generating 5 quick fluency items for "${e.title}"…`);
				router.push("/questions");
			}
		} catch (err) {
			setDrillFeedback(err instanceof Error ? err.message : "Could not start the fluency drill.");
		} finally {
			setDrillBusyKey(null);
		}
	};

	const handleExecutionDrill = async (e: MasteryEntityView, forceGenerate = false) => {
		if (drillBusyKey) return;
		setDrillBusyKey(e.key);
		setDrillFeedback(null);
		try {
			const res = await startExecutionDrillApi({
				entityKey: e.key,
				title: e.title,
				gaps: e.openGaps,
				forceGenerate,
			});
			if (res.kind === "run") {
				router.push(`/questions?run=${encodeURIComponent(res.runId)}`);
			} else {
				setDrillFeedback(`Generating 5 short execution items for "${e.title}"…`);
				router.push("/questions");
			}
		} catch (err) {
			setDrillFeedback(err instanceof Error ? err.message : "Could not start micro-drill.");
		} finally {
			setDrillBusyKey(null);
		}
	};

	if (entities.length === 0) {
		return (
			<div className="flex min-h-0 flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-border/80 bg-card/30 p-6 text-center text-xs text-muted-foreground">
				Crystallize this plan first to track mastery per node.
			</div>
		);
	}

	return (
		<div
			data-testid="atlas-micro-mastery"
			className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto rounded-xl border border-border/80 bg-card/50 p-4 text-xs"
		>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<span className="text-muted-foreground">
					Nodes grouped by current mastery stage across lessons and the question bank.
				</span>
				<Link
					href="/mastery"
					className="inline-flex items-center gap-1 rounded-md border border-border px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent"
				>
					<AwardIcon className="size-3.5 text-primary" aria-hidden />
					Open Mastery &amp; Evolution
				</Link>
			</div>

			{drillFeedback && (
				<p className="rounded-md border border-border/70 bg-muted/40 px-2.5 py-1.5 text-[11px] text-foreground">
					{drillFeedback}
				</p>
			)}

			{grouped.map(({ stage, items }) => (
				<section key={stage} className="flex flex-col gap-1.5">
					<h4 className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
						<MasteryStageGlyph stage={stage} size="sm" />
						<span>{STAGE_LABEL[stage]}</span>
						<span className="tabular-nums opacity-70">({items.length})</span>
					</h4>
					<ul className="grid grid-cols-1 gap-1.5 md:grid-cols-2">
						{items.map((e) => {
							const needsExecDrill = (e.recentExecutiveSlips ?? 0) >= 2 || (e.missClasses.execution ?? 0) >= 2;
							// Same rule as the entity drawer: labored, or a fundamental not yet automatic.
							const needsFluencyDrill = Boolean(e.fluency && (e.fluency.state === "labored" || (e.fluency.isFundamental && e.fluency.state !== "automatic")));
							const nodePacing = e.nodeId ? pacingByNodeId.get(e.nodeId) : undefined;
							const pctBudget = nodePacing ? Math.min(100, Math.round(nodePacing.budgetRatio * 100)) : 0;
							return (
								<li
									key={e.key}
									className="flex flex-col gap-1.5 rounded-lg border border-border/70 bg-card px-3 py-2"
								>
									<div className="flex flex-wrap items-center justify-between gap-2">
										<div className="min-w-0 flex-1">
											<div className="flex items-center gap-1.5">
												<span data-lh-i18n="off" className="truncate font-medium text-foreground">
													{e.title}
												</span>
												{e.overconfidentMissAt && (
													<TriangleAlertIcon className="size-3 shrink-0 text-[color:var(--lh-warning)]" aria-label="Sure and wrong" />
												)}
												{e.prereqAlert && (
													<span data-testid="atlas-node-prereq-alert" title="A prerequisite it builds on slipped: recheck this before building on it">
														<TriangleAlertIcon className="size-3 shrink-0 text-[color:var(--lh-warning)]" aria-label="Prerequisite slipped" />
													</span>
												)}
											</div>
											<div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
												{e.highestRung && <span>Rung {e.highestRung}</span>}
												{e.freshness && e.freshness.state !== "fresh" && (
													<span className="text-[color:var(--lh-warning)]">{FRESHNESS_LABEL[e.freshness.state]}</span>
												)}
												{e.freshness && (
													<span
														data-testid="atlas-node-retrievability"
														className="tabular-nums"
														title={
															e.centrality
																? `Retrievability R(t): the chance you still recall it now. Kept fresh above ${formatRetrievability(e.centrality.rTargetFresh)}, recheck below ${formatRetrievability(e.centrality.rTargetDue)}.`
																: "Retrievability R(t): the chance you still recall it now"
														}
													>
														R {formatRetrievability(e.freshness.retrievability)}
													</span>
												)}
												{e.fluency?.state === "labored" && e.fluency.isFundamental && (
													<span data-testid="atlas-node-slow" className="text-[color:var(--lh-warning)]" title="Accurate but slow on a topic others build on">
														Slow · {formatFluencyRatio(e.fluency.ratio)}
													</span>
												)}
												{e.regressedAt && <span className="text-destructive">Slipped back</span>}
												{e.openGaps.length > 0 && (
													<span className="text-destructive">{e.openGaps.length} open gap(s)</span>
												)}
												{needsExecDrill && (
													<span className="text-[color:var(--lh-warning)]">
														{e.missClasses.execution ?? e.recentExecutiveSlips} execution slip(s)
													</span>
												)}
											</div>
										</div>
										<div className="flex shrink-0 flex-wrap items-center gap-1">
											{needsFluencyDrill && (
												<button
													type="button"
													data-testid="atlas-fluency-drill"
													disabled={drillBusyKey !== null}
													onClick={() => void handleFluencyDrill(e)}
													className="inline-flex cursor-pointer items-center gap-1 rounded border border-[color:var(--lh-warning)]/60 bg-[color:var(--lh-warning)]/10 px-2 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:bg-[color:var(--lh-warning)]/20 disabled:opacity-50"
													title="Start 5 quick 30-second items to make this fundamental automatic"
												>
													{drillBusyKey === e.key ? <Loader2Icon className="size-3 animate-spin" aria-hidden /> : <TimerIcon className="size-3 text-[color:var(--lh-warning)]" aria-hidden />}
													Fluency drill (5)
												</button>
											)}
											{needsExecDrill && (
												<button
													type="button"
													disabled={drillBusyKey !== null}
													onClick={() => void handleExecutionDrill(e, false)}
													className="inline-flex cursor-pointer items-center gap-1 rounded border border-[color:var(--lh-warning)]/60 bg-[color:var(--lh-warning)]/10 px-2 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:bg-[color:var(--lh-warning)]/20 disabled:opacity-50"
													title="Start a 5-item execution precision micro-drill (uses bank mistakes or generates 5 short items)"
												>
													{drillBusyKey === e.key ? <Loader2Icon className="size-3 animate-spin" aria-hidden /> : <ZapIcon className="size-3 text-[color:var(--lh-warning)]" aria-hidden />}
													Micro-drill (5)
												</button>
											)}
											<Link
												href={`/questions?link=${encodeURIComponent(e.key)}`}
												className="rounded border border-border/70 px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
											>
												Practice
											</Link>
											<Link
												href={`/questions?generate=${encodeURIComponent(e.key)}&generateTitle=${encodeURIComponent(e.title)}`}
												className="rounded border border-border/70 px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
											>
												Generate
											</Link>
										</div>
									</div>
									{nodePacing && (nodePacing.spentMinutes > 0 || nodePacing.current) && (
										<div className="flex flex-col gap-1 border-t border-border/40 pt-1.5">
											<div className="flex items-center justify-between text-[10.5px] text-muted-foreground">
												<span className="tabular-nums">
													Time: <strong className={nodePacing.overBudget ? "text-[color:var(--lh-warning)]" : "text-foreground"}>{Math.round(nodePacing.spentMinutes)}m</strong> / {nodePacing.budgetMinutes}m budget
												</span>
												{nodePacing.overBudget && (
													<span className="text-[color:var(--lh-warning)]">
														Over budget — consider moving on + spaced review
													</span>
												)}
											</div>
											<div className="h-1 w-full overflow-hidden rounded-full bg-muted">
												<div
													className={cn(
														"h-full rounded-full transition-all",
														nodePacing.overBudget ? "bg-[color:var(--lh-warning)]" : "bg-primary/75",
													)}
													style={{ width: `${pctBudget}%` }}
												/>
											</div>
										</div>
									)}
								</li>
							);
						})}
					</ul>
				</section>
			))}
		</div>
	);
}

export function MicroPlanQuestionsPanel({
	chatId,
	plan,
}: {
	chatId: string;
	plan: AtlasPlan;
}) {
	const router = useRouter();
	const nodeKeys = useMemo(
		() => (plan.tree?.nodes ?? []).map((n) => planEntityKey(chatId, n.id)),
		[chatId, plan.tree],
	);
	const [items, setItems] = useState<QuestionListItem[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [extractState, setExtractState] = useState<{
		pdfPath: string | null;
		ranges: AtlasPageRange[];
		links: string[];
		topics: QuestionTopic[];
		notebooks: Array<Pick<QuestionNotebook, "id" | "name">>;
	} | null>(null);
	const [loadingExtract, setLoadingExtract] = useState(false);

	const openSourceExtract = async () => {
		if (loadingExtract) return;
		setLoadingExtract(true);
		setError(null);
		try {
			const [srcRes, bankOverview] = await Promise.all([
				fetch(`/api/chats/${encodeURIComponent(chatId)}/atlas/sources?planId=${encodeURIComponent(plan.id)}`, { cache: "no-store" })
					.then((r) => (r.ok ? r.json() : null)) as Promise<{ pdfPaths?: string[]; ranges?: AtlasPageRange[]; links?: string[] } | null>,
				fetchQuestionBank().catch(() => null),
			]);
			setExtractState({
				pdfPath: srcRes?.pdfPaths?.[0] ?? null,
				ranges: srcRes?.ranges ?? [],
				links: srcRes?.links?.length ? srcRes.links : nodeKeys,
				topics: bankOverview?.topics ?? [],
				notebooks: bankOverview?.notebooks ?? [],
			});
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not load plan source metadata.");
		} finally {
			setLoadingExtract(false);
		}
	};

	useEffect(() => {
		if (nodeKeys.length === 0) {
			setItems([]);
			setLoading(false);
			return;
		}
		let cancelled = false;
		setLoading(true);
		setError(null);
		queryQuestionsApi({ filter: { links: nodeKeys }, sort: "newest", offset: 0, limit: 50 })
			.then((res) => {
				if (!cancelled) setItems(res.items);
			})
			.catch((err: unknown) => {
				if (!cancelled) setError(err instanceof Error ? err.message : "Could not load questions.");
			})
			.finally(() => {
				if (!cancelled) setLoading(false);
			});
		return () => {
			cancelled = true;
		};
	}, [nodeKeys]);

	const primaryKey = nodeKeys[0] ?? null;
	const generateHref = primaryKey
		? `/questions?generate=${encodeURIComponent(primaryKey)}&generateTitle=${encodeURIComponent(plan.title)}`
		: "/questions";
	const browseHref = primaryKey ? `/questions?link=${encodeURIComponent(primaryKey)}` : "/questions";

	return (
		<div
			data-testid="atlas-micro-questions"
			className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto rounded-xl border border-border/80 bg-card/50 p-4 text-xs"
		>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<span className="text-muted-foreground">
					{loading
						? "Loading linked bank questions…"
						: `${items.length} ${items.length === 1 ? "question" : "questions"} linked to nodes in this plan`}
				</span>
				<div className="flex flex-wrap items-center gap-2">
					{plan.sources && plan.sources.length > 0 && (
						<button
							type="button"
							disabled={loadingExtract}
							onClick={() => void openSourceExtract()}
							className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border bg-card px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-50"
						>
							{loadingExtract ? <Loader2Icon className="size-3.5 animate-spin" aria-hidden /> : <FileUpIcon className="size-3.5 text-primary" aria-hidden />}
							Extract from source
						</button>
					)}
					<Link
						href={generateHref}
						className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent"
					>
						<SparklesIcon className="size-3.5 text-primary" aria-hidden />
						Generate questions
					</Link>
					<Link
						href={browseHref}
						className="inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90"
					>
						<ListChecksIcon className="size-3.5" aria-hidden />
						Open in question bank
					</Link>
				</div>
			</div>

			{extractState && (
				<QuestionExtractDialog
					topics={extractState.topics}
					notebooks={extractState.notebooks}
					initialLocalPdfPath={extractState.pdfPath}
					initialPageRanges={extractState.ranges}
					initialLinks={extractState.links}
					initialSourceLabel={plan.title}
					onClose={() => setExtractState(null)}
					onStarted={() => {
						setExtractState(null);
						router.push("/questions");
					}}
				/>
			)}

			{error && <p role="alert" className="text-destructive">{error}</p>}

			{loading ? (
				<div className="flex items-center gap-2 py-8 text-muted-foreground">
					<Loader2Icon className="size-4 animate-spin" aria-hidden />
					<span>Loading questions…</span>
				</div>
			) : items.length === 0 ? (
				<div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border/70 p-6 text-center text-muted-foreground">
					<p>No bank questions are linked to this plan yet.</p>
					<p>Generate targeted questions with Commit &amp; Check or save quiz checks from your lesson.</p>
				</div>
			) : (
				<ul className="flex flex-col gap-2">
					{items.map(({ question, stats }) => (
						<li
							key={question.id}
							className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-border/70 bg-card px-3 py-2"
						>
							<div className="min-w-0 flex-1">
								<div data-lh-i18n="off" className="text-xs font-medium text-foreground">
									<QuestionSnippet lines={2}>{question.stem}</QuestionSnippet>
								</div>
								<div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
									<span>{QUESTION_KIND_LABEL[question.kind]}</span>
									{question.difficulty && (
										<>
											<span>·</span>
											<span>{DIFFICULTY_LABEL[question.difficulty]}</span>
										</>
									)}
									{question.rung && (
										<>
											<span>·</span>
											<span>Rung {question.rung}</span>
										</>
									)}
									{stats.attempts > 0 && (
										<>
											<span>·</span>
											<span
												className={cn(
													stats.lastOutcome === "correct" && "text-[color:var(--lh-success)]",
													stats.lastOutcome === "incorrect" && "text-destructive",
												)}
											>
												{stats.correct}/{stats.attempts} right
											</span>
										</>
									)}
								</div>
							</div>
							<Link
								href={`/questions?link=${encodeURIComponent(question.links[0] ?? primaryKey ?? "")}`}
								className="inline-flex shrink-0 items-center gap-1 rounded border border-border/70 px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
							>
								<ExternalLinkIcon className="size-3" aria-hidden />
								Open
							</Link>
						</li>
					))}
				</ul>
			)}
		</div>
	);
}
