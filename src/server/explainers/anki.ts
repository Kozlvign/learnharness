/**
 * 1-click "Send to Anki" from any explainer card (native tool call or stored
 * in-place recast), following `src/server/glossary/anki.ts` exactly.
 */
import { ankiCardId } from "../../core/anki/id.ts";
import type { AnkiCardRecord } from "../../core/anki/contract.ts";
import { explainerAnkiDraft, parseExplainer, type ExplainerData } from "../../core/explainer/contract.ts";
import { languageSettings } from "../../agent/language.ts";
import { stores } from "../stores.ts";
import { ankiSettings, updateAnkiLedger } from "../anki/store.ts";
import { ankiChatFolderPath, ankiDeckForCard, ankiWriteCard } from "../anki/tutor.ts";
import { saveExplainerAnkiCard } from "./store.ts";

export type ExplainerAnkiOutcome =
	| { ok: true; cardId: string; status: AnkiCardRecord["status"] }
	| { ok: false; status: number; error: string };

function flushAnki(): void {
	if (process.env.NODE_ENV === "test") return;
	void import("../anki/pipeline.ts")
		.then((pipeline) => pipeline.runAnkiPipeline())
		.catch((err) => console.error("[explainers] could not send the card to Anki:", err));
}

export async function sendExplainerToAnki(
	chatId: string,
	explainerKey: string,
	rawData: unknown,
	flush: () => void = flushAnki,
): Promise<ExplainerAnkiOutcome> {
	const settings = ankiSettings();
	if (!settings.enabled) return { ok: false, status: 409, error: "Anki cards are turned off in Settings." };
	const data: ExplainerData | null = parseExplainer(rawData);
	if (!data) return { ok: false, status: 400, error: "Invalid explainer data." };

	const chat = stores.chatStore.getChat(chatId);
	const sessionTitle = chat?.title ?? "LearnHarness";
	const key = `explainer:${chatId}:${explainerKey}`;
	const id = ankiCardId(key);
	const draft = explainerAnkiDraft(data);
	const deck = ankiDeckForCard(
		settings.deckTemplate,
		{ phase: "teach", kind: "request", planNode: null, questionIntent: null },
		{
			folderPath: chat ? ankiChatFolderPath(chatId) : [],
			sessionTitle,
			locale: languageSettings().ui,
		},
	);

	const outcome = await updateAnkiLedger((ledger): ExplainerAnkiOutcome => {
		const nowIso = new Date().toISOString();
		const existing = ledger.cards.find((card) => card.key === key);
		if (existing) {
			if (existing.status === "removed") {
				return { ok: false, status: 409, error: "You removed this card from Anki, so it is not made again." };
			}
			if (existing.status === "queued" || existing.status === "sent") {
				return { ok: true, cardId: existing.id, status: existing.status };
			}
			ankiWriteCard(existing, draft, { writtenBy: "tutor", sessionTitle, deck, nowIso });
			return { ok: true, cardId: existing.id, status: existing.status };
		}
		const card: AnkiCardRecord = {
			id,
			key,
			chatId,
			toolCallId: explainerKey,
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
		saveExplainerAnkiCard(chatId, explainerKey, outcome.cardId);
		flush();
	}
	return outcome;
}
