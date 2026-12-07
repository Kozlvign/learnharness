/**
 * "Send to Anki" for a question bank item (fork feature,
 * docs/questions-and-mastery.md + docs/anki.md). Mirrors src/server/glossary/anki.ts:
 * one click puts a card in the Anki ledger (`kind: "request"`, key `question:<id>`)
 * and flushes the pipeline.
 */

import { ankiCardId } from "../../core/anki/id.ts";
import type { AnkiCardDraft, AnkiCardRecord } from "../../core/anki/contract.ts";
import { OPTION_LETTERS, type QuestionRecord } from "../../core/questions/contract.ts";
import { languageSettings } from "../../agent/language.ts";
import { ankiSettings, readAnkiLedger, updateAnkiLedger } from "../anki/store.ts";
import { ankiDeckForCard, ankiWriteCard } from "../anki/tutor.ts";
import { readBank, setQuestionAnkiCard } from "./store.ts";

export type QuestionAnkiOutcome =
	| { ok: true; cardId: string; status: AnkiCardRecord["status"] }
	| { ok: false; status: number; error: string };

/** Build a retrieval-oriented Anki draft from a bank question (plus optional missed distractor). */
export function questionAnkiDraft(question: QuestionRecord, opts: { missedOptionId?: string } = {}): AnkiCardDraft {
	if (question.kind === "error_hunt" && question.errorHunt) return errorHuntAnkiDraft(question, question.errorHunt);
	const front = question.stem.slice(0, 1_500);
	let back = "";
	let pitfall = "";

	if (question.kind === "mcq" && question.options) {
		const rightIdx = question.options.findIndex((o) => o.correct);
		const right = rightIdx >= 0 ? question.options[rightIdx] : undefined;
		if (right) {
			back = `**${OPTION_LETTERS[rightIdx] ?? ""}.** ${right.text}${right.explanation ? `\n\n${right.explanation}` : ""}`;
		}
		const missed = opts.missedOptionId ? question.options.find((o) => o.id === opts.missedOptionId && !o.correct) : undefined;
		if (missed?.explanation) {
			pitfall = `${missed.text} — ${missed.explanation}`;
		}
	} else if (question.kind === "tf" && question.tf) {
		back = `**${question.tf.answer ? "True" : "False"}**${question.tf.explanation ? `\n\n${question.tf.explanation}` : ""}`;
	} else {
		const parts: string[] = [];
		if (question.answer) parts.push(question.answer);
		if (question.steps && question.steps.length > 0) {
			parts.push(question.steps.map((s, i) => `${i + 1}. **${s.label}**: ${s.detail}`).join("\n"));
		}
		back = parts.join("\n\n") || question.commentary || "";
	}

	return {
		front,
		back: back.slice(0, 2_500),
		why: (question.commentary ?? "").slice(0, 2_000),
		pitfall: pitfall.slice(0, 1_000),
	};
}

/** An error hunt's card: the solution to inspect on the front; the verdict
 *  and the clean version on the back (never the flawed line alone). */
function errorHuntAnkiDraft(question: QuestionRecord, hunt: NonNullable<QuestionRecord["errorHunt"]>): AnkiCardDraft {
	const front = [question.stem, ...hunt.lines.map((line) => `${line.id}. ${line.content}`), "Where does it first break — or is it solid?"].join("\n\n");
	const broken = hunt.isSolid ? undefined : hunt.lines[hunt.firstBreakIndex ?? 0];
	const verdict = broken ? `**First break: ${broken.id}** (${hunt.faultCategory})` : "**Solid** — every line holds.";
	return {
		front: front.slice(0, 1_500),
		back: `${verdict}\n\n${hunt.cleanVersion}`.slice(0, 2_500),
		why: hunt.breakExplanation.slice(0, 2_000),
		pitfall: (broken ? `${broken.content}${hunt.minimalCounterexample ? ` — ${hunt.minimalCounterexample}` : ""}` : "").slice(0, 1_000),
	};
}

export function questionAnkiStatus(question: Pick<QuestionRecord, "ankiCardId">): AnkiCardRecord["status"] | undefined {
	if (!question.ankiCardId) return undefined;
	try {
		return readAnkiLedger().cards.find((card) => card.id === question.ankiCardId)?.status;
	} catch {
		return undefined;
	}
}

export async function sendQuestionToAnki(
	questionId: string,
	opts: { missedOptionId?: string } = {},
	flush: () => void = flushAnki,
): Promise<QuestionAnkiOutcome> {
	const settings = ankiSettings();
	if (!settings.enabled) return { ok: false, status: 409, error: "Anki cards are turned off in Settings." };
	const bank = readBank();
	const question = bank.questions.find((q) => q.id === questionId);
	if (!question) return { ok: false, status: 404, error: "No such question." };

	const topicName = question.topicId ? bank.topics.find((t) => t.id === question.topicId)?.name : undefined;
	const sessionTitle = topicName ?? question.source?.label ?? "Question bank";
	const key = `question:${question.id}`;
	const id = ankiCardId(key);
	const draft = questionAnkiDraft(question, opts);
	const deck = ankiDeckForCard(
		settings.deckTemplate,
		{ phase: "practice", kind: "request", planNode: topicName ?? null, questionIntent: null },
		{ folderPath: [], sessionTitle, locale: languageSettings().ui },
	);

	const outcome = await updateAnkiLedger((ledger): QuestionAnkiOutcome => {
		const nowIso = new Date().toISOString();
		const existing = ledger.cards.find((card) => card.key === key);
		if (existing) {
			if (existing.status === "removed") return { ok: false, status: 409, error: "You removed this question's card from Anki, so it is not made again." };
			if (existing.status === "queued" || existing.status === "sent") return { ok: true, cardId: existing.id, status: existing.status };
			ankiWriteCard(existing, draft, { writtenBy: "tutor", sessionTitle, deck, nowIso });
			return { ok: true, cardId: existing.id, status: existing.status };
		}
		const card: AnkiCardRecord = {
			id,
			key,
			chatId: question.source?.chatId ?? "question-bank",
			toolCallId: question.id,
			sessionTitle,
			phase: "practice",
			kind: "request",
			planNode: topicName ?? null,
			questionIntent: null,
			missClass: null,
			confident: false,
			targets: [],
			status: "queued",
			createdAt: nowIso,
			updatedAt: nowIso,
			attempts: 0,
		};
		ankiWriteCard(card, draft, { writtenBy: "tutor", sessionTitle, deck, nowIso });
		ledger.cards.push(card);
		return { ok: true, cardId: card.id, status: card.status };
	});

	if (outcome.ok) {
		setQuestionAnkiCard(question.id, outcome.cardId);
		if (outcome.status === "queued") flush();
	}
	return outcome;
}

function flushAnki(): void {
	if (process.env.NODE_ENV === "test") return;
	void import("../anki/pipeline.ts")
		.then((pipeline) => pipeline.runAnkiPipeline())
		.catch((err) => console.error("[questions/anki] could not flush Anki queue:", err));
}
