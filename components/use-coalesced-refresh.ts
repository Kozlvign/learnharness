"use client";

/**
 * Coalesced refetches for live notifications (fork, docs/performance.md).
 *
 * One learner action can fan out into a burst of notifications: an answer
 * in the question bank announces `questions-changed`, then the ledger's
 * `mastery-changed`, then the session sync's `mastery-changed` again. A
 * view that refetched on each one ran three identical fetches, racing.
 *
 * `useCoalescedRefresh` folds a burst into ONE refetch, a moment after the
 * last notification (trailing debounce), and never runs two at once
 * (single flight): a notification that arrives while a refetch runs queues
 * exactly one more, after it. The coalescer itself is a plain function so
 * tests drive it with fake timers.
 */

import { useEffect, useRef } from "react";
import type { ServerEventType, ServerEvents } from "@/src/core";
import { useNotifyHub } from "./server-events";

/** The default quiet time before a burst's refetch. */
export const COALESCE_DELAY_MS = 150;

export interface CoalescerTimers {
	setTimeout(cb: () => void, ms: number): unknown;
	clearTimeout(handle: unknown): void;
}

const realTimers: CoalescerTimers = {
	setTimeout: (cb, ms) => setTimeout(cb, ms),
	clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** A trailing-debounced, single-flight runner. `trigger` (re)starts the
 *  quiet time; `cancel` drops a pending run (unmount). */
export function createCoalescer(run: () => unknown, delayMs = COALESCE_DELAY_MS, timers: CoalescerTimers = realTimers) {
	let timer: unknown = null;
	let running = false;
	let again = false;
	let cancelled = false;
	const fire = () => {
		timer = null;
		if (cancelled) return;
		if (running) {
			again = true;
			return;
		}
		running = true;
		let result: unknown;
		try {
			result = run();
		} catch (err) {
			console.error("[events] refresh failed:", err);
		}
		void Promise.resolve(result)
			.catch((err: unknown) => console.error("[events] refresh failed:", err))
			.finally(() => {
				running = false;
				if (again && !cancelled) {
					again = false;
					schedule();
				}
			});
	};
	const schedule = () => {
		if (timer !== null) timers.clearTimeout(timer);
		timer = timers.setTimeout(fire, delayMs);
	};
	return {
		trigger() {
			if (cancelled) return;
			if (running) {
				again = true;
				return;
			}
			schedule();
		},
		cancel() {
			cancelled = true;
			if (timer !== null) timers.clearTimeout(timer);
			timer = null;
		},
	};
}

export type CoalescedEventFilter = <K extends ServerEventType>(type: K, payload: ServerEvents[K]) => boolean;

/**
 * Refetch once per burst of the given notifications. `refresh` is a
 * latest-ref (inline closures are fine); `accept` may drop notifications
 * this view does not care about (e.g. another session's mastery change).
 */
export function useCoalescedRefresh(
	types: readonly ServerEventType[],
	refresh: () => unknown,
	options: { delayMs?: number; accept?: CoalescedEventFilter } = {},
): void {
	const hub = useNotifyHub();
	if (!hub) throw new Error("useCoalescedRefresh requires <ServerEventsProvider>");
	const refreshRef = useRef(refresh);
	refreshRef.current = refresh;
	const acceptRef = useRef(options.accept);
	acceptRef.current = options.accept;
	const key = types.join("|");
	const delayMs = options.delayMs ?? COALESCE_DELAY_MS;
	useEffect(() => {
		const coalescer = createCoalescer(() => refreshRef.current(), delayMs);
		const offs = (key ? (key.split("|") as ServerEventType[]) : []).map((type) =>
			hub.subscribe(type, (payload) => {
				const accept = acceptRef.current;
				if (accept && !accept(type, payload as ServerEvents[typeof type])) return;
				coalescer.trigger();
			}),
		);
		return () => {
			for (const off of offs) off();
			coalescer.cancel();
		};
	}, [hub, key, delayMs]);
}

/** Whether a `mastery-changed` notification may concern this session: a
 *  notification without a session list concerns every view. */
export function masteryChangeConcerns(payload: ServerEvents["mastery-changed"], chatId: string | null | undefined): boolean {
	if (!payload.chatIds) return true;
	return chatId ? payload.chatIds.includes(chatId) : false;
}
