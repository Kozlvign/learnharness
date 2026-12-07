"use client";
/**
 * Bidirectional local voice loop for the Protégé / Viva Voce Studio
 * (fork, Wave 2 — Pillar 2.2, Decision D4):
 *
 *  - Input (STT): push-to-talk / toggle-mic reusing the local Parakeet TDT
 *    0.6B v3 server session (`LocalDictationSocket` + PCM 16kHz worklet).
 *    Unlike the main composer's deferred dictation, each Silero VAD stretch
 *    emits immediately via `onTranscriptChunk` so live Taboo chips highlight
 *    in real time while the learner speaks.
 *  - Output (TTS): speaks the Skeptical Learner / Examiner reply automatically
 *    via local neural Piper (`/api/tts/synthesize`), splitting into short
 *    sentences and prefetching `sentence[i + 1]` while `sentence[i]` plays,
 *    with automatic fallback to browser Web Speech API when no Piper voice is
 *    downloaded.
 */
import { speechTextFromMarkdown, type ReadAloudPrefs, type SpeechLocale } from "@/src/core";
import { LocalDictationSocket } from "@/components/dictation-local/local-socket";
import { dictationBlocked, DICTATION_MODEL_MISSING } from "@/components/dictation-local/store";
import { synthesizeLocalTtsWav } from "@/components/explainers/api";
import { isReadAloudAvailable, pickVoice, stopReadAloud } from "@/components/reading/read-aloud";

/** Split a short spoken reply into natural 1-sentence chunks for low-latency Piper prefetch. */
export function splitSpeechSentences(raw: string, locale: SpeechLocale): string[] {
	const cleaned = speechTextFromMarkdown(raw, locale).trim();
	if (!cleaned) return [];
	const parts = cleaned
		.split(/(?<=[.!?])\s+(?=[\p{L}\p{N}"'(])/u)
		.map((p) => p.trim())
		.filter(Boolean);
	return parts.length > 0 ? parts : [cleaned];
}

export interface ProtegeSpeechState {
	speaking: boolean;
	engine: "local-neural" | "system" | null;
}

export interface ProtegeSpeakerDeps {
	synthesize?: (text: string, locale: SpeechLocale, speed: number, signal: AbortSignal) => Promise<Blob | null>;
	playBlob?: (blob: Blob, signal: AbortSignal) => Promise<void>;
	playSystem?: (text: string, locale: SpeechLocale, speed: number, prefs: ReadAloudPrefs, signal: AbortSignal) => Promise<void>;
	isSystemAvailable?: () => boolean;
}

/** Sentence-prefetched local Piper TTS player with Web Speech fallback. */
export class ProtegeSpeaker {
	private abort: AbortController | null = null;
	private audio: HTMLAudioElement | null = null;
	private urls: string[] = [];
	private playing = false;

	constructor(private readonly deps: ProtegeSpeakerDeps = {}) {}

	stop(): void {
		this.playing = false;
		this.abort?.abort();
		this.abort = null;
		if (this.audio) {
			this.audio.pause();
			this.audio.src = "";
			this.audio = null;
		}
		for (const u of this.urls) URL.revokeObjectURL(u);
		this.urls = [];
		if ((this.deps.isSystemAvailable ?? isReadAloudAvailable)() && typeof window !== "undefined") {
			window.speechSynthesis?.cancel();
		}
	}

	async speak(opts: {
		text: string;
		locale: SpeechLocale;
		speed: number;
		ttsPrefs: ReadAloudPrefs;
		onStateChange?: (state: ProtegeSpeechState) => void;
	}): Promise<void> {
		this.stop();
		stopReadAloud();
		const chunks = splitSpeechSentences(opts.text, opts.locale);
		if (chunks.length === 0) return;

		const abort = new AbortController();
		this.abort = abort;
		this.playing = true;
		opts.onStateChange?.({ speaking: true, engine: null });

		const synth = this.deps.synthesize ?? synthesizeLocalTtsWav;
		const playBlob = this.deps.playBlob ?? ((blob, sig) => this.defaultPlayBlob(blob, sig));
		const playSystem = this.deps.playSystem ?? ((t, loc, spd, prefs, sig) => this.defaultPlaySystem(t, loc, spd, prefs, sig));
		const sysAvail = this.deps.isSystemAvailable ?? isReadAloudAvailable;

		const cache = new Map<number, Promise<Blob | null>>();
		let neuralUnavailable = false;
		const fetchChunk = (i: number): Promise<Blob | null> => {
			if (neuralUnavailable || i >= chunks.length) return Promise.resolve(null);
			const existing = cache.get(i);
			if (existing) return existing;
			const p = synth(chunks[i]!, opts.locale, opts.speed, abort.signal)
				.then((blob) => {
					if (!blob) neuralUnavailable = true;
					return blob;
				})
				.catch(() => {
					neuralUnavailable = true;
					return null;
				});
			cache.set(i, p);
			return p;
		};

		try {
			for (let i = 0; i < chunks.length; i++) {
				if (abort.signal.aborted || !this.playing) return;
				if (i + 1 < chunks.length) void fetchChunk(i + 1);
				const wav = await fetchChunk(i);
				if (abort.signal.aborted || !this.playing) return;
				if (wav) {
					opts.onStateChange?.({ speaking: true, engine: "local-neural" });
					await playBlob(wav, abort.signal);
				} else if (sysAvail()) {
					opts.onStateChange?.({ speaking: true, engine: "system" });
					await playSystem(chunks[i]!, opts.locale, opts.speed, opts.ttsPrefs, abort.signal);
				} else {
					break;
				}
			}
		} finally {
			if (this.abort === abort) {
				this.playing = false;
				opts.onStateChange?.({ speaking: false, engine: null });
			}
		}
	}

	private defaultPlayBlob(blob: Blob, signal: AbortSignal): Promise<void> {
		return new Promise((resolve) => {
			if (signal.aborted) { resolve(); return; }
			const url = URL.createObjectURL(blob);
			this.urls.push(url);
			const audio = new Audio(url);
			this.audio = audio;
			const done = () => {
				signal.removeEventListener("abort", onAbort);
				resolve();
			};
			const onAbort = () => {
				audio.pause();
				done();
			};
			signal.addEventListener("abort", onAbort, { once: true });
			audio.onended = done;
			audio.onerror = done;
			void audio.play().catch(done);
		});
	}

	private defaultPlaySystem(
		text: string,
		locale: SpeechLocale,
		speed: number,
		prefs: ReadAloudPrefs,
		signal: AbortSignal,
	): Promise<void> {
		return new Promise((resolve) => {
			if (signal.aborted || !isReadAloudAvailable()) { resolve(); return; }
			const synth = window.speechSynthesis;
			const u = new window.SpeechSynthesisUtterance(text);
			const voice = pickVoice(synth.getVoices(), locale, prefs.voiceURI);
			if (voice) u.voice = voice;
			u.lang = voice?.lang ?? locale;
			u.rate = speed;
			u.pitch = prefs.pitch;
			const done = () => {
				signal.removeEventListener("abort", onAbort);
				resolve();
			};
			const onAbort = () => {
				synth.cancel();
				done();
			};
			signal.addEventListener("abort", onAbort, { once: true });
			u.onend = done;
			u.onerror = done;
			synth.speak(u);
		});
	}
}

// ─── Progressive Parakeet VAD Push-to-Talk Mic Controller ────────────────────

export type ProtegeMicStatus = "idle" | "connecting" | "recording" | "finishing" | "model-missing" | "error";

export interface ProtegeMicCallbacks {
	onStatus: (status: ProtegeMicStatus, detail?: string) => void;
	/** Called immediately for each Silero VAD finalized stretch (drives live Taboo scan). */
	onTranscriptChunk: (chunk: string) => void;
	onLevel?: (rmsDb: number) => void;
}

/**
 * Progressive push-to-talk controller backed by the local Parakeet engine
 * (`LocalDictationSocket` + `public/worklets/pcm-capture.js`).
 */
export class ProtegeMicController {
	private socket: LocalDictationSocket | null = null;
	private stream: MediaStream | null = null;
	private ctx: AudioContext | null = null;
	private worklet: AudioWorkletNode | null = null;
	private source: MediaStreamAudioSourceNode | null = null;
	private status: ProtegeMicStatus = "idle";
	private buffered: ArrayBuffer[] = [];

	constructor(private readonly cb: ProtegeMicCallbacks) {}

	getStatus(): ProtegeMicStatus {
		return this.status;
	}

	private setStatus(status: ProtegeMicStatus, detail?: string) {
		this.status = status;
		this.cb.onStatus(status, detail);
	}

	async start(): Promise<void> {
		if (this.status === "recording" || this.status === "connecting") return;
		const blocked = dictationBlocked();
		if (blocked === DICTATION_MODEL_MISSING) {
			this.setStatus("model-missing", "Local Parakeet model is not downloaded yet.");
			return;
		}
		if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
			this.setStatus("error", "Microphone capture is not available in this browser.");
			return;
		}
		this.setStatus("connecting");
		this.buffered = [];

		try {
			const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
			this.stream = stream;
			const ctx = new AudioContext({ sampleRate: 16_000 });
			this.ctx = ctx;
			await ctx.audioWorklet.addModule("/worklets/pcm-capture.js");
			const source = ctx.createMediaStreamSource(stream);
			const worklet = new AudioWorkletNode(ctx, "pcm-capture");
			this.source = source;
			this.worklet = worklet;

			const socket = new LocalDictationSocket();
			this.socket = socket;

			socket.addEventListener("open", () => {
				for (const frame of this.buffered) {
					try { socket.send(frame); } catch { /* ignore */ }
				}
				this.buffered = [];
				if (this.status === "connecting") this.setStatus("recording");
			});
			socket.addEventListener("message", (event) => {
				try {
					const raw = (event as MessageEvent<string>).data;
					const payload = JSON.parse(raw) as { channel?: { alternatives?: Array<{ transcript?: string }> } };
					const text = payload.channel?.alternatives?.[0]?.transcript?.trim();
					if (text) this.cb.onTranscriptChunk(text);
				} catch {
					// ignore malformed message
				}
			});
			socket.addEventListener("close", (event) => {
				const code = (event as unknown as { code?: number }).code ?? 1000;
				this.cleanupAudio();
				this.socket = null;
				if (code === 1000 || this.status === "finishing") {
					this.setStatus("idle");
				} else {
					this.setStatus("error", "Local Parakeet dictation connection closed.");
				}
			});

			worklet.port.onmessage = (e: MessageEvent<ArrayBuffer | { pcm?: ArrayBuffer; rms?: number }>) => {
				const data = e.data;
				const pcm = data instanceof ArrayBuffer ? data : data?.pcm;
				if (pcm) {
					if (socket.readyState === 1) {
						try { socket.send(pcm); } catch { /* ignore */ }
					} else if (this.buffered.length < 64) {
						this.buffered.push(pcm);
					}
				}
				if (!(data instanceof ArrayBuffer) && typeof data?.rms === "number") {
					this.cb.onLevel?.(data.rms);
				}
			};
			source.connect(worklet);
		} catch (err) {
			this.cancel();
			this.setStatus("error", err instanceof Error ? err.message : "Could not access the microphone.");
		}
	}

	stop(): void {
		if (this.status !== "recording" && this.status !== "connecting") return;
		this.setStatus("finishing");
		this.cleanupAudio();
		if (this.socket && this.socket.readyState === 1) {
			try {
				this.socket.send(JSON.stringify({ type: "CloseStream" }));
				return;
			} catch {
				// fall through
			}
		}
		this.socket?.close();
		this.socket = null;
		this.setStatus("idle");
	}

	cancel(): void {
		this.cleanupAudio();
		this.socket?.close();
		this.socket = null;
		this.buffered = [];
		this.setStatus("idle");
	}

	private cleanupAudio(): void {
		try { this.worklet?.disconnect(); } catch { /* ignore */ }
		try { this.source?.disconnect(); } catch { /* ignore */ }
		this.worklet = null;
		this.source = null;
		for (const track of this.stream?.getTracks() ?? []) track.stop();
		this.stream = null;
		void this.ctx?.close().catch(() => {});
		this.ctx = null;
	}
}
