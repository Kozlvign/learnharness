/**
 * Local neural TTS engine via `sherpa-onnx-node` (`OfflineTts`, Piper VITS)
 * running in a dedicated worker thread with 10-minute idle unload and a
 * pure PCM 16-bit WAV encoder (fork feature, docs/multimodal-explainers.md — Phase 3).
 *
 * Mirrors `src/server/dictation/engine.ts` so native bindings never touch the
 * bundler and idle RAM is returned promptly to the OS.
 */
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import type { LocalTtsVoice } from "../../core/tts-local.ts";
import { readCachedWav, ttsCacheKey, writeCachedWav } from "./cache.ts";
import { ttsVoiceDir, ttsVoiceReady } from "./model.ts";

/** Pluggable TTS synthesis provider seam (local neural today; API providers later). */
export interface TtsSynthesisProvider {
	synthesize(input: { text: string; voice: LocalTtsVoice; speed: number }): Promise<Buffer>;
}

/** Encodes mono Float32 PCM samples [-1, 1] into a standard 16-bit RIFF WAV buffer. */
export function encodeWavPcm16(samples: Float32Array | number[], sampleRate: number): Buffer {
	const count = samples.length;
	const dataBytes = count * 2;
	const buf = Buffer.allocUnsafe(44 + dataBytes);
	buf.write("RIFF", 0, "ascii");
	buf.writeUInt32LE(36 + dataBytes, 4);
	buf.write("WAVE", 8, "ascii");
	buf.write("fmt ", 12, "ascii");
	buf.writeUInt32LE(16, 16); // PCM chunk size
	buf.writeUInt16LE(1, 20); // PCM format
	buf.writeUInt16LE(1, 22); // mono
	buf.writeUInt32LE(sampleRate, 24);
	buf.writeUInt32LE(sampleRate * 2, 28); // byte rate
	buf.writeUInt16LE(2, 32); // block align
	buf.writeUInt16LE(16, 34); // bits per sample
	buf.write("data", 36, "ascii");
	buf.writeUInt32LE(dataBytes, 40);
	for (let i = 0; i < count; i++) {
		const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0));
		buf.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2);
	}
	return buf;
}

const WORKER_SOURCE = String.raw`
const { parentPort, workerData } = require("node:worker_threads");
const { createRequire } = require("node:module");
const path = require("node:path");
const requireFromApp = createRequire(workerData.base);
const sherpa = requireFromApp("sherpa-onnx-node");
const { phonemize } = requireFromApp("piper-phonemize");

const dir = workerData.modelDir;

const ttsPromise = sherpa.OfflineTts.createAsync({
	model: {
		vits: {
			model: path.join(dir, workerData.modelFile),
			tokens: path.join(dir, workerData.tokensFile),
			noiseScale: 0.667,
			noiseScaleW: 0.8,
			lengthScale: 1.0,
		},
		numThreads: workerData.threads,
		debug: 0,
		provider: "cpu",
	},
	maxNumSentences: 1,
});
ttsPromise.catch(() => {});

let queue = Promise.resolve();
parentPort.on("message", (msg) => {
	if (!msg || msg.type !== "synth") return;
	queue = queue.then(async () => {
		try {
			const tts = await ttsPromise;
			// Sherpa 2 requires precomputed phonemes for Piper voices.
			const phonemeCodepoints = phonemize(msg.text, tts.lang || workerData.language);
			if (!phonemeCodepoints?.length) throw new Error("Could not convert text to phonemes.");
			const audio = tts.generate({
				text: "",
				generationConfig: { sid: 0, speed: msg.speed, phonemeCodepoints },
			});
			if (!audio.samples?.length || !audio.sampleRate) throw new Error("Local TTS returned no audio.");
			// The native addon's ArrayBuffer is not transferable between threads.
			const samples = Float32Array.from(audio.samples);
			parentPort.postMessage({ id: msg.id, ok: true, sampleRate: audio.sampleRate, samples }, [samples.buffer]);
		} catch (err) {
			parentPort.postMessage({ id: msg.id, ok: false, error: err && err.message ? err.message : String(err) });
		}
	});
});
`;

interface PendingJob {
	resolve: (wav: Buffer) => void;
	reject: (err: Error) => void;
}

interface WorkerSlot {
	voiceId: string;
	worker: Worker;
	idleTimer: NodeJS.Timeout | null;
	pending: Map<number, PendingJob>;
}

const IDLE_MS = 10 * 60 * 1000;
const ENGINE_KEY = Symbol.for("lh.tts.engine");
const globalEngine = globalThis as typeof globalThis & { [ENGINE_KEY]?: { slot: WorkerSlot | null; seq: number } };

function engineState() {
	return (globalEngine[ENGINE_KEY] ??= { slot: null, seq: 1 });
}

export function stopLocalTtsWorker(): void {
	const st = engineState();
	if (!st.slot) return;
	const slot = st.slot;
	st.slot = null;
	if (slot.idleTimer) clearTimeout(slot.idleTimer);
	for (const job of slot.pending.values()) job.reject(new Error("TTS worker stopped."));
	slot.pending.clear();
	void slot.worker.terminate();
}

function getOrSpawnWorker(voice: LocalTtsVoice): WorkerSlot {
	const st = engineState();
	if (st.slot && st.slot.voiceId === voice.id) {
		if (st.slot.idleTimer) clearTimeout(st.slot.idleTimer);
		st.slot.idleTimer = setTimeout(() => stopLocalTtsWorker(), IDLE_MS);
		st.slot.idleTimer.unref?.();
		return st.slot;
	}
	stopLocalTtsWorker();
	const modelDir = ttsVoiceDir(voice);
	if (!existsSync(path.join(modelDir, voice.modelFile))) {
		throw new Error(`Local TTS voice "${voice.label}" is not downloaded.`);
	}
	const threads = Math.max(1, Math.min(4, Math.floor((os.cpus().length || 2) / 2)));
	const worker = new Worker(WORKER_SOURCE, {
		eval: true,
		workerData: {
			base: path.join(process.cwd(), "package.json"),
			modelDir,
			modelFile: voice.modelFile,
			tokensFile: voice.tokensFile,
			language: voice.locale === "pt-BR" ? "pt-br" : "en-us",
			threads,
		},
	});
	const slot: WorkerSlot = { voiceId: voice.id, worker, idleTimer: null, pending: new Map() };
	slot.idleTimer = setTimeout(() => stopLocalTtsWorker(), IDLE_MS);
	slot.idleTimer.unref?.();

	worker.on("message", (msg: { id: number; ok: boolean; sampleRate?: number; samples?: Float32Array; error?: string }) => {
		const job = slot.pending.get(msg.id);
		if (!job) return;
		slot.pending.delete(msg.id);
		if (msg.ok && msg.samples && msg.sampleRate) {
			job.resolve(encodeWavPcm16(msg.samples, msg.sampleRate));
		} else {
			job.reject(new Error(msg.error ?? "Local TTS synthesis failed."));
		}
	});
	worker.on("error", (err) => {
		for (const job of slot.pending.values()) job.reject(err);
		slot.pending.clear();
		if (st.slot === slot) stopLocalTtsWorker();
	});
	worker.on("exit", () => {
		if (st.slot === slot) st.slot = null;
		for (const job of slot.pending.values()) job.reject(new Error("Local TTS worker exited."));
		slot.pending.clear();
	});

	st.slot = slot;
	return slot;
}

export const localNeuralTtsProvider: TtsSynthesisProvider = {
	async synthesize({ text, voice, speed }) {
		if (!ttsVoiceReady(voice)) throw new Error(`Voice "${voice.label}" is not downloaded yet.`);
		const key = ttsCacheKey(voice.id, speed, text);
		const cached = readCachedWav(key);
		if (cached) return cached;

		const slot = getOrSpawnWorker(voice);
		const id = engineState().seq++;
		const wav = await new Promise<Buffer>((resolve, reject) => {
			slot.pending.set(id, { resolve, reject });
			slot.worker.postMessage({ type: "synth", id, text, speed });
		});
		writeCachedWav(key, wav);
		return wav;
	},
};
