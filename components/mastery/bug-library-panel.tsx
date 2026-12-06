"use client";
/**
 * Fork: the Personal Bug Library and the confusable pairs on /mastery
 * (mastery/bugs.ts, docs/questions-and-mastery.md, "Confident misses").
 *
 *  - `BugLibraryPanel` (Diagnosis & trends): the recurring misconceptions
 *    across sessions and courses, with the rules assumed and whether they
 *    are still active, and the pairs of ideas confused, each with a
 *    one-click 3-minute discrimination vaccine.
 *  - `HypercorrectionBanners` (Map): the reconsolidation checks due and the
 *    pairs ready for a vaccine.
 *  - `EntityBugSection` (an entity's drawer): its bugs, its confusions and
 *    its open reconsolidation.
 */
import { BugIcon, Loader2Icon, RotateCcwIcon, ShieldPlusIcon, SplitIcon } from "lucide-react";
import { bugLibraryForEntity, confusablePartnerOf, type BugLibraryView, type ConfusablePairEdge, type PersonalBugEntry } from "@/src/core";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

function shortDay(iso: string | null | undefined): string {
	return iso ? iso.slice(0, 10) : "";
}

function VaccineButton({ pair, onVaccine, busyPairId, compact = false }: { pair: ConfusablePairEdge; onVaccine(pairId: string): void; busyPairId?: string | null; compact?: boolean }) {
	const busy = busyPairId === pair.id;
	return (
		<Button
			size="xs"
			variant={pair.needsVaccine ? "default" : "outline"}
			data-testid="vaccine-button"
			disabled={Boolean(busyPairId)}
			onClick={() => onVaccine(pair.id)}
			title="Six to eight quick items that alternate the two ideas, so the deciding feature stands out."
		>
			{busy ? <Loader2Icon aria-hidden className="size-3.5 animate-spin" /> : <ShieldPlusIcon aria-hidden className="size-3.5" />}
			{compact ? "Vaccine" : "3-min vaccine"}
		</Button>
	);
}

function BugRow({ bug, titleOf, onSelectEntity }: { bug: PersonalBugEntry; titleOf(key: string): string; onSelectEntity?(key: string): void }) {
	const resolved = bug.resolvedAt !== null;
	return (
		<li data-testid="bug-row" className={cn("flex flex-col gap-1 rounded-lg border border-border/70 px-3 py-2 text-xs", resolved && "opacity-70")}>
			<div className="flex flex-wrap items-center gap-2">
				<span data-lh-i18n="off" className="font-mono font-medium text-foreground">
					{bug.slug}
				</span>
				<span className="tabular-nums text-muted-foreground">×{bug.occurrences}</span>
				{bug.overconfidentOccurrences > 0 && <span className="text-[color:var(--lh-warning)]">{bug.overconfidentOccurrences} confident</span>}
				<span
					className={cn(
						"ml-auto rounded-full px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide",
						resolved ? "bg-[color:var(--lh-success)]/15 text-[color:var(--lh-success)]" : "bg-[color:var(--lh-warning)]/15 text-[color:var(--lh-warning)]",
					)}
				>
					{resolved ? "Extinct" : "Active"}
				</span>
			</div>
			{bug.recentAssumedRules.length > 0 && (
				<ul className="flex flex-col gap-0.5 text-muted-foreground">
					{bug.recentAssumedRules.map((rule) => (
						<li key={rule}>
							“<span data-lh-i18n="off">{rule}</span>”
						</li>
					))}
				</ul>
			)}
			<div className="flex flex-wrap items-center gap-1.5">
				<span className="text-muted-foreground">On</span>
				{bug.entityKeys.map((key) => (
					<button key={key} type="button" disabled={!onSelectEntity} onClick={() => onSelectEntity?.(key)} className="rounded-full border border-border px-2 py-0.5 hover:border-foreground/40">
						<span data-lh-i18n="off">{titleOf(key)}</span>
					</button>
				))}
				<span className="ml-auto text-muted-foreground">last {shortDay(bug.lastSeenAt)}</span>
			</div>
		</li>
	);
}

function PairRow({
	pair,
	titleOf,
	onSelectEntity,
	onVaccine,
	busyPairId,
}: {
	pair: ConfusablePairEdge;
	titleOf(key: string): string;
	onSelectEntity?(key: string): void;
	onVaccine?(pairId: string): void;
	busyPairId?: string | null;
}) {
	return (
		<li data-testid="pair-row" className="flex flex-wrap items-center gap-2 rounded-lg border border-border/70 px-3 py-2 text-xs">
			<button type="button" disabled={!onSelectEntity} onClick={() => onSelectEntity?.(pair.entityA)} className="font-medium hover:underline">
				<span data-lh-i18n="off">{titleOf(pair.entityA)}</span>
			</button>
			<span aria-hidden className="text-muted-foreground">↔</span>
			<button type="button" disabled={!onSelectEntity} onClick={() => onSelectEntity?.(pair.entityB)} className="font-medium hover:underline">
				<span data-lh-i18n="off">{titleOf(pair.entityB)}</span>
			</button>
			<span className="tabular-nums text-muted-foreground">{pair.count === 1 ? "confused once" : `confused ${pair.count}×`}</span>
			{pair.lastVaccineAt && <span className="text-muted-foreground">vaccinated {shortDay(pair.lastVaccineAt)}</span>}
			{onVaccine && (
				<span className="ml-auto">
					<VaccineButton pair={pair} onVaccine={onVaccine} {...(busyPairId !== undefined ? { busyPairId } : {})} />
				</span>
			)}
		</li>
	);
}

export function BugLibraryPanel({
	library,
	titleOf,
	onSelectEntity,
	onVaccine,
	busyPairId,
}: {
	library: BugLibraryView;
	titleOf(key: string): string;
	onSelectEntity?(key: string): void;
	onVaccine?(pairId: string): void;
	busyPairId?: string | null;
}) {
	return (
		<section data-testid="bug-library-panel" className="flex flex-col gap-4 rounded-xl border border-border bg-card p-5">
			<div className="flex flex-col gap-1">
				<h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
					<BugIcon aria-hidden className="size-4 text-[color:var(--lh-warning)]" /> Personal Bug Library
				</h2>
				<p className="text-xs text-muted-foreground">
					The wrong rules behind your misses, named in their autopsies, across every course and session. A bug is extinct once the ideas it touched passed both reconsolidation checks.
				</p>
			</div>
			{library.bugs.length === 0 ? (
				<p className="text-xs text-muted-foreground">No bugs named yet. After a sure-and-wrong answer, the autopsy asks which rule you assumed.</p>
			) : (
				<ul className="flex flex-col gap-2">
					{library.bugs.slice(0, 12).map((bug) => (
						<BugRow key={bug.slug} bug={bug} titleOf={titleOf} {...(onSelectEntity ? { onSelectEntity } : {})} />
					))}
				</ul>
			)}
			<div className="flex flex-col gap-1 border-t border-border/60 pt-3">
				<h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
					<SplitIcon aria-hidden className="size-4 text-muted-foreground" /> Confusable pairs
				</h3>
				<p className="text-xs text-muted-foreground">Ideas you took for one another. From two confusions on, a 3-minute vaccine alternates them until the deciding feature stands out.</p>
			</div>
			{library.pairs.length === 0 ? (
				<p className="text-xs text-muted-foreground">No confusions recorded yet.</p>
			) : (
				<ul className="flex flex-col gap-2">
					{library.pairs.slice(0, 12).map((pair) => (
						<PairRow
							key={pair.id}
							pair={pair}
							titleOf={titleOf}
							{...(onSelectEntity ? { onSelectEntity } : {})}
							{...(onVaccine ? { onVaccine } : {})}
							{...(busyPairId !== undefined ? { busyPairId } : {})}
						/>
					))}
				</ul>
			)}
		</section>
	);
}

export function HypercorrectionBanners({
	library,
	titleOf,
	onReconsolidate,
	onVaccine,
	busyAction,
	busyPairId,
}: {
	library: BugLibraryView;
	titleOf(key: string): string;
	onReconsolidate(): void;
	onVaccine(pairId: string): void;
	busyAction?: boolean;
	busyPairId?: string | null;
}) {
	const due = library.reconsolidation.filter((task) => task.status !== "scheduled");
	const scheduled = library.reconsolidation.length - due.length;
	const vaccines = library.pairs.filter((pair) => pair.needsVaccine);
	if (due.length === 0 && scheduled === 0 && vaccines.length === 0) return null;
	return (
		<div className="flex flex-col gap-3">
			{(due.length > 0 || scheduled > 0) && (
				<section data-testid="reconsolidation-queue-banner" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[color:var(--lh-warning)]/40 bg-[color:var(--lh-warning)]/5 px-5 py-3">
					<div className="flex min-w-0 flex-1 flex-col gap-0.5">
						<h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
							<RotateCcwIcon aria-hidden className="size-4 text-[color:var(--lh-warning)]" /> Reconsolidation queue
						</h2>
						<p className="text-xs text-muted-foreground">
							{due.length === 1 ? "1 check due" : `${due.length} checks due`}
							{scheduled > 0 ? (scheduled === 1 ? " · 1 scheduled" : ` · ${scheduled} scheduled`) : ""}
							{due.length > 0 ? (
								<>
									{" · "}
									<span data-lh-i18n="off">{due.slice(0, 3).map((task) => titleOf(task.entityKey)).join(", ")}</span>
								</>
							) : null}
						</p>
					</div>
					{due.length > 0 && (
						<Button size="sm" disabled={busyAction} data-testid="mastery-start-reconsolidation" onClick={onReconsolidate}>
							<RotateCcwIcon aria-hidden className="size-4" /> Start reconsolidation
						</Button>
					)}
				</section>
			)}
			{vaccines.length > 0 && (
				<section data-testid="vaccine-banner" className="flex flex-col gap-2 rounded-xl border border-border bg-card px-5 py-3">
					<h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
						<ShieldPlusIcon aria-hidden className="size-4 text-primary" /> Confusable pairs ready for a 3-min vaccine
					</h2>
					<ul className="flex flex-col gap-1.5">
						{vaccines.slice(0, 3).map((pair) => (
							<PairRow key={pair.id} pair={pair} titleOf={titleOf} onVaccine={onVaccine} {...(busyPairId !== undefined ? { busyPairId } : {})} />
						))}
					</ul>
				</section>
			)}
		</div>
	);
}

export function EntityBugSection({
	library,
	entityKey,
	titleOf,
	onSelectEntity,
	onVaccine,
	busyPairId,
}: {
	library: BugLibraryView;
	entityKey: string;
	titleOf(key: string): string;
	onSelectEntity(key: string): void;
	onVaccine?(pairId: string): void;
	busyPairId?: string | null;
}) {
	const own = bugLibraryForEntity(library, entityKey);
	if (own.bugs.length === 0 && own.pairs.length === 0 && own.tasks.length === 0) return null;
	return (
		<section data-testid="mastery-entity-bugs" className="flex flex-col gap-2">
			<h3 className="text-xs uppercase tracking-wider text-muted-foreground">Bugs and confusions</h3>
			{own.tasks.map((task) => (
				<p key={task.id} className="text-xs text-muted-foreground">
					{task.stage === "window1_short" ? "Reconsolidation: first check" : "Reconsolidation: spaced check"}
					{task.status === "scheduled" ? ` opens ${shortDay(task.opensAt)}` : task.status === "overdue" ? " (overdue)" : " (due)"}
				</p>
			))}
			{own.bugs.length > 0 && (
				<div className="flex flex-wrap gap-1.5">
					{own.bugs.map((bug) => (
						<span
							key={bug.slug}
							title={bug.recentAssumedRules[0] ?? undefined}
							className={cn("rounded-full border border-border px-2 py-0.5 font-mono text-xs", bug.resolvedAt !== null && "opacity-60 line-through")}
						>
							<span data-lh-i18n="off">{bug.slug}</span> ×{bug.occurrences}
						</span>
					))}
				</div>
			)}
			{own.pairs.length > 0 && (
				<ul className="flex flex-col gap-1.5">
					{own.pairs.map((pair) => {
						const partner = confusablePartnerOf(pair, entityKey);
						return (
							<li key={pair.id} className="flex flex-wrap items-center gap-2 text-xs">
								<span className="text-muted-foreground">Confused with</span>
								<button type="button" onClick={() => onSelectEntity(partner)} className="font-medium hover:underline">
									<span data-lh-i18n="off">{titleOf(partner)}</span>
								</button>
								<span className="tabular-nums text-muted-foreground">×{pair.count}</span>
								{onVaccine && (
									<span className="ml-auto">
										<VaccineButton pair={pair} onVaccine={onVaccine} compact {...(busyPairId !== undefined ? { busyPairId } : {})} />
									</span>
								)}
							</li>
						);
					})}
				</ul>
			)}
		</section>
	);
}
