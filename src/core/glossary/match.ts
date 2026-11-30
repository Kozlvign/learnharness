/**
 * The living glossary (fork feature, docs/glossary.md): finding a
 * session's terms in a run of text and formulas.
 *
 * The matcher is built once per set of terms. It compares normalized text
 * (./normalize.ts), prefers the LONGEST term at a position ("fechamento de
 * Q" before "fechamento"), needs a word boundary at both ends (no letter or
 * digit right outside the match), never splits a formula, and never
 * overlaps two matches. Every occurrence is found, not only the first.
 *
 * Pure, browser-safe.
 */
import { glossaryKey, glossaryKeyWeight, normalizeGlossaryUnits, splitGlossaryUnits, type GlossaryUnit } from "./normalize.ts";

/** A point in the units: a character offset in a text unit; 0 (start) or
 *  1 (end) in a formula. */
export interface GlossaryPoint {
	unit: number;
	offset: number;
}

export interface GlossaryMatch {
	entryId: string;
	start: GlossaryPoint;
	/** Exclusive. */
	end: GlossaryPoint;
}

export interface GlossaryMatcher {
	/** Changes whenever the terms or their ids change. */
	key: string;
	/** Number of distinct keys. */
	size: number;
	match(units: readonly GlossaryUnit[]): GlossaryMatch[];
}

/** Keys need at least this many letters or digits to be marked. */
export const GLOSSARY_MIN_KEY_WEIGHT = 2;

const WORD = /[\p{L}\p{N}]/u;

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** FNV-1a 32, hex: a short, stable fingerprint of the term set. */
function fingerprint(value: string): string {
	let hash = 0x811c9dc5;
	for (let i = 0; i < value.length; i++) {
		hash ^= value.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return hash.toString(16).padStart(8, "0");
}

const EMPTY: GlossaryMatcher = { key: "empty", size: 0, match: () => [] };

/**
 * The matcher for `entries`, in priority order: when two entries share a
 * key, the first one keeps it.
 */
export function buildGlossaryMatcher(entries: ReadonlyArray<{ id: string; term: string; aliases?: readonly string[] }>): GlossaryMatcher {
	const byKey = new Map<string, string>();
	for (const entry of entries) {
		for (const form of [entry.term, ...(entry.aliases ?? [])]) {
			const key = glossaryKey(form);
			if (glossaryKeyWeight(key) < GLOSSARY_MIN_KEY_WEIGHT || byKey.has(key)) continue;
			byKey.set(key, entry.id);
		}
	}
	if (byKey.size === 0) return EMPTY;
	// Longest first: the alternation picks the first alternative that fits.
	const keys = [...byKey.keys()].sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
	const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${keys.map(escapeRegExp).join("|")})(?![\\p{L}\\p{N}])`, "gu");
	const key = fingerprint(keys.map((k) => `${k}\u0000${byKey.get(k)}`).join("\u0001"));

	return {
		key,
		size: byKey.size,
		match(units) {
			if (units.length === 0) return [];
			const { text, origins } = normalizeGlossaryUnits(units);
			if (!text) return [];
			const isMath = (index: number) => units[origins[index]!.unit]!.kind === "math";
			/** A match may start here: not inside a formula. */
			const startsCleanly = (index: number) => !isMath(index) || index === 0 || origins[index - 1]!.unit !== origins[index]!.unit;
			/** A match may end before `index`: not inside a formula. */
			const endsCleanly = (index: number) => index >= text.length || !isMath(index - 1) || origins[index]!.unit !== origins[index - 1]!.unit;
			const bounded = (start: number, end: number) =>
				(start === 0 || !WORD.test(text[start - 1]!)) && (end >= text.length || !WORD.test(text[end]!));
			const fits = (start: number, end: number) => bounded(start, end) && startsCleanly(start) && endsCleanly(end);

			const found: GlossaryMatch[] = [];
			const point = (index: number, side: "start" | "end"): GlossaryPoint => {
				if (side === "start") {
					const origin = origins[index]!;
					return { unit: origin.unit, offset: units[origin.unit]!.kind === "math" ? 0 : origin.offset };
				}
				const origin = origins[index - 1]!;
				const unit = units[origin.unit]!;
				if (unit.kind === "math") return { unit: origin.unit, offset: 1 };
				// The end of the last matched character (a surrogate pair is 2).
				const char = String.fromCodePoint(unit.text.codePointAt(origin.offset)!);
				return { unit: origin.unit, offset: origin.offset + char.length };
			};
			pattern.lastIndex = 0;
			let m: RegExpExecArray | null;
			while ((m = pattern.exec(text)) !== null) {
				const start = m.index;
				let end = start + m[0].length;
				let entryId = byKey.get(m[0]);
				if (!fits(start, end)) {
					// The longest key here splits a formula: try the shorter ones.
					const alternative = keys.find((k) => k.length < m![0].length && text.startsWith(k, start) && fits(start, start + k.length));
					if (!alternative) {
						pattern.lastIndex = start + 1;
						continue;
					}
					end = start + alternative.length;
					entryId = byKey.get(alternative);
				}
				if (entryId) found.push({ entryId, start: point(start, "start"), end: point(end, "end") });
				pattern.lastIndex = end;
			}
			return found;
		},
	};
}

/** Every distinct entry id `text` mentions (plain Markdown with $…$). */
export function glossaryMentions(matcher: GlossaryMatcher, value: string): string[] {
	return [...new Set(matcher.match(splitGlossaryUnits(value)).map((match) => match.entryId))];
}
