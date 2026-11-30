/**
 * The glossary's light trigger (fork feature, docs/glossary.md), started
 * with the server (root instrumentation.ts).
 *
 * After each turn (`turn-settled`) the session goes to the glossary queue
 * while the feature is on: its new `glossary_term` calls are linked to their
 * messages and, with the background extractor on, its new text is read.
 * The runner module is loaded by the queue on its first job, so the server
 * start never waits for it.
 *
 * Keep the imports light: the event bus, the settings read and the queue.
 */
import { subscribe as subscribeToBus, type ServerEventListener } from "../../core/events.ts";
import { glossaryQueue } from "./queue.ts";
import { readGlossarySettings } from "./store.ts";

export interface GlossaryTriggerDeps {
	subscribe(listener: ServerEventListener): () => void;
	enabled(): boolean;
	enqueue(chatId: string): void;
}

/** Listen for settled turns; returns the unsubscribe function. */
export function startGlossaryTrigger(deps: GlossaryTriggerDeps): () => void {
	return deps.subscribe((event) => {
		if (event.type !== "turn-settled" || !event.chatId) return;
		try {
			if (!deps.enabled()) return;
			deps.enqueue(event.chatId);
		} catch (err) {
			console.error(`[glossary ${event.chatId}] could not queue the session:`, err);
		}
	});
}

const STOP = Symbol.for("lh.glossary.trigger");
const globalState = globalThis as typeof globalThis & { [STOP]?: () => void };

/** Start the trigger, once per process; never under tests. */
export function registerGlossaryTrigger(): void {
	if (process.env.NODE_ENV === "test" || globalState[STOP]) return;
	globalState[STOP] = startGlossaryTrigger({
		subscribe: subscribeToBus,
		enabled: () => readGlossarySettings().enabled,
		enqueue: (chatId) => glossaryQueue().enqueue(chatId),
	});
}
