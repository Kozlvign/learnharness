/**
 * The study sheets' light trigger (fork feature, docs/study-sheets.md),
 * started with the server (root instrumentation.ts).
 *
 * A session's extraction announces the propositions it created
 * (`graph-nodes-created`, src/agent/subagents/extraction.ts); their sheets
 * go to the back of the queue. Notes imports announce nothing: their
 * sheets are written when the learner opens the node, or with "Generate
 * missing sheets". The queue module is loaded on the first announcement,
 * so the server start never waits for it.
 *
 * Keep the imports light: the event bus only.
 */
import { subscribe as subscribeToBus, type ServerEventListener } from "../../core/events.ts";

export interface StudySheetsTriggerDeps {
	subscribe(listener: ServerEventListener): () => void;
	enqueue(nodeIds: string[]): Promise<void>;
}

/** Listen for new nodes; returns the unsubscribe function. */
export function startStudySheetsTrigger(deps: StudySheetsTriggerDeps): () => void {
	return deps.subscribe((event) => {
		if (event.type !== "graph-nodes-created") return;
		const nodeIds = event.nodeIds.filter((id) => typeof id === "string" && id !== "");
		if (nodeIds.length === 0) return;
		void deps.enqueue(nodeIds).catch((err) => console.error("[study-sheets] could not queue new nodes:", err));
	});
}

const STOP = Symbol.for("lh.study-sheets.trigger");
const globalState = globalThis as typeof globalThis & { [STOP]?: () => void };

/** Start the trigger, once per process; never under tests. */
export function registerStudySheetsTrigger(): void {
	if (process.env.NODE_ENV === "test" || globalState[STOP]) return;
	globalState[STOP] = startStudySheetsTrigger({
		subscribe: subscribeToBus,
		enqueue: async (nodeIds) => {
			const { studySheetQueue } = await import("./queue.ts");
			studySheetQueue().enqueue(nodeIds);
		},
	});
}
