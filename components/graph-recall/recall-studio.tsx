"use client";
/**
 * The blank-canvas recall studio (fork, Wave 3 — Pillar 3.1,
 * docs/wave3-synthesis-and-transfer.md): pick a graph cluster or a course
 * plan and a level, rebuild it from closed memory on the canvas, then read
 * the causal diff. Mounted by /recall and by the Synthesis hub's recall tab.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeftIcon, HistoryIcon, NetworkIcon, RouteIcon, SnowflakeIcon } from "lucide-react";
import { recallTargetKey, type RecallLevel, type RecallSessionView, type RecallTargetSpec } from "@/src/core";
import { useCoalescedRefresh } from "@/components/use-coalesced-refresh";
import { announceStudyBoundary } from "@/components/neuro-pacing/boundary";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { fetchRecallSession, fetchRecallTargets, prepareRecallApi, submitRecallApi, type RecallTargetOption, type RecallTargetsResponse } from "./api";
import { flowToSubmission, initialRecallFlow, recallSubmitBlocker, reviewRecallFlow, type RecallFlow } from "./canvas-model";
import { RecallCanvas } from "./recall-canvas";
import { RecallDiffPanel } from "./recall-diff-panel";

export const RECALL_LEVEL_INFO: Readonly<Record<RecallLevel, { name: string; detail: string }>> = {
	1: { name: "Skeleton wiring", detail: "The ideas are given loose. Wire the arguments, grouping joint premises with ∧." },
	2: { name: "Bridge discovery", detail: "Only the foundations and the conclusions are given. Recall the 2–3 bridging ideas in between." },
	3: { name: "Cold blank canvas", detail: "Only the title. Rebuild the generators and how they connect." },
};

export interface RecallStudioProps {
	/** A deep link's target (`/recall?source=…`, `/recall?chatId=…&planId=…`). */
	initialTarget?: RecallTargetSpec | null;
	initialLevel?: RecallLevel | null;
	/** Reopen a session (`/recall?session=…`). */
	initialSessionId?: string | null;
}

type Stage = { kind: "pick" } | { kind: "canvas"; session: RecallSessionView; startedAt: number } | { kind: "review"; session: RecallSessionView };

function sameTarget(a: RecallTargetSpec, b: RecallTargetSpec): boolean {
	return recallTargetKey(a) === recallTargetKey(b);
}

function TargetCard({ option, selected, onSelect }: { option: RecallTargetOption; selected: boolean; onSelect(): void }) {
	return (
		<button
			type="button"
			onClick={onSelect}
			aria-pressed={selected}
			data-testid="recall-target"
			className={cn(
				"flex w-full flex-col gap-1 rounded-lg border px-3 py-2 text-left text-xs transition-colors",
				selected ? "border-primary bg-accent" : "border-border hover:bg-accent/50",
			)}
		>
			<span className="flex items-center gap-2">
				<span className="min-w-0 flex-1 truncate text-sm font-medium" title={option.title}>
					{option.title}
				</span>
				{option.coldCheckpoint && (
					<span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-primary/40 px-1.5 py-0.5 text-[10px] text-primary" title="A cold blank canvas is due">
						<SnowflakeIcon className="size-3" /> {option.coldCheckpoint}
					</span>
				)}
			</span>
			{option.subtitle && <span className="truncate text-muted-foreground">{option.subtitle}</span>}
			<span className="text-muted-foreground tabular-nums">
				{option.nodeCount} ideas · {option.argumentCount} arguments{option.jointCount > 0 ? ` · ${option.jointCount} joint` : ""}
				{option.lastScore !== undefined ? ` · last ${option.lastScore}/100 (level ${option.lastLevel})` : ""}
			</span>
		</button>
	);
}

export function RecallStudio({ initialTarget = null, initialLevel = null, initialSessionId = null }: RecallStudioProps) {
	const [targets, setTargets] = useState<RecallTargetsResponse | null>(null);
	const [selected, setSelected] = useState<RecallTargetSpec | null>(initialTarget);
	const [level, setLevel] = useState<RecallLevel>(initialLevel ?? 1);
	const [stage, setStage] = useState<Stage>({ kind: "pick" });
	const [flow, setFlow] = useState<RecallFlow>({ nodes: [], edges: [] });
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [showHint, setShowHint] = useState(false);
	const levelTouched = useRef(initialLevel !== null);

	const loadTargets = useCallback(async () => {
		try {
			setTargets(await fetchRecallTargets());
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not load what to rebuild.");
		}
	}, []);

	useEffect(() => {
		void loadTargets();
	}, [loadTargets]);
	useCoalescedRefresh(["synthesis-changed", "sources-changed", "chats-changed"], loadTargets);

	const openSession = useCallback((session: RecallSessionView) => {
		setError(null);
		setShowHint(false);
		if (session.submittedAt && session.diff) {
			setFlow(reviewRecallFlow(session));
			setStage({ kind: "review", session });
		} else {
			setFlow(initialRecallFlow(session.challenge));
			setStage({ kind: "canvas", session, startedAt: Date.now() });
		}
	}, []);

	useEffect(() => {
		if (!initialSessionId) return;
		fetchRecallSession(initialSessionId)
			.then((res) => openSession(res.session))
			.catch((err) => setError(err instanceof Error ? err.message : "Could not load that reconstruction."));
	}, [initialSessionId, openSession]);

	const options = useMemo(() => [...(targets?.clusters ?? []), ...(targets?.plans ?? [])], [targets]);
	const selectedOption = selected ? options.find((option) => sameTarget(option.target, selected)) : undefined;

	// A due cold checkpoint suggests level 3 unless a level was chosen.
	useEffect(() => {
		if (!levelTouched.current && selectedOption?.coldCheckpoint) setLevel(3);
	}, [selectedOption]);

	const start = async (target: RecallTargetSpec, chosen: RecallLevel) => {
		setBusy(true);
		setError(null);
		try {
			const res = await prepareRecallApi(target, chosen);
			setLevel(chosen);
			openSession(res.session);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not prepare the challenge.");
		} finally {
			setBusy(false);
		}
	};

	const submit = async () => {
		if (stage.kind !== "canvas") return;
		setBusy(true);
		setError(null);
		try {
			const res = await submitRecallApi(stage.session.id, flowToSubmission(flow, Date.now() - stage.startedAt));
			openSession(res.session);
			announceStudyBoundary("recall");
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not grade the reconstruction.");
		} finally {
			setBusy(false);
		}
	};

	const backToPick = () => {
		setStage({ kind: "pick" });
		setError(null);
		void loadTargets();
	};

	if (stage.kind === "canvas" || stage.kind === "review") {
		const session = stage.session;
		const blocker = stage.kind === "canvas" ? recallSubmitBlocker(flow) : null;
		return (
			<div data-testid="recall-studio" className="flex min-h-0 flex-1 flex-col gap-3">
				<div className="flex flex-wrap items-center gap-2">
					<Button size="sm" variant="ghost" onClick={backToPick} aria-label="Back to the list">
						<ArrowLeftIcon className="size-4" />
					</Button>
					<div className="min-w-0 flex-1">
						<h2 className="truncate text-base font-medium" title={session.title}>
							{session.title}
						</h2>
						<p className="text-xs text-muted-foreground">
							Level {session.level} · {RECALL_LEVEL_INFO[session.level].name}
							{stage.kind === "canvas" ? ` — ${RECALL_LEVEL_INFO[session.level].detail}` : ""}
						</p>
					</div>
					{stage.kind === "canvas" && session.challenge.generatorCountHint !== undefined && (
						<Button size="xs" variant="ghost" onClick={() => setShowHint((value) => !value)} aria-pressed={showHint}>
							{showHint ? `The piece has ${session.challenge.generatorCountHint} ideas` : "Hint: how many ideas?"}
						</Button>
					)}
					{stage.kind === "canvas" && (
						<Button size="sm" disabled={busy || blocker !== null} title={blocker ?? undefined} onClick={() => void submit()} data-testid="recall-submit">
							{busy ? "Grading…" : "Submit reconstruction"}
						</Button>
					)}
				</div>
				{stage.kind === "canvas" && blocker && <p className="text-xs text-muted-foreground">{blocker}</p>}
				{error && (
					<p role="alert" className="text-xs text-destructive">
						{error}
					</p>
				)}
				<div className={cn("grid min-h-0 flex-1 gap-4", stage.kind === "review" && "lg:grid-cols-[minmax(0,1fr)_340px]")}>
					<RecallCanvas key={`${session.id}:${stage.kind}`} flow={flow} {...(stage.kind === "canvas" ? { onFlow: setFlow } : {})} level={session.level} className="min-h-[520px]" />
					{stage.kind === "review" && (
						<RecallDiffPanel
							session={session}
							busy={busy}
							onSession={(next) => openSession(next)}
							onRetry={(next) => void start(session.target, next)}
							onPickAnother={backToPick}
						/>
					)}
				</div>
			</div>
		);
	}

	return (
		<div data-testid="recall-studio" className="flex flex-col gap-5">
			<p className="max-w-3xl text-sm text-muted-foreground">
				Rebuild a piece of what you know from closed memory, then compare it with the real structure. Arrows go from premises to what they imply; ideas that only work together
				meet in an ∧. Nothing is shown before you submit.
			</p>
			{error && (
				<p role="alert" className="text-xs text-destructive">
					{error}
				</p>
			)}
			{selected && targets && !selectedOption && (
				<p role="status" className="text-xs text-muted-foreground">
					That piece cannot be rebuilt yet: it needs at least a few ideas linked by reasoning chains.
				</p>
			)}
			<div className="grid gap-5 lg:grid-cols-2">
				<section>
					<h2 className="mb-2 flex items-center gap-2 text-sm font-medium">
						<NetworkIcon className="size-4 text-muted-foreground" /> Knowledge graph clusters
					</h2>
					{!targets ? (
						<p className="text-xs text-muted-foreground">Loading…</p>
					) : targets.clusters.length === 0 ? (
						<p className="text-xs text-muted-foreground">No cluster with reasoning chains yet. Clusters form as your knowledge graph grows.</p>
					) : (
						<div className="space-y-2">
							{targets.clusters.map((option) => (
								<TargetCard key={option.targetKey} option={option} selected={Boolean(selected && sameTarget(option.target, selected))} onSelect={() => setSelected(option.target)} />
							))}
						</div>
					)}
				</section>
				<section>
					<h2 className="mb-2 flex items-center gap-2 text-sm font-medium">
						<RouteIcon className="size-4 text-muted-foreground" /> Course plans
					</h2>
					{!targets ? (
						<p className="text-xs text-muted-foreground">Loading…</p>
					) : targets.plans.length === 0 ? (
						<p className="text-xs text-muted-foreground">No crystallized plan yet. A course's plan appears here once it has a dependency tree.</p>
					) : (
						<div className="space-y-2">
							{targets.plans.map((option) => (
								<TargetCard key={option.targetKey} option={option} selected={Boolean(selected && sameTarget(option.target, selected))} onSelect={() => setSelected(option.target)} />
							))}
						</div>
					)}
				</section>
			</div>

			<section className="rounded-lg border border-border p-3">
				<div role="radiogroup" aria-label="Level" className="grid gap-2 sm:grid-cols-3">
					{([1, 2, 3] as const).map((value) => (
						<button
							key={value}
							type="button"
							role="radio"
							aria-checked={level === value}
							data-testid={`recall-level-${value}`}
							onClick={() => {
								levelTouched.current = true;
								setLevel(value);
							}}
							className={cn("rounded-md border px-3 py-2 text-left text-xs", level === value ? "border-primary bg-accent" : "border-border hover:bg-accent/50")}
						>
							<span className="block text-sm font-medium">
								{value}. {RECALL_LEVEL_INFO[value].name}
							</span>
							<span className="text-muted-foreground">{RECALL_LEVEL_INFO[value].detail}</span>
						</button>
					))}
				</div>
				<div className="mt-3 flex items-center justify-end gap-2">
					{selectedOption && <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{selectedOption.title}</span>}
					<Button size="sm" disabled={busy || !selectedOption} onClick={() => selectedOption && void start(selectedOption.target, level)} data-testid="recall-start">
						{busy ? "Preparing…" : "Start"}
					</Button>
				</div>
			</section>

			{targets && targets.recent.length > 0 && (
				<section>
					<h2 className="mb-2 flex items-center gap-2 text-sm font-medium">
						<HistoryIcon className="size-4 text-muted-foreground" /> Recent reconstructions
					</h2>
					<ul className="divide-y divide-border rounded-lg border border-border text-xs">
						{targets.recent.map((summary) => (
							<li key={summary.id}>
								<button
									type="button"
									className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-accent/50"
									onClick={() =>
										void fetchRecallSession(summary.id)
											.then((res) => openSession(res.session))
											.catch((err) => setError(err instanceof Error ? err.message : "Could not load that reconstruction."))
									}
								>
									<span className="min-w-0 flex-1 truncate">{summary.title}</span>
									<span className="text-muted-foreground">Level {summary.level}</span>
									<span className="w-16 text-right tabular-nums">{summary.score !== undefined ? `${summary.score}/100` : "unfinished"}</span>
									<span className="w-24 text-right text-muted-foreground tabular-nums">{new Date(summary.createdAt).toLocaleDateString()}</span>
								</button>
							</li>
						))}
					</ul>
				</section>
			)}
		</div>
	);
}
