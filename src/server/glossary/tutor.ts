/**
 * The living glossary on the tutor's side (fork feature, docs/glossary.md):
 * what the chat handler adds to a turn.
 *
 *  - glossaryTutorTools: the `glossary_term` tool for the teacher and the
 *    practice agent (never the prober), bound to the chat. Nothing while the
 *    feature is off; read fresh per turn.
 *  - glossaryLookupUpdates: the quiet signal of the learner's lookups
 *    (src/core/glossary/resolve.ts), as a `glossary-lookup` marker for the
 *    turn's context. What was delivered is read from the record's own
 *    markers, so a signal reaches the tutor once, and only once a request
 *    carrying it is sent (the chat handler admits it like the side
 *    conversation's updates).
 *
 * Light by design: the chat handler imports it. The store and the chat and
 * graph stores; no pipeline, no model stack.
 */
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { GlossaryToolInput, GlossaryToolResult } from "../../core/glossary/contract.ts";
import { deliveredGlossaryLookups, glossaryLookupSignal } from "../../core/glossary/resolve.ts";
import type { LhMarkerMessage } from "../../core/native-messages.ts";
import { glossaryPlainText } from "../../core/glossary/normalize.ts";
import { glossaryTermTools } from "../../agent/tools/glossary-term.ts";
import { stores } from "../stores.ts";
import { readGlossaryLookups, readGlossarySettings, saveSessionTerm } from "./store.ts";

function nodeExists(nodeId: string): boolean {
	try {
		return stores.graphStore.readNodes().some((node) => node.id === nodeId);
	} catch {
		return false;
	}
}

/** The `glossary_term` call: save this session's version of the term. */
export function saveTutorTerm(chatId: string, input: GlossaryToolInput, toolCallId: string): { text: string; details: GlossaryToolResult } {
	if (!readGlossarySettings().enabled) {
		const error = "The glossary is turned off; nothing was saved.";
		return { text: error, details: { ok: false, error } };
	}
	const title = stores.chatStore.getChat(chatId)?.title;
	const outcome = saveSessionTerm(chatId, input, {
		origin: "tutor",
		...(title ? { chatTitle: title } : {}),
		sourceToolCallId: toolCallId,
		nodeExists,
	});
	if (outcome.action === "refused") return { text: outcome.error, details: { ok: false, error: outcome.error } };
	const term = glossaryPlainText(outcome.entry.term);
	const action = outcome.action === "unchanged" ? "updated" : outcome.action;
	const text = action === "created"
		? `Saved "${term}" to this session's glossary: it is marked in your text from now on.`
		: action === "aliases"
			? `The learner edited "${term}" by hand: only the new aliases were added, the definition stays theirs.`
			: `Updated this session's entry for "${term}".`;
	console.info(`[glossary ${chatId}] the tutor ${action} ${outcome.entry.id}`);
	return { text, details: { ok: true, entryId: outcome.entry.id, action } };
}

export function glossaryTutorTools(chatId: string): Record<string, AgentTool<any>> | undefined {
	try {
		if (!readGlossarySettings().enabled) return undefined;
	} catch {
		return undefined;
	}
	return glossaryTermTools({ save: (input, toolCallId) => saveTutorTerm(chatId, input, toolCallId) });
}

/** The lookup signal owed to the tutor, as markers for this turn. Never
 *  throws: a glossary problem must not stop a turn. */
export function glossaryLookupUpdates(chatId: string, history: ReadonlyArray<{ role?: string; customType?: string; details?: unknown }>): LhMarkerMessage[] {
	try {
		if (!readGlossarySettings().enabled) return [];
		const lookups = readGlossaryLookups(chatId);
		if (lookups.length === 0) return [];
		const signal = glossaryLookupSignal(lookups, deliveredGlossaryLookups(history));
		if (!signal) return [];
		const now = Date.now();
		return [{
			id: `gls_${now.toString(36)}_${crypto.randomUUID().slice(0, 8)}`,
			role: "custom",
			customType: "glossary-lookup",
			content: signal.text,
			display: false,
			details: signal.details,
			timestamp: now,
		}];
	} catch (err) {
		console.error(`[glossary ${chatId}] the lookup signal could not be built:`, err);
		return [];
	}
}
