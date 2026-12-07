"use client";
/**
 * The Synthesis hub, /synthesis (fork, Wave 3 — Pillars 3.1 & 3.2,
 * docs/wave3-synthesis-and-transfer.md):
 *
 *  - Cross-Course Bridges & Chimeras (`?tab=bridges`): passive 0-token
 *    eligibility alert, configurable scan token cap, on-demand preflight +
 *    isomorphism scan, inverted mapping cards, and chimera problems;
 *  - Capstones Rung 6+ (`?tab=capstones`): authentic 45–90 min projects with
 *    falsifiable rubrics and optional Wave 2 Oral Defense soft hook;
 *  - Blank-Canvas Recall (`?tab=recall`): embeds the same RecallStudio used
 *    by /recall.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { AwardIcon, GitCompareArrowsIcon, NetworkIcon, SparklesIcon, WaypointsIcon } from "lucide-react";
import {
	SCAN_TOKEN_CAP_MAX,
	SCAN_TOKEN_CAP_MIN,
	type SynthesisTab,
} from "@/src/core";
import { RecallStudio, type RecallStudioProps } from "@/components/graph-recall/recall-studio";
import { TopBar } from "@/components/top-bar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useCoalescedRefresh } from "@/components/use-coalesced-refresh";
import { cn } from "@/lib/utils";
import {
	fetchSynthesisOverview,
	saveSynthesisSettingsApi,
	scanApi,
	scanPreflightApi,
	type ScanPreflightResponse,
	type SynthesisOverviewResponse,
} from "./api";
import { CapstonePanel } from "./capstone-panel";
import { ChimeraPanel } from "./chimera-panel";
import { IsomorphismCard } from "./isomorphism-card";

const TABS: ReadonlyArray<{ id: SynthesisTab; label: string; icon: typeof GitCompareArrowsIcon }> = [
	{ id: "bridges", label: "Cross-course & Chimeras", icon: GitCompareArrowsIcon },
	{ id: "capstones", label: "Capstones (Rung 6+)", icon: AwardIcon },
	{ id: "recall", label: "Blank recall", icon: NetworkIcon },
];

export interface SynthesisScreenProps {
	initialTab?: SynthesisTab;
	initialChatId?: string | null;
	recallProps?: RecallStudioProps;
}

export function SynthesisScreen({ initialTab = "bridges", initialChatId = null, recallProps }: SynthesisScreenProps) {
	const router = useRouter();
	const [tab, setTab] = useState<SynthesisTab>(initialTab);
	const [overview, setOverview] = useState<SynthesisOverviewResponse | null>(null);
	const [loadError, setLoadError] = useState<string | null>(null);

	const [courseA, setCourseA] = useState("");
	const [courseB, setCourseB] = useState("");
	const [tokenCapInput, setTokenCapInput] = useState("");
	const [savingCap, setSavingCap] = useState(false);
	const [preflight, setPreflight] = useState<ScanPreflightResponse | null>(null);
	const [scanBusy, setScanBusy] = useState(false);
	const [scanError, setScanError] = useState<string | null>(null);

	const load = useCallback(async () => {
		try {
			const data = await fetchSynthesisOverview();
			setOverview(data);
			setTokenCapInput(String(data.settings.scanTokenCap));
			setLoadError(null);
			setCourseA((prev) => {
				if (prev && data.courses.some((c) => c.course.id === prev)) return prev;
				if (initialChatId && data.courses.some((c) => c.course.id === initialChatId)) return initialChatId;
				return data.eligiblePairs[0]?.a.id ?? data.courses[0]?.course.id ?? "";
			});
			setCourseB((prev) => {
				if (prev && data.courses.some((c) => c.course.id === prev)) return prev;
				return data.eligiblePairs[0]?.b.id ?? data.courses[1]?.course.id ?? "";
			});
		} catch (err) {
			setLoadError(err instanceof Error ? err.message : "Could not load the synthesis hub.");
		}
	}, [initialChatId]);

	useEffect(() => {
		void load();
	}, [load]);

	useCoalescedRefresh(["synthesis-changed", "mastery-changed"], () => void load());

	const switchTab = (next: SynthesisTab) => {
		setTab(next);
		const url = next === "bridges" ? "/synthesis" : `/synthesis?tab=${next}`;
		router.replace(url, { scroll: false });
	};

	const chimerasByBridge = useMemo(() => {
		const map = new Map<string, SynthesisOverviewResponse["chimeras"]>();
		for (const chimera of overview?.chimeras ?? []) {
			const list = map.get(chimera.bridgeId);
			if (list) list.push(chimera);
			else map.set(chimera.bridgeId, [chimera]);
		}
		return map;
	}, [overview?.chimeras]);

	const handleSaveCap = async () => {
		const parsed = Number(tokenCapInput);
		if (!Number.isFinite(parsed)) return;
		setSavingCap(true);
		setScanError(null);
		try {
			const saved = await saveSynthesisSettingsApi({ scanTokenCap: Math.round(parsed) });
			setTokenCapInput(String(saved.scanTokenCap));
			setPreflight(null);
			await load();
		} catch (err) {
			setScanError(err instanceof Error ? err.message : "Could not save token cap.");
		} finally {
			setSavingCap(false);
		}
	};

	const handleScanStep = async () => {
		if (!courseA || !courseB || courseA === courseB) {
			setScanError("Pick two different courses to compare.");
			return;
		}
		setScanBusy(true);
		setScanError(null);
		try {
			if (!preflight) {
				setPreflight(await scanPreflightApi(courseA, courseB));
				return;
			}
			await scanApi(courseA, courseB);
			setPreflight(null);
			await load();
		} catch (err) {
			setScanError(err instanceof Error ? err.message : "The scan could not be completed.");
		} finally {
			setScanBusy(false);
		}
	};

	return (
		<div className="flex h-dvh min-w-0 flex-col" data-testid="synthesis-screen">
			<TopBar>
				<h1 data-plugin-chrome-title className="flex min-w-0 items-center gap-2 truncate font-title text-3xl tracking-tight">
					<WaypointsIcon aria-hidden className="size-6 shrink-0 text-primary" />
					<span className="truncate">Synthesis</span>
				</h1>
				<div className="min-w-4 flex-1" aria-hidden="true" />
				<nav aria-label="Synthesis views" className="lh-no-drag flex items-center gap-1 rounded-lg border border-border bg-card/80 p-0.5">
					{TABS.map(({ id, label, icon: Icon }) => (
						<button
							key={id}
							type="button"
							onClick={() => switchTab(id)}
							aria-current={tab === id ? "page" : undefined}
							data-testid={`synthesis-tab-${id}`}
							className={cn(
								"inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
								tab === id ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
							)}
						>
							<Icon aria-hidden className="size-3.5" />
							<span>{label}</span>
						</button>
					))}
				</nav>
			</TopBar>

			<main className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 py-5">
				<div className="mx-auto flex w-full max-w-6xl min-h-0 flex-1 flex-col">
					{loadError && (
						<p role="alert" className="mb-4 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
							{loadError}
						</p>
					)}

					{tab === "recall" && <RecallStudio {...(recallProps ?? {})} />}

					{tab === "capstones" && (
						<CapstonePanel
							eligible={overview?.capstoneEligibility ?? []}
							capstones={overview?.capstones ?? []}
							oralDefenseAvailable={overview?.oralDefenseAvailable ?? false}
							initialChatId={initialChatId}
							onChanged={() => void load()}
						/>
					)}

					{tab === "bridges" && (
						<div className="space-y-5" data-testid="bridges-tab">
							{/* Passive 0-token eligibility banner */}
							{overview && (overview.eligiblePairs.length > 0 || overview.capstoneEligibility.length > 0) && (
								<div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/30 bg-primary/5 px-4 py-2.5 text-xs" data-testid="synthesis-passive-alert">
									<span className="text-foreground">
										{overview.eligiblePairs.length > 0 && (
											<>
												<strong className="tabular-nums">{overview.eligiblePairs.length}</strong>{" "}
												{overview.eligiblePairs.length === 1 ? "course pair is" : "course pairs are"} ready for an isomorphism scan.
											</>
										)}
										{overview.eligiblePairs.length > 0 && overview.capstoneEligibility.length > 0 && " "}
										{overview.capstoneEligibility.length > 0 && (
											<>
												<strong className="tabular-nums">{overview.capstoneEligibility.length}</strong>{" "}
												{overview.capstoneEligibility.length === 1 ? "course scope is" : "course scopes are"} ready for a Rung 6+ capstone.
											</>
										)}
									</span>
									{overview.capstoneEligibility.length > 0 && (
										<Button size="sm" variant="outline" onClick={() => switchTab("capstones")}>
											Open Capstones
										</Button>
									)}
								</div>
							)}

							{/* On-demand isomorphism scanner with token cap & preflight */}
							<section className="space-y-3 rounded-xl border border-border bg-card p-4">
								<div className="space-y-1">
									<h2 className="text-sm font-semibold">Cross-course isomorphism scan</h2>
									<p className="text-xs text-muted-foreground">
										Compares central propositions and goals across two courses (never raw transcripts) to find shared structural generators and where the analogy breaks. Zero tokens run until you confirm after preflight.
									</p>
								</div>

								{overview && overview.courses.length < 2 ? (
									<p className="text-xs text-muted-foreground">
										Study at least two courses (with {overview.minFamiliar}+ familiar ideas each) to scan for cross-course isomorphisms.
									</p>
								) : (
									<div className="space-y-3">
										{overview && overview.eligiblePairs.length > 0 && (
											<div className="flex flex-wrap items-center gap-1.5">
												<span className="text-[11px] text-muted-foreground">Suggested pairs:</span>
												{overview.eligiblePairs.slice(0, 4).map((pair) => (
													<button
														key={`${pair.a.id}|${pair.b.id}`}
														type="button"
														onClick={() => {
															setCourseA(pair.a.id);
															setCourseB(pair.b.id);
															setPreflight(null);
														}}
														className="cursor-pointer rounded-full border border-border bg-muted/40 px-2.5 py-0.5 text-[11px] text-foreground transition-colors hover:bg-accent"
														data-lh-i18n="off"
													>
														{pair.a.title} ↔ {pair.b.title}
													</button>
												))}
											</div>
										)}

										<div className="grid gap-2 sm:grid-cols-2">
											<label className="space-y-1 text-xs">
												<span className="text-muted-foreground">Course A (generator source)</span>
												<select
													value={courseA}
													onChange={(event) => {
														setCourseA(event.target.value);
														setPreflight(null);
													}}
													className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs"
													data-testid="scan-course-a"
												>
													{(overview?.courses ?? []).map((entry) => (
														<option key={entry.course.id} value={entry.course.id}>
															{entry.course.title} ({entry.familiarCount} familiar)
														</option>
													))}
												</select>
											</label>
											<label className="space-y-1 text-xs">
												<span className="text-muted-foreground">Course B (target domain)</span>
												<select
													value={courseB}
													onChange={(event) => {
														setCourseB(event.target.value);
														setPreflight(null);
													}}
													className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs"
													data-testid="scan-course-b"
												>
													{(overview?.courses ?? []).map((entry) => (
														<option key={entry.course.id} value={entry.course.id}>
															{entry.course.title} ({entry.familiarCount} familiar)
														</option>
													))}
												</select>
											</label>
										</div>

										<div className="flex flex-wrap items-center gap-2">
											{preflight && (
												<span className="text-xs" data-testid="scan-preflight-summary">
													About <strong className="tabular-nums">{preflight.inputTokensEst.toLocaleString()}</strong> / {preflight.cap.toLocaleString()} input tokens ({preflight.itemsA} + {preflight.itemsB} items{preflight.dropped > 0 ? `, ${preflight.dropped} trimmed` : ""}).
												</span>
											)}
											<Button
												size="sm"
												disabled={scanBusy || !courseA || !courseB || courseA === courseB}
												onClick={() => void handleScanStep()}
												data-testid="scan-action"
											>
												<SparklesIcon aria-hidden className="size-3.5" />
												{preflight === null ? "Estimate scan cost" : scanBusy ? "Scanning…" : "Run isomorphism scan"}
											</Button>
											{preflight && (
												<Button size="sm" variant="ghost" disabled={scanBusy} onClick={() => setPreflight(null)}>
													Cancel
												</Button>
											)}

											<div className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">
												<label htmlFor="scan-token-cap">Token cap</label>
												<Input
													id="scan-token-cap"
													type="number"
													min={SCAN_TOKEN_CAP_MIN}
													max={SCAN_TOKEN_CAP_MAX}
													step={1000}
													value={tokenCapInput}
													onChange={(event) => setTokenCapInput(event.target.value)}
													className="h-7 w-24 text-xs tabular-nums"
												/>
												<Button size="sm" variant="ghost" disabled={savingCap} onClick={() => void handleSaveCap()}>
													{savingCap ? "Saving…" : "Save"}
												</Button>
											</div>
										</div>
									</div>
								)}

								{scanError && (
									<p role="alert" className="text-xs text-destructive">
										{scanError}
									</p>
								)}
							</section>

							{/* Active bridges + nested Chimera panels */}
							{overview && overview.bridges.length === 0 ? (
								<p className="text-xs text-muted-foreground">No structural bridges yet. Run an isomorphism scan above when two courses are ready.</p>
							) : (
								<div className="space-y-3">
									{(overview?.bridges ?? []).map((bridge) => (
										<IsomorphismCard key={bridge.id} bridge={bridge} onChanged={() => void load()}>
											{(bridge.status === "accepted" || bridge.status === "completed") && (
												<ChimeraPanel
													bridge={bridge}
													chimeras={chimerasByBridge.get(bridge.id) ?? []}
													onChanged={() => void load()}
												/>
											)}
										</IsomorphismCard>
									))}
								</div>
							)}

							{/* Dismissed bridges */}
							{overview && overview.dismissedBridges.length > 0 && (
								<details className="rounded-xl border border-border/70 bg-card/50 p-3 text-xs">
									<summary className="cursor-pointer font-medium text-muted-foreground">
										Dismissed bridges ({overview.dismissedBridges.length})
									</summary>
									<div className="mt-3 space-y-3">
										{overview.dismissedBridges.map((bridge) => (
											<IsomorphismCard key={bridge.id} bridge={bridge} onChanged={() => void load()} />
										))}
									</div>
								</details>
							)}
						</div>
					)}
				</div>
			</main>
		</div>
	);
}
