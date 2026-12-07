"use client";
/**
 * Neuro-pacing in the app frame (fork, Wave 3 — Pillar 3.4b,
 * docs/wave3-synthesis-and-transfer.md): the live status for the timer pill
 * and Home, the wakeful-rest invitation at natural boundaries (a finished
 * question run, a concluded practice problem, a submitted reconstruction,
 * the timer's soft goal), the rest itself, the nightly replay, and its
 * optional silent reminder. Calm by default, zero tokens. Mounted inside the
 * StudyTimeProvider.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { NeuroPacingStatus, NightlyMark, NightlyReplayPackage } from "@/src/core";
import { useOptionalStudyTime } from "@/components/study-time/study-time-provider";
import { playGentleStudyTone } from "@/components/study-time/sound";
import { useCoalescedRefresh } from "@/components/use-coalesced-refresh";
import { fetchNeuroPacingStatus, fetchNightlyReplay, postNeuroPacingEvent } from "./api";
import { STUDY_BOUNDARY_EVENT } from "./boundary";
import { NightlyReplayDialog } from "./nightly-replay-dialog";
import { WakefulRestInvite, WakefulRestOverlay } from "./wakeful-rest-overlay";

const STATUS_REFRESH_MS = 2 * 60_000;
/** An unanswered invitation fades after this long and counts as skipped. */
const INVITE_TTL_MS = 45_000;
const REMINDER_KEY = "lh-nightly-reminded";

export interface NeuroPacingContextValue {
	status: NeuroPacingStatus | null;
	/** Start a wakeful rest now (the timer popover's shortcut). */
	startRest(): void;
	openNightly(): void;
}

const NeuroPacingContext = createContext<NeuroPacingContextValue | null>(null);

export function useOptionalNeuroPacing(): NeuroPacingContextValue | null {
	return useContext(NeuroPacingContext);
}

function notifySilently(title: string, body: string): void {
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

export function NeuroPacingProvider({ children }: { children: ReactNode }) {
	const studyTime = useOptionalStudyTime();
	const [status, setStatus] = useState<NeuroPacingStatus | null>(null);
	const [invite, setInvite] = useState<string | null>(null);
	const [resting, setResting] = useState<{ boundary: string } | null>(null);
	const [nightly, setNightly] = useState<NightlyReplayPackage | null>(null);
	const statusRef = useRef(status);
	statusRef.current = status;

	const refresh = useCallback(async () => {
		try {
			setStatus(await fetchNeuroPacingStatus());
		} catch {
			/* the status is a nicety: keep the last one */
		}
	}, []);

	useEffect(() => {
		void refresh();
		const timer = window.setInterval(() => void refresh(), STATUS_REFRESH_MS);
		return () => window.clearInterval(timer);
	}, [refresh]);
	useCoalescedRefresh(["neuro-pacing-changed", "mastery-changed", "study-time-changed"], refresh);

	const offer = useCallback((boundary: string) => {
		const current = statusRef.current;
		if (!current?.wakefulRestEligible) return;
		setInvite((existing) => existing ?? boundary);
	}, []);

	// Natural boundaries announced by the surfaces.
	useEffect(() => {
		const onBoundary = (event: Event) => {
			const kind = (event as CustomEvent<{ kind?: string }>).detail?.kind;
			if (typeof kind === "string") offer(kind);
		};
		window.addEventListener(STUDY_BOUNDARY_EVENT, onBoundary);
		return () => window.removeEventListener(STUDY_BOUNDARY_EVENT, onBoundary);
	}, [offer]);

	// The timer's soft goal reached while the app is open.
	const softGoalReachedAt = studyTime?.timer.softGoalReachedAt ?? null;
	const lastGoal = useRef<string | null | undefined>(undefined);
	useEffect(() => {
		const before = lastGoal.current;
		lastGoal.current = softGoalReachedAt;
		if (before === null && softGoalReachedAt) offer("soft-goal");
	}, [softGoalReachedAt, offer]);

	const skip = useCallback((boundary: string) => {
		setInvite(null);
		void postNeuroPacingEvent({ kind: "rest_skipped", boundary }).catch(() => undefined);
	}, []);

	// An unanswered invitation fades on its own.
	useEffect(() => {
		if (!invite) return;
		const timer = window.setTimeout(() => skip(invite), INVITE_TTL_MS);
		return () => window.clearTimeout(timer);
	}, [invite, skip]);

	const startRest = useCallback((boundary = "manual") => {
		setInvite(null);
		setResting({ boundary });
	}, []);

	const endRest = useCallback(
		(seconds: number, completed: boolean) => {
			const boundary = resting?.boundary ?? "manual";
			setResting(null);
			if (completed && studyTime?.settings.soundEnabled) playGentleStudyTone();
			void postNeuroPacingEvent({ kind: "rest_completed", seconds, boundary }).catch(() => undefined);
		},
		[resting, studyTime?.settings.soundEnabled],
	);

	const openNightly = useCallback(() => {
		void fetchNightlyReplay()
			.then((replay) => {
				if (replay.items.length > 0) setNightly(replay);
			})
			.catch(() => undefined);
	}, []);

	const finishNightly = useCallback(
		(marks: Record<string, NightlyMark>) => {
			const dayKey = nightly?.dayKey;
			void postNeuroPacingEvent({ kind: "nightly_completed", marks, ...(dayKey ? { dayKey } : {}) }).catch(() => undefined);
		},
		[nightly],
	);

	// The optional silent reminder, once per study day, at the chosen hour.
	useEffect(() => {
		if (!status?.settings.nightlyReplayEnabled || !status.settings.nightlyReminderEnabled) return;
		if (status.nightlyAvailableCount === 0 || status.nightlyCompletedToday) return;
		if (new Date(status.serverNow).getHours() < status.settings.nightlyReminderHour) return;
		const today = new Date(status.serverNow).toDateString();
		try {
			if (window.localStorage.getItem(REMINDER_KEY) === today) return;
			window.localStorage.setItem(REMINDER_KEY, today);
		} catch {
			return;
		}
		notifySilently("Nightly replay", `${status.nightlyAvailableCount} ideas from today, about 3 minutes.`);
	}, [status]);

	const value = useMemo<NeuroPacingContextValue>(() => ({ status, startRest: () => startRest("manual"), openNightly }), [status, startRest, openNightly]);
	const seconds = status?.settings.wakefulRestSeconds ?? 20;

	return (
		<NeuroPacingContext.Provider value={value}>
			{children}
			{invite && !resting && <WakefulRestInvite seconds={seconds} onAccept={() => startRest(invite)} onSkip={() => skip(invite)} />}
			{resting && <WakefulRestOverlay seconds={seconds} onDone={endRest} />}
			{nightly && <NightlyReplayDialog replay={nightly} onFinish={finishNightly} onClose={() => setNightly(null)} />}
		</NeuroPacingContext.Provider>
	);
}
