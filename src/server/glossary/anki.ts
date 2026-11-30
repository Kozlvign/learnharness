/**
 * "Send to Anki" for a glossary term (fork feature, docs/glossary.md, with
 * docs/anki.md): one click puts the term in the Anki card ledger as a card
 * the learner asked for (`kind: "request"`, written by the learner's
 * request, deck from the session's folder and title like the tutor's
 * cards) and flushes the pipeline, so the card reaches Anki now when Anki
 * is open (else it waits, queued, like every card).
 *
 * The card: the term on the front (language-neutral: a term → its
 * meaning), the intuition and the definition on the back, the example as
 * the "Why". One card per entry; a removed card is not made again.
 */
import { ankiCardId } from "../../core/anki/id.ts";
import type { AnkiCardDraft, AnkiCardRecord } from "../../core/anki/contract.ts";
import type { GlossaryEntry } from "../../core/glossary/contract.ts";
import { languageSettings } from "../../agent/language.ts";
import { stores } from "../stores.ts";
import { ankiSettings, readAnkiLedger, updateAnkiLedger } from "../anki/store.ts";
import { ankiChatFolderPath, ankiDeckForCard, ankiWriteCard } from "../anki/tutor.ts";
import { readGlossaryStore, setGlossaryAnkiCard } from "./store.ts";

export type GlossaryAnkiOutcome =
	| { ok: true; cardId: string; status: AnkiCardRecord["status"] }
	| { ok: false; status: number; error: string };

/** The card's text for an entry. */
export function glossaryAnkiDraft(entry: Pick<GlossaryEntry, "term" | "domain" | "intuition" | "definition" | "example">): AnkiCardDraft {
	return {
		front: `**${entry.term}**${entry.domain ? ` (${entry.domain})` : ""}`,
		back: [entry.intuition, entry.definition].filter((part) => part.trim()).join("\n\n"),
		why: entry.example ?? "",
		pitfall: "",
	};
}

/** The ledger status of each entry's card, by entry id. */
export function glossaryAnkiStatuses(entries: readonly GlossaryEntry[]): Map<string, AnkiCardRecord["status"]> {
	const out = new Map<string, AnkiCardRecord["status"]>();
	const withCards = entries.filter((entry) => entry.ankiCardId);
	if (withCards.length === 0) return out;
	let cards: AnkiCardRecord[];
	try {
		cards = readAnkiLedger().cards;
	} catch {
		return out;
	}
	const byId = new Map(cards.map((card) => [card.id, card]));
	for (const entry of withCards) {
		const card = byId.get(entry.ankiCardId!);
		if (card) out.set(entry.id, card.status);
	}
	return out;
}

/** Make (or re-send) the entry's card. `chatId`: the session the learner
 *  is in, for the deck (else the entry's own session). */
export async function sendGlossaryEntryToAnki(entryId: string, chatId?: string, flush: () => void = flushAnki): Promise<GlossaryAnkiOutcome> {
	const settings = ankiSettings();
	if (!settings.enabled) return { ok: false, status: 409, error: "Anki cards are turned off in Settings." };
	const entry = readGlossaryStore().entries.find((candidate) => candidate.id === entryId);
	if (!entry) return { ok: false, status: 404, error: "No such glossary entry." };
	const deckChatId = chatId && stores.chatStore.getChat(chatId) ? chatId : entry.chatId && !entry.chatDeleted ? entry.chatId : undefined;
	const chat = deckChatId ? stores.chatStore.getChat(deckChatId) : null;
	const sessionTitle = chat?.title ?? entry.chatTitle ?? "Glossary";
	const key = `glossary:${entry.id}`;
	const id = ankiCardId(key);
	const draft = glossaryAnkiDraft(entry);
	const deck = ankiDeckForCard(settings.deckTemplate, { phase: "teach", kind: "request", planNode: null, questionIntent: null }, {
		folderPath: deckChatId ? ankiChatFolderPath(deckChatId) : [],
		sessionTitle,
		locale: languageSettings().ui,
	});
	const outcome = await updateAnkiLedger((ledger): GlossaryAnkiOutcome => {
		const nowIso = new Date().toISOString();
		const existing = ledger.cards.find((card) => card.key === key);
		if (existing) {
			if (existing.status === "removed") return { ok: false, status: 409, error: "You removed this term's card from Anki, so it is not made again." };
			if (existing.status === "queued" || existing.status === "sent") return { ok: true, cardId: existing.id, status: existing.status };
			// Failed (or skipped): write it again with the entry as it is now.
			ankiWriteCard(existing, draft, { writtenBy: "tutor", sessionTitle, deck, nowIso });
			return { ok: true, cardId: existing.id, status: existing.status };
		}
		const card: AnkiCardRecord = {
			id,
			key,
			chatId: deckChatId ?? entry.chatId ?? "glossary",
			toolCallId: entry.id,
			sessionTitle,
			phase: "teach",
			kind: "request",
			planNode: null,
			questionIntent: null,
			missClass: null,
			confident: false,
			targets: [],
			status: "queued",
			attempts: 0,
			createdAt: nowIso,
			updatedAt: nowIso,
		};
		ankiWriteCard(card, draft, { writtenBy: "tutor", sessionTitle, deck, nowIso });
		ledger.cards.push(card);
		return { ok: true, cardId: card.id, status: card.status };
	});
	if (outcome.ok) {
		setGlossaryAnkiCard(entry.id, outcome.cardId);
		flush();
	}
	return outcome;
}

/** Send queued cards now (Anki open) — the pipeline is loaded lazily. */
function flushAnki(): void {
	if (process.env.NODE_ENV === "test") return;
	void import("../anki/pipeline.ts")
		.then((pipeline) => pipeline.runAnkiPipeline())
		.catch((err) => console.error("[glossary] could not send the card to Anki:", err));
}
