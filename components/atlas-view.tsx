"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { graphlib } from "dagre-d3-es";
import { layout as dagreLayout } from "dagre-d3-es/src/dagre/index.js";
import { curveBasis, line } from "d3-shape";
import {
	AlertTriangleIcon,
	ArrowLeftIcon,
	AwardIcon,
	BookOpenIcon,
	ChevronRightIcon,
	ClockIcon,
	CompassIcon,
	GitBranchIcon,
	LayersIcon,
	ListChecksIcon,
	MaximizeIcon,
	MinusIcon,
	PlayIcon,
	PlusIcon,
	SparklesIcon,
	ThermometerIcon,
	WaypointsIcon,
	XIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { dispatchOpenProtege } from "@/components/artifacts/protege-invite-card";
import {
	CAPSTONE_SPINE_PROGRESS_MIN,
	PLAN_DEPTHS,
	computeAtlasEtaForDailyMinutes,
	derivedNodeStatus,
	deriveAtlasProgress,
	derivePlanStatuses,
	planEntityKey,
	spineProgress,
	unmetPrerequisitesOf,
	type AtlasEdge,
	type AtlasEdgeRelation,
	type AtlasPacingReport,
	type AtlasPlan,
	type AtlasPlanPacing,
	type CourseAtlas,
	type DerivedAtlasPlanProgress,
	type MasteryEntityView,
	type PlanDepth,
	type PlanNodeStatus,
} from "@/src/core";
import { fitGraphView, fitZoomFor, zoomedGraphView, type Viewport } from "@/components/pan-zoom";
import { PlanDiagram, PlanLayoutProbe, usePlanLayout, type PopupMessage } from "@/components/plan-block";
import { Hint } from "@/components/ui/hint";
import { InteractionLayerOwner, useInteractionLayer } from "./interaction-layers";
import { PLAN_DEPTH_LABEL, PLAN_KIND_LABEL, PLAN_KIND_TONE, PLAN_STATUS_LABEL } from "./atlas-block";
// Fork (docs/questions-and-mastery.md — M5): Mastery Strips on Macro Atlas cards + Micro Plan switcher.
import { fetchMasteryOverview } from "@/components/mastery/api";
import { MasteryStrip } from "@/components/mastery/mastery-strip";
// Fork: memory heatmap (docs/questions-and-mastery.md).
import { formatRetrievability, meanRetrievability, retrievabilityHeatHex } from "@/components/mastery/helpers";
import { MemoryHeatmapLegend } from "@/components/mastery/memory-heatmap-legend";
import { useAppearance } from "@/components/settings/appearance";
import { MicroPlanMasteryPanel, MicroPlanQuestionsPanel, planMasteryEntitiesOf } from "./atlas-mastery-tabs";
import { SessionOpeningRitual } from "./session-opening-ritual";
import { useServerEvent } from "./server-events";
import { masteryChangeConcerns, useCoalescedRefresh } from "./use-coalesced-refresh";

/** Fork (memory heatmap): the Atlas toggle, remembered for the tab's session. */
const ATLAS_MEMORY_HEATMAP_STORAGE_KEY = "lh.atlas.memoryHeatmap.v1";

const CARD_W = 256;
const CARD_H = 152;
const MACRO_PAD = 32;

const RELATION_LABEL: Record<AtlasEdgeRelation, string> = {
	requires: "Requires",
	bridges: "Bridges",
	enriches: "Enriches",
	synthesizes: "Synthesizes",
};

interface MacroNodePos {
	id: string;
	x: number;
	y: number;
	w: number;
	h: number;
}

interface MacroEdgePath {
	from: string;
	to: string;
	relation: AtlasEdgeRelation;
	d: string;
}

const macroCurve = line<{ x: number; y: number }>()
	.x((p) => p.x)
	.y((p) => p.y)
	.curve(curveBasis);

export function computeMacroLayout(
	plans: readonly AtlasPlan[],
	edges: readonly AtlasEdge[],
): { width: number; height: number; nodes: Map<string, MacroNodePos>; edges: MacroEdgePath[] } {
	const g = new graphlib.Graph();
	g.setGraph({ rankdir: "LR", nodesep: 28, ranksep: 64, marginx: 16, marginy: 16 });
	g.setDefaultEdgeLabel(() => ({}));
	// Same guard as plan-layout.ts (#845): dagre keys plain objects by node
	// id, so a plan id such as "constructor" or "__proto__" crashes or drops
	// out of the layout. Namespace the ids dagre sees; the returned map and
	// edges keep the atlas's own ids.
	const graphId = (id: string) => `plan:${id}`;
	for (const plan of plans) {
		g.setNode(graphId(plan.id), { width: CARD_W, height: CARD_H });
	}
	for (const edge of edges) {
		g.setEdge(graphId(edge.from), graphId(edge.to));
	}
	dagreLayout(g, undefined);

	let maxX = CARD_W;
	let maxY = CARD_H;
	const nodes = new Map<string, MacroNodePos>();
	for (const plan of plans) {
		const n = g.node(graphId(plan.id)) as { x: number; y: number; width: number; height: number } | undefined;
		if (!n) continue;
		const x = n.x - n.width / 2;
		const y = n.y - n.height / 2;
		nodes.set(plan.id, { id: plan.id, x, y, w: n.width, h: n.height });
		maxX = Math.max(maxX, x + n.width);
		maxY = Math.max(maxY, y + n.height);
	}
	const outEdges: MacroEdgePath[] = [];
	for (const edge of edges) {
		const laid = g.edge(graphId(edge.from), graphId(edge.to)) as { points?: Array<{ x: number; y: number }> } | undefined;
		if (!laid?.points?.length) continue;
		const d = macroCurve(laid.points) ?? "";
		if (d) outEdges.push({ from: edge.from, to: edge.to, relation: edge.relation, d });
		for (const pt of laid.points) {
			maxX = Math.max(maxX, pt.x);
			maxY = Math.max(maxY, pt.y);
		}
	}
	return { width: maxX + 16, height: maxY + 16, nodes, edges: outEdges };
}

export interface AtlasPopupViewProps {
	chatId: string;
	atlas: CourseAtlas;
	messages: readonly PopupMessage[];
	busy: boolean;
	initialPlanId?: string | null;
	onAtlasChange: (atlas: CourseAtlas) => void;
	onFocusPlan: (planId: string) => Promise<void>;
	onClose: () => void;
}

export function AtlasPopupView({
	chatId,
	atlas,
	messages,
	busy,
	initialPlanId,
	onAtlasChange,
	onFocusPlan,
	onClose,
}: AtlasPopupViewProps) {
	const [selectedPlanId, setSelectedPlanId] = useState<string | null>(initialPlanId ?? null);
	const [memoryOpen, setMemoryOpen] = useState(false);
	const [savingDepth, setSavingDepth] = useState(false);
	const [focusing, setFocusing] = useState(false);
	const [actionError, setActionError] = useState<string | null>(null);
	const [masteryEntities, setMasteryEntities] = useState<MasteryEntityView[]>([]);
	const [masteryTick, setMasteryTick] = useState(0);
	const [pacing, setPacing] = useState<AtlasPacingReport | null>(null);
	const [pacingTick, setPacingTick] = useState(0);
	const [etaMode, setEtaMode] = useState<"7d" | "14d" | "manual">("14d");
	const [manualDailyMinutes, setManualDailyMinutes] = useState<number>(120);
	// Fork: memory heatmap (docs/questions-and-mastery.md) — shared by the
	// macro cards and the micro DAG.
	const [heatmapOn, setHeatmapOn] = useState(() => {
		try {
			return typeof window !== "undefined" && window.sessionStorage.getItem(ATLAS_MEMORY_HEATMAP_STORAGE_KEY) === "1";
		} catch {
			return false;
		}
	});
	const toggleHeatmap = () => {
		setHeatmapOn((on) => {
			try {
				window.sessionStorage.setItem(ATLAS_MEMORY_HEATMAP_STORAGE_KEY, on ? "0" : "1");
			} catch {
				/* storage denied: the toggle is not remembered */
			}
			return !on;
		});
	};

	useEffect(() => {
		let cancelled = false;
		fetchMasteryOverview({ kind: "plan", chatId })
			.then((res) => { if (!cancelled) setMasteryEntities(res.entities); })
			.catch(() => {});
		return () => { cancelled = true; };
	}, [chatId, masteryTick]);

	useEffect(() => {
		let cancelled = false;
		fetch(`/api/chats/${encodeURIComponent(chatId)}/atlas/pacing`, { cache: "no-store" })
			.then((res) => (res.ok ? res.json() : null))
			.then((json: { pacing?: AtlasPacingReport } | null) => {
				if (!cancelled && json?.pacing) setPacing(json.pacing);
			})
			.catch(() => {});
		return () => { cancelled = true; };
	}, [chatId, pacingTick, masteryTick]);

	// Fork (docs/performance.md): one refetch per burst, and only for
	// changes that may concern this session's plan.
	useCoalescedRefresh(["mastery-changed"], () => setMasteryTick((t) => t + 1), {
		accept: (type, payload) => type !== "mastery-changed" || masteryChangeConcerns(payload as { chatIds?: string[] }, chatId),
	});
	useServerEvent("study-time-changed", () => setPacingTick((t) => t + 1));

	const pacingByPlanId = useMemo(
		() => new Map((pacing?.plans ?? []).map((p) => [p.planId, p])),
		[pacing],
	);

	const masteryByKey = useMemo(
		() => new Map(masteryEntities.map((e) => [e.key, e])),
		[masteryEntities],
	);

	const progressMap = useMemo(() => deriveAtlasProgress(atlas, messages), [atlas, messages]);
	const capstoneReady = useMemo(() => {
		const ratio = spineProgress(atlas, progressMap);
		return ratio !== null && ratio >= CAPSTONE_SPINE_PROGRESS_MIN;
	}, [atlas, progressMap]);
	const selectedPlan = useMemo(
		() => (selectedPlanId ? atlas.plans.find((p) => p.id === selectedPlanId) ?? null : null),
		[atlas.plans, selectedPlanId],
	);

	const courseLinks = useMemo(() => {
		const out: string[] = [];
		for (const p of atlas.plans) {
			for (const n of p.tree?.nodes ?? []) out.push(`plan:${chatId}:${n.id}`);
		}
		return out;
	}, [atlas.plans, chatId]);

	const activeOverloadEntity = useMemo(() => {
		const active = atlas.plans.find((p) => p.id === atlas.activePlanId);
		const curNodeId = active ? progressMap.get(active.id)?.currentNodeId : null;
		if (!curNodeId) return null;
		const e = masteryByKey.get(`plan:${chatId}:${curNodeId}`) ?? null;
		if (!e) return null;
		return (e.recentExecutiveSlips ?? 0) >= 2 || (e.missClasses.execution ?? 0) >= 2 ? e : null;
	}, [atlas.plans, atlas.activePlanId, progressMap, masteryByKey, chatId]);

	// Collect all open gaps across all plans for the Course Memory drawer.
	const allOpenGaps = useMemo(() => {
		const out: Array<{ gap: string; planTitle: string; planId: string }> = [];
		const seen = new Set<string>();
		for (const plan of atlas.plans) {
			const p = progressMap.get(plan.id);
			for (const g of p?.openGaps ?? []) {
				if (seen.has(g)) continue;
				seen.add(g);
				out.push({ gap: g, planTitle: plan.title, planId: plan.id });
			}
		}
		return out;
	}, [atlas.plans, progressMap]);

	const rootRef = useRef<HTMLDivElement>(null);
	const layer = useInteractionLayer({
		kind: "view",
		enabled: true,
		rootRef,
		onClose: () => {
			if (selectedPlan) {
				setSelectedPlanId(null);
				return "handled-without-close";
			}
			onClose();
			return "closed";
		},
	});

	const handleDepthChange = async (plan: AtlasPlan, depth: PlanDepth) => {
		if (plan.depth === depth || savingDepth) return;
		setActionError(null);
		setSavingDepth(true);
		// Optimistic update so the selector feels instantaneous.
		const previous = atlas;
		onAtlasChange({
			...atlas,
			plans: atlas.plans.map((p) => (p.id === plan.id ? { ...p, depth } : p)),
		});
		try {
			const res = await fetch(`/api/chats/${encodeURIComponent(chatId)}/atlas`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "set-depth", planId: plan.id, depth }),
			});
			const json = (await res.json().catch(() => null)) as { atlas?: CourseAtlas; error?: string } | null;
			if (!res.ok || !json?.atlas) {
				onAtlasChange(previous);
				setActionError(json?.error ?? "Could not update plan depth.");
				return;
			}
			onAtlasChange(json.atlas);
		} catch {
			onAtlasChange(previous);
			setActionError("Could not update plan depth.");
		} finally {
			setSavingDepth(false);
		}
	};

	const handleFocusPlan = async (planId: string) => {
		if (busy || focusing) return;
		setActionError(null);
		setFocusing(true);
		try {
			await onFocusPlan(planId);
			onClose();
		} catch (err) {
			setActionError(err instanceof Error ? err.message : "Could not switch plan focus.");
		} finally {
			setFocusing(false);
		}
	};

	return (
		<InteractionLayerOwner.Provider value={layer.id}>
			<div
				ref={rootRef}
				data-testid="plan-popup"
				className="pointer-events-auto absolute inset-0 z-40 flex flex-col bg-background/85 p-4 backdrop-blur-sm"
				style={{ zIndex: 100 + layer.order }}
				role="region"
				aria-label="Course Atlas"
				onClick={(e) => {
					if (e.target === e.currentTarget) onClose();
				}}
			>
				{/* Header & 2-level breadcrumb */}
				<div className="mb-2 flex flex-wrap items-center gap-2">
					<button
						type="button"
						onClick={() => setSelectedPlanId(null)}
						className={cn(
							"inline-flex cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-0.5 text-sm font-medium transition-colors",
							selectedPlan ? "text-muted-foreground hover:bg-accent hover:text-foreground" : "text-foreground",
						)}
					>
						<CompassIcon className="size-4 text-primary" aria-hidden="true" />
						<span data-lh-i18n="off">{atlas.title}</span>
					</button>
					<span className="rounded-full border border-border/70 px-2 py-0.5 text-[11px] text-muted-foreground">
						{atlas.plans.length} plans
					</span>
					{selectedPlan && (
						<>
							<ChevronRightIcon className="size-3.5 text-muted-foreground/70" aria-hidden="true" />
							<span className="truncate text-sm font-medium text-foreground" data-lh-i18n="off">
								{selectedPlan.title}
							</span>
						</>
					)}

					<div className="ml-auto flex items-center gap-1.5">
						{selectedPlan && (
							<button
								type="button"
								onClick={() => setSelectedPlanId(null)}
								className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border/70 px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
							>
								<ArrowLeftIcon className="size-3.5" aria-hidden="true" />
								<span>Back to Atlas</span>
							</button>
						)}
						{!selectedPlan && (
							<Link
								href={`/synthesis?tab=${capstoneReady ? "capstones" : "bridges"}&chatId=${encodeURIComponent(chatId)}`}
								data-testid="atlas-synthesis-link"
								className={cn(
									"inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs transition-colors",
									capstoneReady
										? "border-primary/60 bg-primary/10 font-medium text-foreground hover:bg-primary/20"
										: "border-border/70 text-muted-foreground hover:bg-accent hover:text-foreground",
								)}
							>
								<WaypointsIcon className="size-3.5" aria-hidden="true" />
								<span>{capstoneReady ? "Propose Capstone" : "Synthesis"}</span>
							</Link>
						)}
						{((atlas.symbols?.length ?? 0) > 0 || allOpenGaps.length > 0) && (
							<button
								type="button"
								onClick={() => setMemoryOpen((v) => !v)}
								className={cn(
									"inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-xs transition-colors",
									memoryOpen
										? "border-primary/60 bg-primary/10 text-foreground"
										: "border-border/70 text-muted-foreground hover:bg-accent hover:text-foreground",
								)}
							>
								<BookOpenIcon className="size-3.5" aria-hidden="true" />
								<span>Course memory</span>
							</button>
						)}
						<Hint label={heatmapOn ? "Back to the usual colors" : "Color plans and nodes by how well you still remember them"} side="bottom">
							<button
								type="button"
								onClick={toggleHeatmap}
								aria-pressed={heatmapOn}
								data-testid="atlas-memory-heatmap"
								className={cn(
									"inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-xs transition-colors",
									heatmapOn
										? "border-primary/60 bg-primary/10 text-foreground"
										: "border-border/70 text-muted-foreground hover:bg-accent hover:text-foreground",
								)}
							>
								<ThermometerIcon className="size-3.5" aria-hidden="true" />
								<span>Memory heatmap</span>
							</button>
						</Hint>
						<Hint label="Close" binding="escape" side="left">
							<button
								type="button"
								onClick={onClose}
								aria-label="Close"
								data-testid="plan-popup-close"
								className="rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
							>
								<XIcon className="size-4" />
							</button>
						</Hint>
					</div>
				</div>

				{actionError && (
					<div className="mb-2 flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-1.5 text-xs text-destructive">
						<AlertTriangleIcon className="size-3.5 shrink-0" aria-hidden="true" />
						<span data-lh-i18n="off">{actionError}</span>
					</div>
				)}

				<div className="flex min-h-0 flex-1 gap-3">
					<div className="flex min-h-0 min-w-0 flex-1 flex-col">
						{selectedPlan ? (
							<MicroPlanView
								chatId={chatId}
								atlas={atlas}
								plan={selectedPlan}
								progress={progressMap.get(selectedPlan.id)}
								planPacing={pacingByPlanId.get(selectedPlan.id)}
								masteryByKey={masteryByKey}
								heatmapOn={heatmapOn}
								messages={messages}
								busy={busy || focusing}
								savingDepth={savingDepth}
								onSelectPlan={(id) => setSelectedPlanId(id)}
								onDepthChange={(depth) => void handleDepthChange(selectedPlan, depth)}
								onFocusPlan={() => void handleFocusPlan(selectedPlan.id)}
							/>
						) : (
							<>
								<SessionOpeningRitual
									chatId={chatId}
									courseLinks={courseLinks}
									activeOverloadEntity={activeOverloadEntity}
									variant="card"
								/>
								{pacing && (
									<AtlasPacingBar
										pacing={pacing}
										mode={etaMode}
										onModeChange={setEtaMode}
										manualDailyMinutes={manualDailyMinutes}
										onManualDailyMinutesChange={setManualDailyMinutes}
									/>
								)}
								<MacroAtlasCanvas
									chatId={chatId}
									atlas={atlas}
									progressMap={progressMap}
									pacingByPlanId={pacingByPlanId}
									masteryByKey={masteryByKey}
									heatmapOn={heatmapOn}
									onInspectPlan={(id) => setSelectedPlanId(id)}
								/>
							</>
						)}
					</div>

					{memoryOpen && (
						<aside
							data-testid="atlas-memory-drawer"
							className="flex w-72 shrink-0 flex-col gap-4 overflow-y-auto rounded-xl border border-border/80 bg-card/90 p-3.5 text-xs"
						>
							<div>
								<h3 className="mb-1.5 font-medium text-foreground">Course symbols</h3>
								{atlas.symbols && atlas.symbols.length > 0 ? (
									<ul className="space-y-1.5">
										{atlas.symbols.map((sym) => (
											<li key={sym.symbol} className="rounded-md border border-border/60 bg-background/60 px-2 py-1.5">
												<span className="font-mono font-semibold text-foreground" data-lh-i18n="off">
													{sym.symbol}
												</span>
												<span className="text-muted-foreground"> — </span>
												<span className="text-foreground/90" data-lh-i18n="off">
													{sym.meaning}
												</span>
											</li>
										))}
									</ul>
								) : (
									<p className="text-muted-foreground">No symbol conventions recorded yet.</p>
								)}
							</div>

							<div>
								<h3 className="mb-1.5 font-medium text-foreground">Open gaps across plans</h3>
								{allOpenGaps.length > 0 ? (
									<ul className="space-y-1.5">
										{allOpenGaps.map((entry) => (
											<li key={entry.gap}>
												<button
													type="button"
													onClick={() => setSelectedPlanId(entry.planId)}
													className="flex w-full cursor-pointer flex-col rounded-md border border-warning/35 bg-warning/5 px-2 py-1.5 text-left transition-colors hover:bg-warning/10"
												>
													<span className="font-mono text-[11px] font-medium text-warning" data-lh-i18n="off">
														{entry.gap}
													</span>
													<span className="text-[11px] text-muted-foreground" data-lh-i18n="off">
														{entry.planTitle}
													</span>
												</button>
											</li>
										))}
									</ul>
								) : (
									<p className="text-muted-foreground">No open gaps recorded.</p>
								)}
							</div>
						</aside>
					)}
				</div>
			</div>
		</InteractionLayerOwner.Provider>
	);
}

function formatHoursMin(minutes: number): string {
	if (minutes < 60) return `${Math.round(minutes)}m`;
	const h = minutes / 60;
	return `${h.toFixed(1)}h`;
}

function AtlasPacingBar({
	pacing,
	mode,
	onModeChange,
	manualDailyMinutes,
	onManualDailyMinutesChange,
}: {
	pacing: AtlasPacingReport;
	mode: "7d" | "14d" | "manual";
	onModeChange: (m: "7d" | "14d" | "manual") => void;
	manualDailyMinutes: number;
	onManualDailyMinutesChange: (min: number) => void;
}) {
	const activeEta = useMemo(() => {
		if (mode === "7d") return pacing.eta7d;
		if (mode === "14d") return pacing.eta14d;
		return computeAtlasEtaForDailyMinutes(pacing.coreRemainingMinutes, manualDailyMinutes);
	}, [mode, pacing, manualDailyMinutes]);

	return (
		<div
			data-testid="atlas-pacing-bar"
			className="mb-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border border-border/80 bg-card/90 px-3.5 py-2 text-xs shadow-xs"
		>
			<span className="inline-flex items-center gap-1.5 font-medium text-foreground">
				<ClockIcon className="size-3.5 text-primary" aria-hidden />
				<span>Pacing &amp; ETA</span>
			</span>
			<span className="tabular-nums text-muted-foreground">
				Spent: <strong className="text-foreground">{formatHoursMin(pacing.totalSpentMinutes)}</strong>
			</span>
			<span className="tabular-nums text-muted-foreground">
				Remaining (core): <strong className="text-foreground">~{formatHoursMin(pacing.coreRemainingMinutes)}</strong>
				{pacing.optionalRemainingMinutes > 0 && ` (+~${formatHoursMin(pacing.optionalRemainingMinutes)} opt)`}
			</span>
			{activeEta ? (
				<span className="tabular-nums text-foreground">
					ETA: <strong>{activeEta.estimatedDateIso}</strong>{" "}
					<span className="text-muted-foreground">
						(~{activeEta.remainingDays}d @ {formatHoursMin(activeEta.dailyMinutes)}/day)
					</span>
				</span>
			) : (
				<span className="text-muted-foreground">Log study time or set a daily goal to estimate ETA</span>
			)}
			{pacing.overBudgetCount > 0 && (
				<span className="rounded bg-[color:var(--lh-warning)]/15 px-1.5 py-0.5 text-[11px] font-medium text-[color:var(--lh-warning)]">
					{pacing.overBudgetCount} node{pacing.overBudgetCount > 1 ? "s" : ""} over budget
				</span>
			)}

			<div className="ml-auto flex items-center gap-1">
				{(["7d", "14d", "manual"] as const).map((opt) => (
					<button
						key={opt}
						type="button"
						onClick={() => onModeChange(opt)}
						className={cn(
							"cursor-pointer rounded border px-2 py-0.5 text-[11px] transition-colors",
							mode === opt
								? "border-primary/60 bg-primary/10 font-medium text-foreground"
								: "border-border/70 text-muted-foreground hover:bg-accent hover:text-foreground",
						)}
					>
						{opt === "manual" ? "Goal" : opt}
					</button>
				))}
				{mode === "manual" && (
					<label className="ml-1 inline-flex items-center gap-1 text-[11px] text-muted-foreground">
						<input
							type="number"
							min={15}
							max={600}
							step={15}
							value={manualDailyMinutes}
							onChange={(e) => {
								const v = Number(e.target.value);
								if (Number.isFinite(v) && v >= 15 && v <= 600) onManualDailyMinutesChange(v);
							}}
							aria-label="Daily goal in minutes"
							className="w-14 rounded border border-border bg-background px-1.5 py-0.5 text-[11px] tabular-nums text-foreground"
						/>
						<span>m/d</span>
					</label>
				)}
			</div>
		</div>
	);
}

// ─── Level 1: Macro Atlas DAG Canvas ─────────────────────────────────────────

function MacroAtlasCanvas({
	chatId,
	atlas,
	progressMap,
	pacingByPlanId,
	masteryByKey,
	heatmapOn = false,
	onInspectPlan,
}: {
	chatId: string;
	atlas: CourseAtlas;
	progressMap: ReadonlyMap<string, DerivedAtlasPlanProgress>;
	pacingByPlanId: ReadonlyMap<string, AtlasPlanPacing>;
	masteryByKey: ReadonlyMap<string, MasteryEntityView>;
	/** Fork: memory heatmap — each card's top band in its nodes' mean R(t). */
	heatmapOn?: boolean;
	onInspectPlan: (planId: string) => void;
}) {
	const { resolvedMode } = useAppearance();
	const layout = useMemo(() => computeMacroLayout(atlas.plans, atlas.edges), [atlas.plans, atlas.edges]);
	const viewportRef = useRef<HTMLDivElement>(null);
	const [size, setSize] = useState({ w: 0, h: 0 });
	useEffect(() => {
		const el = viewportRef.current;
		if (!el || typeof ResizeObserver === "undefined") return;
		const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
		ro.observe(el);
		return () => ro.disconnect();
	}, []);

	const box = useMemo(
		() => ({ w: layout.width + 2 * MACRO_PAD, h: layout.height + 2 * MACRO_PAD }),
		[layout.width, layout.height],
	);
	const fitZoom = useMemo(() => fitZoomFor(box, size), [box, size]);
	const [view, setView] = useState<Viewport>({ x: 0, y: 0, zoom: 1 });
	const userAdjustedRef = useRef(false);
	const atFloor = view.zoom <= fitZoom + 1e-9;
	const [settled, setSettled] = useState(false);

	useEffect(() => {
		if (atFloor) userAdjustedRef.current = false;
	}, [atFloor]);
	useEffect(() => {
		if (userAdjustedRef.current || !size.w || !size.h) return;
		setView(fitGraphView(box, size, fitZoom));
		const raf = requestAnimationFrame(() => setSettled(true));
		return () => cancelAnimationFrame(raf);
	}, [fitZoom, size, box]);

	useEffect(() => {
		const el = viewportRef.current;
		if (!el) return;
		const onWheel = (e: WheelEvent) => {
			e.preventDefault();
			const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
			const factor = Math.exp(-dy * 0.0015);
			const rect = el.getBoundingClientRect();
			setView((v) =>
				zoomedGraphView(v, factor, fitZoom, { x: e.clientX - rect.left, y: e.clientY - rect.top }, box, size),
			);
			userAdjustedRef.current = true;
		};
		el.addEventListener("wheel", onWheel, { passive: false });
		return () => el.removeEventListener("wheel", onWheel);
	}, [fitZoom, box, size]);

	const [panning, setPanning] = useState(false);
	const dragRef = useRef<{ px: number; py: number; x: number; y: number; moved: boolean } | null>(null);
	const startDrag = (e: React.PointerEvent<HTMLDivElement>) => {
		if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
		if (atFloor) return;
		dragRef.current = { px: e.clientX, py: e.clientY, x: view.x, y: view.y, moved: false };
		setPanning(true);
		e.currentTarget.setPointerCapture(e.pointerId);
	};
	const moveDrag = (e: React.PointerEvent<HTMLDivElement>) => {
		const d = dragRef.current;
		if (!d) return;
		d.moved = true;
		setView((v) => (v.zoom <= fitZoom + 1e-9 ? v : { ...v, x: d.x + (e.clientX - d.px), y: d.y + (e.clientY - d.py) }));
	};
	const endDrag = () => {
		if (dragRef.current?.moved) userAdjustedRef.current = true;
		dragRef.current = null;
		setPanning(false);
	};
	const stepZoom = (factor: number) => {
		userAdjustedRef.current = true;
		setView((v) => zoomedGraphView(v, factor, fitZoom, { x: size.w / 2, y: size.h / 2 }, box, size));
	};
	const fitView = () => {
		userAdjustedRef.current = false;
		if (!size.w || !size.h) return;
		setView(fitGraphView(box, size, fitZoom));
	};

	const markerId = useId().replace(/[^a-zA-Z0-9-]/g, "");

	return (
		<div className="flex min-h-0 flex-1 flex-col gap-2">
			<p className="text-xs text-muted-foreground" data-lh-i18n="off">
				{atlas.overview}
			</p>
			<div
				ref={viewportRef}
				data-testid="atlas-macro-canvas"
				className={cn(
					"relative min-h-0 flex-1 touch-none overflow-hidden rounded-xl border border-border/80 bg-card/30 select-none",
					atFloor ? "cursor-default" : "cursor-grab",
				)}
				onPointerDown={startDrag}
				onPointerMove={moveDrag}
				onPointerUp={endDrag}
				onPointerCancel={endDrag}
			>
				{heatmapOn && <MemoryHeatmapLegend className="pointer-events-none absolute top-2 left-2 z-10" />}
				<div
					className="absolute top-0 left-0 origin-top-left"
					style={{
						width: box.w,
						height: box.h,
						transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`,
						opacity: settled ? 1 : 0,
						transition: panning || !settled ? "none" : "transform 180ms ease-out, opacity 160ms ease-out",
					}}
				>
					<svg
						width={box.w}
						height={box.h}
						className="pointer-events-none absolute inset-0 overflow-visible"
					>
						<defs>
							<marker
								id={`atlas-arrow-${markerId}`}
								viewBox="0 0 10 10"
								refX="8"
								refY="5"
								markerWidth="6"
								markerHeight="6"
								orient="auto-start-reverse"
							>
								<path d="M 0 1.5 L 8 5 L 0 8.5 z" className="fill-muted-foreground/60" />
							</marker>
						</defs>
						<g transform={`translate(${MACRO_PAD}, ${MACRO_PAD})`}>
							{layout.edges.map((edge) => (
								<path
									key={`${edge.from}->${edge.to}`}
									d={edge.d}
									fill="none"
									strokeWidth={edge.relation === "requires" ? 1.75 : 1.4}
									strokeDasharray={edge.relation === "requires" ? undefined : "5 4"}
									markerEnd={`url(#atlas-arrow-${markerId})`}
									className={cn(
										edge.relation === "requires"
											? "stroke-muted-foreground/55"
											: edge.relation === "bridges"
												? "stroke-warning/70"
												: edge.relation === "synthesizes"
													? "stroke-success/70"
													: "stroke-primary/60",
									)}
								/>
							))}
						</g>
					</svg>

					{atlas.plans.map((plan) => {
						const pos = layout.nodes.get(plan.id);
						if (!pos) return null;
						const progress = progressMap.get(plan.id);
						const planPacing = pacingByPlanId.get(plan.id);
						const isActive = plan.id === atlas.activePlanId;
						const stripEntities = plan.tree?.nodes.length ? planMasteryEntitiesOf(chatId, plan, masteryByKey) : [];
						const attentionCount = stripEntities.filter(
							(e) => e.stage === "attempted" || e.regressedAt !== null || e.freshness?.state === "due",
						).length;
						const meanR = heatmapOn ? meanRetrievability(stripEntities) : null;
						return (
							<button
								key={plan.id}
								type="button"
								data-testid={`atlas-plan-card-${plan.id}`}
								onClick={() => onInspectPlan(plan.id)}
								style={{
									left: pos.x + MACRO_PAD,
									top: pos.y + MACRO_PAD,
									width: pos.w,
									height: pos.h,
								}}
								className={cn(
									"absolute flex cursor-pointer flex-col justify-between rounded-xl border p-3 text-left shadow-xs transition-all hover:-translate-y-0.5 hover:shadow-md",
									isActive
										? "border-primary bg-card ring-2 ring-primary/25"
										: plan.status === "consolidated"
											? "border-success/45 bg-card/90"
											: "border-border/80 bg-card/90 hover:border-border",
								)}
							>
								{heatmapOn && (
									<span
										aria-hidden
										data-testid={`atlas-plan-heat-${plan.id}`}
										className="absolute inset-x-0 top-0 h-1 rounded-t-xl"
										style={{ backgroundColor: retrievabilityHeatHex(meanR, resolvedMode) }}
									/>
								)}
								<div className="flex items-center gap-1.5">
									<span className={cn("rounded border px-1.5 py-0.5 text-[10px] font-medium", PLAN_KIND_TONE[plan.kind])}>
										{PLAN_KIND_LABEL[plan.kind]}
									</span>
									<span className="rounded border border-border/60 px-1.5 py-0.5 text-[10px] text-muted-foreground">
										{PLAN_DEPTH_LABEL[plan.depth]}
									</span>
									{heatmapOn && meanR !== null && (
										<span
											data-testid={`atlas-plan-mean-r-${plan.id}`}
											title="Mean R(t) of the nodes with evidence"
											className="rounded border px-1.5 py-0.5 text-[10px] font-medium tabular-nums"
											style={{ borderColor: retrievabilityHeatHex(meanR, resolvedMode), color: retrievabilityHeatHex(meanR, resolvedMode) }}
										>
											R {formatRetrievability(meanR)}
										</span>
									)}
									<span className="ml-auto text-[10px] font-medium text-muted-foreground">
										{isActive ? "Active" : PLAN_STATUS_LABEL[plan.status]}
									</span>
								</div>

								<div className="min-w-0">
									<div className="truncate text-xs font-semibold text-foreground" data-lh-i18n="off">
										{plan.title}
									</div>
									<p className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-muted-foreground" data-lh-i18n="off">
										{plan.goal}
									</p>
								</div>

								{stripEntities.length > 0 && (
									<div className="pt-0.5">
										<MasteryStrip entities={stripEntities} size="sm" interactive={false} maxItems={9} />
									</div>
								)}

								<div className="flex items-center gap-2 text-[10px] text-muted-foreground">
									{progress?.crystallized ? (
										<span>
											{progress.visitedNodes}/{progress.totalNodes} nodes
											{progress.highestRung ? ` · rung ${progress.highestRung}` : ""}
											{planPacing && planPacing.spentMinutes > 0 ? ` · ${formatHoursMin(planPacing.spentMinutes)}` : ""}
										</span>
									) : (
										<span className="inline-flex items-center gap-1 text-primary/90">
											<SparklesIcon className="size-2.5" aria-hidden="true" />
											<span>
												Seed{planPacing && planPacing.estimatedRemainingMinutes > 0 ? ` · ~${formatHoursMin(planPacing.estimatedRemainingMinutes)}` : " blueprint"}
											</span>
										</span>
									)}
									{attentionCount > 0 && (
										<span className="ml-auto rounded bg-[color:var(--lh-warning)]/15 px-1.5 py-0.5 text-[color:var(--lh-warning)]">
											{attentionCount} to review
										</span>
									)}
									{progress && progress.openGaps.length > 0 && (
										<span className={cn(attentionCount === 0 && "ml-auto", "rounded bg-warning/15 px-1.5 py-0.5 text-warning")}>
											{progress.openGaps.length} gap{progress.openGaps.length > 1 ? "s" : ""}
										</span>
									)}
								</div>
							</button>
						);
					})}
				</div>

				{/* Footer legend + zoom controls */}
				<div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between p-2">
					<div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground/75">
						<span>Click any plan to inspect</span>
						<span className="hidden sm:inline">·</span>
						<span className="hidden sm:inline">Solid: {RELATION_LABEL.requires}</span>
						<span className="hidden sm:inline">Dashed: {RELATION_LABEL.bridges} / {RELATION_LABEL.enriches} / {RELATION_LABEL.synthesizes}</span>
					</div>
					<div className="flex gap-1">
						<Hint label="Zoom out" side="bottom">
							<button
								type="button"
								aria-label="Zoom out"
								onClick={() => stepZoom(1 / 1.25)}
								className="pointer-events-auto flex size-7 items-center justify-center rounded-md border border-border/70 bg-card/80 text-muted-foreground backdrop-blur transition-colors hover:bg-accent hover:text-foreground"
							>
								<MinusIcon className="size-3.5" />
							</button>
						</Hint>
						<Hint label="Fit plan to screen" side="bottom">
							<button
								type="button"
								aria-label="Fit plan to screen"
								onClick={fitView}
								data-testid="plan-popup-fit"
								className="pointer-events-auto flex size-7 items-center justify-center rounded-md border border-border/70 bg-card/80 text-muted-foreground backdrop-blur transition-colors hover:bg-accent hover:text-foreground"
							>
								<MaximizeIcon className="size-3.5" />
							</button>
						</Hint>
						<Hint label="Zoom in" side="bottom">
							<button
								type="button"
								aria-label="Zoom in"
								onClick={() => stepZoom(1.25)}
								className="pointer-events-auto flex size-7 items-center justify-center rounded-md border border-border/70 bg-card/80 text-muted-foreground backdrop-blur transition-colors hover:bg-accent hover:text-foreground"
							>
								<PlusIcon className="size-3.5" />
							</button>
						</Hint>
					</div>
				</div>
			</div>
		</div>
	);
}

// ─── Level 2: Micro Plan Manifesto + Interactive Diagram / Seed Blueprint ───

type MicroPlanTab = "graph" | "mastery" | "questions";

function MicroPlanView({
	chatId,
	atlas,
	plan,
	progress,
	planPacing,
	masteryByKey,
	heatmapOn = false,
	messages,
	busy,
	savingDepth,
	onSelectPlan,
	onDepthChange,
	onFocusPlan,
}: {
	chatId: string;
	atlas: CourseAtlas;
	plan: AtlasPlan;
	progress?: DerivedAtlasPlanProgress;
	planPacing?: AtlasPlanPacing;
	masteryByKey: ReadonlyMap<string, MasteryEntityView>;
	/** Fork: memory heatmap — the DAG's nodes in their R(t) colors. */
	heatmapOn?: boolean;
	messages: readonly PopupMessage[];
	busy: boolean;
	savingDepth: boolean;
	onSelectPlan: (planId: string) => void;
	onDepthChange: (depth: PlanDepth) => void;
	onFocusPlan: () => void;
}) {
	const [tab, setTab] = useState<MicroPlanTab>("graph");
	const planEntities = useMemo(() => planMasteryEntitiesOf(chatId, plan, masteryByKey), [chatId, plan, masteryByKey]);
	const { resolvedMode } = useAppearance();
	const nodeHeatmap = useMemo(() => {
		if (!heatmapOn) return undefined;
		const byKey = new Map(planEntities.map((entity) => [entity.key, entity]));
		const heat = new Map<string, { color: string; label?: string }>();
		for (const node of plan.tree?.nodes ?? []) {
			const r = byKey.get(planEntityKey(chatId, node.id))?.freshness?.retrievability ?? null;
			heat.set(node.id, { color: retrievabilityHeatHex(r, resolvedMode), ...(r !== null ? { label: formatRetrievability(r) } : {}) });
		}
		return heat;
	}, [heatmapOn, planEntities, plan.tree, chatId, resolvedMode]);
	const isActive = plan.id === atlas.activePlanId;
	const isSeed = !(plan.tree && plan.tree.nodes.length > 0);
	const unmet = useMemo(() => unmetPrerequisitesOf(atlas, plan.id), [atlas, plan.id]);

	const incoming = useMemo(
		() => atlas.edges.filter((e) => e.to === plan.id).map((e) => ({ edge: e, plan: atlas.plans.find((p) => p.id === e.from) })).filter((x) => x.plan),
		[atlas.edges, atlas.plans, plan.id],
	);
	const outgoing = useMemo(
		() => atlas.edges.filter((e) => e.from === plan.id).map((e) => ({ edge: e, plan: atlas.plans.find((p) => p.id === e.to) })).filter((x) => x.plan),
		[atlas.edges, atlas.plans, plan.id],
	);

	const tree = plan.tree ?? null;
	const statuses = useMemo(
		() => (tree ? derivePlanStatuses(tree, messages as Parameters<typeof derivePlanStatuses>[1]) : null),
		[tree, messages],
	);
	const statusOf = (id: string): PlanNodeStatus => (statuses ? derivedNodeStatus(statuses, id) : "upcoming");
	const layoutHook = usePlanLayout(tree);

	const viewportRef = useRef<HTMLDivElement>(null);
	const [size, setSize] = useState({ w: 0, h: 0 });
	useEffect(() => {
		const el = viewportRef.current;
		if (!el || typeof ResizeObserver === "undefined") return;
		const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
		ro.observe(el);
		return () => ro.disconnect();
	}, [isSeed]);

	const POPUP_PAD = 18;
	const box = useMemo(
		() => (tree ? { w: layoutHook.layout.width + 2 * POPUP_PAD, h: layoutHook.layout.height + 2 * POPUP_PAD } : { w: 0, h: 0 }),
		[tree, layoutHook.layout],
	);
	const fitZoom = useMemo(() => fitZoomFor(box, size), [box, size]);
	const [view, setView] = useState<Viewport>({ x: 0, y: 0, zoom: 1 });
	const userAdjustedRef = useRef(false);
	const atFloor = view.zoom <= fitZoom + 1e-9;
	const [settled, setSettled] = useState(false);

	useEffect(() => {
		userAdjustedRef.current = false;
		setSettled(false);
		setTab("graph");
	}, [plan.id]);
	useEffect(() => {
		if (atFloor) userAdjustedRef.current = false;
	}, [atFloor]);
	useEffect(() => {
		if (userAdjustedRef.current || !size.w || !size.h || !tree) return;
		setView(fitGraphView(box, size, fitZoom));
		const raf = requestAnimationFrame(() => setSettled(true));
		return () => cancelAnimationFrame(raf);
	}, [fitZoom, size, box, tree]);

	useEffect(() => {
		const el = viewportRef.current;
		if (!el || !tree) return;
		const onWheel = (e: WheelEvent) => {
			e.preventDefault();
			const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
			const factor = Math.exp(-dy * 0.0015);
			const rect = el.getBoundingClientRect();
			setView((v) =>
				zoomedGraphView(v, factor, fitZoom, { x: e.clientX - rect.left, y: e.clientY - rect.top }, box, size),
			);
			userAdjustedRef.current = true;
		};
		el.addEventListener("wheel", onWheel, { passive: false });
		return () => el.removeEventListener("wheel", onWheel);
	}, [fitZoom, box, size, tree]);

	const [panning, setPanning] = useState(false);
	const dragRef = useRef<{ px: number; py: number; x: number; y: number; moved: boolean } | null>(null);
	const startDrag = (e: React.PointerEvent<HTMLDivElement>) => {
		if (e.button !== 0 || (e.target as HTMLElement).closest("button") || atFloor) return;
		dragRef.current = { px: e.clientX, py: e.clientY, x: view.x, y: view.y, moved: false };
		setPanning(true);
		e.currentTarget.setPointerCapture(e.pointerId);
	};
	const moveDrag = (e: React.PointerEvent<HTMLDivElement>) => {
		const d = dragRef.current;
		if (!d) return;
		d.moved = true;
		setView((v) => (v.zoom <= fitZoom + 1e-9 ? v : { ...v, x: d.x + (e.clientX - d.px), y: d.y + (e.clientY - d.py) }));
	};
	const endDrag = () => {
		if (dragRef.current?.moved) userAdjustedRef.current = true;
		dragRef.current = null;
		setPanning(false);
	};
	const stepZoom = (factor: number) => {
		userAdjustedRef.current = true;
		setView((v) => zoomedGraphView(v, factor, fitZoom, { x: size.w / 2, y: size.h / 2 }, box, size));
	};
	const fitView = () => {
		userAdjustedRef.current = false;
		if (!size.w || !size.h) return;
		setView(fitGraphView(box, size, fitZoom));
	};

	const markerId = useId().replace(/[^a-zA-Z0-9-]/g, "");

	return (
		<div className="flex min-h-0 flex-1 flex-col gap-2.5">
			{/* Manifesto & direct controls bar */}
			<div className="rounded-xl border border-border/80 bg-card/85 p-3 text-xs">
				<div className="flex flex-wrap items-start gap-3">
					<div className="min-w-0 flex-1 space-y-1">
						<div className="flex flex-wrap items-center gap-1.5">
							<span className={cn("rounded border px-1.5 py-0.5 text-[10px] font-medium", PLAN_KIND_TONE[plan.kind])}>
								{PLAN_KIND_LABEL[plan.kind]}
							</span>
							<span className="rounded border border-border/70 px-1.5 py-0.5 text-[10px] text-muted-foreground">
								{isActive ? "Active" : PLAN_STATUS_LABEL[plan.status]}
							</span>
							{progress?.crystallized && (
								<span className="text-[11px] text-muted-foreground">
									{progress.visitedNodes}/{progress.totalNodes} nodes
									{progress.highestRung ? ` · max rung ${progress.highestRung}` : ""}
								</span>
							)}
						</div>
						<p className="text-xs leading-relaxed text-foreground" data-lh-i18n="off">
							{plan.goal}
						</p>
						{plan.lens && (
							<p className="text-[11px] text-muted-foreground">
								<span>Lens: </span>
								<span data-lh-i18n="off">{plan.lens}</span>
							</p>
						)}
						{plan.sources && plan.sources.length > 0 && (
							<p className="text-[11px] text-muted-foreground">
								<span>Sources: </span>
								<span data-lh-i18n="off">{plan.sources.join(" · ")}</span>
							</p>
						)}
					</div>

					{/* Direct actions: depth selector + Study this plan button */}
					<div className="flex shrink-0 flex-col items-end gap-2">
						<div className="flex items-center gap-1 rounded-lg border border-border/70 bg-background/70 p-0.5">
							{PLAN_DEPTHS.map((d) => (
								<button
									key={d}
									type="button"
									disabled={savingDepth}
									data-testid={`atlas-depth-${d}`}
									onClick={() => onDepthChange(d)}
									className={cn(
										"cursor-pointer rounded-md px-2 py-1 text-[11px] transition-colors",
										plan.depth === d
											? "bg-primary text-primary-foreground font-medium"
											: "text-muted-foreground hover:bg-accent hover:text-foreground",
									)}
								>
									{PLAN_DEPTH_LABEL[d]}
								</button>
							))}
						</div>

						{!isSeed && (
							<button
								type="button"
								data-testid="atlas-oral-defense-button"
								onClick={() => dispatchOpenProtege({ mode: "viva-voce", planId: plan.id, title: plan.title })}
								className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/10 px-3 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-primary/15"
							>
								<span>Oral defense (3m)</span>
							</button>
						)}

						{/* Fork, Wave 3 (docs/wave3-synthesis-and-transfer.md): rebuild this plan's DAG from memory. */}
						{!isSeed && (
							<Link
								href={`/recall?chatId=${encodeURIComponent(chatId)}&planId=${encodeURIComponent(plan.id)}`}
								data-testid="atlas-blank-recall-button"
								title="Rebuild this plan's dependency map from memory, then see what you missed"
								className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-border/70 bg-background/70 px-3 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
							>
								<span>Blank recall</span>
							</Link>
						)}

						{(!isActive || isSeed) && (
							<button
								type="button"
								disabled={busy}
								data-testid="atlas-focus-plan-button"
								onClick={onFocusPlan}
								className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
							>
								<PlayIcon className="size-3.5" aria-hidden="true" />
								<span>{isSeed ? "Crystallize & start" : "Study this plan"}</span>
							</button>
						)}
					</div>
				</div>

				{/* Neighbor boundary chips + non-linear notice + handover */}
				{(incoming.length > 0 || outgoing.length > 0 || unmet.length > 0 || plan.handover) && (
					<div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-border/60 pt-2 text-[11px]">
						{incoming.map(({ edge, plan: dep }) => (
							<button
								key={`in-${edge.from}`}
								type="button"
								onClick={() => onSelectPlan(dep!.id)}
								className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-border/70 bg-background/60 px-2 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
							>
								<span>From:</span>
								<span className="font-medium text-foreground/85" data-lh-i18n="off">{dep!.title}</span>
							</button>
						))}
						{outgoing.map(({ edge, plan: next }) => (
							<button
								key={`out-${edge.to}`}
								type="button"
								onClick={() => onSelectPlan(next!.id)}
								className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-border/70 bg-background/60 px-2 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
							>
								<span>Unlocks:</span>
								<span className="font-medium text-foreground/85" data-lh-i18n="off">{next!.title}</span>
							</button>
						))}
						{unmet.length > 0 && !isActive && (
							<span className="inline-flex items-center gap-1 rounded-full border border-warning/40 bg-warning/10 px-2 py-0.5 text-warning">
								<AlertTriangleIcon className="size-3" aria-hidden="true" />
								<span>Non-linear jump: tutor will check boundary premises</span>
							</span>
						)}
					</div>
				)}

				{plan.handover && (
					<div className="mt-2 rounded-lg border border-border/60 bg-background/50 p-2 text-[11px] text-muted-foreground">
						<div className="font-medium text-foreground/85">Recorded handover</div>
						{plan.handover.solid.length > 0 && (
							<div className="mt-0.5">
								<span className="font-medium">Solid: </span>
								<span data-lh-i18n="off">{plan.handover.solid.join("; ")}</span>
							</div>
						)}
						{plan.handover.fragileGaps.length > 0 && (
							<div className="mt-0.5">
								<span className="font-medium">Fragile: </span>
								<span data-lh-i18n="off">{plan.handover.fragileGaps.join(", ")}</span>
							</div>
						)}
						{plan.handover.clicks.length > 0 && (
							<div className="mt-0.5">
								<span className="font-medium">Clicks: </span>
								<span data-lh-i18n="off">{plan.handover.clicks.join("; ")}</span>
							</div>
						)}
					</div>
				)}
			</div>

			{/* View switcher: Graph | Mastery | Questions */}
			<div className="flex items-center justify-between gap-2">
				<div className="inline-flex items-center gap-1 rounded-lg border border-border/70 bg-card/70 p-0.5 text-xs">
					{(
						[
							{ id: "graph", label: "Graph", icon: GitBranchIcon },
							{ id: "mastery", label: "Mastery", icon: AwardIcon },
							{ id: "questions", label: "Questions", icon: ListChecksIcon },
						] as const
					).map(({ id, label, icon: Icon }) => (
						<button
							key={id}
							type="button"
							data-testid={`atlas-micro-tab-${id}`}
							aria-pressed={tab === id}
							onClick={() => setTab(id)}
							className={cn(
								"inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 transition-colors",
								tab === id ? "bg-primary font-medium text-primary-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground",
							)}
						>
							<Icon className="size-3.5" aria-hidden />
							<span>{label}</span>
						</button>
					))}
				</div>
				{planEntities.length > 0 && tab === "graph" && (
					<div className="hidden sm:block">
						<MasteryStrip entities={planEntities} size="sm" interactive={false} maxItems={12} />
					</div>
				)}
			</div>

			{/* Micro DAG canvas OR Mastery / Questions panels */}
			{tab === "mastery" ? (
				<MicroPlanMasteryPanel entities={planEntities} planPacing={planPacing} />
			) : tab === "questions" ? (
				<MicroPlanQuestionsPanel chatId={chatId} plan={plan} />
			) : tree && tree.nodes.length > 0 ? (
				<div
					ref={viewportRef}
					data-testid="atlas-micro-canvas"
					className={cn(
						"relative min-h-0 flex-1 touch-none overflow-hidden rounded-xl border border-border/80 select-none",
						atFloor ? "cursor-default" : "cursor-grab",
					)}
					onPointerDown={startDrag}
					onPointerMove={moveDrag}
					onPointerUp={endDrag}
					onPointerCancel={endDrag}
				>
					<div
						className="absolute top-0 left-0 origin-top-left"
						style={{
							transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`,
							opacity: settled ? 1 : 0,
							transition: panning || !settled ? "none" : "transform 180ms ease-out, opacity 160ms ease-out",
						}}
					>
						<PlanDiagram
							layout={layoutHook.layout}
							nodes={tree.nodes}
							edges={tree.edges}
							statusOf={statusOf}
							glowId={statuses?.current ?? null}
							markerId={markerId}
							pad={POPUP_PAD}
							naturalSize
							{...(nodeHeatmap ? { nodeHeatmap } : {})}
						/>
					</div>
					{nodeHeatmap && <MemoryHeatmapLegend className="pointer-events-none absolute top-2 left-2 z-10" />}
					<PlanLayoutProbe probe={layoutHook.probe} />
					<div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between p-2">
						<span className="text-xs text-muted-foreground/60">Drag to pan · scroll to zoom</span>
						<div className="flex gap-1">
							<Hint label="Zoom out" side="bottom">
								<button
									type="button"
									aria-label="Zoom out"
									onClick={() => stepZoom(1 / 1.25)}
									className="pointer-events-auto flex size-7 items-center justify-center rounded-md border border-border/70 bg-card/80 text-muted-foreground backdrop-blur transition-colors hover:bg-accent hover:text-foreground"
								>
									<MinusIcon className="size-3.5" />
								</button>
							</Hint>
							<Hint label="Fit plan to screen" side="bottom">
								<button
									type="button"
									aria-label="Fit plan to screen"
									onClick={fitView}
									data-testid="plan-popup-fit"
									className="pointer-events-auto flex size-7 items-center justify-center rounded-md border border-border/70 bg-card/80 text-muted-foreground backdrop-blur transition-colors hover:bg-accent hover:text-foreground"
								>
									<MaximizeIcon className="size-3.5" />
								</button>
							</Hint>
							<Hint label="Zoom in" side="bottom">
								<button
									type="button"
									aria-label="Zoom in"
									onClick={() => stepZoom(1.25)}
									className="pointer-events-auto flex size-7 items-center justify-center rounded-md border border-border/70 bg-card/80 text-muted-foreground backdrop-blur transition-colors hover:bg-accent hover:text-foreground"
								>
									<PlusIcon className="size-3.5" />
								</button>
							</Hint>
						</div>
					</div>
				</div>
			) : (
				<div
					data-testid="atlas-seed-blueprint"
					className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border/80 bg-card/30 p-6 text-center"
				>
					<div className="flex size-10 items-center justify-center rounded-full border border-primary/30 bg-primary/10 text-primary">
						<LayersIcon className="size-5" aria-hidden="true" />
					</div>
					<div className="max-w-md space-y-1">
						<h4 className="text-sm font-medium text-foreground">Seed blueprint</h4>
						<p className="text-xs leading-relaxed text-muted-foreground">
							This plan stays flexible until you reach it. When you start it, the tutor will tailor its dependency map using everything learned in earlier plans.
						</p>
					</div>
					{(plan.prerequisites?.length || plan.closingCriteria) && (
						<div className="mt-1 max-w-md space-y-1 text-left text-xs text-muted-foreground">
							{plan.prerequisites && plan.prerequisites.length > 0 && (
								<div>
									<span className="font-medium text-foreground/85">Entry boundaries: </span>
									<span data-lh-i18n="off">{plan.prerequisites.join("; ")}</span>
								</div>
							)}
							{plan.closingCriteria && (
								<div>
									<span className="font-medium text-foreground/85">Closing criteria: </span>
									<span data-lh-i18n="off">{plan.closingCriteria}</span>
								</div>
							)}
						</div>
					)}
				</div>
			)}
		</div>
	);
}
