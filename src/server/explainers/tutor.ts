/**
 * Quiet explainer & demo engagement signals for the tutor (fork feature,
 * docs/multimodal-explainers.md).
 *
 * Mirrors `src/server/glossary/tutor.ts`: produces hidden `explainer-signal`
 * markers admitted via `contextUpdates` right before the next tutor turn,
 * delivered once and never breaking prompt cache or transcript cleanliness.
 */
import {
	buildExplainerSignal,
	deliveredExplainerEventIds,
	EXPLAINER_SIGNAL_CUSTOM_TYPE,
} from "../../core/explainer/signals.ts";
import type { LhMarkerMessage } from "../../core/native-messages.ts";
import { readExplainerEvents } from "./store.ts";

export function explainerSignalUpdates(
	chatId: string,
	history: ReadonlyArray<{ role?: string; customType?: string; details?: unknown }>,
): LhMarkerMessage[] {
	try {
		const events = readExplainerEvents(chatId);
		if (events.length === 0) return [];
		const signal = buildExplainerSignal(events, deliveredExplainerEventIds(history));
		if (!signal) return [];
		const now = Date.now();
		return [{
			id: `exs_${now.toString(36)}_${crypto.randomUUID().slice(0, 8)}`,
			role: "custom",
			customType: EXPLAINER_SIGNAL_CUSTOM_TYPE,
			content: signal.text,
			display: false,
			details: signal.details,
			timestamp: now,
		}];
	} catch (err) {
		console.error(`[explainers ${chatId}] could not build signal:`, err);
		return [];
	}
}
