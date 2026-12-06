/**
 * Flashcards ↔ the mastery ledger (fork feature,
 * docs/questions-and-mastery.md, "Flashcards").
 *
 *  - Reviews → evidence: each review of a graph proposition's card is one
 *    ledger event (`flashcard:<review id>`, source `flashcards`, out of
 *    context): "Again" is a miss (a cue miss), "Hard" a partial, "Good" and
 *    "Easy" a success. The engine reads repeated lapses as a leech.
 *  - Evidence → cards (FIRe): an independent R3+ success elsewhere (a
 *    lesson, practice, the bank) on a proposition, on an entity linked to
 *    it (bridge.ts) or on something it is a prerequisite of, asks the
 *    Flashcards plugin to push that proposition's next review out a little
 *    (`apply-implicit-credit`): weight 1 for the proposition itself, and
 *    the FIRe weight of each prerequisite up to four levels up (fire.ts:
 *    the edges' weights multiplied along each path, paths combined, at
 *    most 0.65). The plugin decides what a card can take (only cards in
 *    review, never a leech).
 *
 * The flashcards file is read where the plugin host keeps it, cached by its
 * signature. Nothing here loads the plugin runtime until a credit is sent.
 */

import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { PATHS } from "../../../config.ts";
import corePluginIds from "../../../core-plugins.json";
import { equivalentKeysOf } from "../../core/mastery/bridge.ts";
import {
	clipMasteryLabel,
	graphEntityKey,
	parseEntityKey,
	type MasteryEvent,
	type MasteryEventDraft,
	type MasteryOutcome,
} from "../../core/mastery/contract.ts";
import { IMPLICIT_REFRESH_SHARES } from "../../core/mastery/dag.ts";
import { assistanceOf, confidenceBandOfEvent } from "../../core/mastery/engine.ts";
import { computeFireWeights, fireGraphOf } from "../../core/mastery/fire.ts";
import type { MasteryLedgerView } from "../../core/mastery/views.ts";
import { safePluginDataDirectory } from "../../store/plugin-data-paths.ts";

export const FLASHCARDS_PLUGIN_ID = "flashcards";
/** The plugin operation that extends a card's schedule. */
export const IMPLICIT_CREDIT_OPERATION = "apply-implicit-credit";
/** The weight of a credit to the proposition itself (and linked ones). */
export const FLASHCARD_DIRECT_CREDIT_WEIGHT = 1;
/** @deprecated Prerequisites now take their FIRe weight (fire.ts). A
 *  credit's weight by distance: the proposition itself, then one, two and
 *  three levels up. */
export const FLASHCARD_CREDIT_WEIGHTS = [1, ...IMPLICIT_REFRESH_SHARES] as const;

// ─── reviews → evidence ─────────────────────────────────────────────────────

export interface FlashcardReview {
	id: string;
	propositionId: string;
	cueId?: string;
	rating: number;
	/** Epoch milliseconds. */
	at: number;
}

export interface FlashcardsData {
	/** Changes whenever the plugin's file changes ("absent" without one). */
	signature: string;
	reviews: FlashcardReview[];
	/** Each proposition's origin (`graph`, `file`, `manual`) and name. */
	propositions: ReadonlyMap<string, { origin?: string; name?: string }>;
}

/** Where the plugin keeps its data, or null when it never ran. */
export function flashcardsFile(): string | null {
	try {
		const directory = safePluginDataDirectory(path.join(PATHS.data, "plugins"), FLASHCARDS_PLUGIN_ID, {
			directory: path.join(PATHS.data, "core-plugin-data"),
			ids: corePluginIds,
		});
		return directory ? path.join(directory, "flashcards.json") : null;
	} catch {
		return null;
	}
}

function signatureOf(target: string): string {
	try {
		const stat = statSync(target);
		return `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}:${stat.ino}`;
	} catch {
		return "absent";
	}
}

const CACHE = Symbol.for("lh.mastery.flashcards");
const holder = globalThis as typeof globalThis & { [CACHE]?: { file: string; data: FlashcardsData } };

const EMPTY: FlashcardsData = { signature: "absent", reviews: [], propositions: new Map() };

/** The reviews in a parsed flashcards file (anything malformed skipped). */
export function parseFlashcardsData(raw: unknown, signature: string): FlashcardsData {
	const state = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
	const reviews: FlashcardReview[] = [];
	for (const item of Array.isArray(state.reviews) ? state.reviews : []) {
		if (!item || typeof item !== "object") continue;
		const r = item as Record<string, unknown>;
		if (typeof r.id !== "string" || !r.id || typeof r.propositionId !== "string" || !r.propositionId) continue;
		if (typeof r.rating !== "number" || typeof r.at !== "number" || !Number.isFinite(r.at)) continue;
		reviews.push({ id: r.id, propositionId: r.propositionId, rating: r.rating, at: r.at, ...(typeof r.cueId === "string" && r.cueId ? { cueId: r.cueId } : {}) });
	}
	const propositions = new Map<string, { origin?: string; name?: string }>();
	if (state.propositions && typeof state.propositions === "object") {
		for (const [id, value] of Object.entries(state.propositions as Record<string, unknown>)) {
			if (!value || typeof value !== "object") continue;
			const p = value as Record<string, unknown>;
			propositions.set(id, { ...(typeof p.origin === "string" ? { origin: p.origin } : {}), ...(typeof p.name === "string" ? { name: p.name } : {}) });
		}
	}
	return { signature, reviews, propositions };
}

/** The plugin's reviews, cached by the file's signature. */
export function readFlashcardsData(): FlashcardsData {
	const target = flashcardsFile();
	if (!target) return EMPTY;
	const signature = signatureOf(target);
	const cached = holder[CACHE];
	if (cached && cached.file === target && cached.data.signature === signature) return cached.data;
	if (signature === "absent") return EMPTY;
	let raw: unknown;
	try {
		raw = JSON.parse(readFileSync(target, "utf8"));
	} catch {
		return { ...EMPTY, signature };
	}
	const data = parseFlashcardsData(raw, signature);
	holder[CACHE] = { file: target, data };
	return data;
}

function outcomeOf(rating: number): MasteryOutcome | null {
	if (rating === 1) return "incorrect";
	if (rating === 2) return "partial";
	if (rating === 3 || rating === 4) return "correct";
	return null;
}

/** The ledger evidence of the reviews of graph propositions' cards. Cards
 *  made from files or by hand have no proposition and are left out. */
export function flashcardMasteryEvents(data: FlashcardsData): MasteryEventDraft[] {
	const drafts: MasteryEventDraft[] = [];
	for (const review of data.reviews) {
		const proposition = data.propositions.get(review.propositionId);
		if (proposition?.origin && proposition.origin !== "graph") continue;
		const key = graphEntityKey(review.propositionId);
		if (!parseEntityKey(key)) continue;
		const outcome = outcomeOf(review.rating);
		if (!outcome) continue;
		const label = clipMasteryLabel(proposition?.name);
		drafts.push({
			dedupeKey: `flashcard:${review.id}`,
			at: new Date(review.at).toISOString(),
			source: "flashcards",
			entityKeys: [key],
			outcome,
			mixedContext: true,
			...(outcome === "incorrect" ? { missClass: "cue" as const } : {}),
			...(review.cueId ? { ref: { cueId: review.cueId } } : {}),
			...(label ? { label } : {}),
		});
	}
	return drafts;
}

// ─── evidence → cards ───────────────────────────────────────────────────────

export interface ImplicitCreditRequest {
	/** The evidence's stable id (its dedupe key): the plugin applies each
	 *  once, even after the ledger is rebuilt. */
	eventId: string;
	/** Epoch milliseconds of the success. */
	at: number;
	credits: Array<{ propositionId: string; weight: number }>;
}

/** An independent, non-guessed R3+ success outside flashcards. */
export function earnsImplicitCredit(event: MasteryEvent): boolean {
	if (event.source === "flashcards" || event.outcome !== "correct" || event.format === "tf") return false;
	if (assistanceOf(event) !== "none" || event.givenAway || event.dontKnow) return false;
	if (confidenceBandOfEvent(event) === "guess") return false;
	if (event.source === "practice") return event.practiceMode !== "recall";
	return (event.rung ?? 0) >= 3;
}

/** The plugin requests for these events: each success's propositions
 *  (its own and linked ones) at weight 1, their prerequisites up to four
 *  levels up at their FIRe weight (fire.ts). */
export function implicitCreditRequests(events: readonly MasteryEvent[], view: Pick<MasteryLedgerView, "dag" | "bridges">): ImplicitCreditRequest[] {
	const out: ImplicitCreditRequest[] = [];
	for (const event of events) {
		if (!earnsImplicitCredit(event)) continue;
		const direct = new Set<string>(event.entityKeys);
		if (view.bridges) for (const key of event.entityKeys) for (const linked of equivalentKeysOf(view.bridges, key)) direct.add(linked);
		const weights = new Map<string, number>();
		for (const key of direct) {
			const parsed = parseEntityKey(key);
			if (parsed?.kind === "graph") weights.set(parsed.propositionId, FLASHCARD_DIRECT_CREDIT_WEIGHT);
		}
		for (const [key, credit] of computeFireWeights([...direct], fireGraphOf(view.dag))) {
			const parsed = parseEntityKey(key);
			if (parsed?.kind !== "graph" || weights.has(parsed.propositionId)) continue;
			weights.set(parsed.propositionId, Math.round(credit.weight * 100) / 100);
		}
		const credits = [...weights].filter(([, weight]) => weight > 0).map(([propositionId, weight]) => ({ propositionId, weight }));
		if (credits.length > 0) out.push({ eventId: event.dedupeKey, at: Date.parse(event.at), credits });
	}
	return out;
}

/** Send the requests to the plugin, in the background. A disabled or
 *  missing plugin is not an error: the cards keep their schedule. */
export function sendImplicitCredit(requests: readonly ImplicitCreditRequest[]): void {
	if (requests.length === 0 || process.env.NODE_ENV === "test") return;
	void (async () => {
		const { getPluginHost } = await import("../plugins.ts");
		const { isPluginHostError } = await import("../plugin-host.ts");
		const host = await getPluginHost();
		for (const request of requests) {
			try {
				await host.call(FLASHCARDS_PLUGIN_ID, IMPLICIT_CREDIT_OPERATION, request);
			} catch (err) {
				if (isPluginHostError(err)) return; // disabled, missing, or an older plugin
				console.error("[mastery] the flashcards credit failed:", err);
			}
		}
	})().catch((err: unknown) => console.error("[mastery] the flashcards credit failed:", err));
}
