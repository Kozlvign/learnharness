"use client";
/**
 * Fork: living glossary (docs/glossary.md).
 *
 * React context + data hook that feeds inline highlighting (`MessageResponse`),
 * the inline term cards, the Session Side Panel Glossary tab, and the Home
 * Global Glossary panel.
 *
 * Wrap any non-tutor surface (such as user messages or the card's own body)
 * in `<GlossarySurfaceContext.Provider value={null}>` to opt out cleanly.
 */
import {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	buildGlossaryMatcher,
	markableGlossary,
	type GlossaryMatcher,
	type GlossaryPhase,
	type GlossaryResolvedEntry,
	type GlossarySettings,
	type GlossaryToolInput,
	type GlossaryView,
} from "@/src/core";
import { useServerEvent } from "@/components/server-events";
import {
	createGlossaryEntryApi,
	deleteGlossaryEntryApi,
	extractSessionGlossaryApi,
	fetchGlossaryView,
	muteGlossaryEntryApi,
	recordGlossaryLookupApi,
	sendGlossaryToAnkiApi,
	updateGlossaryEntryApi,
} from "./api";

export interface GlossarySurfaceValue {
	enabled: boolean;
	entries: readonly GlossaryResolvedEntry[];
	byId: ReadonlyMap<string, GlossaryResolvedEntry>;
	matcher: GlossaryMatcher;
	chatId?: string;
	phase?: GlossaryPhase;
	/** Practice and probing hide definitions until the learner clicks Reveal. */
	spoilerGuard: boolean;
	ankiEnabled: boolean;
	onLookup?: (entryId: string, revealed: boolean) => void;
	onJumpToMessage?: (entry: GlossaryResolvedEntry) => void;
	onAskSideChat?: (entry: GlossaryResolvedEntry, anchorEl: HTMLElement | null) => void;
	onOpenStudySheet?: (nodeId: string) => void;
	onSendToAnki?: (entryId: string) => Promise<{ cardId: string; status: "queued" | "sent" }>;
	onEdit?: (entryId: string, input: GlossaryToolInput) => Promise<void>;
	onDelete?: (entryId: string) => Promise<void>;
	onMute?: (entryId: string, muted: boolean) => Promise<void>;
}

export const GlossarySurfaceContext = createContext<GlossarySurfaceValue | null>(null);

export function useGlossarySurface(): GlossarySurfaceValue | null {
	return useContext(GlossarySurfaceContext);
}

export interface GlossaryController {
	loading: boolean;
	error: string | null;
	settings: GlossarySettings | null;
	entries: GlossaryResolvedEntry[];
	byId: ReadonlyMap<string, GlossaryResolvedEntry>;
	matcher: GlossaryMatcher;
	extractor: { running: boolean; queued: boolean; error?: string } | null;
	ankiEnabled: boolean;
	refresh: () => Promise<void>;
	createEntry: (input: GlossaryToolInput) => Promise<void>;
	editEntry: (entryId: string, input: GlossaryToolInput) => Promise<void>;
	deleteEntry: (entryId: string) => Promise<void>;
	muteEntry: (entryId: string, muted: boolean) => Promise<void>;
	sendToAnki: (entryId: string) => Promise<{ cardId: string; status: "queued" | "sent" }>;
	extractNow: () => Promise<void>;
	recordLookup: (entryId: string, phase: GlossaryPhase, revealed: boolean) => void;
}

export function useGlossary(chatId?: string, initialView?: GlossaryView): GlossaryController {
	const [view, setView] = useState<GlossaryView | null>(() => initialView ?? null);
	const [loading, setLoading] = useState(() => initialView === undefined);
	const [error, setError] = useState<string | null>(null);
	const seededChatIdRef = useRef<string | undefined>(initialView !== undefined ? chatId : undefined);
	const hasSeedRef = useRef(initialView !== undefined);
	const chatIdRef = useRef(chatId);
	chatIdRef.current = chatId;

	const refresh = useCallback(async () => {
		try {
			const next = await fetchGlossaryView(chatIdRef.current);
			setView(next);
			setError(null);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not load the glossary.");
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		if (hasSeedRef.current && seededChatIdRef.current === chatId) {
			hasSeedRef.current = false;
			return;
		}
		setLoading(true);
		void refresh();
	}, [chatId, refresh]);

	useServerEvent("glossary-changed", (payload) => {
		if (!payload.chatId || !chatIdRef.current || payload.chatId === chatIdRef.current) {
			void refresh();
		}
	});

	// Anki status badges inside glossary cards stay current when Anki flushes.
	useServerEvent("anki-changed", (payload) => {
		if (!chatIdRef.current || payload.chatId === chatIdRef.current) {
			void refresh();
		}
	});

	const entries = useMemo(() => (Array.isArray(view?.entries) ? view.entries : []), [view]);
	const byId = useMemo(() => {
		const map = new Map<string, GlossaryResolvedEntry>();
		for (const entry of entries) map.set(entry.id, entry);
		return map;
	}, [entries]);

	const enabled = view?.settings?.enabled ?? true;
	const matcherSpec = useMemo(() => {
		if (!enabled) return "[]";
		return JSON.stringify(
			markableGlossary(entries).map((entry) => [entry.id, entry.term, entry.aliases]),
		);
	}, [enabled, entries]);
	const matcher = useMemo(() => {
		const tuples = JSON.parse(matcherSpec) as Array<[string, string, string[]]>;
		return buildGlossaryMatcher(tuples.map(([id, term, aliases]) => ({ id, term, aliases })));
	}, [matcherSpec]);

	const createEntry = useCallback(async (input: GlossaryToolInput) => {
		const res = await createGlossaryEntryApi(chatIdRef.current ? { ...input, chatId: chatIdRef.current } : input);
		setView(res.view);
	}, []);

	const editEntry = useCallback(async (entryId: string, input: GlossaryToolInput) => {
		await updateGlossaryEntryApi(entryId, input);
		await refresh();
	}, [refresh]);

	const deleteEntry = useCallback(async (entryId: string) => {
		await deleteGlossaryEntryApi(entryId);
		await refresh();
	}, [refresh]);

	const muteEntry = useCallback(async (entryId: string, muted: boolean) => {
		if (!chatIdRef.current) return;
		const next = await muteGlossaryEntryApi(entryId, chatIdRef.current, muted);
		setView(next);
	}, []);

	const sendToAnki = useCallback(async (entryId: string) => {
		const result = await sendGlossaryToAnkiApi(entryId, chatIdRef.current);
		await refresh();
		return result;
	}, [refresh]);

	const extractNow = useCallback(async () => {
		if (!chatIdRef.current) return;
		const next = await extractSessionGlossaryApi(chatIdRef.current);
		setView(next);
	}, []);

	// Debounce non-reveal hover/open lookups per entry so hovering back and
	// forth in quick succession counts as one lookup; practice/probe reveals
	// are always sent immediately.
	const lastLookupAt = useRef<Map<string, number>>(new Map());
	const recordLookup = useCallback((entryId: string, phase: GlossaryPhase, revealed: boolean) => {
		const activeChatId = chatIdRef.current;
		if (!activeChatId) return;
		if (!revealed) {
			const now = Date.now();
			const prev = lastLookupAt.current.get(entryId) ?? 0;
			if (now - prev < 5_000) return;
			lastLookupAt.current.set(entryId, now);
		}
		void recordGlossaryLookupApi({ chatId: activeChatId, entryId, phase, revealed }).catch(() => {
			/* lookup telemetry is best-effort */
		});
	}, []);

	return {
		loading,
		error,
		settings: view?.settings ?? null,
		entries,
		byId,
		matcher,
		extractor: view?.extractor ?? null,
		ankiEnabled: view?.ankiEnabled ?? false,
		refresh,
		createEntry,
		editEntry,
		deleteEntry,
		muteEntry,
		sendToAnki,
		extractNow,
		recordLookup,
	};
}
