/**
 * The living glossary (fork feature, docs/glossary.md): which version of
 * each term a session sees, and the quiet signal its lookups send the tutor.
 *
 * In a session:
 *  - its own versions come first;
 *  - another session's version (or a global one) is inherited unless one of
 *    its forms (term or alias) is already taken by a version shown before
 *    it: the session's own, then the other versions from the most recently
 *    updated to the oldest;
 *  - a term hidden in the session ("Hide in this session") is listed but
 *    never marked, and still takes its forms, so an older version of it
 *    does not show up instead.
 *
 * Pure, browser-safe.
 */
import {
	GLOSSARY_REPEAT_SIGNAL_MIN,
	type GlossaryEntry,
	type GlossaryLookup,
	type GlossaryPhase,
	type GlossaryResolvedEntry,
} from "./contract.ts";
import { glossaryKey, glossaryKeyWeight, glossaryPlainText } from "./normalize.ts";

/** The normalized forms an entry claims. */
export function glossaryEntryKeys(entry: Pick<GlossaryEntry, "term" | "aliases">): string[] {
	return [...new Set([entry.term, ...entry.aliases].map(glossaryKey).filter((key) => glossaryKeyWeight(key) > 0))];
}

function newest(a: GlossaryEntry, b: GlossaryEntry): number {
	return (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0) || (a.id < b.id ? -1 : 1);
}

/** A graph node with the same name as the term or an alias. */
function nodeFor(entry: GlossaryEntry, nodesByKey: ReadonlyMap<string, string>): string | undefined {
	for (const key of glossaryEntryKeys(entry)) {
		const id = nodesByKey.get(key);
		if (id) return id;
	}
	return undefined;
}

export interface GlossaryResolveInput {
	entries: readonly GlossaryEntry[];
	/** The session; omitted for a view outside any session (Home). */
	chatId?: string;
	/** Entry ids hidden in this session. */
	muted?: readonly string[];
	lookups?: readonly GlossaryLookup[];
	/** The graph's nodes, for the automatic link to a study sheet. */
	nodes?: ReadonlyArray<{ id: string; name: string }>;
}

/**
 * A session's terms in priority order (the matcher's order): its own,
 * then the inherited ones, newest first. Without `chatId`, the versions
 * outside any session are resolved the same way (newest wins).
 */
export function resolveGlossary(input: GlossaryResolveInput): GlossaryResolvedEntry[] {
	const muted = new Set(input.muted ?? []);
	const counts = new Map<string, number>();
	for (const lookup of input.lookups ?? []) counts.set(lookup.entryId, (counts.get(lookup.entryId) ?? 0) + 1);
	const nodeIds = new Set((input.nodes ?? []).map((node) => node.id));
	const nodesByKey = new Map<string, string>();
	for (const node of input.nodes ?? []) {
		const key = glossaryKey(node.name);
		if (glossaryKeyWeight(key) > 0 && !nodesByKey.has(key)) nodesByKey.set(key, node.id);
	}

	const own = input.chatId ? input.entries.filter((entry) => entry.chatId === input.chatId).sort(newest) : [];
	const others = input.entries.filter((entry) => !input.chatId || entry.chatId !== input.chatId).sort(newest);
	const claimed = new Set<string>();
	const out: GlossaryResolvedEntry[] = [];
	const take = (entry: GlossaryEntry, scope: "session" | "global") => {
		const keys = glossaryEntryKeys(entry);
		if (scope === "global" && keys.some((key) => claimed.has(key))) return;
		for (const key of keys) claimed.add(key);
		const linked = entry.nodeId && nodeIds.has(entry.nodeId) ? entry.nodeId : nodeFor(entry, nodesByKey);
		out.push({
			...entry,
			scope,
			lookupCount: counts.get(entry.id) ?? 0,
			muted: muted.has(entry.id),
			...(linked ? { linkedNodeId: linked } : {}),
		});
	};
	for (const entry of own) take(entry, "session");
	for (const entry of others) take(entry, "global");
	return out;
}

/** The entries the text is marked with: resolved, not hidden. */
export function markableGlossary(entries: readonly GlossaryResolvedEntry[]): GlossaryResolvedEntry[] {
	return entries.filter((entry) => !entry.muted);
}

/** Every version outside the session context (Home's global panel):
 *  each entry as it is, newest first, nothing shadowed. */
export function listGlossaryVersions(entries: readonly GlossaryEntry[], nodes?: ReadonlyArray<{ id: string; name: string }>): GlossaryResolvedEntry[] {
	const nodeIds = new Set((nodes ?? []).map((node) => node.id));
	const nodesByKey = new Map<string, string>();
	for (const node of nodes ?? []) {
		const key = glossaryKey(node.name);
		if (glossaryKeyWeight(key) > 0 && !nodesByKey.has(key)) nodesByKey.set(key, node.id);
	}
	return [...entries].sort(newest).map((entry) => {
		const linked = entry.nodeId && nodeIds.has(entry.nodeId) ? entry.nodeId : nodeFor(entry, nodesByKey);
		return { ...entry, scope: "global" as const, lookupCount: 0, muted: false, ...(linked ? { linkedNodeId: linked } : {}) };
	});
}

/** A session's entry that already holds one of `forms` (its own versions only). */
export function findSessionEntry(entries: readonly GlossaryEntry[], chatId: string, forms: readonly string[]): GlossaryEntry | undefined {
	const keys = new Set(forms.map(glossaryKey).filter((key) => glossaryKeyWeight(key) > 0));
	return entries.find((entry) => entry.chatId === chatId && glossaryEntryKeys(entry).some((key) => keys.has(key)));
}

// ─── the tutor's quiet signal ───────────────────────────────────────────────

/** The marker's `details`: which lookups it delivered. */
export interface GlossarySignalDetails {
	lookupIds: string[];
	terms: Array<{ entryId: string; term: string; count: number; revealed: boolean; phase: GlossaryPhase }>;
}

/** The lookups already delivered, read from the session's own markers. */
export function deliveredGlossaryLookups(messages: ReadonlyArray<{ role?: string; customType?: string; details?: unknown }>): Set<string> {
	const delivered = new Set<string>();
	for (const message of messages) {
		if (message.role !== "custom" || message.customType !== "glossary-lookup") continue;
		const ids = (message.details as Partial<GlossarySignalDetails> | null | undefined)?.lookupIds;
		if (Array.isArray(ids)) for (const id of ids) if (typeof id === "string") delivered.add(id);
	}
	return delivered;
}

/**
 * The signal still owed to the tutor, or null. Due: every reveal in
 * practice or probing, and every lookup of a term the learner opened at
 * least GLOSSARY_REPEAT_SIGNAL_MIN times while being taught. Lookups
 * already delivered (by an earlier marker) are never sent again.
 */
export function glossaryLookupSignal(lookups: readonly GlossaryLookup[], delivered: ReadonlySet<string>): { text: string; details: GlossarySignalDetails } | null {
	const teachCounts = new Map<string, number>();
	for (const lookup of lookups) if (lookup.phase === "teach") teachCounts.set(lookup.entryId, (teachCounts.get(lookup.entryId) ?? 0) + 1);
	const due = lookups.filter((lookup) => !delivered.has(lookup.id) && (lookup.phase === "teach"
		? (teachCounts.get(lookup.entryId) ?? 0) >= GLOSSARY_REPEAT_SIGNAL_MIN
		: lookup.revealed));
	if (due.length === 0) return null;
	const byTerm = new Map<string, GlossarySignalDetails["terms"][number]>();
	for (const lookup of due) {
		const key = `${lookup.entryId}:${lookup.phase === "teach" ? "teach" : "reveal"}`;
		const current = byTerm.get(key);
		if (current) {
			current.count = lookup.phase === "teach" ? teachCounts.get(lookup.entryId) ?? current.count + 1 : current.count + 1;
			continue;
		}
		byTerm.set(key, {
			entryId: lookup.entryId,
			term: lookup.term,
			count: lookup.phase === "teach" ? teachCounts.get(lookup.entryId) ?? 1 : 1,
			revealed: lookup.revealed,
			phase: lookup.phase,
		});
	}
	const terms = [...byTerm.values()];
	const lines = terms.map((item) => item.phase === "teach"
		? `- "${glossaryPlainText(item.term)}": opened ${item.count} times while reading`
		: `- "${glossaryPlainText(item.term)}": definition revealed during ${item.phase === "practice" ? "practice" : "the probe"}${item.count > 1 ? ` (${item.count} times)` : ""}`);
	return {
		text: [
			"[Session context] Glossary lookups since your last reply (the learner opened these terms' definitions in the session glossary):",
			...lines,
			"The idea may not have stuck yet: reinforce it naturally where it is relevant (recall it, or connect it to what you are doing). Do not mention the glossary or this note unless the learner does.",
		].join("\n"),
		details: { lookupIds: due.map((lookup) => lookup.id), terms },
	};
}
