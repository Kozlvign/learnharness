"use client";
/**
 * Fork (docs/questions-and-mastery.md — M5): Mastery badge + question bank
 * shortcut on the Knowledge Graph's proposition detail card.
 *
 * Uses a module-level cache (same pattern as components/proposition-evidence.tsx)
 * so opening a node card has zero layout flash, and revalidates quietly on
 * mount and on `mastery-changed` server events. The same cache feeds the
 * graph's memory heatmap (`useGraphMasteryMap`).
 */
import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";
import { ListChecksIcon, SparklesIcon } from "lucide-react";
import { graphEntityKey, type MasteryEntityView } from "@/src/core";
import { fetchMasteryOverview } from "./api";
import { MasteryStageGlyph } from "./mastery-strip";
import { FLUENCY_LABEL, FRESHNESS_LABEL, STAGE_LABEL, formatFluencyRatio, formatRetrievability } from "./helpers";
import { queryQuestionsApi } from "@/components/questions/api";
import { useServerEvent } from "@/components/server-events";
import { cn } from "@/lib/utils";

type GraphMasteryMap = ReadonlyMap<string, MasteryEntityView>;

let masteryMap: GraphMasteryMap | null = null;
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function loadGraphMastery(): Promise<void> {
	inflight ??= fetchMasteryOverview({ kind: "graph" })
		.then((res) => {
			masteryMap = new Map(res.entities.map((e) => [e.key, e]));
			for (const fn of listeners) fn();
		})
		.catch(() => {})
		.finally(() => {
			inflight = null;
		});
	return inflight;
}

if (typeof window !== "undefined") void loadGraphMastery();

function subscribe(fn: () => void): () => void {
	listeners.add(fn);
	return () => {
		listeners.delete(fn);
	};
}

/** The graph propositions' mastery views by entity key (null until loaded),
 *  kept current on `mastery-changed`. Shared with the proposition badge. */
export function useGraphMasteryMap(enabled = true): GraphMasteryMap | null {
	const map = useSyncExternalStore(subscribe, () => masteryMap, () => null);
	useEffect(() => {
		if (enabled) void loadGraphMastery();
	}, [enabled]);
	useServerEvent("mastery-changed", () => {
		if (enabled) void loadGraphMastery();
	});
	return enabled ? map : null;
}

const countCache = new Map<string, number>();

export function PropositionMasteryBadge({
	nodeId,
	nodeName,
}: {
	nodeId: string;
	nodeName: string;
}) {
	const map = useSyncExternalStore(subscribe, () => masteryMap, () => null);
	const entityKey = graphEntityKey(nodeId);
	const entity = map?.get(entityKey) ?? null;
	const [questionCount, setQuestionCount] = useState<number | null>(() => countCache.get(entityKey) ?? null);

	useEffect(() => {
		void loadGraphMastery();
	}, [nodeId]);

	useServerEvent("mastery-changed", () => {
		void loadGraphMastery();
	});

	useEffect(() => {
		let cancelled = false;
		const cached = countCache.get(entityKey);
		if (cached !== undefined) setQuestionCount(cached);
		queryQuestionsApi({ filter: { links: [entityKey] }, sort: "newest", offset: 0, limit: 1 })
			.then((res) => {
				countCache.set(entityKey, res.total);
				if (!cancelled) setQuestionCount(res.total);
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [entityKey]);

	const hasMastery = entity !== null && (entity.stage !== "not_started" || entity.counts.events > 0);
	const practiceHref = `/questions?link=${encodeURIComponent(entityKey)}`;
	const generateHref = `/questions?generate=${encodeURIComponent(entityKey)}&generateTitle=${encodeURIComponent(nodeName)}`;

	return (
		<div
			data-testid="proposition-mastery-section"
			className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5 text-xs"
		>
			<div className="flex flex-wrap items-center gap-1.5">
				{hasMastery && entity ? (
					<Link
						href="/mastery"
						data-testid="proposition-mastery-badge"
						className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-muted/30 px-2 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:bg-accent"
					>
						<MasteryStageGlyph
							stage={entity.stage}
							size="sm"
							freshnessState={entity.freshness?.state ?? null}
							regressed={Boolean(entity.regressedAt)}
							overconfident={Boolean(entity.overconfidentMissAt)}
						/>
						<span>{STAGE_LABEL[entity.stage]}</span>
						{entity.freshness && entity.freshness.state !== "fresh" && (
							<span
								className={cn(
									entity.freshness.state === "due" ? "text-[color:var(--lh-warning)]" : "text-muted-foreground",
								)}
							>
								· {FRESHNESS_LABEL[entity.freshness.state]}
							</span>
						)}
						{entity.freshness && (
							<span data-testid="proposition-retrievability" className="tabular-nums text-muted-foreground">
								· R {formatRetrievability(entity.freshness.retrievability)}
							</span>
						)}
						{entity.fluency && entity.fluency.state !== "developing" && (
							<span
								data-testid="proposition-fluency"
								className={cn(entity.fluency.state === "labored" ? "text-[color:var(--lh-warning)]" : "text-muted-foreground")}
							>
								· {entity.fluency.state === "labored" ? `Slow ${formatFluencyRatio(entity.fluency.ratio)}` : FLUENCY_LABEL[entity.fluency.state]}
							</span>
						)}
					</Link>
				) : (
					<span className="text-[11px] text-muted-foreground">Not practiced in bank yet</span>
				)}
				{questionCount !== null && questionCount > 0 && (
					<span className="text-[11px] text-muted-foreground">
						· {questionCount} {questionCount === 1 ? "question" : "questions"}
					</span>
				)}
			</div>

			<div className="flex items-center gap-1.5">
				{questionCount !== null && questionCount > 0 ? (
					<Link
						href={practiceHref}
						data-testid="proposition-practice-bank"
						className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs text-foreground transition-colors hover:bg-accent"
					>
						<ListChecksIcon aria-hidden className="size-3.5 text-primary" />
						Practice in bank
					</Link>
				) : (
					<Link
						href={generateHref}
						data-testid="proposition-generate-bank"
						className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs text-foreground transition-colors hover:bg-accent"
					>
						<SparklesIcon aria-hidden className="size-3.5 text-primary" />
						Generate questions
					</Link>
				)}
			</div>
		</div>
	);
}
