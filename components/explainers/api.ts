"use client";
/**
 * Client API & shared session state for adaptive multimodal explainers and
 * local neural TTS (fork feature, docs/multimodal-explainers.md).
 */
import { createContext, createElement, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import {
	EXPLAINERS_HEADER,
	TTS_API,
	TTS_HEADER,
	type ExplainerData,
	type ExplainerEventKind,
	type ExplainerKind,
	type RecastTargetKind,
	type SessionExplainerState,
	type SpeechLocale,
	type StoredRecast,
	type TtsSettings,
	type TtsStatusSnapshot,
} from "@/src/core";

const EMPTY_STATE: SessionExplainerState = { recasts: {}, ankiCards: {} };

export async function fetchSessionExplainers(chatId: string): Promise<SessionExplainerState> {
	const res = await fetch(`/api/explainers/${encodeURIComponent(chatId)}`, { cache: "no-store" });
	if (!res.ok) return EMPTY_STATE;
	const json = (await res.json()) as { state?: SessionExplainerState };
	return json.state ?? EMPTY_STATE;
}

export async function requestExplainerRecast(
	chatId: string,
	payload: { messageId: string; targetKind: RecastTargetKind; sourceText?: string; force?: boolean },
): Promise<{ recast: StoredRecast; cached: boolean }> {
	const res = await fetch(`/api/explainers/${encodeURIComponent(chatId)}/recast`, {
		method: "POST",
		headers: { "Content-Type": "application/json", [EXPLAINERS_HEADER]: "1" },
		body: JSON.stringify(payload),
	});
	const json = (await res.json().catch(() => ({}))) as { recast?: StoredRecast; cached?: boolean; error?: string };
	if (!res.ok || !json.recast) throw new Error(json.error ?? "Could not recast explanation.");
	return { recast: json.recast, cached: Boolean(json.cached) };
}

export async function postExplainerEvent(
	chatId: string,
	event: {
		kind: ExplainerEventKind;
		sourceId: string;
		explainerKind?: ExplainerKind | RecastTargetKind;
		label?: string;
		ok?: boolean;
		attempts?: number;
	},
): Promise<void> {
	await fetch(`/api/explainers/${encodeURIComponent(chatId)}/events`, {
		method: "POST",
		headers: { "Content-Type": "application/json", [EXPLAINERS_HEADER]: "1" },
		body: JSON.stringify(event),
	}).catch(() => {});
}

export async function sendExplainerCardToAnki(
	chatId: string,
	explainerKey: string,
	data: ExplainerData,
): Promise<{ cardId: string; status: string }> {
	const res = await fetch(`/api/explainers/${encodeURIComponent(chatId)}/anki`, {
		method: "POST",
		headers: { "Content-Type": "application/json", [EXPLAINERS_HEADER]: "1" },
		body: JSON.stringify({ explainerKey, data }),
	});
	const json = (await res.json().catch(() => ({}))) as { cardId?: string; status?: string; error?: string };
	if (!res.ok || !json.cardId) throw new Error(json.error ?? "Could not send card to Anki.");
	return { cardId: json.cardId, status: json.status ?? "queued" };
}

// ─── Local TTS API helpers ──────────────────────────────────────────────────

export async function fetchTtsStatus(): Promise<TtsStatusSnapshot | null> {
	try {
		const res = await fetch(TTS_API, { cache: "no-store" });
		if (!res.ok) return null;
		return (await res.json()) as TtsStatusSnapshot;
	} catch {
		return null;
	}
}

export async function updateTtsSettings(patch: Partial<TtsSettings>): Promise<TtsStatusSnapshot> {
	const res = await fetch(TTS_API, {
		method: "PUT",
		headers: { "Content-Type": "application/json", [TTS_HEADER]: "1" },
		body: JSON.stringify(patch),
	});
	const json = (await res.json().catch(() => ({}))) as TtsStatusSnapshot & { error?: string };
	if (!res.ok) throw new Error(json.error ?? "Could not update TTS settings.");
	return json;
}

export async function startTtsDownload(voiceId: string): Promise<TtsStatusSnapshot> {
	const res = await fetch(`${TTS_API}/model`, {
		method: "POST",
		headers: { "Content-Type": "application/json", [TTS_HEADER]: "1" },
		body: JSON.stringify({ voiceId }),
	});
	const json = (await res.json().catch(() => ({}))) as TtsStatusSnapshot & { error?: string };
	if (!res.ok) throw new Error(json.error ?? "Could not start voice download.");
	return json;
}

export async function deleteTtsVoice(voiceId: string, cancelOnly = false): Promise<TtsStatusSnapshot> {
	const res = await fetch(`${TTS_API}/model`, {
		method: "DELETE",
		headers: { "Content-Type": "application/json", [TTS_HEADER]: "1" },
		body: JSON.stringify({ voiceId, cancelOnly }),
	});
	const json = (await res.json().catch(() => ({}))) as TtsStatusSnapshot & { error?: string };
	if (!res.ok) throw new Error(json.error ?? "Could not remove voice.");
	return json;
}

/** Synthesizes one clip via local neural TTS; returns Blob or null if unavailable (caller falls back to Web Speech). */
export async function synthesizeLocalTtsWav(
	text: string,
	locale: SpeechLocale,
	speed = 1.0,
	signal?: AbortSignal,
): Promise<Blob | null> {
	try {
		const res = await fetch(`${TTS_API}/synthesize`, {
			method: "POST",
			headers: { "Content-Type": "application/json", [TTS_HEADER]: "1" },
			body: JSON.stringify({ text, locale, speed }),
			signal,
		});
		if (!res.ok) return null;
		return await res.blob();
	} catch {
		return null;
	}
}

// ─── Session Context (recasts, Anki status, shared frame/step progress, voice loop) ─

export interface ExplainerSessionContextValue {
	chatId: string;
	state: SessionExplainerState;
	/** In-flight recast requests keyed by `${messageId}:${targetKind}`. */
	loadingRecasts: ReadonlySet<string>;
	/** Active tab per assistant message (`"original"` or a `RecastTargetKind`). */
	activeTabs: Record<string, "original" | RecastTargetKind>;
	setActiveTab: (messageId: string, tab: "original" | RecastTargetKind) => void;
	recast: (messageId: string, targetKind: RecastTargetKind, sourceText?: string) => Promise<void>;
	recordEvent: (event: {
		kind: ExplainerEventKind;
		sourceId: string;
		explainerKind?: ExplainerKind | RecastTargetKind;
		label?: string;
		ok?: boolean;
		attempts?: number;
	}) => void;
	sendToAnki: (explainerKey: string, data: ExplainerData) => Promise<{ cardId: string; status: string }>;
	/** Shared index per card (frame index / stepper step / active part) synced with Side Panel. */
	getCardIndex: (key: string) => number;
	setCardIndex: (key: string, index: number) => void;
	/** Opt-in Voice Walk & Learn mode (auto-plays Chalkboard Audio + prompts dictation after playback). */
	voiceLoopEnabled: boolean;
	setVoiceLoopEnabled: (on: boolean) => void;
}

const ExplainerSessionContext = createContext<ExplainerSessionContextValue | null>(null);

export function ExplainerSessionProvider({ chatId, children }: { chatId: string; children: ReactNode }) {
	const [state, setState] = useState<SessionExplainerState>(EMPTY_STATE);
	const [loadingRecasts, setLoadingRecasts] = useState<Set<string>>(() => new Set());
	const [activeTabs, setActiveTabs] = useState<Record<string, "original" | RecastTargetKind>>({});
	const [cardIndices, setCardIndices] = useState<Record<string, number>>({});
	const [voiceLoopEnabled, setVoiceLoopEnabled] = useState(false);
	const mountedRef = useRef(true);

	useEffect(() => {
		mountedRef.current = true;
		setState(EMPTY_STATE);
		setActiveTabs({});
		setCardIndices({});
		void fetchSessionExplainers(chatId).then((loaded) => {
			if (mountedRef.current) setState(loaded);
		});
		return () => {
			mountedRef.current = false;
		};
	}, [chatId]);

	const setActiveTab = useCallback((messageId: string, tab: "original" | RecastTargetKind) => {
		setActiveTabs((prev) => ({ ...prev, [messageId]: tab }));
	}, []);

	const recast = useCallback(async (messageId: string, targetKind: RecastTargetKind, sourceText?: string) => {
		const key = `${messageId}:${targetKind}`;
		setLoadingRecasts((prev) => new Set(prev).add(key));
		try {
			const { recast: saved } = await requestExplainerRecast(chatId, { messageId, targetKind, sourceText });
			if (!mountedRef.current) return;
			setState((prev) => ({
				...prev,
				recasts: {
					...prev.recasts,
					[messageId]: { ...(prev.recasts[messageId] ?? {}), [targetKind]: saved },
				},
			}));
			setActiveTabs((prev) => ({ ...prev, [messageId]: targetKind }));
		} finally {
			if (mountedRef.current) {
				setLoadingRecasts((prev) => {
					const next = new Set(prev);
					next.delete(key);
					return next;
				});
			}
		}
	}, [chatId]);

	const recordEvent = useCallback((event: Parameters<ExplainerSessionContextValue["recordEvent"]>[0]) => {
		void postExplainerEvent(chatId, event);
	}, [chatId]);

	const sendToAnki = useCallback(async (explainerKey: string, data: ExplainerData) => {
		const res = await sendExplainerCardToAnki(chatId, explainerKey, data);
		if (mountedRef.current) {
			setState((prev) => ({ ...prev, ankiCards: { ...prev.ankiCards, [explainerKey]: res.cardId } }));
		}
		return res;
	}, [chatId]);

	const getCardIndex = useCallback((key: string) => cardIndices[key] ?? 0, [cardIndices]);
	const setCardIndex = useCallback((key: string, index: number) => {
		setCardIndices((prev) => (prev[key] === index ? prev : { ...prev, [key]: index }));
	}, []);

	return createElement(
		ExplainerSessionContext.Provider,
		{
			value: {
				chatId,
				state,
				loadingRecasts,
				activeTabs,
				setActiveTab,
				recast,
				recordEvent,
				sendToAnki,
				getCardIndex,
				setCardIndex,
				voiceLoopEnabled,
				setVoiceLoopEnabled,
			},
		},
		children,
	);
}

export function useExplainerSession(): ExplainerSessionContextValue | null {
	return useContext(ExplainerSessionContext);
}
