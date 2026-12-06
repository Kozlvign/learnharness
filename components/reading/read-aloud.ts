"use client";
/**
 * Read aloud (fork feature, docs/reading-flow.md): the browser's own speech
 * voices (Web Speech API) — offline, nothing to download, nothing sent
 * anywhere. One message speaks at a time; it never starts on its own.
 *
 * - The text goes in short pieces (splitSpeechChunks): some voices stop
 *   partway through a long utterance.
 * - With no voice chosen, a calm voice of the tutor's language is picked:
 *   the deeper, neutral voices first (Antonio, Daniel… in Portuguese; Guy,
 *   Davis, David… in English), a natural/online voice before a plain one.
 * - Stop: the message's button, Esc (components/keyboard-shortcuts.tsx),
 *   another message's button, or leaving the session.
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import { splitSpeechChunks, TTS_API, TTS_HEADER, type ReadAloudPrefs, type SpeechLocale } from "@/src/core";

/** The structural slice of SpeechSynthesisVoice the picker reads. */
export interface VoiceLike {
	voiceURI: string;
	name: string;
	lang: string;
	localService?: boolean;
	default?: boolean;
}

/** Deeper, neutral voices first, per language (names as Windows, Edge,
 *  Chrome and macOS give them). */
const PREFERRED: Record<SpeechLocale, RegExp[]> = {
	"pt-BR": [/\bantonio\b/i, /\bdaniel\b/i, /\b(?:donato|fabio|humberto|julio|nicolau|valerio|leandro)\b/i],
	en: [/\b(?:guy|davis|andrew|brian|christopher|eric|roger|steffan)\b/i, /\b(?:david|mark|george|james|daniel|alex|fred)\b/i],
};

function langOf(voice: VoiceLike): string {
	return voice.lang.replace(/_/g, "-").toLowerCase();
}

/** The voices for a language: its exact region first, then the same language. */
export function voicesForLocale<V extends VoiceLike>(voices: readonly V[], locale: SpeechLocale): V[] {
	const exact = locale.toLowerCase();
	const base = exact.split("-")[0]!;
	const rank = (voice: V) => (langOf(voice) === exact ? 0 : langOf(voice).split("-")[0] === base ? 1 : 2);
	return voices.filter((voice) => rank(voice) < 2).sort((a, b) => rank(a) - rank(b));
}

/** The chosen voice when it still exists; otherwise the calmest voice of the
 *  tutor's language; null leaves the browser's default. */
export function pickVoice<V extends VoiceLike>(voices: readonly V[], locale: SpeechLocale, voiceURI: string): V | null {
	if (voiceURI) {
		const chosen = voices.find((voice) => voice.voiceURI === voiceURI);
		if (chosen) return chosen;
	}
	const candidates = voicesForLocale(voices, locale);
	if (!candidates.length) return null;
	const exact = locale.toLowerCase();
	const score = (voice: V) => {
		const preferred = PREFERRED[locale].findIndex((pattern) => pattern.test(voice.name));
		return (langOf(voice) === exact ? 0 : 100)
			+ (preferred < 0 ? 10 * PREFERRED[locale].length : 10 * preferred)
			+ (/natural|online|neural/i.test(voice.name) ? 0 : 2)
			+ (voice.localService === false ? 0 : 1);
	};
	return [...candidates].sort((a, b) => score(a) - score(b))[0] ?? null;
}

export function isReadAloudAvailable(): boolean {
	return typeof window !== "undefined" && "speechSynthesis" in window && typeof window.SpeechSynthesisUtterance === "function";
}

// ─── the one speaking message ────────────────────────────────────────────────

let speakingId: string | null = null;
let token = 0;
let activeAudio: HTMLAudioElement | null = null;
let activeAudioUrl: string | null = null;
let activeAbort: AbortController | null = null;
const listeners = new Set<() => void>();

function setSpeaking(id: string | null) {
	if (speakingId === id) return;
	speakingId = id;
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => { listeners.delete(listener); };
}

export function isReadingAloud(): boolean {
	return speakingId !== null;
}

/** The id of the message being read, or null. */
export function useSpeakingId(): string | null {
	return useSyncExternalStore(subscribe, () => speakingId, () => null);
}

/** Whether this browser can speak; false during server render and the first paint. */
export function useReadAloudAvailable(): boolean {
	const [available, setAvailable] = useState(false);
	useEffect(() => setAvailable(isReadAloudAvailable()), []);
	return available;
}

/** The installed voices; they often arrive a moment after the page loads. */
export function useVoices(): SpeechSynthesisVoice[] {
	const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
	useEffect(() => {
		if (!isReadAloudAvailable()) return;
		const synth = window.speechSynthesis;
		const load = () => setVoices(synth.getVoices());
		load();
		synth.addEventListener?.("voiceschanged", load);
		return () => synth.removeEventListener?.("voiceschanged", load);
	}, []);
	return voices;
}

export function stopReadAloud() {
	token++;
	activeAbort?.abort();
	activeAbort = null;
	if (activeAudio) {
		activeAudio.pause();
		activeAudio.src = "";
		activeAudio = null;
	}
	if (activeAudioUrl) {
		URL.revokeObjectURL(activeAudioUrl);
		activeAudioUrl = null;
	}
	if (isReadAloudAvailable()) window.speechSynthesis.cancel();
	setSpeaking(null);
}

function speakWithSystemVoices(mine: number, chunks: readonly string[], prefs: ReadAloudPrefs, locale: SpeechLocale) {
	if (!isReadAloudAvailable()) {
		if (token === mine) setSpeaking(null);
		return;
	}
	const synth = window.speechSynthesis;
	const voice = pickVoice(synth.getVoices(), locale, prefs.voiceURI);
	chunks.forEach((chunk, index) => {
		const utterance = new window.SpeechSynthesisUtterance(chunk);
		if (voice) utterance.voice = voice;
		utterance.lang = voice?.lang ?? locale;
		utterance.rate = prefs.rate;
		utterance.pitch = prefs.pitch;
		if (index === chunks.length - 1) utterance.onend = () => { if (token === mine) setSpeaking(null); };
		utterance.onerror = (event) => {
			// cancel() interrupts every queued piece; only a real failure ends the reading here.
			if (token === mine && event.error !== "interrupted" && event.error !== "canceled") stopReadAloud();
		};
		synth.speak(utterance);
	});
}

/** Reads `text` (already speech text: speechTextFromMarkdown) as message `id`.
 *  Uses local neural TTS when ready (and when no explicit browser voiceURI is pinned
 *  outside tests), seamlessly falling back to Web Speech API. */
export function readAloud(id: string, text: string, prefs: ReadAloudPrefs, locale: SpeechLocale): boolean {
	stopReadAloud();
	const chunks = splitSpeechChunks(text);
	if (!chunks.length) return false;
	const canSystem = isReadAloudAvailable();
	const canNeural = typeof window !== "undefined" && typeof fetch === "function" && typeof Audio === "function" && !prefs.voiceURI;
	if (!canSystem && !canNeural) return false;

	const mine = ++token;
	setSpeaking(id);

	// In test environments or when an explicit system voice is chosen, go straight to Web Speech.
	if (!canNeural || (typeof process !== "undefined" && process.env?.NODE_ENV === "test")) {
		speakWithSystemVoices(mine, chunks, prefs, locale);
		return true;
	}

	const controller = new AbortController();
	activeAbort = controller;
	void fetch(`${TTS_API}/synthesize`, {
		method: "POST",
		headers: { "Content-Type": "application/json", [TTS_HEADER]: "1" },
		body: JSON.stringify({ text: text.slice(0, 1900), locale, speed: prefs.rate }),
		signal: controller.signal,
	})
		.then((res) => (res.ok ? res.blob() : null))
		.then((blob) => {
			if (token !== mine) return;
			if (!blob) {
				speakWithSystemVoices(mine, chunks, prefs, locale);
				return;
			}
			const url = URL.createObjectURL(blob);
			activeAudioUrl = url;
			const audio = new Audio(url);
			activeAudio = audio;
			audio.onended = () => { if (token === mine) stopReadAloud(); };
			audio.onerror = () => { if (token === mine) speakWithSystemVoices(mine, chunks, prefs, locale); };
			void audio.play().catch(() => { if (token === mine) speakWithSystemVoices(mine, chunks, prefs, locale); });
		})
		.catch(() => {
			if (token === mine) speakWithSystemVoices(mine, chunks, prefs, locale);
		});
	return true;
}

/** A short sample with the given settings (Settings → Reading → Test voice). */
export function testVoice(prefs: ReadAloudPrefs, locale: SpeechLocale): boolean {
	const sample = locale === "pt-BR"
		? "Esta é a voz que vai ler as explicações. Suponha que s é racional; então dois s também é."
		: "This is the voice that will read the explanations. Suppose s is rational; then two s is rational too.";
	return readAloud("lh:test-voice", sample, prefs, locale);
}
