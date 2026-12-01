"use client";

import { ArrowRightIcon, CompassIcon, LayersIcon, SparklesIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import type { AtlasBlockData, AtlasFocusDetails, PlanDepth, PlanKind, PlanLifecycle } from "@/src/core";

export const PLAN_KIND_LABEL: Record<PlanKind, string> = {
	spine: "Spine",
	bridge: "Bridge",
	lens: "Lens",
	satellite: "Satellite",
	synthesis: "Synthesis",
};

export const PLAN_DEPTH_LABEL: Record<PlanDepth, string> = {
	fast: "Fast",
	standard: "Standard",
	rigorous: "Rigorous",
	applied: "Applied",
	exploratory: "Exploratory",
};

export const PLAN_STATUS_LABEL: Record<PlanLifecycle, string> = {
	seed: "Seed",
	active: "In progress",
	paused: "Paused",
	consolidated: "Consolidated",
	optional: "Optional",
};

export const PLAN_KIND_TONE: Record<PlanKind, string> = {
	spine: "border-primary/35 bg-primary/10 text-primary",
	bridge: "border-warning/40 bg-warning/10 text-warning",
	lens: "border-border bg-accent/60 text-foreground",
	satellite: "border-border/80 bg-muted text-muted-foreground",
	synthesis: "border-success/40 bg-success/10 text-success",
};

/** Frozen inline snapshot card rendered in the transcript after `atlas_init` or
 *  structural `atlas_mutate` (`add_plan` / `split_plan` / `merge_plans`). */
export function AtlasBlock({ data, onOpen }: { data: AtlasBlockData; onOpen: (planId?: string) => void }) {
	return (
		<div
			data-testid="atlas-block"
			className="my-3 rounded-xl border border-border/80 bg-card/60 p-3.5 transition-colors hover:border-border"
		>
			<div className="mb-2 flex flex-wrap items-center gap-2">
				<CompassIcon className="size-4 shrink-0 text-primary" aria-hidden="true" />
				<span className="text-sm font-medium text-foreground" data-lh-i18n="off">
					{data.title}
				</span>
				<span className="rounded-full border border-border/70 px-2 py-0.5 text-[11px] text-muted-foreground">
					{data.kind === "created" ? "Multi-plan Atlas" : "Atlas updated"}
				</span>
				<button
					type="button"
					onClick={() => onOpen()}
					className="ml-auto inline-flex cursor-pointer items-center gap-1 rounded-md border border-border/80 px-2 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent"
				>
					<span>Open Atlas</span>
					<ArrowRightIcon className="size-3" aria-hidden="true" />
				</button>
			</div>
			<p className="mb-3 text-xs leading-relaxed text-muted-foreground" data-lh-i18n="off">
				{data.changeSummary ? `${data.changeSummary} — ${data.overview}` : data.overview}
			</p>
			<div className="grid gap-2 sm:grid-cols-2">
				{data.plans.map((plan) => {
					const isActive = plan.id === data.activePlanId;
					return (
						<button
							key={plan.id}
							type="button"
							onClick={() => onOpen(plan.id)}
							className={cn(
								"flex cursor-pointer flex-col gap-1 rounded-lg border px-2.5 py-2 text-left transition-colors hover:bg-accent/50",
								isActive ? "border-primary/60 bg-primary/5" : "border-border/60 bg-background/50",
							)}
						>
							<div className="flex items-center gap-1.5">
								<span
									className={cn(
										"rounded border px-1.5 py-0.5 text-[10px] font-medium",
										PLAN_KIND_TONE[plan.kind],
									)}
								>
									{PLAN_KIND_LABEL[plan.kind]}
								</span>
								<span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground" data-lh-i18n="off">
									{plan.title}
								</span>
								{isActive && (
									<span className="shrink-0 text-[10px] font-medium uppercase tracking-wide text-primary">
										Active
									</span>
								)}
							</div>
							<p className="line-clamp-2 text-[11px] leading-snug text-muted-foreground" data-lh-i18n="off">
								{plan.goal}
							</p>
							<div className="mt-0.5 flex flex-wrap items-center gap-2 text-[10px] text-muted-foreground/80">
								<span>{PLAN_DEPTH_LABEL[plan.depth]}</span>
								<span>·</span>
								<span>{plan.nodeCount > 0 ? `${plan.nodeCount} nodes` : PLAN_STATUS_LABEL[plan.status]}</span>
							</div>
						</button>
					);
				})}
			</div>
		</div>
	);
}

/** Quiet centered transition line when the learner switches plan focus from the Atlas UI. */
export function AtlasFocusDivider({ data }: { data: AtlasFocusDetails }) {
	return (
		<div
			data-testid="atlas-focus-divider"
			className="my-3 flex items-center justify-center gap-2 text-center text-[11px] uppercase tracking-wider text-muted-foreground/80"
		>
			<LayersIcon className="size-3 text-primary/80" aria-hidden="true" />
			<span>Plan focus</span>
			<span>·</span>
			<span className="font-medium normal-case tracking-normal text-foreground/85" data-lh-i18n="off">
				{data.planTitle}
			</span>
			{data.isSeed && (
				<>
					<span>·</span>
					<span className="inline-flex items-center gap-1 normal-case tracking-normal text-primary/90">
						<SparklesIcon className="size-3" aria-hidden="true" />
						<span>Seed</span>
					</span>
				</>
			)}
		</div>
	);
}
