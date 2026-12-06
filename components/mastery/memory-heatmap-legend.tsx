"use client";
/**
 * The memory heatmap's scale (fork feature, docs/questions-and-mastery.md):
 * the continuous retrievability R(t) colors shared by the Knowledge Graph
 * and the Atlas, from forgotten (rose) through due (amber, 78%) to fresh
 * (emerald, 90%+), plus the neutral color of topics without evidence.
 */
import { useAppearance } from "@/components/settings/appearance";
import { cn } from "@/lib/utils";
import { HEAT_R_HIGH, HEAT_R_LOW, HEAT_R_MID, retrievabilityHeatHex } from "./helpers";

const GRADIENT_STOPS = [0, HEAT_R_LOW, HEAT_R_MID, HEAT_R_HIGH, 1];

export function MemoryHeatmapLegend({ className }: { className?: string }) {
	const { resolvedMode } = useAppearance();
	const gradient = `linear-gradient(to right, ${GRADIENT_STOPS.map((r) => `${retrievabilityHeatHex(r, resolvedMode)} ${Math.round(r * 100)}%`).join(", ")})`;
	return (
		<div
			data-testid="memory-heatmap-legend"
			className={cn("flex w-56 flex-col gap-1 rounded-xl border bg-card/85 px-3 py-2 text-[11px] text-muted-foreground shadow-lg backdrop-blur", className)}
		>
			<span className="font-medium text-foreground">Memory R(t)</span>
			<span aria-hidden className="h-2 w-full rounded-full" style={{ backgroundImage: gradient }} />
			<span className="relative h-3.5 tabular-nums">
				<span className="absolute left-0">0%</span>
				<span className="absolute -translate-x-1/2" style={{ left: `${HEAT_R_MID * 100}%` }}>78%</span>
				<span className="absolute right-0">100%</span>
			</span>
			<span className="flex items-center gap-1.5">
				<span aria-hidden className="size-2 rounded-full" style={{ backgroundColor: retrievabilityHeatHex(null, resolvedMode) }} />
				No evidence yet · due below 78%, fresh from 90%
			</span>
		</div>
	);
}
