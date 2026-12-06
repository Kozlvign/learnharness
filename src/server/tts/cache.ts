/**
 * Disk LRU cache for synthesized TTS WAV clips (`<data>/tts/cache/`).
 * Replaying any Chalkboard Audio frame or Read Aloud clip hits cache in 0ms.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PATHS } from "../../../config.ts";

const MAX_CACHE_BYTES = 100 * 1024 * 1024; // 100 MB

function cacheDir(): string {
	const root = process.env.LH_DATA_DIR ? path.resolve(/* turbopackIgnore: true */ process.env.LH_DATA_DIR) : PATHS.data;
	return path.join(/* turbopackIgnore: true */ root, "tts", "cache");
}

export function ttsCacheKey(voiceId: string, speed: number, text: string): string {
	return createHash("sha256").update(`${voiceId}\0${speed.toFixed(2)}\0${text}`).digest("hex");
}

export function readCachedWav(key: string): Buffer | null {
	const file = path.join(cacheDir(), `${key}.wav`);
	try {
		const buf = readFileSync(file);
		const now = new Date();
		try { utimesSync(file, now, now); } catch { /* ignore */ }
		return buf;
	} catch {
		return null;
	}
}

export function writeCachedWav(key: string, wav: Buffer): void {
	try {
		const dir = cacheDir();
		mkdirSync(dir, { recursive: true });
		const file = path.join(dir, `${key}.wav`);
		const tmp = `${file}.${process.pid}.tmp`;
		writeFileSync(tmp, wav);
		renameSync(tmp, file);
		pruneCache(dir);
	} catch {
		/* cache write failure must never fail synthesis */
	}
}

function pruneCache(dir: string): void {
	let entries: Array<{ file: string; size: number; mtimeMs: number }> = [];
	try {
		for (const name of readdirSync(dir)) {
			if (!name.endsWith(".wav")) continue;
			const full = path.join(dir, name);
			try {
				const st = statSync(full);
				entries.push({ file: full, size: st.size, mtimeMs: st.mtimeMs });
			} catch { /* ignore */ }
		}
	} catch {
		return;
	}
	let total = entries.reduce((sum, e) => sum + e.size, 0);
	if (total <= MAX_CACHE_BYTES) return;
	entries = entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
	for (const e of entries) {
		if (total <= MAX_CACHE_BYTES * 0.8) break;
		try {
			rmSync(e.file, { force: true });
			total -= e.size;
		} catch { /* ignore */ }
	}
}
