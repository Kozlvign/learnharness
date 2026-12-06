"use client";
/**
 * Synchronized Chalkboard Audio player (fork feature, docs/multimodal-explainers.md — Phase 3).
 *
 * Plays a Storyboard frame by frame:
 *  - Synthesizes each frame via local neural TTS (`/api/tts/synthesize`),
 *    prefetching `frame[i + 1]` in parallel while `frame[i]` plays for
 *    gapless transitions.
 *  - Falls back transparently to the browser's Web Speech API (`speechSynthesis`)
 *    when no local neural voice is downloaded yet.
 *  - Advances the visual frame in lockstep with audio and invokes `onComplete`
 *    when the final beat ends (driving the optional Voice Walk & Learn loop).
 */
import type { ReadAloudPrefs, SpeechLocale } from "@/src/core";
import { isReadAloudAvailable, pickVoice, stopReadAloud } from "@/components/reading/read-aloud";
import { synthesizeLocalTtsWav } from "./api";

export interface ChalkboardBeat {
	id: string;
	text: string;
}

export interface ChalkboardPlaybackOptions {
	beats: readonly ChalkboardBeat[];
	startIndex: number;
	locale: SpeechLocale;
	speed: number;
	ttsPrefs: ReadAloudPrefs;
	onFrame: (index: number) => void;
	onStateChange: (state: { playing: boolean; engine: "local-neural" | "system" | null }) => void;
	onComplete?: () => void;
}

export class ChalkboardAudioController {
	private abort: AbortController | null = null;
	private audio: HTMLAudioElement | null = null;
	private objectUrls: string[] = [];
	private playing = false;

	stop(): void {
		this.playing = false;
		this.abort?.abort();
		this.abort = null;
		if (this.audio) {
			this.audio.pause();
			this.audio.src = "";
			this.audio = null;
		}
		for (const url of this.objectUrls) URL.revokeObjectURL(url);
		this.objectUrls = [];
		if (isReadAloudAvailable()) window.speechSynthesis.cancel();
	}

	async start(opts: ChalkboardPlaybackOptions): Promise<void> {
		this.stop();
		stopReadAloud();
		if (opts.beats.length === 0) return;

		const abort = new AbortController();
		this.abort = abort;
		this.playing = true;
		opts.onStateChange({ playing: true, engine: null });

		const prefetchCache = new Map<number, Promise<Blob | null>>();
		let neuralUnavailable = false;

		const fetchBeat = (index: number): Promise<Blob | null> => {
			if (neuralUnavailable || index >= opts.beats.length) return Promise.resolve(null);
			const existing = prefetchCache.get(index);
			if (existing) return existing;
			const promise = synthesizeLocalTtsWav(opts.beats[index]!.text, opts.locale, opts.speed, abort.signal)
				.then((blob) => {
					if (!blob) neuralUnavailable = true;
					return blob;
				});
			prefetchCache.set(index, promise);
			return promise;
		};

		try {
			for (let i = Math.max(0, opts.startIndex); i < opts.beats.length; i++) {
				if (abort.signal.aborted || !this.playing) return;
				opts.onFrame(i);

				// Start prefetching next beat immediately while current beat prepares/plays
				if (i + 1 < opts.beats.length) void fetchBeat(i + 1);

				const wav = await fetchBeat(i);
				if (abort.signal.aborted || !this.playing) return;

				if (wav) {
					opts.onStateChange({ playing: true, engine: "local-neural" });
					await this.playBlob(wav, abort.signal);
				} else if (isReadAloudAvailable()) {
					opts.onStateChange({ playing: true, engine: "system" });
					await this.playSystemSpeech(opts.beats[i]!.text, opts.locale, opts.speed, opts.ttsPrefs, abort.signal);
				} else {
					break;
				}
			}
			if (!abort.signal.aborted && this.playing) {
				this.playing = false;
				opts.onStateChange({ playing: false, engine: null });
				opts.onComplete?.();
			}
		} catch {
			this.playing = false;
			opts.onStateChange({ playing: false, engine: null });
		}
	}

	private playBlob(blob: Blob, signal: AbortSignal): Promise<void> {
		return new Promise((resolve, reject) => {
			if (signal.aborted) { resolve(); return; }
			const url = URL.createObjectURL(blob);
			this.objectUrls.push(url);
			const audio = new Audio(url);
			this.audio = audio;
			const onAbort = () => {
				audio.pause();
				resolve();
			};
			signal.addEventListener("abort", onAbort, { once: true });
			audio.onended = () => {
				signal.removeEventListener("abort", onAbort);
				resolve();
			};
			audio.onerror = () => {
				signal.removeEventListener("abort", onAbort);
				reject(new Error("Audio playback failed."));
			};
			void audio.play().catch((err) => {
				signal.removeEventListener("abort", onAbort);
				reject(err);
			});
		});
	}

	private playSystemSpeech(
		text: string,
		locale: SpeechLocale,
		speed: number,
		ttsPrefs: ReadAloudPrefs,
		signal: AbortSignal,
	): Promise<void> {
		return new Promise((resolve) => {
			if (signal.aborted || !isReadAloudAvailable()) { resolve(); return; }
			const synth = window.speechSynthesis;
			const utterance = new window.SpeechSynthesisUtterance(text);
			const voice = pickVoice(synth.getVoices(), locale, ttsPrefs.voiceURI);
			if (voice) utterance.voice = voice;
			utterance.lang = voice?.lang ?? locale;
			utterance.rate = speed;
			utterance.pitch = ttsPrefs.pitch;
			const onAbort = () => {
				synth.cancel();
				resolve();
			};
			signal.addEventListener("abort", onAbort, { once: true });
			utterance.onend = () => {
				signal.removeEventListener("abort", onAbort);
				resolve();
			};
			utterance.onerror = () => {
				signal.removeEventListener("abort", onAbort);
				resolve();
			};
			synth.speak(utterance);
		});
	}
}
