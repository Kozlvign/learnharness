"use client";
/**
 * Session Opening Ritual (5–10 min warm-up) + active execution-overload nudge.
 *
 * Mounted as:
 *  - `variant="banner"` — collapsible slim strip at the top of a teaching chat
 *  - `variant="card"`   — compact card at the top of the Macro Atlas view
 *
 * Only renders when at least one actionable item exists (queued Anki cards,
 * reviewable bank mistakes for this course, or an active execution-overload node).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
	CheckIcon,
	ChevronDownIcon,
	ChevronUpIcon,
	LayersIcon,
	ListChecksIcon,
	Loader2Icon,
	ShieldCheckIcon,
	XIcon,
	ZapIcon,
} from "lucide-react";
import type { MasteryEntityView } from "@/src/core";
import { loadAnkiChatLedger, syncAnki } from "@/components/anki/api";
import { useOptionalAnkiSession } from "@/components/anki/anki-session-context";
import {
	createRunApi,
	fetchQuestionSettingsApi,
	queryQuestionsApi,
	saveQuestionSettingsApi,
	startExecutionDrillApi,
} from "@/components/questions/api";
import { useServerEvent } from "@/components/server-events";
import { cn } from "@/lib/utils";

export interface SessionOpeningRitualProps {
	chatId: string;
	courseLinks?: readonly string[];
	activeOverloadEntity?: MasteryEntityView | null;
	variant: "banner" | "card";
	className?: string;
}

export function SessionOpeningRitual({
	chatId,
	courseLinks = [],
	activeOverloadEntity = null,
	variant,
	className,
}: SessionOpeningRitualProps) {
	const router = useRouter();
	const dismissKey = `lh.ritual.dismissed.${chatId}`;
	const [dismissed, setDismissed] = useState(false);
	const [collapsed, setCollapsed] = useState(false);

	const ankiSession = useOptionalAnkiSession();
	const [fetchedQueuedAnkiCount, setFetchedQueuedAnkiCount] = useState(0);
	const queuedAnkiCount = ankiSession ? ankiSession.queuedCount : fetchedQueuedAnkiCount;
	const [reviewQuestionIds, setReviewQuestionIds] = useState<string[]>([]);
	const [requireConfidence, setRequireConfidence] = useState<boolean | null>(null);
	const [tick, setTick] = useState(0);

	const [busyAction, setBusyAction] = useState<"anki" | "review" | "confidence" | "drill" | null>(null);
	const [notice, setNotice] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

	useEffect(() => {
		if (variant !== "banner") return;
		try {
			setDismissed(sessionStorage.getItem(dismissKey) === "1");
		} catch {
			setDismissed(false);
		}
	}, [dismissKey, variant]);

	useServerEvent("anki-changed", () => setTick((t) => t + 1));
	useServerEvent("questions-changed", () => setTick((t) => t + 1));
	useServerEvent("mastery-changed", () => setTick((t) => t + 1));

	const linksKey = useMemo(() => [...courseLinks].sort().join("|"), [courseLinks]);

	const hasAnkiSession = ankiSession !== null;
	const load = useCallback(async () => {
		const [ankiRes, settingsRes, mistakesRes, dueRes] = await Promise.allSettled([
			hasAnkiSession ? Promise.resolve(null) : loadAnkiChatLedger(chatId),
			fetchQuestionSettingsApi(),
			queryQuestionsApi({
				filter: {
					...(courseLinks.length > 0 ? { links: [...courseLinks] } : {}),
					tags: ["session-mistake"],
				},
				sort: "newest",
				offset: 0,
				limit: 8,
			}),
			courseLinks.length > 0
				? queryQuestionsApi({
						filter: { links: [...courseLinks], smart: "aging" },
						sort: "newest",
						offset: 0,
						limit: 6,
					})
				: Promise.resolve({ items: [], total: 0, offset: 0, limit: 0 }),
		]);

		if (ankiRes.status === "fulfilled" && ankiRes.value !== null) {
			const chatQueued = ankiRes.value.filter((c) => c.chatId === chatId && c.status === "queued").length;
			setFetchedQueuedAnkiCount(chatQueued);
		}

		if (settingsRes.status === "fulfilled") {
			setRequireConfidence(settingsRes.value.requireConfidence);
		}

		const pickedIds: string[] = [];
		const seen = new Set<string>();
		const pushItems = (items: ReadonlyArray<{ question: { id: string } }>) => {
			for (const item of items) {
				if (seen.has(item.question.id)) continue;
				seen.add(item.question.id);
				pickedIds.push(item.question.id);
				if (pickedIds.length >= 3) break;
			}
		};
		if (dueRes.status === "fulfilled") pushItems(dueRes.value.items);
		if (pickedIds.length < 3 && mistakesRes.status === "fulfilled") pushItems(mistakesRes.value.items);
		setReviewQuestionIds(pickedIds);
	}, [chatId, hasAnkiSession, linksKey]);

	useEffect(() => {
		void load();
	}, [load, tick]);

	const hasItems = queuedAnkiCount > 0 || reviewQuestionIds.length > 0 || Boolean(activeOverloadEntity);
	if (!hasItems || (variant === "banner" && dismissed)) return null;

	const handleDismiss = () => {
		setDismissed(true);
		try {
			sessionStorage.setItem(dismissKey, "1");
		} catch {
			/* ignore */
		}
	};

	const handleSyncAnki = async () => {
		if (busyAction) return;
		setBusyAction("anki");
		setNotice(null);
		try {
			const status = await syncAnki();
			const remaining = status.cards.filter((c) => c.chatId === chatId && c.status === "queued").length;
			if (ankiSession) void ankiSession.refresh();
			else setFetchedQueuedAnkiCount(remaining);
			setNotice({
				tone: "ok",
				text: remaining === 0 ? "Anki cards synced." : `${remaining} card(s) still queued (check Anki).`,
			});
		} catch (err) {
			setNotice({
				tone: "err",
				text: err instanceof Error ? err.message : "Could not reach Anki. Open Anki and retry.",
			});
		} finally {
			setBusyAction(null);
		}
	};

	const handleQuickReview = async () => {
		if (busyAction || reviewQuestionIds.length === 0) return;
		setBusyAction("review");
		setNotice(null);
		try {
			const { run } = await createRunApi({
				mode: "drill",
				title: "Session warm-up review",
				questionIds: reviewQuestionIds,
			});
			if (run) {
				router.push(`/questions?run=${encodeURIComponent(run.id)}`);
			} else {
				setNotice({ tone: "err", text: "No review questions available." });
			}
		} catch (err) {
			setNotice({
				tone: "err",
				text: err instanceof Error ? err.message : "Could not start warm-up review.",
			});
		} finally {
			setBusyAction(null);
		}
	};

	const handleToggleConfidence = async () => {
		if (busyAction || requireConfidence === null) return;
		setBusyAction("confidence");
		setNotice(null);
		try {
			const next = !requireConfidence;
			const res = await saveQuestionSettingsApi({ requireConfidence: next });
			setRequireConfidence(res.settings.requireConfidence);
			setNotice({
				tone: "ok",
				text: res.settings.requireConfidence
					? "Confidence check enabled for question bank drills."
					: "Confidence check disabled for question bank drills.",
			});
		} catch (err) {
			setNotice({
				tone: "err",
				text: err instanceof Error ? err.message : "Could not update confidence setting.",
			});
		} finally {
			setBusyAction(null);
		}
	};

	const handleExecutionDrill = async () => {
		if (busyAction || !activeOverloadEntity) return;
		setBusyAction("drill");
		setNotice(null);
		try {
			const res = await startExecutionDrillApi({
				entityKey: activeOverloadEntity.key,
				title: activeOverloadEntity.title,
				gaps: activeOverloadEntity.openGaps,
			});
			if (res.kind === "run") {
				router.push(`/questions?run=${encodeURIComponent(res.runId)}`);
			} else {
				setNotice({ tone: "ok", text: `Generating 5 short execution items for "${activeOverloadEntity.title}"…` });
				router.push("/questions");
			}
		} catch (err) {
			setNotice({
				tone: "err",
				text: err instanceof Error ? err.message : "Could not start micro-drill.",
			});
		} finally {
			setBusyAction(null);
		}
	};

	return (
		<div
			data-testid={variant === "banner" ? "session-opening-ritual-banner" : "session-opening-ritual-card"}
			className={cn(
				variant === "banner"
					? "border-b border-border/70 bg-card/70 px-4 py-2 text-xs backdrop-blur-sm"
					: "mb-2.5 rounded-xl border border-border/80 bg-card/90 px-3.5 py-2.5 text-xs shadow-xs",
				className,
			)}
		>
			<div className="flex flex-wrap items-center gap-2">
				<span className="font-semibold text-foreground">
					Session warm-up
				</span>
				<span className="text-[11px] text-muted-foreground">
					5–10 min
				</span>

				{!collapsed && (
					<div className="flex flex-wrap items-center gap-1.5">
						{queuedAnkiCount > 0 && (
							<button
								type="button"
								disabled={busyAction !== null}
								onClick={() => void handleSyncAnki()}
								className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border bg-background px-2 py-1 text-[11px] font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-50"
							>
								{busyAction === "anki" ? (
									<Loader2Icon className="size-3 animate-spin" aria-hidden />
								) : (
									<LayersIcon className="size-3 text-primary" aria-hidden />
								)}
								Sync {queuedAnkiCount} Anki {queuedAnkiCount === 1 ? "card" : "cards"}
							</button>
						)}

						{reviewQuestionIds.length > 0 && (
							<button
								type="button"
								disabled={busyAction !== null}
								onClick={() => void handleQuickReview()}
								className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-primary px-2 py-1 text-[11px] font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
							>
								{busyAction === "review" ? (
									<Loader2Icon className="size-3 animate-spin" aria-hidden />
								) : (
									<ListChecksIcon className="size-3" aria-hidden />
								)}
								Review {reviewQuestionIds.length} {reviewQuestionIds.length === 1 ? "mistake" : "mistakes"}
							</button>
						)}

						{activeOverloadEntity && (
							<button
								type="button"
								disabled={busyAction !== null}
								onClick={() => void handleExecutionDrill()}
								className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[color:var(--lh-warning)]/60 bg-[color:var(--lh-warning)]/10 px-2 py-1 text-[11px] font-medium text-foreground transition-colors hover:bg-[color:var(--lh-warning)]/20 disabled:opacity-50"
								title="Repeated execution slips on the current node — run a focused 5-item micro-drill"
							>
								{busyAction === "drill" ? (
									<Loader2Icon className="size-3 animate-spin" aria-hidden />
								) : (
									<ZapIcon className="size-3 text-[color:var(--lh-warning)]" aria-hidden />
								)}
								Micro-drill (5): <span data-lh-i18n="off" className="max-w-36 truncate">{activeOverloadEntity.title}</span>
							</button>
						)}

						{requireConfidence !== null && (
							<button
								type="button"
								disabled={busyAction !== null}
								onClick={() => void handleToggleConfidence()}
								aria-pressed={requireConfidence}
								className={cn(
									"inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition-colors disabled:opacity-50",
									requireConfidence
										? "border-[color:var(--lh-success)]/50 bg-[color:var(--lh-success)]/10 text-foreground"
										: "border-border/70 bg-background/60 text-muted-foreground hover:bg-accent hover:text-foreground",
								)}
								title="Require stating confidence before revealing answers in question bank drills"
							>
								{busyAction === "confidence" ? (
									<Loader2Icon className="size-3 animate-spin" aria-hidden />
								) : requireConfidence ? (
									<CheckIcon className="size-3 text-[color:var(--lh-success)]" aria-hidden />
								) : (
									<ShieldCheckIcon className="size-3" aria-hidden />
								)}
								Confidence check: {requireConfidence ? "On" : "Off"}
							</button>
						)}
					</div>
				)}

				<div className="ml-auto flex items-center gap-1">
					{variant === "banner" && (
						<>
							<button
								type="button"
								onClick={() => setCollapsed((v) => !v)}
								aria-label={collapsed ? "Expand warm-up" : "Collapse warm-up"}
								className="rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
							>
								{collapsed ? <ChevronDownIcon className="size-3.5" /> : <ChevronUpIcon className="size-3.5" />}
							</button>
							<button
								type="button"
								onClick={handleDismiss}
								aria-label="Dismiss warm-up for this session"
								className="rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
							>
								<XIcon className="size-3.5" />
							</button>
						</>
					)}
				</div>
			</div>

			{!collapsed && notice && (
				<p
					className={cn(
						"mt-1.5 text-[11px]",
						notice.tone === "err" ? "text-destructive" : "text-muted-foreground",
					)}
				>
					{notice.text}
				</p>
			)}
		</div>
	);
}
