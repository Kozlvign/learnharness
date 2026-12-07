/**
 * Problem-posing challenges on disk (fork, Wave 3 — Pillar 3.3):
 * `<data>/problem-posing/challenges.jsonl`, append-only (each change appends
 * the whole challenge; the last line wins), read through a signature cache.
 */
import path from "node:path";
import { PATHS } from "../../../config.ts";
import { parsePosingChallengeRecord, type PosingChallengeRecord } from "../../core/problem-posing/contract.ts";
import { createJsonlRecordStore } from "../wave3/jsonl-store.ts";

export function problemPosingDir(dataDir: string = PATHS.data): string {
	return path.join(dataDir, "problem-posing");
}

const challenges = createJsonlRecordStore<PosingChallengeRecord>({
	file: (dataDir) => path.join(problemPosingDir(dataDir), "challenges.jsonl"),
	parse: parsePosingChallengeRecord,
	defaultDataDir: () => PATHS.data,
});

/** Every challenge, the most recently changed first. */
export function listPosingChallenges(dataDir?: string): PosingChallengeRecord[] {
	return challenges.read(dataDir).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id));
}

export function readPosingChallenge(id: string, dataDir?: string): PosingChallengeRecord | null {
	return challenges.get(id, dataDir);
}

export function savePosingChallenge(record: PosingChallengeRecord, dataDir?: string): PosingChallengeRecord {
	return challenges.put(record, dataDir);
}

export function clearProblemPosingCacheForTests(): void {
	challenges.clearCache();
}
