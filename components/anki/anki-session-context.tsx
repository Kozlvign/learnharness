"use client";
/**
 * Shared per-session Anki card ledger context.
 *
 * Replaces the N+1 mount storm where every `AnkiCardChip` and every answered
 * probe/recall `AnkiQuestionCard` fired its own `GET /api/anki/cards/<id>`
 * request (and `SessionOpeningRitual` fired a connection-blocking `GET /api/anki`).
 *
 * Seeded server-side by `app/chat/[id]/page.tsx` for zero requests on open;
 * refreshed in a single fast ledger-only fetch on `anki-changed` / reconnect.
 * Components mounted outside `AnkiSessionProvider` (e.g. unit tests) fall back
 * cleanly to individual `loadAnkiCard` reads.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { AnkiCardRecord } from "@/src/core";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { loadAnkiChatLedger } from "./api";

export interface AnkiSessionValue {
	chatId: string;
	cards: readonly AnkiCardRecord[];
	byId: ReadonlyMap<string, AnkiCardRecord>;
	queuedCount: number;
	refresh: () => Promise<void>;
	setCard: (id: string, record: AnkiCardRecord | null) => void;
}

const AnkiSessionContext = createContext<AnkiSessionValue | null>(null);

export function useOptionalAnkiSession(): AnkiSessionValue | null {
	return useContext(AnkiSessionContext);
}

export function AnkiSessionProvider({
	chatId,
	initialCards,
	children,
}: {
	chatId: string;
	initialCards?: AnkiCardRecord[];
	children: ReactNode;
}) {
	const [cards, setCards] = useState<AnkiCardRecord[]>(() => initialCards ?? []);
	const hasSeedRef = useRef(initialCards !== undefined);
	const requestIdRef = useRef(0);

	const refresh = useCallback(async () => {
		const ticket = ++requestIdRef.current;
		try {
			const next = await loadAnkiChatLedger(chatId);
			if (ticket === requestIdRef.current) setCards(next);
		} catch {
			/* best-effort status read */
		}
	}, [chatId]);

	useEffect(() => {
		if (hasSeedRef.current) {
			hasSeedRef.current = false;
			return;
		}
		void refresh();
	}, [refresh]);

	useServerEvent("anki-changed", (event) => {
		if (!event.chatId || event.chatId === chatId) void refresh();
	});
	useServerResync(() => void refresh());

	const setCard = useCallback((id: string, record: AnkiCardRecord | null) => {
		setCards((prev) => {
			if (record === null) {
				if (!prev.some((c) => c.id === id)) return prev;
				return prev.filter((c) => c.id !== id);
			}
			const idx = prev.findIndex((c) => c.id === id);
			if (idx === -1) return [record, ...prev];
			const next = prev.slice();
			next[idx] = record;
			return next;
		});
	}, []);

	const byId = useMemo(() => {
		const map = new Map<string, AnkiCardRecord>();
		for (const card of cards) map.set(card.id, card);
		return map;
	}, [cards]);

	const queuedCount = useMemo(
		() => cards.reduce((count, card) => count + (card.status === "queued" ? 1 : 0), 0),
		[cards],
	);

	const value = useMemo<AnkiSessionValue>(
		() => ({ chatId, cards, byId, queuedCount, refresh, setCard }),
		[chatId, cards, byId, queuedCount, refresh, setCard],
	);

	return <AnkiSessionContext.Provider value={value}>{children}</AnkiSessionContext.Provider>;
}
