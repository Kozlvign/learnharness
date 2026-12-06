/**
 * Local neural TTS (fork feature, docs/multimodal-explainers.md — Phase 3):
 * shared pure vocabulary for offline Piper VITS voices via `sherpa-onnx-node`
 * (same download-and-verify pattern as `src/core/dictation-local.ts`), with
 * automatic fallback to the browser's Web Speech API and a pluggable engine seam.
 */
import type { SpeechLocale } from "./tts-text.ts";

export const TTS_ENGINES = ["local-neural", "system"] as const;
export type TtsEngine = (typeof TTS_ENGINES)[number];

export interface TtsSettings {
	engine: TtsEngine;
	/** Selected local voice id per locale (defaults to the catalog's primary voice). */
	voices: Partial<Record<SpeechLocale, string>>;
}

export const DEFAULT_TTS_SETTINGS: Readonly<TtsSettings> = Object.freeze({
	engine: "local-neural",
	voices: Object.freeze({}),
});

export function isTtsEngine(value: unknown): value is TtsEngine {
	return typeof value === "string" && (TTS_ENGINES as readonly string[]).includes(value);
}

export function parseTtsSettings(raw: unknown): TtsSettings {
	const r = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
	const voicesRaw = r.voices && typeof r.voices === "object" && !Array.isArray(r.voices)
		? (r.voices as Record<string, unknown>)
		: {};
	const voices: Partial<Record<SpeechLocale, string>> = {};
	if (typeof voicesRaw["pt-BR"] === "string" && voicesRaw["pt-BR"].trim()) voices["pt-BR"] = voicesRaw["pt-BR"].trim();
	if (typeof voicesRaw.en === "string" && voicesRaw.en.trim()) voices.en = voicesRaw.en.trim();
	return {
		engine: isTtsEngine(r.engine) ? r.engine : DEFAULT_TTS_SETTINGS.engine,
		voices,
	};
}

export interface LocalTtsFile {
	/** Relative path inside `<data>/models/tts/<voice.id>/`. */
	name: string;
	url: string;
	/** Optional expected size in bytes (0 skips exact byte check when upstream varies). */
	bytes?: number;
	/** Optional pinned SHA-256 hex digest (verified whenever non-empty). */
	sha256?: string;
}

export interface LocalTtsVoice {
	id: string;
	locale: SpeechLocale;
	label: string;
	attribution: string;
	approxMb: number;
	/** Piper VITS ONNX model filename inside the voice folder. */
	modelFile: string;
	tokensFile: string;
	/** Optional espeak-ng-data archive or folder name when required by Piper VITS. */
	archiveUrl?: string;
	archiveSha256?: string;
	archiveBytes?: number;
	/** Folder name extracted from the tar.bz2 archive (sherpa-onnx release convention). */
	archiveRootDir?: string;
	files?: readonly LocalTtsFile[];
}

/**
 * Curated offline neural voices (Piper VITS exported by sherpa-onnx, MIT/CC0).
 * Each voice is a compact ~60–75 MB release tarball containing the ONNX model,
 * tokens.txt, and espeak-ng-data so synthesis runs 100% locally on CPU.
 */
export const LOCAL_TTS_VOICES: readonly LocalTtsVoice[] = Object.freeze([
	Object.freeze({
		id: "vits-piper-pt_BR-faber-medium",
		locale: "pt-BR" as const,
		label: "Faber (pt-BR · Piper neural)",
		attribution: "Rhasspy Piper / sherpa-onnx · MIT",
		approxMb: 65,
		modelFile: "pt_BR-faber-medium.onnx",
		tokensFile: "tokens.txt",
		archiveUrl: "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-pt_BR-faber-medium.tar.bz2",
		archiveSha256: "7add3f923ad6bc25ca8a192805fd1a64d1b3893e4611c4a9719545a825039a83",
		archiveBytes: 67_183_065,
		archiveRootDir: "vits-piper-pt_BR-faber-medium",
	}),
	Object.freeze({
		id: "vits-piper-en_US-lessac-medium",
		locale: "en" as const,
		label: "Lessac (EN · Piper neural)",
		attribution: "Rhasspy Piper / sherpa-onnx · MIT",
		approxMb: 65,
		modelFile: "en_US-lessac-medium.onnx",
		tokensFile: "tokens.txt",
		archiveUrl: "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-en_US-lessac-medium.tar.bz2",
		archiveSha256: "9e3febfacf0abf4270172d2958bcec246032b7e88efc2720840cc80c93de334e",
		archiveBytes: 67_230_653,
		archiveRootDir: "vits-piper-en_US-lessac-medium",
	}),
]);

export function localTtsVoiceById(id: string): LocalTtsVoice | undefined {
	return LOCAL_TTS_VOICES.find((v) => v.id === id);
}

export function defaultLocalTtsVoice(locale: SpeechLocale): LocalTtsVoice {
	return LOCAL_TTS_VOICES.find((v) => v.locale === locale) ?? LOCAL_TTS_VOICES[0]!;
}

export type LocalTtsModelStatus =
	| { state: "missing" }
	| { state: "downloading"; received: number; total: number }
	| { state: "extracting" }
	| { state: "ready" }
	| { state: "error"; error: string };

export interface TtsStatusSnapshot {
	settings: TtsSettings;
	models: Record<string, LocalTtsModelStatus>;
}

export const TTS_API = "/api/tts";
export const TTS_HEADER = "x-learnharness-tts";
export const MAX_TTS_TEXT_CHARS = 2000;
