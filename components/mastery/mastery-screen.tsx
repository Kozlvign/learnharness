"use client";
/**
 * The Mastery & Evolution screen, /mastery (fork feature,
 * docs/questions-and-mastery.md — M4): sibling to /questions, backed by the
 * persistent mastery ledger.
 *
 * Three tabs:
 *  - map: Mastery Strips (Courses/Atlas, Bank topics, Knowledge Graph),
 *    Mastery Challenge launcher and Root-Cause Radar;
 *  - evolution: Chronological transition feed (↑ / ↓ / ✓ / ↻);
 *  - diagnosis: Weekly stage progression, confidence calibration, miss
 *    profile, and spaced retention × study time.
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
	ActivityIcon,
	BarChart3Icon,
	LayoutGridIcon,
	RefreshCwIcon,
	Settings2Icon,
	SparklesIcon,
	Trash2Icon,
	WaypointsIcon,
} from "lucide-react";
import {
	parseEntityKey,
	type MasteryEntityKind,
	type MasteryTimelineView,
	type QuestionGap,
	type StudyTimeStatsResponse,
} from "@/src/core";
import { TopBar } from "@/components/top-bar";
import { useCoalescedRefresh } from "@/components/use-coalesced-refresh";
import { createRunApi, startDiscriminationVaccineApi, startReconsolidationRunApi } from "@/components/questions/api";
import { fetchStudyTimeStats } from "@/components/study-time/api";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
	fetchMasteryOverview,
	fetchMasteryTimeline,
	resetMasteryApi,
	saveMasterySettingsApi,
	syncMasteryApi,
	type MasteryOverviewResponse,
} from "./api";
import { MasteryAnalyticsTab } from "./mastery-analytics-tab";
import { MasteryEntityDrawer } from "./mastery-entity-drawer";
import { MasteryEvolutionTab, type EvolutionFilter } from "./mastery-evolution-tab";
import { MasteryMapTab } from "./mastery-map-tab";

export type MasteryTab = "map" | "evolution" | "diagnosis";

export function MasteryScreen({
	initialTab = "map",
	initialEntity = null,
	initialKind = "all",
}: {
	initialTab?: MasteryTab;
	initialEntity?: string | null;
	initialKind?: MasteryEntityKind | "all";
}) {
	const router = useRouter();
	const [tab, setTab] = useState<MasteryTab>(initialTab);
	const [kindScope, setKindScope] = useState<MasteryEntityKind | "all">(initialKind);
	const [selectedKey, setSelectedKey] = useState<string | null>(initialEntity);
	const [overview, setOverview] = useState<MasteryOverviewResponse | null>(null);
	const [timeline, setTimeline] = useState<MasteryTimelineView | null>(null);
	const [studyStats, setStudyStats] = useState<StudyTimeStatsResponse | null>(null);
	const [days, setDays] = useState(90);
	const [evoFilter, setEvoFilter] = useState<EvolutionFilter>("all");
	const [loadingTimeline, setLoadingTimeline] = useState(false);
	const [syncing, setSyncing] = useState(false);
	const [busyAction, setBusyAction] = useState(false);
	const [controlsOpen, setControlsOpen] = useState(false);
	const [confirmReset, setConfirmReset] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	/** Topics the last challenge or prerequisite check could not serve well. */
	const [runGaps, setRunGaps] = useState<QuestionGap[]>([]);
	/** The confusable pair whose vaccine is starting. */
	const [busyPairId, setBusyPairId] = useState<string | null>(null);

	const loadOverview = useCallback(async () => {
		try {
			const data = await fetchMasteryOverview();
			setOverview(data);
			setError(null);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not load mastery overview.");
		}
	}, []);

	const loadTimeline = useCallback(async () => {
		setLoadingTimeline(true);
		try {
			const data = await fetchMasteryTimeline({
				days,
				weeks: days <= 30 ? 6 : days <= 90 ? 12 : 24,
				...(kindScope !== "all" ? { kind: kindScope } : {}),
				...(evoFilter === "overconfident" ? { overconfident: true } : evoFilter !== "all" ? { directions: [evoFilter] } : {}),
			});
			setTimeline(data);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not load mastery evolution.");
		} finally {
			setLoadingTimeline(false);
		}
	}, [days, kindScope, evoFilter]);

	useEffect(() => {
		void loadOverview();
	}, [loadOverview]);

	useEffect(() => {
		if (tab === "evolution" || tab === "diagnosis") {
			void loadTimeline();
		}
	}, [tab, loadTimeline]);

	useEffect(() => {
		if (tab !== "diagnosis") return;
		fetchStudyTimeStats("month").then(setStudyStats).catch(() => {});
	}, [tab]);

	const refreshAll = useCallback(() => {
		void loadOverview();
		if (tab === "evolution" || tab === "diagnosis") void loadTimeline();
	}, [loadOverview, loadTimeline, tab]);

	// Fork (docs/performance.md): one refetch per burst of notifications.
	useCoalescedRefresh(["mastery-changed", "questions-changed"], refreshAll);

	const syncNow = async (opts: { force?: boolean; rebuild?: boolean } = {}) => {
		setSyncing(true);
		setError(null);
		setNotice(null);
		try {
			const res = await syncMasteryApi(opts);
			setNotice(
				res.result.eventsAdded > 0
					? `Synced ${res.result.eventsAdded} new ${res.result.eventsAdded === 1 ? "event" : "events"}.`
					: "Mastery ledger is up to date.",
			);
			refreshAll();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not sync mastery ledger.");
		} finally {
			setSyncing(false);
		}
	};

	const startChallenge = async (deadlineId?: string) => {
		setBusyAction(true);
		setError(null);
		setRunGaps([]);
		try {
			const res = await createRunApi({ mode: "challenge", ...(deadlineId ? { deadlineId } : {}) });
			if (!res.run) {
				setRunGaps(res.gaps);
				setError("No unused questions fit a mastery challenge yet. Add or generate questions for your topics in the Question bank.");
				return;
			}
			router.push(`/questions?run=${encodeURIComponent(res.run.id)}`);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not start mastery challenge.");
		} finally {
			setBusyAction(false);
		}
	};

	const checkPrerequisites = async (entityKey: string) => {
		setBusyAction(true);
		setError(null);
		setRunGaps([]);
		try {
			const res = await createRunApi({ mode: "root_cause", entityKey });
			if (!res.run) {
				setRunGaps(res.gaps);
				setError("No unused questions are linked to those prerequisites yet. Generate questions for them in the Question bank.");
				return;
			}
			router.push(`/questions?run=${encodeURIComponent(res.run.id)}`);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not start prerequisite check.");
		} finally {
			setBusyAction(false);
		}
	};

	/** A reconsolidation check over the due tasks (mastery/bugs.ts). */
	const startReconsolidation = async () => {
		setBusyAction(true);
		setError(null);
		setNotice(null);
		try {
			const res = await startReconsolidationRunApi();
			if (res.run) {
				router.push(`/questions?run=${encodeURIComponent(res.run.id)}`);
				return;
			}
			setNotice("No unseen twin in the bank yet: generate one from the banner in the Question bank.");
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not start the reconsolidation check.");
		} finally {
			setBusyAction(false);
		}
	};

	/** A 3-minute discrimination vaccine for a confusable pair. */
	const startVaccine = async (pairId: string) => {
		setBusyPairId(pairId);
		setError(null);
		setNotice(null);
		try {
			const res = await startDiscriminationVaccineApi({ pairId });
			if (res.kind === "run") {
				router.push(`/questions?run=${encodeURIComponent(res.runId)}`);
				return;
			}
			setNotice("Writing contrastive items for the vaccine. Start it again when the jobs are done.");
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not start the discrimination vaccine.");
		} finally {
			setBusyPairId(null);
		}
	};

	const entityTitleOf = (key: string) => overview?.entities.find((entity) => entity.key === key)?.title ?? key;

	const practiceEntity = (entityKey: string) => {
		const parsed = parseEntityKey(entityKey);
		if (parsed?.kind === "topic") {
			router.push(`/questions?topic=${encodeURIComponent(parsed.topicId)}`);
		} else {
			router.push(`/questions?link=${encodeURIComponent(entityKey)}`);
		}
	};

	const generateForEntity = (entityKey: string, title: string) => {
		router.push(`/questions?generate=${encodeURIComponent(entityKey)}&generateTitle=${encodeURIComponent(title)}`);
	};

	const toggleRecording = async (enabled: boolean) => {
		setError(null);
		try {
			await saveMasterySettingsApi({ enabled });
			await loadOverview();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not update mastery setting.");
		}
	};

	const handleReset = async () => {
		setBusyAction(true);
		setError(null);
		try {
			await resetMasteryApi();
			setConfirmReset(false);
			setControlsOpen(false);
			setSelectedKey(null);
			setNotice("Mastery ledger cleared. Only new work will be recorded from now on.");
			refreshAll();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not reset mastery ledger.");
		} finally {
			setBusyAction(false);
		}
	};

	const totalCounts = overview
		? (["mastered", "proficient", "familiar", "attempted", "not_started"] as const).reduce(
				(acc, stage) => {
					acc[stage] = overview.counts.plan[stage] + overview.counts.graph[stage] + overview.counts.topic[stage];
					return acc;
				},
				{ mastered: 0, proficient: 0, familiar: 0, attempted: 0, not_started: 0 },
			)
		: null;

	return (
		<div className="flex h-dvh min-w-0 flex-col" data-testid="mastery-screen">
			<TopBar>
				<h1 data-plugin-chrome-title className="min-w-0 truncate font-title text-3xl tracking-tight">Mastery</h1>
				<div className="min-w-4 flex-1" aria-hidden="true" />
				<Button size="sm" variant="outline" disabled={busyAction} onClick={() => void startChallenge()}>
					<SparklesIcon aria-hidden className="size-4" /> Mastery challenge
				</Button>
				<Button size="sm" variant="ghost" asChild>
					<Link href="/synthesis" data-testid="mastery-open-synthesis">
						<WaypointsIcon aria-hidden className="size-4" /> Synthesis
					</Link>
				</Button>
				<Button size="sm" variant="ghost" disabled={syncing} onClick={() => void syncNow({ force: false })} title="Sync sessions into mastery ledger">
					<RefreshCwIcon aria-hidden className={cn("size-4", syncing && "animate-spin")} /> Sync
				</Button>
				<Button
					size="icon-sm"
					variant="ghost"
					aria-label="Mastery ledger settings"
					aria-pressed={controlsOpen}
					onClick={() => { setControlsOpen((v) => !v); setConfirmReset(false); }}
				>
					<Settings2Icon className="size-4" />
				</Button>
			</TopBar>

			{/* Optional Ledger Settings Strip */}
			{controlsOpen && overview && (
				<div data-testid="mastery-controls" className="flex flex-wrap items-center gap-4 border-b border-border bg-muted/20 px-5 py-2.5 text-xs">
					<label className="flex items-center gap-2 text-foreground">
						<input
							type="checkbox"
							checked={overview.settings.enabled}
							onChange={(e) => void toggleRecording(e.target.checked)}
						/>
						Record mastery evidence automatically
					</label>
					<div className="flex-1" />
					<Button size="xs" variant="outline" disabled={syncing || !overview.settings.enabled} onClick={() => void syncNow({ rebuild: true })}>
						Rebuild from live sessions
					</Button>
					{confirmReset ? (
						<span className="flex items-center gap-1.5 text-destructive">
							Clear all history?
							<Button size="xs" variant="destructive" disabled={busyAction} onClick={() => void handleReset()}>Confirm reset</Button>
							<Button size="xs" variant="ghost" onClick={() => setConfirmReset(false)}>Cancel</Button>
						</span>
					) : (
						<Button size="xs" variant="ghost" className="text-destructive" onClick={() => setConfirmReset(true)}>
							<Trash2Icon className="size-3.5" /> Reset ledger
						</Button>
					)}
				</div>
			)}

			{/* Tab navigation & global summary strip */}
			<div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-2.5">
				<div role="tablist" aria-label="Mastery views" className="flex items-center gap-1">
					{([
						["map", "Mastery map", LayoutGridIcon],
						["evolution", "Evolution", ActivityIcon],
						["diagnosis", "Diagnosis & trends", BarChart3Icon],
					] as const).map(([key, label, Icon]) => (
						<button
							key={key}
							type="button"
							role="tab"
							aria-selected={tab === key}
							data-testid={`mastery-tab-${key}`}
							onClick={() => setTab(key)}
							className={cn(
								"inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
								tab === key ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
							)}
						>
							<Icon aria-hidden className="size-3.5" />
							{label}
						</button>
					))}
				</div>

				{totalCounts && (
					<div className="flex flex-wrap items-center gap-3 text-xs tabular-nums text-muted-foreground">
						<span><strong className="text-primary">{totalCounts.mastered}</strong> mastered</span>
						<span><strong className="text-foreground">{totalCounts.proficient}</strong> proficient</span>
						<span><strong className="text-foreground">{totalCounts.familiar}</strong> familiar</span>
						<span><strong className="text-[color:var(--lh-warning)]">{totalCounts.attempted}</strong> fragile</span>
						<span>{overview?.eventCount ?? 0} events</span>
					</div>
				)}
			</div>

			{overview && !overview.settings.enabled && (
				<p className="border-b border-border bg-muted/20 px-5 py-2 text-xs text-muted-foreground">
					Mastery recording is paused. Existing history remains readable; re-enable it in the settings strip above to resume recording.
				</p>
			)}
			{error && <p role="alert" className="px-5 pt-3 text-xs text-destructive">{error}</p>}
			{notice && <p role="status" className="px-5 pt-3 text-xs text-muted-foreground">{notice}</p>}

			<div className="flex min-h-0 flex-1">
				<main className="min-h-0 min-w-0 flex-1 overflow-y-auto px-5 py-5">
					<div className="mx-auto max-w-5xl">
						{!overview ? (
							<p role="status" className="py-8 text-sm text-muted-foreground">Loading mastery ledger…</p>
						) : tab === "map" ? (
							<MasteryMapTab
								overview={overview}
								kindScope={kindScope}
								onKindScope={setKindScope}
								selectedKey={selectedKey}
								onSelectEntity={setSelectedKey}
								onStartChallenge={() => void startChallenge()}
								onReviewForExam={(deadlineId) => void startChallenge(deadlineId)}
								onDeadlinesChanged={() => void loadOverview()}
								onCheckPrerequisites={(key) => void checkPrerequisites(key)}
								busyAction={busyAction}
								gaps={runGaps}
								onReconsolidate={() => void startReconsolidation()}
								onVaccine={(pairId) => void startVaccine(pairId)}
								busyPairId={busyPairId}
							/>
						) : tab === "evolution" ? (
							<MasteryEvolutionTab
								transitions={timeline?.transitions ?? []}
								days={days}
								onDays={setDays}
								filter={evoFilter}
								onFilter={setEvoFilter}
								onSelectEntity={setSelectedKey}
								loading={loadingTimeline && !timeline}
							/>
						) : timeline ? (
							<MasteryAnalyticsTab
								timeline={timeline}
								studyStats={studyStats}
								days={days}
								{...(overview.bugLibrary ? { bugLibrary: overview.bugLibrary } : {})}
								titleOf={entityTitleOf}
								onSelectEntity={setSelectedKey}
								onVaccine={(pairId) => void startVaccine(pairId)}
								busyPairId={busyPairId}
							/>
						) : (
							<p role="status" className="py-8 text-sm text-muted-foreground">Loading diagnosis…</p>
						)}
					</div>
				</main>

				{selectedKey && (
					<MasteryEntityDrawer
						entityKey={selectedKey}
						onClose={() => setSelectedKey(null)}
						onSelectEntity={setSelectedKey}
						onPracticeEntity={practiceEntity}
						onCheckPrerequisites={(key) => void checkPrerequisites(key)}
						onGenerateForEntity={generateForEntity}
						busyAction={busyAction}
						{...(overview?.bugLibrary ? { bugLibrary: overview.bugLibrary } : {})}
						titleOf={entityTitleOf}
						onVaccine={(pairId) => void startVaccine(pairId)}
						busyPairId={busyPairId}
					/>
				)}
			</div>
		</div>
	);
}
