/**
 * Local neural TTS voice model management on disk (fork feature,
 * docs/multimodal-explainers.md — Phase 3): status, verified download
 * (direct files with SHA-256 or release `.tar.bz2` archive), cancel, and removal.
 *
 * Follows `src/server/dictation/model.ts`.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { promisify } from "node:util";
import { PATHS } from "../../../config.ts";
import {
	LOCAL_TTS_VOICES,
	type LocalTtsModelStatus,
	type LocalTtsVoice,
} from "../../core/tts-local.ts";

const execFileAsync = promisify(execFile);

type Download = {
	controller: AbortController;
	received: number;
	total: number;
	extracting: boolean;
	done: Promise<void>;
};
type VoiceState = { download: Download | null; error: string | null };

const STATE = Symbol.for("lh.tts.models");
const globalState = globalThis as typeof globalThis & { [STATE]?: Map<string, VoiceState> };

function stateOf(voiceId: string): VoiceState {
	const map = (globalState[STATE] ??= new Map());
	let st = map.get(voiceId);
	if (!st) map.set(voiceId, (st = { download: null, error: null }));
	return st;
}

function dataRoot(): string {
	return process.env.LH_DATA_DIR ? path.resolve(/* turbopackIgnore: true */ process.env.LH_DATA_DIR) : PATHS.data;
}

export function ttsVoiceDir(voice: LocalTtsVoice): string {
	return path.join(/* turbopackIgnore: true */ dataRoot(), "models", "tts", voice.id);
}

export function ttsVoiceReady(voice: LocalTtsVoice): boolean {
	const dir = ttsVoiceDir(voice);
	try {
		const modelPath = path.join(dir, voice.modelFile);
		const tokensPath = path.join(dir, voice.tokensFile);
		return statSync(modelPath).size > 0 && statSync(tokensPath).size > 0;
	} catch {
		return false;
	}
}

export function ttsVoiceStatus(voice: LocalTtsVoice): LocalTtsModelStatus {
	const st = stateOf(voice.id);
	if (st.download) {
		return st.download.extracting
			? { state: "extracting" }
			: { state: "downloading", received: st.download.received, total: st.download.total };
	}
	if (ttsVoiceReady(voice)) return { state: "ready" };
	if (st.error) return { state: "error", error: st.error };
	return { state: "missing" };
}

export function allTtsVoiceStatuses(): Record<string, LocalTtsModelStatus> {
	return Object.fromEntries(LOCAL_TTS_VOICES.map((v) => [v.id, ttsVoiceStatus(v)]));
}

export function startTtsVoiceDownload(voice: LocalTtsVoice, fetchImpl: typeof fetch = fetch): LocalTtsModelStatus {
	const st = stateOf(voice.id);
	if (st.download || ttsVoiceReady(voice)) return ttsVoiceStatus(voice);
	st.error = null;
	const download: Download = {
		controller: new AbortController(),
		received: 0,
		total: voice.archiveBytes ?? voice.approxMb * 1_000_000,
		extracting: false,
		done: Promise.resolve(),
	};
	st.download = download;
	download.done = runDownload(voice, download, fetchImpl)
		.then(
			() => { st.error = null; },
			(err: unknown) => {
				st.error = download.controller.signal.aborted
					? null
					: err instanceof Error ? err.message : "Voice download failed.";
			},
		)
		.finally(() => {
			if (st.download === download) st.download = null;
		});
	return ttsVoiceStatus(voice);
}

export async function cancelTtsVoiceDownload(voice: LocalTtsVoice): Promise<void> {
	const dl = stateOf(voice.id).download;
	if (!dl) return;
	dl.controller.abort();
	await dl.done;
}

export async function removeTtsVoice(voice: LocalTtsVoice): Promise<void> {
	await cancelTtsVoiceDownload(voice);
	stateOf(voice.id).error = null;
	rmSync(ttsVoiceDir(voice), { recursive: true, force: true });
}

async function downloadFile(
	url: string,
	dest: string,
	expectedSha256: string | undefined,
	download: Download,
	fetchImpl: typeof fetch,
): Promise<void> {
	const response = await fetchImpl(url, { signal: download.controller.signal });
	if (!response.ok || !response.body) throw new Error(`HTTP ${response.status} downloading ${url}`);
	const len = Number(response.headers.get("content-length"));
	if (Number.isFinite(len) && len > 0) download.total = len;

	const part = `${dest}.part`;
	mkdirSync(path.dirname(dest), { recursive: true });
	const hash = createHash("sha256");
	const meter = new Transform({
		transform(chunk: Buffer, _enc, cb) {
			download.received += chunk.length;
			hash.update(chunk);
			cb(null, chunk);
		},
	});
	try {
		await pipeline(
			Readable.fromWeb(response.body as WebReadableStream<Uint8Array>),
			meter,
			createWriteStream(part),
			{ signal: download.controller.signal },
		);
		const digest = hash.digest("hex");
		if (expectedSha256 && digest !== expectedSha256.toLowerCase()) {
			throw new Error(`Checksum mismatch for ${path.basename(dest)}.`);
		}
		renameSync(part, dest);
	} catch (err) {
		rmSync(part, { force: true });
		throw err;
	}
}

async function runDownload(voice: LocalTtsVoice, download: Download, fetchImpl: typeof fetch): Promise<void> {
	const dir = ttsVoiceDir(voice);
	mkdirSync(dir, { recursive: true });

	if (voice.files && voice.files.length > 0) {
		download.total = voice.files.reduce((sum, f) => sum + (f.bytes ?? 0), 0) || download.total;
		for (const file of voice.files) {
			const dest = path.join(dir, file.name);
			if (existsSync(dest) && (!file.bytes || statSync(dest).size === file.bytes)) continue;
			await downloadFile(file.url, dest, file.sha256, download, fetchImpl);
		}
		return;
	}

	if (!voice.archiveUrl) throw new Error("Voice manifest has neither files nor archiveUrl.");
	const parent = path.dirname(dir);
	const archive = path.join(parent, `${voice.id}.tar.bz2`);
	try {
		await downloadFile(voice.archiveUrl, archive, voice.archiveSha256, download, fetchImpl);
		download.extracting = true;
		// System `tar` ships natively on Windows 10/11, macOS, and Linux.
		await execFileAsync("tar", ["-xjf", archive, "-C", parent], {
			signal: download.controller.signal,
			windowsHide: true,
		});
		if (voice.archiveRootDir && voice.archiveRootDir !== voice.id) {
			const extracted = path.join(parent, voice.archiveRootDir);
			if (existsSync(extracted)) {
				rmSync(dir, { recursive: true, force: true });
				renameSync(extracted, dir);
			}
		}
		if (!ttsVoiceReady(voice)) {
			throw new Error("Voice archive extracted, but model files were missing.");
		}
	} finally {
		rmSync(archive, { force: true });
	}
}
