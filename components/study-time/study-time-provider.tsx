"use client";
/**
 * Global Study Time provider, focus guard, and shortcut host
 * (fork feature, docs/study-time.md).
 *
 * Mounted once inside AppShell. Owns:
 *   - server-backed timer state + live 1s/15s ticking
 *   - automatic route context detection (chat / flashcards / question bank / general)
 *   - automatic start on session interaction (when enabled)
 *   - desktop focus guard (window blur + OS idle + lock/suspend)
 *   - strictly silent OS notifications (plus opt-in gentle low tone)
 *   - keyboard shortcuts (Ctrl+Shift+T toggle timer, Ctrl+Shift+E stats)
 */
import {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
	type ReactNode,
} from "react";
import { usePathname } from "next/navigation";
import {
	DEFAULT_STUDY_TIME_SETTINGS,
	GENERAL_STUDY_CONTEXT,
	idleStudyTimer,
	kbdEventForAction,
	placementOf,
	type ActiveStudyTimer,
	type ChatListItem,
	type SourceOrganization,
	type StudyContext,
	type StudyPauseReason,
	type StudyTimeActionPayload,
	type StudyTimeSettings,
	type StudyTimeStatus,
} from "@/src/core";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { fetchStudyTimeStatus, postStudyTimeAction, saveStudyTimeSettingsApi } from "./api";
import { playGentleStudyTone } from "./sound";

export interface StudyGuardEvent {
	type: "focus" | "blur" | "suspend" | "resume" | "lock" | "unlock";
	at: number;
}

export interface StudyGuardBridge {
	getSnapshot: () => Promise<{ focused: boolean; systemIdleSeconds: number }>;
	notify: (payload: { title: string; body: string }) => Promise<boolean>;
	onEvent: (cb: (event: StudyGuardEvent) => void) => () => void;
}

export interface StudyTimeContextValue {
	loaded: boolean;
	timer: ActiveStudyTimer;
	settings: StudyTimeSettings;
	/** Persisted today total + currently running live elapsed ms. */
	todayTotalMs: number;
	/** Elapsed ms in the current sitting (persisted earlier segments + live segment). */
	sittingElapsedMs: number;
	/** Remaining ms in a timed break (0 when not on break or finished). */
	breakRemainingMs: number;
	/** Context derived from the current URL / open session. */
	routeContext: StudyContext;
	/** Known folders for manual attribution on Home / General. */
	folders: ReadonlyArray<{ id: string; name: string }>;
	/** Whether the statistics modal is open. */
	statsOpen: boolean;
	openStats: () => void;
	closeStats: () => void;
	/** Cached total ms for a specific chat session (for StatsBar popover). */
	sessionTotalFor: (chatId: string) => number | null;
	refreshSessionTotal: (chatId: string) => Promise<void>;
	/** Timer controls */
	start: (opts?: { context?: Partial<StudyContext>; softGoalMinutes?: number | null; offScreen?: boolean }) => Promise<void>;
	pause: (reason?: StudyPauseReason, awayStartedAt?: string) => Promise<void>;
	resume: (context?: Partial<StudyContext>) => Promise<void>;
	stop: () => Promise<void>;
	setOffScreen: (enabled: boolean) => Promise<void>;
	setSoftGoal: (minutes: number | null) => Promise<void>;
	startBreak: (minutes?: number) => Promise<void>;
	endBreak: (resume?: boolean) => Promise<void>;
	reconcileAway: (resolution: "discard" | "keep" | "adjust", opts?: { minutes?: number; resume?: boolean }) => Promise<void>;
	switchContext: (context: Partial<StudyContext>) => Promise<void>;
	/** Report the active Atlas planId/nodeId cursor for the open teaching chat. */
	setActiveAtlasCursor: (chatId: string, planId: string | null, nodeId: string | null) => void;
	updateSettings: (patch: Partial<StudyTimeSettings>) => Promise<StudyTimeSettings | null>;
	refresh: () => Promise<void>;
}

const StudyTimeContext = createContext<StudyTimeContextValue | null>(null);

export function useOptionalStudyTime(): StudyTimeContextValue | null {
	return useContext(StudyTimeContext);
}

export function useStudyTime(): StudyTimeContextValue {
	const ctx = useContext(StudyTimeContext);
	if (!ctx) throw new Error("useStudyTime must be used inside StudyTimeProvider.");
	return ctx;
}

const HOME_DWELL_MS = 30_000;
const HEARTBEAT_MS = 30_000;
const GUARD_TICK_MS = 10_000;

function chatIdFromPathname(pathname: string): string | null {
	if (!pathname.startsWith("/chat/")) return null;
	const rest = pathname.slice("/chat/".length);
	if (!rest || rest === "new" || rest.includes("/")) return null;
	try {
		return decodeURIComponent(rest);
	} catch {
		return rest;
	}
}

function sendSilentNotification(title: string, body: string, playSound: boolean): void {
	if (playSound) playGentleStudyTone();
	const guard = typeof window !== "undefined" ? window.lh?.studyGuard : undefined;
	if (guard) {
		void guard.notify({ title, body }).catch(() => undefined);
		return;
	}
	if (typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted") {
		try {
			new Notification(title, { body, silent: true });
		} catch {
			/* ignore notification errors */
		}
	}
}

export function StudyTimeProvider({ children }: { children: ReactNode }) {
	const pathname = usePathname();
	const activeChatId = useMemo(() => chatIdFromPathname(pathname), [pathname]);

	const [loaded, setLoaded] = useState(false);
	const [status, setStatus] = useState<StudyTimeStatus | null>(null);
	const [statsOpen, setStatsOpen] = useState(false);
	const [nowMs, setNowMs] = useState(() => Date.now());
	const [chats, setChats] = useState<ChatListItem[]>([]);
	const [organization, setOrganization] = useState<SourceOrganization | null>(null);
	const [sessionTotals, setSessionTotals] = useState<Record<string, number>>({});

	const timer = status?.timer ?? idleStudyTimer(DEFAULT_STUDY_TIME_SETTINGS);
	const settings = status?.settings ?? DEFAULT_STUDY_TIME_SETTINGS;

	const timerRef = useRef(timer);
	timerRef.current = timer;
	const settingsRef = useRef(settings);
	settingsRef.current = settings;
	const activeChatIdRef = useRef(activeChatId);
	activeChatIdRef.current = activeChatId;

	const focusedRef = useRef(true);
	const blurredAtRef = useRef<number | null>(null);
	const lastActivityAtRef = useRef(Date.now());
	const busyChatsRef = useRef<Set<string>>(new Set());
	const actionInFlightRef = useRef(false);
	const breakNotifiedRef = useRef<string | null>(null);
	const atlasCursorByChatRef = useRef<Map<string, { planId: string | null; nodeId: string | null }>>(new Map());

	const applyStatus = useCallback((next: StudyTimeStatus, chatId?: string | null) => {
		setStatus(next);
		setLoaded(true);
		setNowMs(Date.now());
		if (chatId && next.sessionTotalMs !== null) {
			setSessionTotals((prev) => (prev[chatId] === next.sessionTotalMs ? prev : { ...prev, [chatId]: next.sessionTotalMs! }));
		}
	}, []);

	const refresh = useCallback(async () => {
		try {
			const chatId = activeChatIdRef.current;
			const next = await fetchStudyTimeStatus(chatId);
			applyStatus(next, chatId);
		} catch {
			/* transient network failure keeps last snapshot */
		}
	}, [applyStatus]);

	const refreshSessionTotal = useCallback(async (chatId: string) => {
		try {
			const next = await fetchStudyTimeStatus(chatId);
			applyStatus(next, chatId);
		} catch {
			/* ignore */
		}
	}, [applyStatus]);

	const refreshCatalog = useCallback(async () => {
		try {
			const [chatsRes, sourcesRes] = await Promise.all([
				fetch("/api/chats", { cache: "no-store" }),
				fetch("/api/graph/sources", { cache: "no-store" }),
			]);
			if (chatsRes.ok) {
				const body = (await chatsRes.json()) as { chats?: ChatListItem[] };
				if (Array.isArray(body.chats)) setChats(body.chats);
			}
			if (sourcesRes.ok) {
				const body = (await sourcesRes.json()) as { organization?: SourceOrganization };
				if (body.organization) setOrganization(body.organization);
			}
		} catch {
			/* non-fatal: server still resolves contexts authoritatively */
		}
	}, []);

	useEffect(() => {
		void refresh();
		void refreshCatalog();
	}, [refresh, refreshCatalog]);

	// Refresh active session total whenever navigating to a chat.
	useEffect(() => {
		if (activeChatId) void refreshSessionTotal(activeChatId);
	}, [activeChatId, refreshSessionTotal]);

	// Subscribe to server events for live sync across tabs/windows.
	const refreshRef = useRef(refresh);
	refreshRef.current = refresh;
	const refreshCatalogRef = useRef(refreshCatalog);
	refreshCatalogRef.current = refreshCatalog;

	useServerEvent("study-time-changed", () => void refreshRef.current());
	useServerEvent("chats-changed", () => void refreshCatalogRef.current());
	useServerEvent("sources-changed", () => void refreshCatalogRef.current());
	useServerResync(() => {
		void refreshRef.current();
		void refreshCatalogRef.current();
	});

	const folders = useMemo(
		() =>
			(organization?.folders ?? [])
				.map((f) => ({ id: f.id, name: f.name }))
				.sort((a, b) => a.name.localeCompare(b.name)),
		[organization],
	);

	const resolveChatContext = useCallback(
		(chatId: string): StudyContext => {
			const chat = chats.find((c) => c.id === chatId);
			const folderId = organization ? (placementOf(organization, chatId)?.folderId ?? null) : null;
			const folder = folderId ? organization?.folders.find((f) => f.id === folderId) : null;
			const cursor = atlasCursorByChatRef.current.get(chatId);
			return {
				kind: chat?.kind === "practice" ? "practice" : "teach",
				chatId,
				chatTitle: chat?.title ?? null,
				folderId: folder?.id ?? null,
				folderName: folder?.name ?? null,
				pluginId: null,
				...(cursor?.planId ? { planId: cursor.planId } : {}),
				...(cursor?.nodeId ? { nodeId: cursor.nodeId } : {}),
			};
		},
		[chats, organization],
	);

	const routeContext = useMemo<StudyContext>(() => {
		if (activeChatId) return resolveChatContext(activeChatId);
		if (pathname.startsWith("/plugins/flashcards")) {
			return {
				kind: "flashcards",
				chatId: null,
				chatTitle: "Flashcards",
				folderId: null,
				folderName: null,
				pluginId: "flashcards",
			};
		}
		// Fork: question bank (docs/questions-and-mastery.md).
		if (pathname === "/questions" || pathname.startsWith("/questions/")) {
			return {
				kind: "questions",
				chatId: null,
				chatTitle: "Question bank",
				folderId: null,
				folderName: null,
				pluginId: null,
			};
		}
		return { ...GENERAL_STUDY_CONTEXT };
	}, [activeChatId, pathname, resolveChatContext]);

	const routeContextRef = useRef(routeContext);
	routeContextRef.current = routeContext;

	const runAction = useCallback(
		async (payload: StudyTimeActionPayload) => {
			const chatId = activeChatIdRef.current;
			const next = await postStudyTimeAction(payload, chatId);
			applyStatus(next, chatId);
		},
		[applyStatus],
	);

	// ── Live ticker while running or on timed break ──────────────────────────
	useEffect(() => {
		if (timer.status !== "running" && timer.status !== "break") return;
		const intervalMs = settings.displayMode === "seconds" || timer.status === "break" ? 1000 : 10_000;
		setNowMs(Date.now());
		const id = setInterval(() => setNowMs(Date.now()), intervalMs);
		return () => clearInterval(id);
	}, [timer.status, settings.displayMode]);

	// ── Heartbeat while running ──────────────────────────────────────────────
	useEffect(() => {
		if (timer.status !== "running") return;
		const id = setInterval(() => {
			void runAction({ action: "heartbeat" }).catch(() => undefined);
		}, HEARTBEAT_MS);
		return () => clearInterval(id);
	}, [timer.status, runAction]);

	// ── Automatic context switching when navigating while running ────────────
	useEffect(() => {
		if (timer.status !== "running") return;
		if (routeContext.kind === "general") {
			// Wait 30s before switching away from a chat to Home/General so quick
			// peeks at the knowledge graph never fragment a study block.
			if (timer.context.kind === "general") return;
			const dwell = setTimeout(() => {
				if (timerRef.current.status === "running" && routeContextRef.current.kind === "general") {
					void runAction({ action: "switch-context", context: GENERAL_STUDY_CONTEXT }).catch(() => undefined);
				}
			}, HOME_DWELL_MS);
			return () => clearTimeout(dwell);
		}
		// Immediately switch between sessions or into Flashcards.
		const same =
			timer.context.kind === routeContext.kind &&
			timer.context.chatId === routeContext.chatId &&
			timer.context.pluginId === (routeContext.pluginId ?? null);
		if (!same) {
			void runAction({ action: "switch-context", context: routeContext }).catch(() => undefined);
		}
	}, [timer.status, timer.context.kind, timer.context.chatId, timer.context.pluginId, routeContext, runAction]);

	// ── Track busy AI turns + auto-start + tutor-ready silent notification ───
	const maybeAutoStart = useCallback(
		(chatId: string) => {
			lastActivityAtRef.current = Date.now();
			if (!settingsRef.current.autoStartOnInteraction) return;
			if (timerRef.current.status !== "idle") return;
			const ctx = resolveChatContext(chatId);
			void runAction({ action: "start", source: "auto", context: ctx }).catch(() => undefined);
		},
		[resolveChatContext, runAction],
	);

	useServerEvent("turn-started", ({ chatId }) => {
		busyChatsRef.current.add(chatId);
		maybeAutoStart(chatId);
	});

	useServerEvent("turn-settled", ({ chatId }) => {
		busyChatsRef.current.delete(chatId);
		lastActivityAtRef.current = Date.now();
		if (settingsRef.current.notifyTutorReady && (!focusedRef.current || document.hidden)) {
			const title = chats.find((c) => c.id === chatId)?.title;
			sendSilentNotification(
				"Reply ready",
				title ? `${title} is waiting for you.` : "Your tutor's reply is ready.",
				settingsRef.current.soundEnabled,
			);
		}
	});

	useEffect(() => {
		const onTurnState = (event: Event) => {
			const detail = (event as CustomEvent<{ id?: string; running?: boolean }>).detail;
			if (!detail?.id) return;
			if (detail.running) {
				busyChatsRef.current.add(detail.id);
				maybeAutoStart(detail.id);
			} else {
				busyChatsRef.current.delete(detail.id);
			}
		};
		window.addEventListener("lh:turn-state", onTurnState);
		return () => window.removeEventListener("lh:turn-state", onTurnState);
	}, [maybeAutoStart]);

	// Fork: answering in the question bank is study too
	// (docs/questions-and-mastery.md): `lh:study-activity` starts the timer
	// in the page's context, like a tutor turn does in a session.
	useEffect(() => {
		const onActivity = () => {
			lastActivityAtRef.current = Date.now();
			if (!settingsRef.current.autoStartOnInteraction) return;
			if (timerRef.current.status !== "idle") return;
			void runAction({ action: "start", source: "auto", context: routeContextRef.current }).catch(() => undefined);
		};
		window.addEventListener("lh:study-activity", onActivity);
		return () => window.removeEventListener("lh:study-activity", onActivity);
	}, [runAction]);

	// ── Focus, power, and in-app activity listeners ──────────────────────────
	useEffect(() => {
		const markActivity = () => {
			lastActivityAtRef.current = Date.now();
		};
		window.addEventListener("pointerdown", markActivity, { passive: true });
		window.addEventListener("keydown", markActivity, { passive: true });
		window.addEventListener("wheel", markActivity, { passive: true });
		window.addEventListener("input", markActivity, { passive: true });

		const handleFocus = () => {
			focusedRef.current = true;
			blurredAtRef.current = null;
			lastActivityAtRef.current = Date.now();
		};
		const handleBlur = (at = Date.now()) => {
			focusedRef.current = false;
			if (blurredAtRef.current === null) blurredAtRef.current = at;
		};
		// Sleep ends the sitting at the suspend moment: time with the computer
		// asleep never counts and is never offered on the away card. The
		// server's liveness pulse catches a sleep or shutdown this misses.
		const handleSuspend = (at = Date.now()) => {
			focusedRef.current = false;
			if (blurredAtRef.current === null) blurredAtRef.current = at;
			if (timerRef.current.status === "idle") return;
			void runAction({ action: "offline", at: new Date(at).toISOString() }).catch(() => undefined);
		};
		// A locked screen pauses and asks on return ("Screen locked for …");
		// "sleep" is the reason the store keeps for it.
		const handleLock = (at = Date.now()) => {
			focusedRef.current = false;
			if (blurredAtRef.current === null) blurredAtRef.current = at;
			if (timerRef.current.status === "running" && !actionInFlightRef.current) {
				actionInFlightRef.current = true;
				void runAction({
					action: "pause",
					reason: "sleep",
					awayStartedAt: new Date(at).toISOString(),
				})
					.catch(() => undefined)
					.finally(() => {
						actionInFlightRef.current = false;
					});
			}
		};

		const offElectron = window.lh?.studyGuard?.onEvent((ev) => {
			if (ev.type === "focus") handleFocus();
			else if (ev.type === "blur") handleBlur(ev.at);
			else if (ev.type === "suspend") handleSuspend(ev.at);
			else if (ev.type === "lock") handleLock(ev.at);
			else if (ev.type === "resume" || ev.type === "unlock") void refreshRef.current();
		});

		const onWinFocus = () => handleFocus();
		const onWinBlur = () => handleBlur(Date.now());
		const onVis = () => {
			if (document.hidden) handleBlur(Date.now());
			else handleFocus();
		};
		window.addEventListener("focus", onWinFocus);
		window.addEventListener("blur", onWinBlur);
		document.addEventListener("visibilitychange", onVis);

		return () => {
			offElectron?.();
			window.removeEventListener("pointerdown", markActivity);
			window.removeEventListener("keydown", markActivity);
			window.removeEventListener("wheel", markActivity);
			window.removeEventListener("input", markActivity);
			window.removeEventListener("focus", onWinFocus);
			window.removeEventListener("blur", onWinBlur);
			document.removeEventListener("visibilitychange", onVis);
		};
	}, [runAction]);

	// ── Periodic focus guard + timed break end check ─────────────────────────
	useEffect(() => {
		if (timer.status !== "running" && timer.status !== "break") return;
		const tick = async () => {
			if (actionInFlightRef.current) return;
			const curTimer = timerRef.current;
			const curSettings = settingsRef.current;
			const now = Date.now();

			// Timed break finished
			if (curTimer.status === "break" && curTimer.breakEndsAt) {
				const endsAtMs = Date.parse(curTimer.breakEndsAt);
				if (Number.isFinite(endsAtMs) && now >= endsAtMs) {
					const token = curTimer.breakEndsAt;
					actionInFlightRef.current = true;
					try {
						await runAction({ action: "end-break", resume: false });
						if (curSettings.notifyBreakEnd && breakNotifiedRef.current !== token) {
							breakNotifiedRef.current = token;
							sendSilentNotification(
								"Break finished",
								"Ready to resume studying whenever you are.",
								curSettings.soundEnabled,
							);
						}
					} catch {
						/* retry next tick */
					} finally {
						actionInFlightRef.current = false;
					}
				}
				return;
			}

			if (curTimer.status !== "running" || curTimer.offScreen) return;

			// 1. Window blurred / away guard
			if (curSettings.autoPauseOnAway && !focusedRef.current && blurredAtRef.current !== null) {
				const awayMs = curSettings.awayThresholdMinutes * 60_000;
				if (now - blurredAtRef.current >= awayMs) {
					let systemIdleSeconds = 0;
					let stillFocused = false;
					const bridge = window.lh?.studyGuard;
					if (bridge) {
						try {
							const snap = await bridge.getSnapshot();
							stillFocused = snap.focused;
							systemIdleSeconds = snap.systemIdleSeconds;
						} catch {
							/* fallback to renderer focus state */
						}
					}
					if (stillFocused) {
						focusedRef.current = true;
						blurredAtRef.current = null;
						return;
					}
					const activeElsewhere = !bridge || systemIdleSeconds < curSettings.awayThresholdMinutes * 60;
					const reason: StudyPauseReason = activeElsewhere ? "away" : "idle";
					if (reason === "away" || curSettings.autoPauseOnIdle) {
						actionInFlightRef.current = true;
						try {
							await runAction({
								action: "pause",
								reason,
								awayStartedAt: new Date(blurredAtRef.current).toISOString(),
							});
							if (reason === "away" && curSettings.notifyAwayPause) {
								const label = curTimer.context.chatTitle ?? curTimer.context.folderName ?? "your session";
								sendSilentNotification(
									"Study timer paused",
									`Back to ${label}?`,
									curSettings.soundEnabled,
								);
							}
						} catch {
							/* retry next tick */
						} finally {
							actionInFlightRef.current = false;
						}
						return;
					}
				}
			}

			// 2. In-app inactivity guard (never while an AI turn is running!)
			if (curSettings.autoPauseOnIdle && busyChatsRef.current.size === 0) {
				const idleMs = curSettings.idleThresholdMinutes * 60_000;
				if (now - lastActivityAtRef.current >= idleMs) {
					actionInFlightRef.current = true;
					try {
						await runAction({
							action: "pause",
							reason: "idle",
							awayStartedAt: new Date(lastActivityAtRef.current).toISOString(),
						});
					} catch {
						/* retry next tick */
					} finally {
						actionInFlightRef.current = false;
					}
				}
			}
		};

		const id = setInterval(() => void tick(), GUARD_TICK_MS);
		return () => clearInterval(id);
	}, [timer.status, runAction]);

	// ── Global keyboard shortcuts ────────────────────────────────────────────
	useEffect(() => {
		const toggleEvent = kbdEventForAction("toggle-study-timer");
		const statsEvent = kbdEventForAction("open-study-stats");
		const onToggle = () => {
			const cur = timerRef.current;
			if (cur.status === "idle") {
				void runAction({ action: "start", source: "manual", context: routeContextRef.current }).catch(() => undefined);
			} else if (cur.status === "running") {
				void runAction({ action: "pause", reason: "manual" }).catch(() => undefined);
			} else {
				void runAction({ action: "resume", context: routeContextRef.current }).catch(() => undefined);
			}
		};
		const onStats = () => setStatsOpen((open) => !open);
		window.addEventListener(toggleEvent, onToggle);
		window.addEventListener(statsEvent, onStats);
		return () => {
			window.removeEventListener(toggleEvent, onToggle);
			window.removeEventListener(statsEvent, onStats);
		};
	}, [runAction]);

	// ── Derived live counters ────────────────────────────────────────────────
	const liveSegmentMs = useMemo(() => {
		if (timer.status !== "running" || !timer.startedAt) return 0;
		const startMs = Date.parse(timer.startedAt);
		return Number.isFinite(startMs) ? Math.max(0, nowMs - startMs) : 0;
	}, [timer.status, timer.startedAt, nowMs]);

	const sittingElapsedMs = timer.status === "idle" ? 0 : timer.sittingAccumulatedMs + liveSegmentMs;
	const todayTotalMs = (status?.todayTotalMs ?? 0) + liveSegmentMs;
	const breakRemainingMs = useMemo(() => {
		if (timer.status !== "break" || !timer.breakEndsAt) return 0;
		const endMs = Date.parse(timer.breakEndsAt);
		return Number.isFinite(endMs) ? Math.max(0, endMs - nowMs) : 0;
	}, [timer.status, timer.breakEndsAt, nowMs]);

	const sessionTotalFor = useCallback(
		(chatId: string): number | null => {
			const saved = sessionTotals[chatId];
			const activeAddition = timer.status === "running" && timer.context.chatId === chatId ? liveSegmentMs : 0;
			if (saved === undefined) return activeAddition > 0 ? activeAddition : null;
			return saved + activeAddition;
		},
		[sessionTotals, timer.status, timer.context.chatId, liveSegmentMs],
	);

	const value = useMemo<StudyTimeContextValue>(
		() => ({
			loaded,
			timer,
			settings,
			todayTotalMs,
			sittingElapsedMs,
			breakRemainingMs,
			routeContext,
			folders,
			statsOpen,
			openStats: () => setStatsOpen(true),
			closeStats: () => setStatsOpen(false),
			sessionTotalFor,
			refreshSessionTotal,
			start: async (opts) => {
				await runAction({
					action: "start",
					source: "manual",
					context: opts?.context ?? routeContextRef.current,
					softGoalMinutes: opts?.softGoalMinutes,
					offScreen: opts?.offScreen,
				});
			},
			pause: async (reason = "manual", awayStartedAt) => {
				await runAction({ action: "pause", reason, awayStartedAt });
			},
			resume: async (context) => {
				await runAction({ action: "resume", context });
			},
			stop: async () => {
				await runAction({ action: "stop" });
			},
			setOffScreen: async (enabled) => {
				await runAction({ action: "off-screen", enabled });
			},
			setSoftGoal: async (minutes) => {
				await runAction({ action: "soft-goal", minutes });
			},
			startBreak: async (minutes) => {
				await runAction({ action: "start-break", minutes });
			},
			endBreak: async (resume) => {
				await runAction({ action: "end-break", resume });
			},
			reconcileAway: async (resolution, opts) => {
				await runAction({
					action: "reconcile-away",
					resolution,
					minutes: opts?.minutes,
					resume: opts?.resume,
				});
			},
			switchContext: async (context) => {
				await runAction({ action: "switch-context", context });
			},
			setActiveAtlasCursor: (chatId, planId, nodeId) => {
				const prev = atlasCursorByChatRef.current.get(chatId);
				if (prev && prev.planId === planId && prev.nodeId === nodeId) return;
				atlasCursorByChatRef.current.set(chatId, { planId, nodeId });
				const live = timerRef.current;
				if (
					live.status === "running" &&
					live.context.chatId === chatId &&
					((live.context.planId ?? null) !== planId || (live.context.nodeId ?? null) !== nodeId)
				) {
					void runAction({
						action: "switch-context",
						context: { ...live.context, planId, nodeId },
					});
				}
			},
			updateSettings: async (patch) => {
				try {
					const next = await saveStudyTimeSettingsApi(patch);
					applyStatus(next, activeChatIdRef.current);
					return next.settings;
				} catch {
					return null;
				}
			},
			refresh,
		}),
		[
			loaded,
			timer,
			settings,
			todayTotalMs,
			sittingElapsedMs,
			breakRemainingMs,
			routeContext,
			folders,
			statsOpen,
			sessionTotalFor,
			refreshSessionTotal,
			runAction,
			applyStatus,
			refresh,
		],
	);

	return <StudyTimeContext.Provider value={value}>{children}</StudyTimeContext.Provider>;
}
