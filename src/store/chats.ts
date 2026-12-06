/**
 * ChatStore — the fs JSON adapter (one file per chat in data/chats/).
 *
 * Implements core/ports.ts ChatStore; the record shapes live in
 * core/contracts.ts (ChatRecord/ChatSummary). Idioms: sync fs, tiny
 * records, id-guarded filenames, JSON with tab indentation. Wired in the
 * composition root (src/server/stores.ts); nothing else constructs it.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { PATHS } from "../../config.ts";
import { emit } from "../core/events.ts";
import type { ChatStore } from "../core/ports.ts";
import type { ChatRecord, ChatSettings, ChatSummary, CourseAtlas, ExtractionRunUsage, ImageSnapshot, PlanTree, SideChatThread, TitleSource, TurnUsage } from "../core/contracts.ts";
import { CURRENT_CHAT_VERSION } from "../core/contracts.ts";
import { activeAtlasPlan, setAtlasPlanTree } from "../core/atlas.ts";
import type { LhMessage } from "../core/native-messages.ts";
import { activeProblemOf, danglingQuestionOf } from "../core/native-messages.ts";
import { phaseAt3Lh } from "../core/phases.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";
import { migrateClaudeChat } from "./claude-migration.ts";
import { fileSignature, freezeForTests } from "./read-cache.ts";

// ─── the read caches (docs/performance.md) ──────────────────────────────────
//
// Both caches are keyed by the record file's path and checked against its
// signature (mtime, ctime, size, inode) on every read, so a write from
// anywhere, this process or not, is seen on the next read. Every write
// through this module drops the record's entries as well.
//
//  - records: the parsed record of recently read chats. getChat hands out
//    the cached object: callers treat records as read-only and write through
//    the store (frozen under tests to prove it). Bounded by count and bytes.
//  - summaries: the list projection of every chat, so listChats re-reads
//    only the files that changed since the last list.

interface CachedRecord { signature: string; record: ChatRecord; bytes: number }
interface CachedSummary { signature: string; summary: ChatSummary | null }

const CHAT_CACHE = Symbol.for("lh.chats.cache");
const chatCacheState = globalThis as typeof globalThis & {
	[CHAT_CACHE]?: { records: Map<string, CachedRecord>; summaries: Map<string, CachedSummary>; bytes: number };
};

/** Hot records kept, and the total size they may take. */
const RECORD_CACHE_MAX = 24;
const RECORD_CACHE_MAX_BYTES = 96 * 1024 * 1024;

function chatCache() {
	return (chatCacheState[CHAT_CACHE] ??= { records: new Map(), summaries: new Map(), bytes: 0 });
}

function forgetRecord(file: string): void {
	const cache = chatCache();
	const entry = cache.records.get(file);
	if (entry) cache.bytes -= entry.bytes;
	cache.records.delete(file);
}

function forgetChat(file: string): void {
	forgetRecord(file);
	chatCache().summaries.delete(file);
}

function rememberRecord(file: string, signature: string, record: ChatRecord, bytes: number): void {
	const cache = chatCache();
	forgetRecord(file);
	if (bytes > RECORD_CACHE_MAX_BYTES / 4) return; // one huge record never evicts the rest
	cache.records.set(file, { signature, record: freezeForTests(record), bytes });
	cache.bytes += bytes;
	// Least recently used first: Map keeps insertion order and reads re-insert.
	for (const [oldest, entry] of cache.records) {
		if (cache.records.size <= RECORD_CACHE_MAX && cache.bytes <= RECORD_CACHE_MAX_BYTES) break;
		cache.records.delete(oldest);
		cache.bytes -= entry.bytes;
	}
}

/** Forget every cached record and summary, as a fresh process would (tests). */
export function clearChatStoreCacheForTests(): void {
	delete chatCacheState[CHAT_CACHE];
}

function chatFile(id: string): string {
	if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error(`Invalid chat id: ${id}`);
	return path.join(/* turbopackIgnore: true */ PATHS.chats, `${id}.json`);
}

/** THE SILENCE LAW (push S6, 2026-10-02): chats-changed announces ONLY
 *  list-SHAPE mutations — createChat, renameChat, deleteChat (below,
 *  each emits post-write). The content writers (saveMessages,
 *  appendTurnUsage, appendExtractionUsage, saveSettings, saveTree) are
 *  DELIBERATELY SILENT: saveMessages fires per turn-persist and would
 *  spam the bus, and every list-visible change it causes (title, order,
 *  phase, busy, pendingQuestion) is already announced by turn-started /
 *  turn-settled, which the sidebar refetches on. Silence here is law,
 *  not oversight. */
function createChat(title: string, kind?: "practice", opts: { titleSource?: TitleSource } = {}): ChatRecord {
	const now = new Date().toISOString();
	const record: ChatRecord = {
		id: `chat_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 8)}`,
		title: title.trim() || "Untitled session",
		// Fork (docs/session-titles.md): who set the title, when the caller says.
		...(opts.titleSource ? { titleSource: opts.titleSource } : {}),
		createdAt: now,
		updatedAt: now,
		messages: [],
		// Practice sessions carry the marker; teach stays ABSENT (absence
		// reads as teach — pre-practice records never migrate).
		...(kind === "practice" ? { kind: "practice" as const } : {}),
	};
	fs.mkdirSync(PATHS.chats, { recursive: true });
	writeChat(record);
	emit("chats-changed", {});
	return { ...record, version: CURRENT_CHAT_VERSION }; // the in-memory twin of what landed on disk
}

/** THE WRITE CHOKE POINT (schema-versioning wave, owner 2026-10-10): every
 *  record persist goes through here and carries the CURRENT version stamp —
 *  lazy migration means existing files only get stamped on their next write.
 *  A future-version guard lives on the read side (getChat). */
function writeChat(record: ChatRecord): void {
	const file = chatFile(record.id);
	forgetChat(file);
	try {
		writeFileAtomicSync(file, JSON.stringify({ ...record, version: CURRENT_CHAT_VERSION }, null, "\t"), { allowInPlaceFallback: true });
	} finally {
		forgetChat(file); // a failed write may still have landed in place
	}
}

function getChat(id: string): ChatRecord | null {
	let file: string;
	try {
		file = chatFile(id);
	} catch {
		return null;
	}
	const signature = fileSignature(file);
	if (signature === null) {
		forgetChat(file);
		return null;
	}
	const cached = chatCache().records.get(file);
	if (cached && cached.signature === signature) {
		// Most recently used: move to the end of the eviction order.
		chatCache().records.delete(file);
		chatCache().records.set(file, cached);
		return cached.record;
	}
	const read = readChatFile(file, id);
	if (read && read.signature === signature) rememberRecord(file, signature, read.record, read.bytes);
	return read?.record ?? null;
}

/** Read and validate one record file. The signature is taken again after
 *  the read: a write racing the read must not be cached under the old one. */
function readChatFile(file: string, id: string): { record: ChatRecord; signature: string | null; bytes: number } | null {
	let parsed: unknown;
	let bytes = 0;
	try {
		const text = fs.readFileSync(/* turbopackIgnore: true */ file, "utf-8");
		bytes = text.length;
		parsed = JSON.parse(text);
	} catch {
		forgetChat(file);
		return null;
	}
	// Honest refusal (owner ruling 2026-10-10): a record stamped NEWER than
	// this build (the downgrade scenario) reads as absent, never misparsed —
	// the next read-modify-write must not rewrite what it doesn't understand.
	const v = (parsed as { version?: unknown }).version;
	if (typeof v === "number" && v > CURRENT_CHAT_VERSION) {
		forgetChat(file);
		console.error(`[chat ${id}] record stamped with schema version ${v} > ${CURRENT_CHAT_VERSION} — this app build is older; refusing to read it`);
		return null;
	}
	const record = parsed as ChatRecord;
	// Fork: the Claude connection's models move to its own id (docs/claude.md).
	if (migrateClaudeChat(record)) writeChat(record);
	return { record, signature: fileSignature(file), bytes };
}

function listChats(): ChatSummary[] {
	try {
		fs.mkdirSync(PATHS.chats, { recursive: true });
		const cache = chatCache().summaries;
		const seen = new Set<string>();
		const summaries: ChatSummary[] = [];
		for (const name of fs.readdirSync(/* turbopackIgnore: true */ PATHS.chats)) {
			if (!name.endsWith(".json")) continue;
			const id = name.slice(0, -5);
			let file: string;
			try {
				file = chatFile(id);
			} catch {
				continue; // not a chat id: never a record
			}
			seen.add(file);
			const signature = fileSignature(file);
			if (signature === null) continue;
			let entry = cache.get(file);
			if (!entry || entry.signature !== signature) {
				const read = readChatFile(file, id);
				const summary = read ? summaryOf(read.record) : null;
				entry = { signature: read?.signature ?? signature, summary };
				// Only a read the file did not change under is remembered.
				if (read && read.signature === signature) cache.set(file, entry);
				else cache.delete(file);
			}
			if (entry.summary) summaries.push({ ...entry.summary });
		}
		// Files gone from the folder: their summaries go too.
		for (const file of cache.keys()) if (!seen.has(file) && path.dirname(file) === path.resolve(PATHS.chats)) cache.delete(file);
		return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	} catch {
		return [];
	}
}

/** One record's list projection, or null when it cannot be projected. */
function summaryOf(record: ChatRecord): ChatSummary | null {
	const { messages, tree: _tree, atlas: _atlas, turns: _turns, extractions: _extractions, imageSnapshots: _imageSnapshots, sideChats: _sideChats, titleSource: _titleSource, ...summary } = record;
	// Per-record isolation (Wave B): a record whose messages fail the
	// projection (e.g. pre-Wave-B UIMessage-format scratch — the
	// zero-back-compat wipe makes these "corrupt") must not blank the
	// whole sidebar — same isolation getChat's per-file catch gives.
	try {
		return {
			// turns and extractions stay out of the list payload (list =
			// summaries; usage aggregates ride the full record, the picker
			// never needs them).
			...summary,
			// Normalized kind: absent record field reads as teach.
			kind: summary.kind ?? "teach",
			messageCount: messages.length,
			// Record-derived status for the session picker: phase from the
			// transcript's explicit events (probe_done concluded / verdict
			// accepted — docs/archive/probe-teach-split.md §4), pending question
			// from the native dangling-call scan. Wave D: both folds read
			// the NATIVE record (core/phases.ts phaseAt3Lh +
			// native-messages.ts danglingQuestionOf). Liveness (busy) is
			// NOT record-derived — the API route merges it (ChatListItem).
			phase: phaseAt3Lh(messages),
			pendingQuestion: danglingQuestionOf(messages) !== null,
			// Practice: a posed problem with no conclude (the sidebar's
			// "Problem waiting"); false on teaching sessions, which
			// have no problem tool.
			pendingProblem: activeProblemOf(messages) !== null,
		} as ChatSummary;
	} catch (err) {
		console.error(`[chat ${summary.id}] summary projection failed:`, err);
		return null;
	}
}

/** The record a writer changes: a shallow copy, so the cached record
 *  (which other readers hold) never changes before the write lands. */
function editableChat(id: string): ChatRecord {
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	return { ...record };
}

/** Persist the full native message list (the record IS the agent state —
 *  Wave B: replay is state.messages = record.messages). SILENT by the
 *  events law — see the SILENCE LAW comment at createChat. */
function saveMessages(id: string, messages: LhMessage[]): void {
	const record = editableChat(id);
	// Side-delivery watermarks are part of the appended native entries,
	// so input + updates commit together without mutating thread history.
	record.messages = messages;
	record.updatedAt = new Date().toISOString();
	writeChat(record);
}

/** A synchronous read/merge/write keeps concurrent worker and turn writes from losing snapshots. */
function saveImageSnapshot(id: string, snapshotId: string, image: ImageSnapshot): void {
	if (!/^[a-f0-9]{64}$/.test(snapshotId) || createHash("sha256").update(Buffer.from(image.data, "base64")).digest("hex") !== snapshotId) {
		throw new Error("Invalid image snapshot identity");
	}
	const record = editableChat(id);
	if (record.imageSnapshots?.[snapshotId]) return;
	record.imageSnapshots = { ...record.imageSnapshots, [snapshotId]: {
		mimeType: image.mimeType, data: image.data, width: image.width, height: image.height,
	} };
	writeChat(record);
}

/** Append one usage entry to the record's turn log — idempotent per
 * turn id: each REQUEST carries its own id, so a replay of the same turn's
 * persist appends once, while continuation turns (which share a response
 *  message id) each keep their usage. */
function appendTurnUsage(id: string, entry: TurnUsage): void {
	const record = editableChat(id);
	record.turns = record.turns?.some((t) => t.id === entry.id)
		? record.turns
		: [...(record.turns ?? []), entry];
	writeChat(record);
}

/** Append one extraction-run usage entry to the record's extractions
 * log — idempotent per startedAt: a retry that reaches the append twice
 * (abort replays) does not double-count spend. */
function appendExtractionUsage(id: string, entry: ExtractionRunUsage): void {
	const record = editableChat(id);
	record.extractions = record.extractions?.some((r) => r.startedAt === entry.startedAt)
		? record.extractions
		: [...(record.extractions ?? []), entry];
	writeChat(record);
}

/** Persist the per-chat model/thinking settings — replace-whole (the
 * picker sends the complete object; absent = config defaults). */
function saveSettings(id: string, settings: ChatSettings): void {
	const record = editableChat(id);
	// Like saveTree: a settings tweak is not conversation activity, so it
	// deliberately does NOT bump updatedAt (sidebar order must not churn).
	record.settings = settings;
	writeChat(record);
}

/** Rename a session (the header's click-to-edit title, 2026-09-17). Like
 * saveSettings, a rename is NOT conversation activity: updatedAt stays put
 * so sidebar order never churns. Same fallback as createChat — the empty
 * string becomes "Untitled session" (the API gate rejects it first; this
 * is the honest floor for any other caller).
 *
 * Fork (docs/session-titles.md): `titleSource` defaults to "user" — every
 * manual rename locks the title against the tutor's rename_session, which
 * passes "agent". chat-renamed carries the new title so open views (the
 * header, the sidebar row, the map's labels) update without a refetch. */
function renameChat(id: string, title: string, titleSource: TitleSource = "user"): ChatRecord {
	const record = editableChat(id);
	record.title = title.trim() || "Untitled session";
	record.titleSource = titleSource;
	writeChat(record);
	emit("chats-changed", {});
	emit("chat-renamed", { chatId: id, title: record.title });
	return record;
}

/** Delete the session record file entirely (session-deletion wave 6,
 *  owner 2026-09-22). False when the id is unknown — the route turns that
 *  into a 404. The record's graph traces and jobs are the route's
 *  choreography (core/graph-deletion.ts), not the store's. */
function deleteChat(id: string): boolean {
	try {
		const file = chatFile(id);
		forgetChat(file);
		fs.unlinkSync(file);
		removeLeftoverTemps(file);
		forgetChat(file);
		emit("chats-changed", {}); // only a real removal — the present-entry law
		return true;
	} catch {
		return false; // never existed, already deleted, or unreadable — same answer
	}
}

/** Persist the session plan tree (plan tools call this in execute). */
function saveTree(id: string, tree: PlanTree): void {
	const record = editableChat(id);
	record.tree = tree;
	if (record.atlas) {
		record.atlas = setAtlasPlanTree(record.atlas, record.atlas.activePlanId, tree);
	}
	// Deliberately does NOT bump updatedAt: tree mutations piggyback on the
	// turn's saveMessages, and sidebar ordering shouldn't churn on tree edits.
	writeChat(record);
}

/** Persist the session's multi-plan Atlas and mirror the active plan's
 *  crystallized tree into `record.tree` (backwards-compatible single-plan view). */
function saveAtlas(id: string, atlas: CourseAtlas): void {
	const record = editableChat(id);
	record.atlas = atlas;
	const active = activeAtlasPlan(atlas);
	if (active?.tree && active.tree.nodes.length > 0) record.tree = active.tree;
	else delete record.tree;
	writeChat(record);
}

/** Side-question threads (2026-11-02): one synchronous read-modify-write,
 *  so a concurrent turn's saveMessages (which re-reads the record) never
 *  loses a thread and a thread write never loses messages. Null when the
 *  chat is gone (a side answer finishing after session deletion). Silent
 *  and not conversation activity, like saveSettings. */
function updateSideChats(id: string, update: (threads: SideChatThread[]) => SideChatThread[]): SideChatThread[] | null {
	const current = getChat(id);
	if (!current) return null;
	const record: ChatRecord = { ...current };
	const next = update(record.sideChats ?? []);
	if (next.length > 0) record.sideChats = next;
	else delete record.sideChats;
	writeChat(record);
	return next;
}

/** The record file's signature: changes on every write (ChatStore.revision). */
function revision(id: string): string | null {
	try {
		return fileSignature(chatFile(id));
	} catch {
		return null;
	}
}

export const chatStore: ChatStore = {
	createChat,
	getChat,
	revision,
	listChats,
	saveMessages,
	saveImageSnapshot,
	saveTree,
	saveAtlas,
	saveSettings,
	renameChat,
	deleteChat,
	appendTurnUsage,
	appendExtractionUsage,
	updateSideChats,
};
