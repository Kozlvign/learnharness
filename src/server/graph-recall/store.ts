/**
 * Blank-canvas recall sessions on disk (fork, Wave 3 — Pillar 3.1):
 * `<data>/graph-recall/sessions.jsonl`, append-only (each change appends the
 * whole session; the last line wins), read through a signature cache.
 */
import path from "node:path";
import { PATHS } from "../../../config.ts";
import { parseRecallSessionRecord, type RecallSessionRecord } from "../../core/graph-recall/contract.ts";
import { createJsonlRecordStore } from "../wave3/jsonl-store.ts";

export function graphRecallDir(dataDir: string = PATHS.data): string {
	return path.join(dataDir, "graph-recall");
}

const sessions = createJsonlRecordStore<RecallSessionRecord>({
	file: (dataDir) => path.join(graphRecallDir(dataDir), "sessions.jsonl"),
	parse: parseRecallSessionRecord,
	defaultDataDir: () => PATHS.data,
});

/** Every session, newest first. */
export function listRecallSessions(dataDir?: string): RecallSessionRecord[] {
	return sessions.read(dataDir).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
}

export function readRecallSession(id: string, dataDir?: string): RecallSessionRecord | null {
	return sessions.get(id, dataDir);
}

export function saveRecallSession(record: RecallSessionRecord, dataDir?: string): RecallSessionRecord {
	return sessions.put(record, dataDir);
}

export function clearGraphRecallCacheForTests(): void {
	sessions.clearCache();
}
