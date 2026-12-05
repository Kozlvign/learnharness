/**
 * Pure helpers to detect referenced PDF file paths in a chat transcript and
 * parse chapter/module page ranges from `plan.sources` entries. Browser-safe.
 */
import type { LhMessage } from "./native-messages.ts";

export interface AtlasPageRange {
	label: string;
	pageFrom: number;
	pageTo: number;
	isAnswerKey: boolean;
}

const PDF_PATH_RE = /(?:(?<![A-Za-z0-9+.-])[A-Za-z]:[\\/][^\s`"<>|*?\r\n]+?\.pdf|(?<![A-Za-z0-9+.:/-])(?:~\/|\/(?!\/))[^\s`"<>|*?\r\n]+?\.pdf)/gi;

function cleanPathCandidate(raw: string): string {
	return raw.replace(/^['"`(\[]+|['"`.,;)\]]+$/g, "").trim();
}

/** Detect local `.pdf` file paths referenced in `pdf` tool calls or user messages. */
export function detectChatPdfPaths(messages: readonly LhMessage[]): string[] {
	const found: string[] = [];
	const seen = new Set<string>();
	const add = (raw: unknown) => {
		if (typeof raw !== "string") return;
		let cleaned = cleanPathCandidate(raw);
		if (!cleaned || !/\.pdf$/i.test(cleaned)) return;
		try {
			if (/%[0-9A-Fa-f]{2}/.test(cleaned)) cleaned = decodeURIComponent(cleaned);
		} catch {
			/* keep raw if malformed percent-encoding */
		}
		const key = cleaned.replace(/[\\/]+/g, "/").toLowerCase();
		if (seen.has(key)) return;
		seen.add(key);
		found.push(cleaned);
	};

	// Scan newest-first so the most recently used PDF is first, but keep tool calls prioritized.
	for (let i = messages.length - 1; i >= 0; i--) {
		const msg = messages[i];
		if (!msg || !Array.isArray(msg.content)) continue;
		for (const block of msg.content) {
			if (block.type === "toolCall" && block.name === "pdf") {
				const args = block.arguments as Record<string, unknown> | undefined;
				add(args?.path);
				add(args?.filePath);
				add(args?.file);
			}
		}
	}
	for (let i = messages.length - 1; i >= 0; i--) {
		const msg = messages[i];
		if (!msg || !Array.isArray(msg.content)) continue;
		for (const block of msg.content) {
			if (block.type === "text" && typeof block.text === "string") {
				for (const match of block.text.matchAll(PDF_PATH_RE)) {
					add(match[0]);
				}
			}
		}
	}
	return found;
}

/**
 * Parse page-range hints out of `plan.sources` strings such as:
 *   "Mat. Básica Cap. 1: Operações em R (p. 27–44; gab. p. 167–172)"
 *   "Frente A Mód. 01: Conjuntos Numéricos (p. 1–8; Extra p. 194–195)"
 */
export function parsePlanSourcePageRanges(sources: readonly string[] | undefined): AtlasPageRange[] {
	if (!sources || sources.length === 0) return [];
	const out: AtlasPageRange[] = [];
	const seen = new Set<string>();

	const RANGE_RE = /(?:\b(gab\.?|gabarito|extra)\s+)?\b(?:pp?\.?|págs?\.?)\s*(\d+)(?:\s*[–—-]\s*(\d+))?/gi;

	for (const src of sources) {
		const baseTitle = src.replace(/\([^)]*\)/g, "").trim() || src.trim();
		for (const match of src.matchAll(RANGE_RE)) {
			const qualifier = (match[1] ?? "").trim().toLowerCase();
			const from = Number(match[2]);
			const to = match[3] ? Number(match[3]) : from;
			if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from) continue;
			const isAnswerKey = qualifier.startsWith("gab");
			const isExtra = qualifier === "extra";
			const label = isAnswerKey
				? `${baseTitle} (Gabarito p. ${from}–${to})`
				: isExtra
					? `${baseTitle} (Extra p. ${from}–${to})`
					: `${baseTitle} (p. ${from}${to > from ? `–${to}` : ""})`;
			const key = `${from}-${to}-${isAnswerKey}`;
			if (seen.has(key)) continue;
			seen.add(key);
			out.push({ label, pageFrom: from, pageTo: to, isAnswerKey });
		}
	}

	// Put content/exercise ranges first, answer keys last.
	return out.sort((a, b) => Number(a.isAnswerKey) - Number(b.isAnswerKey));
}
