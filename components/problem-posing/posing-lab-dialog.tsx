"use client";
/**
 * The problem-posing lab (fork, Wave 3 — Pillar 3.3,
 * docs/wave3-synthesis-and-transfer.md), opened by "Forge problem" in
 * /questions and from the Mastery drawer: pick a target (a plan node, a
 * proposition, a bank topic) and a format, then either let a model write
 * the constraints (after a token preflight) or bring your own creation
 * straight to the refuter. Iterate until it survives; save it in one click.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeftIcon, HammerIcon } from "lucide-react";
import {
	POSING_KINDS,
	POSING_KIND_LABEL,
	type PosingChallengeRecord,
	type PosingKind,
	type PosingTargetOption,
	type PosingVerdictKind,
} from "@/src/core";
import { HostDialog } from "@/components/host-dialog";
import { useCoalescedRefresh } from "@/components/use-coalesced-refresh";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { STAGE_LABEL } from "@/components/mastery/helpers";
import { cn } from "@/lib/utils";
import { createFreePosingApi, fetchPosingChallenge, fetchPosingOverview, generatePosingApi, posingGeneratePreflightApi, type PosingOverviewResponse } from "./api";
import { PosingWorkbench } from "./posing-workbench";

const KIND_HINT: Record<PosingKind, string> = {
	counterexample: "Build an object that keeps some conditions and breaks a conclusion.",
	distractor: "Craft a tempting wrong answer that catches whoever forgets a hypothesis.",
	break_system: "Find the case that brings down a conjecture, a proof or a design.",
};

const VERDICT_SHORT: Record<PosingVerdictKind, string> = {
	survived: "Survived",
	partial: "Partly holds",
	refuted: "Refuted",
};

const TARGET_KIND_LABEL: Record<PosingTargetOption["kind"], string> = {
	plan: "Plan node",
	graph: "Proposition",
	topic: "Topic",
};

export function PosingLabDialog({ initialTarget = null, onClose }: { initialTarget?: string | null; onClose(): void }) {
	const [overview, setOverview] = useState<PosingOverviewResponse | null>(null);
	const [target, setTarget] = useState<string | null>(initialTarget);
	const [kind, setKind] = useState<PosingKind>("counterexample");
	const [mode, setMode] = useState<"generated" | "free">("generated");
	const [query, setQuery] = useState("");
	const [preflight, setPreflight] = useState<number | null>(null);
	const [challenge, setChallenge] = useState<PosingChallengeRecord | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(async () => {
		try {
			setOverview(await fetchPosingOverview());
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not load problem posing.");
		}
	}, []);
	useEffect(() => {
		void load();
	}, [load]);
	useCoalescedRefresh(["synthesis-changed", "mastery-changed"], load);

	useEffect(() => {
		setPreflight(null);
	}, [target, kind, mode]);

	const targets = useMemo(() => {
		const all = overview?.targets ?? [];
		const needle = query.trim().toLowerCase();
		const filtered = needle ? all.filter((option) => `${option.title} ${option.where}`.toLowerCase().includes(needle)) : all;
		// The preselected target stays visible whatever the search.
		const selected = target ? all.find((option) => option.entityKey === target) : undefined;
		const list = filtered.slice(0, 80);
		return selected && !list.includes(selected) ? [selected, ...list] : list;
	}, [overview, query, target]);

	const run = async (operation: () => Promise<void>) => {
		setBusy(true);
		setError(null);
		try {
			await operation();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Something went wrong.");
		} finally {
			setBusy(false);
		}
	};

	const start = () =>
		run(async () => {
			if (!target) return;
			if (mode === "free") {
				setChallenge(await createFreePosingApi(kind, target));
				return;
			}
			if (preflight === null) {
				setPreflight((await posingGeneratePreflightApi(kind, target)).inputTokensEst);
				return;
			}
			setChallenge(await generatePosingApi(kind, target));
			setPreflight(null);
		});

	const reopen = (id: string) =>
		run(async () => {
			setChallenge(await fetchPosingChallenge(id));
		});

	return (
		<HostDialog
			open
			onClose={() => {
				onClose();
				return "closed";
			}}
			aria-label="Forge a problem"
			backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80" }}
			frame={<div data-testid="posing-lab-dialog" onClick={(event) => event.stopPropagation()} className="mx-4 flex max-h-[90dvh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xl" />}
		>
			<div className="flex items-center justify-between border-b border-border px-5 py-3.5">
				<h2 className="flex items-center gap-2 font-title text-xl">
					<HammerIcon aria-hidden className="size-5 text-primary" /> Forge a problem
				</h2>
				<Button size="sm" variant="ghost" onClick={onClose}>
					Close
				</Button>
			</div>

			<div className="flex flex-col gap-4 overflow-y-auto px-5 py-4 text-sm">
				{challenge ? (
					<>
						<button type="button" onClick={() => setChallenge(null)} className="flex items-center gap-1 self-start text-xs text-muted-foreground hover:text-foreground">
							<ArrowLeftIcon aria-hidden className="size-3.5" /> Another challenge
						</button>
						<div>
							<p className="text-[11px] uppercase tracking-wide text-muted-foreground">{POSING_KIND_LABEL[challenge.spec.kind]}</p>
							<p className="text-base font-medium" data-lh-i18n="off">
								{challenge.spec.title}
							</p>
						</div>
						<PosingWorkbench challenge={challenge} onChallenge={setChallenge} />
					</>
				) : (
					<>
						<p className="text-muted-foreground">You author, a refuter tries to break it. What survives joins your bank as your own question.</p>

						<section className="space-y-2">
							<p className="text-xs font-medium text-muted-foreground">About what</p>
							<Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search a plan node, a proposition or a topic" aria-label="Search targets" data-testid="posing-target-search" />
							<div className="max-h-52 overflow-y-auto rounded-md border border-border" role="listbox" aria-label="Targets">
								{overview === null ? (
									<p className="px-3 py-2 text-xs text-muted-foreground">Loading…</p>
								) : targets.length === 0 ? (
									<p className="px-3 py-2 text-xs text-muted-foreground">Nothing to pose about yet: study a plan, grow the graph or add bank topics first.</p>
								) : (
									targets.map((option) => (
										<button
											key={option.entityKey}
											type="button"
											role="option"
											aria-selected={option.entityKey === target}
											onClick={() => setTarget(option.entityKey)}
											className={cn("flex w-full items-baseline gap-2 px-3 py-1.5 text-left text-xs transition-colors hover:bg-accent", option.entityKey === target && "bg-accent")}
											data-testid="posing-target"
										>
											<span className="min-w-0 flex-1 truncate" data-lh-i18n="off">
												{option.title}
											</span>
											<span className="shrink-0 text-muted-foreground">
												{TARGET_KIND_LABEL[option.kind]} · <span data-lh-i18n="off">{option.where}</span>
												{option.stage ? ` · ${STAGE_LABEL[option.stage as keyof typeof STAGE_LABEL] ?? option.stage}` : ""}
											</span>
										</button>
									))
								)}
							</div>
						</section>

						<section className="space-y-2">
							<p className="text-xs font-medium text-muted-foreground">Format</p>
							<div className="grid gap-2 sm:grid-cols-3">
								{POSING_KINDS.map((value) => (
									<button
										key={value}
										type="button"
										aria-pressed={kind === value}
										onClick={() => setKind(value)}
										className={cn("rounded-md border px-3 py-2 text-left transition-colors", kind === value ? "border-primary bg-primary/5" : "border-border hover:bg-accent")}
										data-testid={`posing-kind-${value}`}
									>
										<span className="block text-xs font-medium">{POSING_KIND_LABEL[value]}</span>
										<span className="block text-[11px] text-muted-foreground">{KIND_HINT[value]}</span>
									</button>
								))}
							</div>
						</section>

						<section className="space-y-2">
							<div role="tablist" className="flex gap-1 rounded-md border border-border bg-muted/30 p-1 text-xs">
								{(
									[
										["generated", "Generate constraints (AI)"],
										["free", "Free mode"],
									] as const
								).map(([value, label]) => (
									<button
										key={value}
										type="button"
										role="tab"
										aria-selected={mode === value}
										onClick={() => setMode(value)}
										className={cn("flex-1 rounded px-2.5 py-1.5 font-medium transition-colors", mode === value ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground")}
									>
										{label}
									</button>
								))}
							</div>
							<p className="text-xs text-muted-foreground">
								{mode === "generated"
									? "A model writes a precise challenge on the target: the conditions to keep and break, or the hypothesis or claim to attack."
									: "Bring your own creation on the target straight to the refuter. Nothing runs until you test it."}
							</p>
							<div className="flex flex-wrap items-center gap-2">
								{preflight !== null && (
									<span className="text-xs">
										About <strong className="tabular-nums">{preflight.toLocaleString()}</strong> input tokens.
									</span>
								)}
								<Button size="sm" disabled={busy || !target} onClick={() => void start()} data-testid="posing-start">
									{mode === "free" ? "Open the challenge" : preflight === null ? "Estimate the cost" : busy ? "Writing the challenge…" : "Generate the challenge"}
								</Button>
								{preflight !== null && (
									<Button size="sm" variant="ghost" disabled={busy} onClick={() => setPreflight(null)}>
										Cancel
									</Button>
								)}
							</div>
						</section>

						{overview && overview.challenges.length > 0 && (
							<section className="space-y-1">
								<p className="text-xs font-medium text-muted-foreground">Recent</p>
								<ul className="divide-y divide-border rounded-md border border-border">
									{overview.challenges.slice(0, 12).map((summary) => (
										<li key={summary.id}>
											<button type="button" onClick={() => void reopen(summary.id)} className="flex w-full items-baseline gap-2 px-3 py-1.5 text-left text-xs hover:bg-accent" data-testid="posing-recent">
												<span className="min-w-0 flex-1 truncate" data-lh-i18n="off">
													{summary.title}
												</span>
												<span className="shrink-0 text-muted-foreground">
													{POSING_KIND_LABEL[summary.kind]}
													{summary.origin === "chat" ? " · from a session" : ""}
													{summary.verdict ? ` · ${VERDICT_SHORT[summary.verdict]}` : " · not tested"}
													{summary.savedQuestionId ? " · saved" : ""}
												</span>
											</button>
										</li>
									))}
								</ul>
							</section>
						)}
					</>
				)}

				{error && (
					<p role="alert" className="text-xs text-destructive">
						{error}
					</p>
				)}
			</div>
		</HostDialog>
	);
}
