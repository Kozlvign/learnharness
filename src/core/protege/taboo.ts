/**
 * Automatic Taboo Mode (Anti-Parrot) backed by the Living Glossary
 * (fork, Wave 2 — Pillar 2.2):
 *
 *  - `selectTabooTerms`: pulls 3–5 core jargon crutches for the target concept
 *    from the session's resolved Living Glossary (prioritizing terms linked to
 *    the current node/proposition, then session-authored terms mentioned in the
 *    target title/summary, then recent session terms, with a clean keyword
 *    fallback when the glossary is empty).
 *  - `tabooScanText`: real-time browser-safe scanner (0ms) that reuses the
 *    Living Glossary's accent- & LaTeX-aware matcher (`buildGlossaryMatcher`)
 *    plus light PT/EN plural/inflection variants so spoken Parakeet VAD chunks
 *    and typed drafts highlight violated Taboo chips live.
 */
import type { GlossaryResolvedEntry } from "../glossary/contract.ts";
import { buildGlossaryMatcher } from "../glossary/match.ts";
import { glossaryKey, glossaryPlainText, splitGlossaryUnits } from "../glossary/normalize.ts";
import {
	PROTEGE_TABOO_MAX,
	PROTEGE_TABOO_MIN,
	type ProtegeTarget,
	type TabooTerm,
	type TabooViolation,
} from "./contract.ts";

const STOPWORDS = new Set([
	// Portuguese
	"como", "para", "pelo", "pela", "pelos", "pelas", "sobre", "entre", "desde", "com", "sem", "uma", "umas", "uns",
	"dos", "das", "nos", "nas", "que", "qual", "quais", "quando", "onde", "porque", "por", "mais", "menos", "muito",
	"este", "esta", "esse", "essa", "isso", "isto", "aquele", "aquela", "todo", "toda", "todos", "todas", "cada",
	"regra", "conceito", "ideia", "introducao", "modulo", "plano", "capitulo", "parte", "aula", "curso",
	// English
	"the", "and", "for", "with", "from", "into", "over", "under", "about", "that", "this", "these", "those", "when",
	"where", "what", "which", "whose", "have", "has", "had", "been", "being", "their", "there", "your", "ours",
	"rule", "concept", "idea", "introduction", "module", "plan", "chapter", "part", "lesson", "course", "using",
]);

function expandInflections(form: string): string[] {
	const plain = glossaryPlainText(form).trim();
	const out = new Set<string>();
	if (!plain) return [];
	out.add(plain);
	// Only add lightweight plural/singular variants for single-word terms >= 4 chars
	if (!/\s/.test(plain) && plain.length >= 4 && !/[$\\]/.test(plain)) {
		const lower = plain.toLocaleLowerCase();
		if (lower.endsWith("ão")) {
			out.add(`${plain.slice(0, -2)}ões`);
			out.add(`${plain.slice(0, -2)}ães`);
		} else if (lower.endsWith("ões") || lower.endsWith("ães")) {
			out.add(`${plain.slice(0, -3)}ão`);
		} else if (lower.endsWith("s") && !lower.endsWith("ss") && plain.length >= 5) {
			out.add(plain.slice(0, -1));
		} else if (!lower.endsWith("s")) {
			out.add(`${plain}s`);
			if (lower.endsWith("r") || lower.endsWith("z")) out.add(`${plain}es`);
		}
	}
	return [...out];
}

function conceptKeywordsFromText(text: string): string[] {
	const tokens = glossaryPlainText(text)
		.split(/[^\p{L}\p{N}-]+/u)
		.map((t) => t.trim())
		.filter((t) => t.length >= 5 && !STOPWORDS.has(glossaryKey(t)));
	const seen = new Set<string>();
	const out: string[] = [];
	for (const token of tokens) {
		const key = glossaryKey(token);
		if (!key || seen.has(key)) continue;
		seen.add(key);
		out.push(token);
		if (out.length >= PROTEGE_TABOO_MAX) break;
	}
	return out;
}

export interface SelectTabooInput {
	target: ProtegeTarget;
	glossary: readonly GlossaryResolvedEntry[];
	suggestedTerms?: readonly string[];
	maxTerms?: number;
}

/**
 * Automatically select 3–5 Taboo crutch-jargon terms for the concept.
 * Priority:
 *   1. Explicit custom/suggested terms (e.g., from capstone or tutor invite).
 *   2. Resolved Living Glossary entries linked directly to the target node/prop.
 *   3. Session-scoped glossary entries mentioned in the target's title/summary.
 *   4. Remaining session-scoped glossary entries (newest first).
 *   5. Global/inherited glossary entries mentioned in the target.
 *   6. Fallback technical keywords extracted from the target title/summary so
 *      Taboo mode still works cleanly even before the glossary is populated.
 */
export function selectTabooTerms(input: SelectTabooInput): TabooTerm[] {
	const limit = Math.max(PROTEGE_TABOO_MIN, Math.min(PROTEGE_TABOO_MAX, input.maxTerms ?? PROTEGE_TABOO_MAX));
	const chosen: TabooTerm[] = [];
	const claimedKeys = new Set<string>();

	const tryAdd = (term: string, aliases: readonly string[], source: TabooTerm["source"], id: string) => {
		if (chosen.length >= limit) return;
		const plain = glossaryPlainText(term).trim();
		const key = glossaryKey(plain);
		if (!key || key.length < 3 || claimedKeys.has(key)) return;
		claimedKeys.add(key);
		for (const alias of aliases) {
			const ak = glossaryKey(alias);
			if (ak) claimedKeys.add(ak);
		}
		chosen.push({ id, term: plain, aliases: [...new Set(aliases.map((a) => glossaryPlainText(a).trim()).filter((a) => a && glossaryKey(a) !== key))], source });
	};

	// 1. Explicit custom terms (capstone soft hook or tutor suggestion)
	const explicit = [
		...(input.target.kind === "capstone" ? (input.target.customTabooTerms ?? []) : []),
		...(input.suggestedTerms ?? []),
	];
	explicit.forEach((term, idx) => tryAdd(term, [], "custom", `custom_${idx + 1}`));

	const targetText =
		input.target.kind === "plan-node" ? `${input.target.title} ${input.target.summary ?? ""}`
			: input.target.kind === "atlas-plan" ? `${input.target.title} ${input.target.goal}`
				: input.target.kind === "graph-proposition" ? `${input.target.title} ${input.target.statement}`
					: `${input.target.title} ${input.target.rubricContext}`;
	const targetKey = glossaryKey(targetText);
	const targetPropId = input.target.kind === "graph-proposition" ? input.target.propositionId : undefined;

	const activeGlossary = input.glossary.filter((entry) => !entry.muted);
	const mentionsEntry = (entry: GlossaryResolvedEntry) => {
		const forms = [entry.term, ...entry.aliases].map(glossaryKey).filter((k) => k.length >= 3);
		return forms.some((k) => targetKey.includes(k));
	};

	const scoreEntry = (entry: GlossaryResolvedEntry): number => {
		let score = 0;
		if (targetPropId && (entry.nodeId === targetPropId || entry.linkedNodeId === targetPropId)) score += 100;
		if (entry.scope === "session") score += 40;
		if (mentionsEntry(entry)) score += 35;
		if (entry.lookupCount > 0) score += 10;
		return score;
	};

	const ranked = [...activeGlossary].sort((a, b) => scoreEntry(b) - scoreEntry(a));
	for (const entry of ranked) {
		if (chosen.length >= limit) break;
		// Only inherit global glossary entries if they actually relate to the target text/node
		if (entry.scope === "global" && scoreEntry(entry) < 35) continue;
		tryAdd(entry.term, entry.aliases, "glossary", entry.id);
	}

	// Fallback: if fewer than 3 terms came from the glossary, pull key terms from the concept title/summary
	if (chosen.length < PROTEGE_TABOO_MIN) {
		const keywords = conceptKeywordsFromText(targetText);
		keywords.forEach((kw, idx) => {
			if (chosen.length < PROTEGE_TABOO_MIN) tryAdd(kw, [], "concept-title", `kw_${idx + 1}`);
		});
	}

	return chosen;
}

export interface TabooScanMatch {
	termId: string;
	term: string;
	start: number;
	end: number;
	matchedText: string;
}

export interface TabooScanResult {
	violations: TabooViolation[];
	matches: TabooScanMatch[];
	totalCount: number;
}

/**
 * Scan learner text (typed draft or incremental Parakeet VAD transcript) for
 * Taboo terms in real time. Reuses `buildGlossaryMatcher` so accents, case,
 * LaTeX and word boundaries behave identically to the Living Glossary.
 */
export function tabooScanText(text: string, terms: readonly TabooTerm[]): TabooScanResult {
	if (!text.trim() || terms.length === 0) return { violations: [], matches: [], totalCount: 0 };

	const matcherEntries = terms.map((t) => ({
		id: t.id,
		term: t.term,
		aliases: [
			...expandInflections(t.term),
			...t.aliases.flatMap(expandInflections),
		],
	}));
	const matcher = buildGlossaryMatcher(matcherEntries);
	if (matcher.size === 0) return { violations: [], matches: [], totalCount: 0 };

	const units = splitGlossaryUnits(text);
	const rawMatches = matcher.match(units);
	if (rawMatches.length === 0) return { violations: [], matches: [], totalCount: 0 };

	// Compute character offset of each glossary unit inside `text` for live highlighting
	const unitStarts: number[] = [];
	let cursor = 0;
	for (const unit of units) {
		const raw = unit.kind === "text" ? unit.text : `$${unit.tex}$`;
		const pos = text.indexOf(raw, cursor);
		const start = pos >= 0 ? pos : cursor;
		unitStarts.push(start);
		cursor = start + raw.length;
	}

	const termById = new Map(terms.map((t) => [t.id, t]));
	const counts = new Map<string, number>();
	const matches: TabooScanMatch[] = [];

	for (const m of rawMatches) {
		const term = termById.get(m.entryId);
		if (!term) continue;
		counts.set(term.id, (counts.get(term.id) ?? 0) + 1);
		const startUnit = units[m.start.unit];
		const endUnit = units[m.end.unit];
		if (!startUnit || !endUnit) continue;
		const start = unitStarts[m.start.unit]! + (startUnit.kind === "text" ? m.start.offset : 0);
		const end = unitStarts[m.end.unit]! + (endUnit.kind === "text" ? m.end.offset : endUnit.tex.length + 2);
		matches.push({
			termId: term.id,
			term: term.term,
			start,
			end,
			matchedText: text.slice(start, end),
		});
	}

	const violations: TabooViolation[] = [...counts.entries()].map(([termId, count]) => ({
		termId,
		term: termById.get(termId)!.term,
		count,
	}));

	return {
		violations,
		matches,
		totalCount: matches.length,
	};
}
