/**
 * The living glossary (fork feature, docs/glossary.md): the shapes shared by
 * the server, the tutor's `glossary_term` tool, the background extractor and
 * the views that mark terms in the tutor's text.
 *
 * A glossary entry is one VERSION of a term: the version of the session
 * that wrote it (`chatId`), or a global version (made on Home, or kept
 * after its session was deleted). In a session, its own versions win; the
 * other versions are inherited, the most recently updated first, unless
 * the session redefined the term or hid it ("Hide in this session").
 *
 * Everything lives in `<data>/glossary/`: `store.json` (entries, hidden
 * terms, lookups, the extractor's watermarks) and `settings.json`.
 *
 * Pure types and parsers: no Node imports, safe in the browser.
 */
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";

/** Header every write request carries (with the same-origin rule), like
 *  the other fork controls. */
export const GLOSSARY_HEADER = "x-learnharness-glossary";

/** The tutor's tool name. */
export const GLOSSARY_TOOL = "glossary_term";

/** The store format this build writes and reads. */
export const GLOSSARY_STORE_VERSION = 1;

/** A term looked up this many times in a teaching session reaches the
 *  tutor as a quiet signal (a reveal in practice or probing always does). */
export const GLOSSARY_REPEAT_SIGNAL_MIN = 2;

/** Field limits (characters). */
export const GLOSSARY_TERM_MAX = 120;
export const GLOSSARY_ALIAS_MAX = 120;
export const GLOSSARY_ALIASES_MAX = 12;
export const GLOSSARY_INTUITION_MAX = 600;
export const GLOSSARY_DEFINITION_MAX = 2_000;
export const GLOSSARY_EXAMPLE_MAX = 1_200;
export const GLOSSARY_DOMAIN_MAX = 60;
/** Longest selection "Add to glossary" accepts. */
export const GLOSSARY_SELECTION_MAX = 160;

/** Who wrote the entry: the tutor's tool, the background extractor, or
 *  the learner (by hand, or with "Add to glossary"). */
export type GlossaryOrigin = "tutor" | "extractor" | "learner";

/** Where a lookup happened; practice and probing hide the definition
 *  until the learner reveals it. */
export type GlossaryPhase = "teach" | "practice" | "probe";

export interface GlossaryEntry {
	/** "g_" + base36 time + random. */
	id: string;
	/** The term as the tutor writes it; Markdown with math in $…$. */
	term: string;
	/** Other ways the text says it (plain-text forms of math included). */
	aliases: string[];
	/** The idea in one sentence, in plain words. */
	intuition: string;
	/** The precise definition (Markdown, math in $…$). */
	definition: string;
	/** A short example. */
	example?: string;
	/** The subject, to tell homonyms apart ("Álgebra", "Topologia"). */
	domain?: string;
	origin: GlossaryOrigin;
	/** The session this version belongs to; absent: a global version. */
	chatId?: string;
	/** That session's title when the entry was written (kept after the
	 *  session is deleted). */
	chatTitle?: string;
	/** True once the session was deleted: the entry became global. */
	chatDeleted?: boolean;
	/** The tutor message where the term was introduced. */
	sourceMessageId?: string;
	/** The `glossary_term` call that wrote it (resolved to its message on read). */
	sourceToolCallId?: string;
	/** A knowledge-graph node the learner or the tutor linked explicitly. */
	nodeId?: string;
	/** The learner edited the definition by hand: agents may still add
	 *  aliases, never rewrite it. */
	editedByLearner?: boolean;
	/** The Anki card made from it ("Send to Anki"). */
	ankiCardId?: string;
	/** ISO. */
	createdAt: string;
	/** ISO. */
	updatedAt: string;
}

/** One time the learner opened a term's card in a session. */
export interface GlossaryLookup {
	id: string;
	entryId: string;
	/** The term as shown, for the tutor's signal. */
	term: string;
	phase: GlossaryPhase;
	/** Practice/probing: the learner clicked "Reveal". */
	revealed: boolean;
	/** ISO. */
	at: string;
}

/** `<data>/glossary/store.json`. */
export interface GlossaryStoreData {
	version: typeof GLOSSARY_STORE_VERSION;
	entries: GlossaryEntry[];
	/** chatId → entry ids hidden in that session. */
	muted: Record<string, string[]>;
	/** chatId → the session's lookups (newest last). */
	lookups: Record<string, GlossaryLookup[]>;
	/** chatId → record messages the background extractor has read. */
	extracted: Record<string, number>;
}

/** `<data>/glossary/settings.json`. Absent model fields follow the
 *  session, like the extractor. */
export interface GlossarySettings {
	enabled: boolean;
	/** The reserve writer that reads new tutor text after each turn. */
	backgroundExtractor: boolean;
	model?: { provider: string; id: string };
	thinkingLevel?: ThinkingLevel;
}

export const DEFAULT_GLOSSARY_SETTINGS: GlossarySettings = Object.freeze({ enabled: true, backgroundExtractor: true }) as GlossarySettings;

/** The tutor's tool input (src/core/glossary/tool.ts holds its schema). */
export interface GlossaryToolInput {
	term: string;
	aliases?: string[];
	intuition: string;
	definition: string;
	example?: string;
	domain?: string;
	nodeId?: string;
}

export type GlossaryToolResult =
	| { ok: true; entryId: string; action: "created" | "updated" | "aliases" }
	| { ok: false; error: string };

/** A term as a session sees it. */
export interface GlossaryResolvedEntry extends GlossaryEntry {
	/** "session": this session's own version; "global": inherited. */
	scope: "session" | "global";
	/** Times the learner opened it in this session. */
	lookupCount: number;
	/** Hidden in this session (listed in the panel, never marked). */
	muted: boolean;
	/** The graph node it links to: explicit, or a node of the same name. */
	linkedNodeId?: string;
	/** Its Anki card's state, when one was made ("Send to Anki"). */
	ankiStatus?: "queued" | "sent" | "failed" | "removed";
}

/** GET /api/glossary. */
export interface GlossaryView {
	settings: GlossarySettings;
	/** With ?chatId: the session's terms (own and inherited, hidden ones
	 *  included and flagged). Without: every version, all `global` scope. */
	entries: GlossaryResolvedEntry[];
	/** With ?chatId: the background extractor's state for the session. */
	extractor?: { running: boolean; queued: boolean; error?: string };
	/** Anki cards can be made (the Anki feature is on). */
	ankiEnabled: boolean;
}

// ─── parsers ────────────────────────────────────────────────────────────────

const THINKING_LEVELS: readonly ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as ThinkingLevel[];
const ORIGINS: readonly GlossaryOrigin[] = ["tutor", "extractor", "learner"];
const PHASES: readonly GlossaryPhase[] = ["teach", "practice", "probe"];

function isObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown, max?: number): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	if (!trimmed) return undefined;
	return max !== undefined && trimmed.length > max ? trimmed.slice(0, max).trimEnd() : trimmed;
}

/** An entry id as this build mints them, loosely: a URL segment. */
export function isGlossaryEntryId(value: unknown): value is string {
	return typeof value === "string" && /^g_[A-Za-z0-9_]{1,64}$/.test(value);
}

/** A new entry id. */
export function newGlossaryEntryId(now = Date.now()): string {
	return `g_${now.toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/** Aliases: trimmed, capped, without duplicates (case-insensitive) and
 *  without the term itself. */
export function cleanGlossaryAliases(raw: unknown, term: string): string[] {
	if (!Array.isArray(raw)) return [];
	const seen = new Set([term.trim().toLowerCase()]);
	const out: string[] = [];
	for (const value of raw) {
		const alias = text(value, GLOSSARY_ALIAS_MAX);
		if (!alias || seen.has(alias.toLowerCase())) continue;
		seen.add(alias.toLowerCase());
		out.push(alias);
		if (out.length >= GLOSSARY_ALIASES_MAX) break;
	}
	return out;
}

/** The settings file, defensively: anything malformed falls back to the
 *  defaults (on, with the background extractor). */
export function parseGlossarySettings(raw: unknown): GlossarySettings {
	const out: GlossarySettings = { ...DEFAULT_GLOSSARY_SETTINGS };
	if (!isObject(raw)) return out;
	if (typeof raw.enabled === "boolean") out.enabled = raw.enabled;
	if (typeof raw.backgroundExtractor === "boolean") out.backgroundExtractor = raw.backgroundExtractor;
	const model = raw.model;
	if (isObject(model) && text(model.provider) && text(model.id)) out.model = { provider: text(model.provider)!, id: text(model.id)! };
	if (typeof raw.thinkingLevel === "string" && (THINKING_LEVELS as readonly string[]).includes(raw.thinkingLevel)) out.thinkingLevel = raw.thinkingLevel as ThinkingLevel;
	return out;
}

/** One stored entry, defensively. Null without a term and a definition. */
export function parseGlossaryEntry(raw: unknown): GlossaryEntry | null {
	if (!isObject(raw) || !isGlossaryEntryId(raw.id)) return null;
	const term = text(raw.term, GLOSSARY_TERM_MAX);
	const definition = text(raw.definition, GLOSSARY_DEFINITION_MAX);
	if (!term || !definition) return null;
	const epoch = new Date(0).toISOString();
	const createdAt = typeof raw.createdAt === "string" ? raw.createdAt : epoch;
	return {
		id: raw.id,
		term,
		aliases: cleanGlossaryAliases(raw.aliases, term),
		intuition: text(raw.intuition, GLOSSARY_INTUITION_MAX) ?? "",
		definition,
		...(text(raw.example, GLOSSARY_EXAMPLE_MAX) ? { example: text(raw.example, GLOSSARY_EXAMPLE_MAX)! } : {}),
		...(text(raw.domain, GLOSSARY_DOMAIN_MAX) ? { domain: text(raw.domain, GLOSSARY_DOMAIN_MAX)! } : {}),
		origin: (ORIGINS as readonly unknown[]).includes(raw.origin) ? (raw.origin as GlossaryOrigin) : "learner",
		...(text(raw.chatId) ? { chatId: text(raw.chatId)! } : {}),
		...(text(raw.chatTitle) ? { chatTitle: text(raw.chatTitle)! } : {}),
		...(raw.chatDeleted === true ? { chatDeleted: true } : {}),
		...(text(raw.sourceMessageId) ? { sourceMessageId: text(raw.sourceMessageId)! } : {}),
		...(text(raw.sourceToolCallId) ? { sourceToolCallId: text(raw.sourceToolCallId)! } : {}),
		...(text(raw.nodeId) ? { nodeId: text(raw.nodeId)! } : {}),
		...(raw.editedByLearner === true ? { editedByLearner: true } : {}),
		...(text(raw.ankiCardId) ? { ankiCardId: text(raw.ankiCardId)! } : {}),
		createdAt,
		updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : createdAt,
	};
}

function parseLookup(raw: unknown): GlossaryLookup | null {
	if (!isObject(raw) || !text(raw.id) || !isGlossaryEntryId(raw.entryId)) return null;
	return {
		id: text(raw.id)!,
		entryId: raw.entryId,
		term: text(raw.term, GLOSSARY_TERM_MAX) ?? "",
		phase: (PHASES as readonly unknown[]).includes(raw.phase) ? (raw.phase as GlossaryPhase) : "teach",
		revealed: raw.revealed === true,
		at: typeof raw.at === "string" ? raw.at : new Date(0).toISOString(),
	};
}

/** An empty store. */
export function emptyGlossaryStore(): GlossaryStoreData {
	return { version: GLOSSARY_STORE_VERSION, entries: [], muted: {}, lookups: {}, extracted: {} };
}

/** The store file, defensively: malformed parts are dropped, never the
 *  whole file. */
export function parseGlossaryStore(raw: unknown): GlossaryStoreData {
	const store = emptyGlossaryStore();
	if (!isObject(raw)) return store;
	if (Array.isArray(raw.entries)) {
		const ids = new Set<string>();
		for (const value of raw.entries) {
			const entry = parseGlossaryEntry(value);
			if (!entry || ids.has(entry.id)) continue;
			ids.add(entry.id);
			store.entries.push(entry);
		}
	}
	if (isObject(raw.muted)) {
		for (const [chatId, ids] of Object.entries(raw.muted)) {
			if (!Array.isArray(ids)) continue;
			const clean = [...new Set(ids.filter(isGlossaryEntryId))];
			if (clean.length > 0) store.muted[chatId] = clean;
		}
	}
	if (isObject(raw.lookups)) {
		for (const [chatId, list] of Object.entries(raw.lookups)) {
			if (!Array.isArray(list)) continue;
			const clean = list.map(parseLookup).filter((lookup): lookup is GlossaryLookup => lookup !== null);
			if (clean.length > 0) store.lookups[chatId] = clean;
		}
	}
	if (isObject(raw.extracted)) {
		for (const [chatId, count] of Object.entries(raw.extracted)) {
			if (typeof count === "number" && Number.isSafeInteger(count) && count >= 0) store.extracted[chatId] = count;
		}
	}
	return store;
}

/** A tool or HTTP draft, trimmed and capped. Null without a term, an
 *  intuition or a definition. */
export function cleanGlossaryDraft(raw: unknown): GlossaryToolInput | null {
	if (!isObject(raw)) return null;
	const term = text(raw.term, GLOSSARY_TERM_MAX);
	const definition = text(raw.definition, GLOSSARY_DEFINITION_MAX);
	const intuition = text(raw.intuition, GLOSSARY_INTUITION_MAX);
	if (!term || !definition || !intuition) return null;
	const example = text(raw.example, GLOSSARY_EXAMPLE_MAX);
	const domain = text(raw.domain, GLOSSARY_DOMAIN_MAX);
	const nodeId = text(raw.nodeId);
	return {
		term,
		aliases: cleanGlossaryAliases(raw.aliases, term),
		intuition,
		definition,
		...(example ? { example } : {}),
		...(domain ? { domain } : {}),
		...(nodeId ? { nodeId } : {}),
	};
}
