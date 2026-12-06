"use client";
/**
 * Khan-inspired Mastery Strip (fork feature, docs/questions-and-mastery.md — M4):
 * one compact visual block per skill/node, carrying:
 *  - Stage fill (not_started → attempted → familiar → proficient → mastered+crown)
 *  - Orthogonal freshness indicator (aging / due dot, never erasing earned stage)
 *    and, when known, a continuous retention bar (R(t), heat-colored)
 *  - Regression / overconfident-miss marker
 *
 * Reusable across `/mastery` and (in M5) Macro/Micro Atlas cards.
 */
import { CrownIcon, StarIcon } from "lucide-react";
import { stageRank, type MasteryEntityView, type MasteryStage } from "@/src/core";
import { useAppearance } from "@/components/settings/appearance";
import { cn } from "@/lib/utils";
import {
	FLUENCY_LABEL,
	FRESHNESS_LABEL,
	STAGE_LABEL,
	formatFluencyRatio,
	formatRetrievability,
	formatShortDate,
	retrievabilityHeatHex,
} from "./helpers";

export function MasteryStageGlyph({
	stage,
	size = "md",
	freshnessState,
	regressed,
	overconfident,
	challengePassed,
	retrievability,
}: {
	stage: MasteryStage;
	size?: "sm" | "md" | "lg";
	freshnessState?: "fresh" | "aging" | "due" | null;
	regressed?: boolean;
	overconfident?: boolean;
	challengePassed?: boolean;
	/** R(t) ∈ [0, 1]: shows a continuous retention bar along the bottom edge. */
	retrievability?: number | null;
}) {
	const { resolvedMode } = useAppearance();
	const dims = size === "sm" ? "size-5" : size === "lg" ? "size-9" : "size-7";
	const crownDims = size === "sm" ? "size-2.5" : size === "lg" ? "size-4" : "size-3.5";

	return (
		<span
			className={cn(
				"relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-[5px] transition-transform",
				dims,
				stage === "not_started" && "border border-border bg-background",
				stage === "attempted" && "border-2 border-[color:var(--lh-warning)] bg-[color:var(--lh-warning)]/10",
				stage === "familiar" && "border border-[color:var(--lh-warning)] bg-background",
				stage === "proficient" && "border border-primary/80 bg-primary/70",
				stage === "mastered" && "border border-primary bg-primary text-primary-foreground",
				freshnessState === "due" && "ring-1 ring-[color:var(--lh-warning)]/80 ring-offset-1 ring-offset-background",
			)}
		>
			{stage === "familiar" && (
				<span aria-hidden className="absolute inset-x-0 bottom-0 h-1/2 bg-[color:var(--lh-warning)]/80" />
			)}
			{stage === "mastered" && <CrownIcon aria-hidden className={crownDims} />}
			{stage === "proficient" && challengePassed && (
				<StarIcon aria-hidden className={cn(crownDims, "text-primary-foreground/90")} />
			)}
			{freshnessState && freshnessState !== "fresh" && (
				<span
					aria-hidden
					className={cn(
						"absolute right-0.5 top-0.5 size-1.5 rounded-full",
						freshnessState === "due" ? "bg-[color:var(--lh-warning)]" : "bg-[color:var(--lh-warning)]/60",
					)}
				/>
			)}
			{(regressed || overconfident) && (
				<span
					aria-hidden
					className="absolute bottom-0.5 left-0.5 size-1.5 rounded-full bg-destructive"
				/>
			)}
			{typeof retrievability === "number" && (
				<span
					aria-hidden
					data-testid="mastery-retention-bar"
					className="absolute bottom-0 left-0 h-0.5"
					style={{ width: `${Math.round(Math.max(0, Math.min(1, retrievability)) * 100)}%`, backgroundColor: retrievabilityHeatHex(retrievability, resolvedMode) }}
				/>
			)}
		</span>
	);
}

function tooltipFor(entity: MasteryEntityView): string {
	const parts: string[] = [entity.title, STAGE_LABEL[entity.stage]];
	if (entity.nextGate?.nextStage && entity.nextGate.progress > 0) {
		parts.push(`${Math.round(entity.nextGate.progress * 100)}% to ${STAGE_LABEL[entity.nextGate.nextStage]}`);
	}
	if (entity.nextGate?.readyToMaster) parts.push("Ready to consolidate");
	if (entity.highestRung) parts.push(`Rung ${entity.highestRung}`);
	if (entity.freshness) {
		if (entity.freshness.state !== "fresh") parts.push(FRESHNESS_LABEL[entity.freshness.state]);
		parts.push(`R ${formatRetrievability(entity.freshness.retrievability)} · S ${Math.round(entity.freshness.stabilityDays)}d`);
	}
	if (entity.fluency && entity.fluency.state !== "developing") {
		parts.push(`${FLUENCY_LABEL[entity.fluency.state]} (${formatFluencyRatio(entity.fluency.ratio)})`);
	}
	if (entity.regressedAt && stageRank(entity.stage) < stageRank(entity.peakStage)) parts.push("Slipped back");
	if (entity.overconfidentMissAt) parts.push("Sure and wrong");
	if (entity.bridgedAlertAt) parts.push("Missed in a linked concept");
	if (entity.leechAt) parts.push(`Flashcard leech ×${entity.leechCount ?? 0}`);
	if (entity.openGaps.length > 0) parts.push(`${entity.openGaps.length} open gap(s)`);
	if (entity.lastGradedAt) parts.push(`Last: ${formatShortDate(entity.lastGradedAt)}`);
	return parts.join(" · ");
}

export function MasteryStrip({
	entities,
	selectedKey,
	size = "md",
	showLabels = false,
	interactive = true,
	maxItems,
	onSelect,
}: {
	entities: readonly MasteryEntityView[];
	selectedKey?: string | null;
	size?: "sm" | "md" | "lg";
	showLabels?: boolean;
	interactive?: boolean;
	maxItems?: number;
	onSelect?(entity: MasteryEntityView): void;
}) {
	if (entities.length === 0) return null;
	const shown = typeof maxItems === "number" && maxItems > 0 ? entities.slice(0, maxItems) : entities;
	const overflow = entities.length - shown.length;
	return (
		<div className="flex flex-wrap items-center gap-1.5" data-testid="mastery-strip">
			{shown.map((entity) => {
				const selected = selectedKey === entity.key;
				const tip = tooltipFor(entity);
				const content = (
					<>
						<MasteryStageGlyph
							stage={entity.stage}
							size={size}
							freshnessState={entity.freshness?.state ?? null}
							regressed={Boolean(entity.regressedAt && stageRank(entity.stage) < stageRank(entity.peakStage))}
							overconfident={Boolean(entity.overconfidentMissAt)}
							challengePassed={entity.kind === "plan" && entity.challengePassed}
							retrievability={entity.freshness?.retrievability ?? null}
						/>
						{showLabels && (
							<span className="flex min-w-0 max-w-44 flex-col">
								<span data-lh-i18n="off" className="truncate text-xs font-medium text-foreground">{entity.title}</span>
								<span className="truncate text-[11px] text-muted-foreground">
									{STAGE_LABEL[entity.stage]}
									{entity.highestRung ? ` · R${entity.highestRung}` : ""}
									{entity.freshness && entity.freshness.state !== "fresh" ? ` · ${FRESHNESS_LABEL[entity.freshness.state]}` : ""}
								{entity.freshness ? ` · R ${formatRetrievability(entity.freshness.retrievability)}` : ""}
								{entity.fluency?.state === "labored" ? ` · Slow ${formatFluencyRatio(entity.fluency.ratio)}` : ""}
								</span>
							</span>
						)}
					</>
				);
				if (!interactive) {
					return (
						<span
							key={entity.key}
							title={tip}
							aria-label={tip}
							data-testid="mastery-block"
							data-stage={entity.stage}
							className="inline-flex items-center"
						>
							{content}
						</span>
					);
				}
				return (
					<button
						key={entity.key}
						type="button"
						title={tip}
						aria-label={tip}
						aria-pressed={selected}
						data-testid="mastery-block"
						data-stage={entity.stage}
						onClick={() => onSelect?.(entity)}
						className={cn(
							"group inline-flex items-center gap-2 rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary",
							showLabels ? "border border-border/70 bg-card/60 px-2 py-1.5 text-left hover:border-foreground/30 hover:bg-accent/40" : "p-0.5 hover:scale-105",
							selected && (showLabels ? "border-primary bg-primary/10" : "ring-2 ring-primary ring-offset-1 ring-offset-background"),
						)}
					>
						{content}
					</button>
				);
			})}
			{overflow > 0 && (
				<span className="text-[10px] font-medium tabular-nums text-muted-foreground">+{overflow}</span>
			)}
		</div>
	);
}

/** Compact legend explaining the 5 stages and orthogonal indicators. */
export function MasteryLegend() {
	const stages: MasteryStage[] = ["not_started", "attempted", "familiar", "proficient", "mastered"];
	return (
		<div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground" data-testid="mastery-legend">
			{stages.map((stage) => (
				<span key={stage} className="inline-flex items-center gap-1.5">
					<MasteryStageGlyph stage={stage} size="sm" />
					<span>{STAGE_LABEL[stage]}</span>
				</span>
			))}
			<span className="inline-flex items-center gap-1.5">
				<span className="size-2 rounded-full bg-[color:var(--lh-warning)]" aria-hidden />
				<span>Needs recheck</span>
			</span>
			<span className="inline-flex items-center gap-1.5">
				<span className="size-2 rounded-full bg-destructive" aria-hidden />
				<span>Slipped / Sure & wrong</span>
			</span>
		</div>
	);
}
