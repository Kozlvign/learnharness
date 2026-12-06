/**
 * The living glossary, server storage (fork feature, docs/glossary.md):
 *
 *   <data>/glossary/store.json     entries, hidden terms, lookups and the
 *                                  background extractor's watermarks
 *   <data>/glossary/settings.json  on/off, the extractor, the model override
 *
 * Files are replaced atomically (src/store/atomic-write.ts). Every change is
 * a synchronous read-modify-write, so two changes never interleave in the
 * process. Every change is announced on the event bus as `glossary-changed`.
 *
 * Deleting a session never deletes its terms: they stay as global versions
 * (`chatDeleted`), editable, inherited by the other sessions.
 */
import { mkdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { PATHS } from "../../../config.ts";
import {
	cleanGlossaryAliases,
	cleanGlossaryDraft,
	emptyGlossaryStore,
	GLOSSARY_STORE_VERSION,
	newGlossaryEntryId,
	parseGlossarySettings,
	parseGlossaryStore,
	type GlossaryEntry,
	type GlossaryLookup,
	type GlossaryOrigin,
	type GlossaryPhase,
	type GlossarySettings,
	type GlossaryStoreData,
	type GlossaryToolInput,
} from "../../core/glossary/contract.ts";
import { findSessionEntry } from "../../core/glossary/resolve.ts";
import { glossaryKey } from "../../core/glossary/normalize.ts";
import { emit } from "../../core/events.ts";
import { writeFileAtomicSync } from "../../store/atomic-write.ts";

/** A session keeps at most this many lookups (the oldest go first). */
export const GLOSSARY_LOOKUPS_MAX = 500;

export function glossaryDir(): string {
	return path.join(PATHS.data, "glossary");
}

function storeFile(): string {
	return path.join(glossaryDir(), "store.json");
}

function settingsFile(): string {
	return path.join(glossaryDir(), "settings.json");
}

type CachedJson<T> = { file: string; mtimeNs: bigint; size: bigint; value: T };
let settingsCache: CachedJson<GlossarySettings> | undefined;
let storeCache: CachedJson<GlossaryStoreData> | undefined;

function statFile(file: string): { mtimeNs: bigint; size: bigint } | null {
	try {
		const st = statSync(file, { bigint: true });
		return { mtimeNs: st.mtimeNs, size: st.size };
	} catch {
		return null;
	}
}

function readJson(file: string): unknown {
	try {
		return JSON.parse(readFileSync(file, "utf8")) as unknown;
	} catch {
		return undefined;
	}
}

function writeJson(file: string, value: unknown): void {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileAtomicSync(file, `${JSON.stringify(value, null, "\t")}\n`, { allowInPlaceFallback: true });
}

/** Tell open views to re-read (chatId when one session's view changed). */
export function announceGlossary(chatId?: string): void {
	emit("glossary-changed", chatId ? { chatId } : {});
}

// ─── settings ───────────────────────────────────────────────────────────────

export function readGlossarySettings(): GlossarySettings {
	const file = settingsFile();
	const st = statFile(file);
	if (!st) {
		settingsCache = undefined;
		return parseGlossarySettings(undefined);
	}
	if (settingsCache && settingsCache.file === file && settingsCache.mtimeNs === st.mtimeNs && settingsCache.size === st.size) {
		return settingsCache.value;
	}
	const value = parseGlossarySettings(readJson(file));
	settingsCache = { file, mtimeNs: st.mtimeNs, size: st.size, value };
	return value;
}

export function saveGlossarySettings(next: unknown): GlossarySettings {
	const settings = parseGlossarySettings(next);
	const file = settingsFile();
	writeJson(file, settings);
	const st = statFile(file);
	settingsCache = st ? { file, mtimeNs: st.mtimeNs, size: st.size, value: settings } : undefined;
	announceGlossary();
	return settings;
}

// ─── the store ──────────────────────────────────────────────────────────────

export function readGlossaryStore(): GlossaryStoreData {
	const file = storeFile();
	const st = statFile(file);
	if (!st) {
		storeCache = undefined;
		return parseGlossaryStore(undefined);
	}
	if (storeCache && storeCache.file === file && storeCache.mtimeNs === st.mtimeNs && storeCache.size === st.size) {
		return storeCache.value;
	}
	const value = parseGlossaryStore(readJson(file));
	storeCache = { file, mtimeNs: st.mtimeNs, size: st.size, value };
	return value;
}

/**
 * Read the store fresh, let `mutate` change it in place, write it back and
 * return what `mutate` returned. Synchronous, so changes never interleave.
 * An unchanged store is not rewritten (nor announced).
 */
export function updateGlossaryStore<T>(mutate: (store: GlossaryStoreData) => T, announce?: { chatId?: string } | false): T {
	const store = structuredClone(readGlossaryStore());
	const before = JSON.stringify(store);
	const result = mutate(store);
	store.version = GLOSSARY_STORE_VERSION;
	if (JSON.stringify(store) !== before) {
		const file = storeFile();
		writeJson(file, store);
		const st = statFile(file);
		storeCache = st ? { file, mtimeNs: st.mtimeNs, size: st.size, value: structuredClone(store) } : undefined;
		if (announce !== false) announceGlossary(announce?.chatId);
	}
	return result;
}

/** Remove the store (tests). */
export function resetGlossaryStoreForTests(): void {
	const file = storeFile();
	const empty = emptyGlossaryStore();
	writeJson(file, empty);
	const st = statFile(file);
	storeCache = st ? { file, mtimeNs: st.mtimeNs, size: st.size, value: empty } : undefined;
}

// ─── entries ────────────────────────────────────────────────────────────────

function mergeAliases(entry: GlossaryEntry, extra: readonly string[]): string[] {
	const termKey = glossaryKey(entry.term);
	const merged = cleanGlossaryAliases([...entry.aliases, ...extra], entry.term);
	return merged.filter((alias) => glossaryKey(alias) !== termKey);
}

export interface SessionTermOptions {
	origin: GlossaryOrigin;
	chatTitle?: string;
	sourceMessageId?: string;
	sourceToolCallId?: string;
	/** Checked node ids (unknown ones are dropped). */
	nodeExists?: (nodeId: string) => boolean;
	/** The learner wrote the definition by hand. */
	byLearner?: boolean;
}

export type SessionTermOutcome =
	| { action: "created" | "updated" | "aliases" | "unchanged"; entry: GlossaryEntry }
	| { action: "refused"; error: string };

/**
 * Save a session's version of a term: a new entry, or this session's entry
 * that already holds one of its forms, updated. Another session's version
 * (or a global one) is never touched: this one shadows it here. An entry
 * the learner edited by hand only gains the new aliases, unless the learner
 * is the one saving.
 */
export function saveSessionTerm(chatId: string, raw: GlossaryToolInput, opts: SessionTermOptions): SessionTermOutcome {
	const draft = cleanGlossaryDraft(raw);
	if (!draft) return { action: "refused", error: "A glossary entry needs a term, an intuition and a definition; nothing was saved." };
	const nodeId = draft.nodeId && opts.nodeExists?.(draft.nodeId) ? draft.nodeId : undefined;
	return updateGlossaryStore((store): SessionTermOutcome => {
		const now = new Date().toISOString();
		if (opts.sourceToolCallId) {
			const again = store.entries.find((entry) => entry.chatId === chatId && entry.sourceToolCallId === opts.sourceToolCallId);
			if (again) return { action: "unchanged", entry: again };
		}
		const existing = findSessionEntry(store.entries, chatId, [draft.term, ...(draft.aliases ?? [])]);
		if (existing) {
			if (existing.editedByLearner && !opts.byLearner) {
				const aliases = mergeAliases(existing, [draft.term, ...(draft.aliases ?? [])]);
				if (aliases.join("\u0000") === existing.aliases.join("\u0000")) return { action: "unchanged", entry: existing };
				existing.aliases = aliases;
				existing.updatedAt = now;
				return { action: "aliases", entry: existing };
			}
			const termChanged = glossaryKey(existing.term) !== glossaryKey(draft.term);
			const aliases = mergeAliases({ ...existing, term: draft.term }, [...(termChanged ? [existing.term] : []), ...(draft.aliases ?? [])]);
			Object.assign(existing, {
				term: draft.term,
				aliases,
				intuition: draft.intuition,
				definition: draft.definition,
				updatedAt: now,
			});
			if (draft.example) existing.example = draft.example;
			if (draft.domain) existing.domain = draft.domain;
			if (nodeId) existing.nodeId = nodeId;
			if (opts.byLearner) existing.editedByLearner = true;
			if (opts.chatTitle) existing.chatTitle = opts.chatTitle;
			if (!existing.sourceMessageId && opts.sourceMessageId) existing.sourceMessageId = opts.sourceMessageId;
			return { action: "updated", entry: existing };
		}
		const entry: GlossaryEntry = {
			id: newGlossaryEntryId(),
			term: draft.term,
			aliases: draft.aliases ?? [],
			intuition: draft.intuition,
			definition: draft.definition,
			...(draft.example ? { example: draft.example } : {}),
			...(draft.domain ? { domain: draft.domain } : {}),
			origin: opts.origin,
			chatId,
			...(opts.chatTitle ? { chatTitle: opts.chatTitle } : {}),
			...(opts.sourceMessageId ? { sourceMessageId: opts.sourceMessageId } : {}),
			...(opts.sourceToolCallId ? { sourceToolCallId: opts.sourceToolCallId } : {}),
			...(nodeId ? { nodeId } : {}),
			...(opts.byLearner ? { editedByLearner: true } : {}),
			createdAt: now,
			updatedAt: now,
		};
		store.entries.push(entry);
		return { action: "created", entry };
	}, { chatId });
}

/** A global version the learner wrote on Home (no session). */
export function createGlobalTerm(raw: GlossaryToolInput, opts: { nodeExists?: (nodeId: string) => boolean } = {}): GlossaryEntry | null {
	const draft = cleanGlossaryDraft(raw);
	if (!draft) return null;
	const nodeId = draft.nodeId && opts.nodeExists?.(draft.nodeId) ? draft.nodeId : undefined;
	return updateGlossaryStore((store) => {
		const now = new Date().toISOString();
		const entry: GlossaryEntry = {
			id: newGlossaryEntryId(),
			term: draft.term,
			aliases: draft.aliases ?? [],
			intuition: draft.intuition,
			definition: draft.definition,
			...(draft.example ? { example: draft.example } : {}),
			...(draft.domain ? { domain: draft.domain } : {}),
			origin: "learner",
			...(nodeId ? { nodeId } : {}),
			editedByLearner: true,
			createdAt: now,
			updatedAt: now,
		};
		store.entries.push(entry);
		return entry;
	});
}

/** The learner edits an entry by hand (any version, any session). */
export function editGlossaryEntry(id: string, raw: GlossaryToolInput & { nodeId?: string | null }, opts: { nodeExists?: (nodeId: string) => boolean } = {}): GlossaryEntry | null {
	const draft = cleanGlossaryDraft(raw);
	if (!draft) return null;
	return updateGlossaryStore((store) => {
		const entry = store.entries.find((candidate) => candidate.id === id);
		if (!entry) return null;
		entry.term = draft.term;
		entry.aliases = draft.aliases ?? [];
		entry.intuition = draft.intuition;
		entry.definition = draft.definition;
		if (draft.example) entry.example = draft.example;
		else delete entry.example;
		if (draft.domain) entry.domain = draft.domain;
		else delete entry.domain;
		if (raw.nodeId === null) delete entry.nodeId;
		else if (draft.nodeId && opts.nodeExists?.(draft.nodeId)) entry.nodeId = draft.nodeId;
		entry.editedByLearner = true;
		entry.updatedAt = new Date().toISOString();
		return { ...entry };
	});
}

/** Delete one version everywhere (its hidden flags and lookups too). */
export function deleteGlossaryEntry(id: string): boolean {
	return updateGlossaryStore((store) => {
		const before = store.entries.length;
		store.entries = store.entries.filter((entry) => entry.id !== id);
		if (store.entries.length === before) return false;
		for (const [chatId, ids] of Object.entries(store.muted)) {
			const left = ids.filter((entryId) => entryId !== id);
			if (left.length > 0) store.muted[chatId] = left;
			else delete store.muted[chatId];
		}
		for (const [chatId, lookups] of Object.entries(store.lookups)) {
			const left = lookups.filter((lookup) => lookup.entryId !== id);
			if (left.length > 0) store.lookups[chatId] = left;
			else delete store.lookups[chatId];
		}
		return true;
	});
}

/** Hide (or show again) a term in one session. */
export function setGlossaryTermMuted(chatId: string, id: string, muted: boolean): boolean {
	return updateGlossaryStore((store) => {
		if (!store.entries.some((entry) => entry.id === id)) return false;
		const ids = new Set(store.muted[chatId] ?? []);
		if (muted) ids.add(id);
		else ids.delete(id);
		if (ids.size > 0) store.muted[chatId] = [...ids];
		else delete store.muted[chatId];
		return true;
	}, { chatId });
}

/** One lookup of a term in a session. Not announced: nothing on screen
 *  depends on it until the panel re-reads. */
export function recordGlossaryLookup(chatId: string, entryId: string, phase: GlossaryPhase, revealed: boolean): GlossaryLookup | null {
	return updateGlossaryStore((store) => {
		const entry = store.entries.find((candidate) => candidate.id === entryId);
		if (!entry) return null;
		const lookup: GlossaryLookup = {
			id: `gl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
			entryId,
			term: entry.term,
			phase,
			revealed,
			at: new Date().toISOString(),
		};
		const list = [...(store.lookups[chatId] ?? []), lookup];
		store.lookups[chatId] = list.slice(-GLOSSARY_LOOKUPS_MAX);
		return lookup;
	}, false);
}

/** The session's lookups, oldest first. */
export function readGlossaryLookups(chatId: string): GlossaryLookup[] {
	return readGlossaryStore().lookups[chatId] ?? [];
}

/** The background extractor's watermark for a session. */
export function readGlossaryWatermark(chatId: string): number {
	return readGlossaryStore().extracted[chatId] ?? 0;
}

export function saveGlossaryWatermark(chatId: string, count: number): void {
	updateGlossaryStore((store) => {
		store.extracted[chatId] = Math.max(0, Math.floor(count));
	}, false);
}

/** The Anki card made from an entry. */
export function setGlossaryAnkiCard(id: string, cardId: string): void {
	updateGlossaryStore((store) => {
		const entry = store.entries.find((candidate) => candidate.id === id);
		if (entry) entry.ankiCardId = cardId;
	});
}

/** Resolve entries' `sourceToolCallId` to the tutor message that holds the
 *  call, once the turn has been saved. */
export function linkGlossarySources(chatId: string, messageOfCall: (toolCallId: string) => string | undefined): void {
	updateGlossaryStore((store) => {
		for (const entry of store.entries) {
			if (entry.chatId !== chatId || entry.sourceMessageId || !entry.sourceToolCallId) continue;
			const messageId = messageOfCall(entry.sourceToolCallId);
			if (messageId) entry.sourceMessageId = messageId;
		}
	}, { chatId });
}

/**
 * A session was deleted: its terms stay, as global versions that every
 * session inherits (with the title they came from); its hidden terms,
 * lookups and watermark go. Never throws: the deletion itself succeeded.
 */
export function detachGlossaryChat(chatId: string, title?: string): void {
	try {
		updateGlossaryStore((store) => {
			for (const entry of store.entries) {
				if (entry.chatId !== chatId) continue;
				entry.chatDeleted = true;
				if (title && !entry.chatTitle) entry.chatTitle = title;
			}
			delete store.muted[chatId];
			delete store.lookups[chatId];
			delete store.extracted[chatId];
		});
	} catch (err) {
		console.error(`[glossary] could not keep the terms of deleted session ${chatId}:`, err);
	}
}

/** For tests and the extractor: the session entry holding one of `forms`. */
export function sessionEntryFor(chatId: string, forms: readonly string[]): GlossaryEntry | undefined {
	return findSessionEntry(readGlossaryStore().entries, chatId, forms);
}
