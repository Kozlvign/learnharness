"use client";

import { kstNodesWith, type KstFrontierNode, type KstFrontierSummary, type KstStatus } from "@/src/core";

/**
 * The adaptive probe's knowledge-space map (fork, Wave 2 —
 * docs/deep-rigor.md, KST), inside the probe-done card: the bands the
 * teacher plans from (held, outer fringe, still to verify) and a small
 * layered view of the prerequisite map, roots first.
 */

const STATUS_CHIP: Record<KstStatus, string> = {
	held: "border-success/40 bg-success/10 text-success",
	outer_fringe: "border-primary/40 bg-primary/10 text-primary",
	unverified: "border-warning/40 bg-warning/10 text-warning",
	not_held: "border-border bg-muted/40 text-muted-foreground",
};

const BANDS: Array<{ status: KstStatus; label: string; hint: string }> = [
	{ status: "held", label: "Held", hint: "Solid — the lesson builds on it." },
	{ status: "outer_fringe", label: "Outer fringe", hint: "Ready to learn — where the path starts." },
	{ status: "unverified", label: "To verify before moving on", hint: "Still uncertain — checked before what depends on it." },
];

/** The collapsed card's badge line. */
export function kstBadgeText(summary: KstFrontierSummary): string {
	return `KST · ${summary.questions} questions · −${summary.entropyReductionPct}% entropy`;
}

function Chip({ node, testId }: { node: KstFrontierNode; testId?: string }) {
	return (
		<span
			data-testid={testId}
			data-status={node.status}
			title={`P ≈ ${Math.round(node.probability * 100)}%`}
			className={`inline-flex max-w-full items-center gap-1 truncate rounded-full border px-2 py-0.5 text-xs ${STATUS_CHIP[node.status]}`}
		>
			<span className="truncate">{node.title}</span>
		</span>
	);
}

export function KstFrontierMap({ summary }: { summary: KstFrontierSummary }) {
	const layers: KstFrontierNode[][] = [];
	for (const node of summary.nodes) (layers[node.layer] ??= []).push(node);
	return (
		<section data-testid="kst-frontier-map" className="flex flex-col gap-3 px-3 py-3">
			<div className="flex flex-wrap items-baseline justify-between gap-2">
				<h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Frontier found (KST)</h4>
				<span className="text-xs text-muted-foreground/80">{kstBadgeText(summary)}</span>
			</div>
			{BANDS.map(({ status, label, hint }) => {
				const nodes = kstNodesWith(summary, status);
				if (nodes.length === 0) return null;
				return (
					<div key={status} data-testid={`kst-band-${status}`} className="flex flex-col gap-1">
						<div className="flex flex-wrap items-baseline gap-x-2">
							<span className="text-sm font-medium text-foreground">{label}</span>
							<span className="text-xs text-muted-foreground">{hint}</span>
						</div>
						<div className="flex flex-wrap gap-1.5">
							{nodes.map((node) => <Chip key={node.id} node={node} />)}
						</div>
					</div>
				);
			})}
			<div data-testid="kst-layers" className="flex flex-col gap-1 border-t border-border/60 pt-2" aria-label="Prerequisite map by layer">
				{layers.map((layer, i) => layer && (
					<div key={i} className="flex min-w-0 items-start gap-2">
						<span className="w-7 shrink-0 pt-0.5 text-[10px] tabular-nums text-muted-foreground/70">{`L${i}`}</span>
						<div className="flex min-w-0 flex-wrap gap-1">
							{layer.map((node) => <Chip key={node.id} node={node} testId={`kst-node-${node.id}`} />)}
						</div>
					</div>
				))}
			</div>
		</section>
	);
}
