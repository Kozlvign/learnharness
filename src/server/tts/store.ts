/**
 * Local TTS settings storage (`<data>/tts.json`, fork feature,
 * docs/multimodal-explainers.md — Phase 3).
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PATHS } from "../../../config.ts";
import {
	DEFAULT_TTS_SETTINGS,
	isTtsEngine,
	localTtsVoiceById,
	parseTtsSettings,
	type TtsSettings,
} from "../../core/tts-local.ts";

function dataRoot(): string {
	return process.env.LH_DATA_DIR ? path.resolve(/* turbopackIgnore: true */ process.env.LH_DATA_DIR) : PATHS.data;
}

export function ttsSettingsFile(): string {
	return path.join(/* turbopackIgnore: true */ dataRoot(), "tts.json");
}

export function readTtsSettings(): TtsSettings {
	try {
		return parseTtsSettings(JSON.parse(readFileSync(ttsSettingsFile(), "utf8")));
	} catch {
		return { ...DEFAULT_TTS_SETTINGS, voices: { ...DEFAULT_TTS_SETTINGS.voices } };
	}
}

export function saveTtsSettings(raw: unknown): TtsSettings | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const patch = raw as Record<string, unknown>;
	const current = readTtsSettings();
	const next: TtsSettings = { engine: current.engine, voices: { ...current.voices } };
	if (patch.engine !== undefined) {
		if (!isTtsEngine(patch.engine)) return null;
		next.engine = patch.engine;
	}
	if (patch.voices !== undefined) {
		if (!patch.voices || typeof patch.voices !== "object" || Array.isArray(patch.voices)) return null;
		for (const locale of ["pt-BR", "en"] as const) {
			const val = (patch.voices as Record<string, unknown>)[locale];
			if (val === undefined) continue;
			if (val === null || val === "") {
				delete next.voices[locale];
			} else if (typeof val === "string" && localTtsVoiceById(val)) {
				next.voices[locale] = val;
			} else {
				return null;
			}
		}
	}
	const file = ttsSettingsFile();
	mkdirSync(path.dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(next, null, "\t")}\n`, "utf8");
	renameSync(tmp, file);
	return next;
}
