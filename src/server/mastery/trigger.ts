/**
 * The mastery ledger's light trigger (fork feature,
 * docs/questions-and-mastery.md), started with the server (root
 * instrumentation.ts).
 *
 * After a settled turn, a silent record write, a change to the session
 * list or a change in the Flashcards plugin (a review), it schedules one
 * sync a moment later (several changes in a row share it). The sync folds
 * only the session files that changed (and the flashcards file, when it
 * changed), records their new evidence and announces `mastery-changed`.
 * The ledger module is loaded on the first sync, so the server start never
 * waits for it.
 *
 * Keep the imports light: the event bus and the settings read.
 */
import { subscribe as subscribeToBus, type ServerEventListener } from "../../core/events.ts";
import { readMasterySettings } from "./settings.ts";

/** Changes this close together share one sync. */
export const MASTERY_SYNC_DELAY_MS = 1500;

export interface MasteryTriggerDeps {
	subscribe(listener: ServerEventListener): () => void;
	enabled(): boolean;
	schedule(): void;
}

/** Listen for changes to the sessions; returns the unsubscribe function. */
export function startMasteryTrigger(deps: MasteryTriggerDeps): () => void {
	return deps.subscribe((event) => {
		const relevant =
			event.type === "turn-settled" ||
			event.type === "record-changed" ||
			event.type === "chats-changed" ||
			(event.type === "plugin-message" && event.pluginId === "flashcards" && event.topic === "changed");
		if (!relevant) return;
		try {
			if (!deps.enabled()) return;
			deps.schedule();
		} catch (err) {
			console.error("[mastery] could not schedule a sync:", err);
		}
	});
}

/** A debounced runner: `schedule` (re)starts the delay, the run happens
 *  once after the last call. */
export function debouncedRunner(run: () => Promise<void> | void, delayMs: number): { schedule(): void; cancel(): void } {
	let timer: ReturnType<typeof setTimeout> | null = null;
	return {
		schedule() {
			if (timer) clearTimeout(timer);
			timer = setTimeout(() => {
				timer = null;
				void Promise.resolve()
					.then(run)
					.catch((err: unknown) => console.error("[mastery] the sync failed:", err));
			}, delayMs);
			timer.unref?.();
		},
		cancel() {
			if (timer) clearTimeout(timer);
			timer = null;
		},
	};
}

const STOP = Symbol.for("lh.mastery.trigger");
const globalState = globalThis as typeof globalThis & { [STOP]?: () => void };

/** Start the trigger, once per process; never under tests. */
export function registerMasteryTrigger(): void {
	if (process.env.NODE_ENV === "test" || globalState[STOP]) return;
	const runner = debouncedRunner(async () => {
		const { syncMastery } = await import("./store.ts");
		syncMastery();
	}, MASTERY_SYNC_DELAY_MS);
	const unsubscribe = startMasteryTrigger({
		subscribe: subscribeToBus,
		enabled: () => readMasterySettings().enabled,
		schedule: () => runner.schedule(),
	});
	globalState[STOP] = () => {
		runner.cancel();
		unsubscribe();
	};
}
