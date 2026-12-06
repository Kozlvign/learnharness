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
import { announceStudySheets, readStudySheet, readStudySheetSettings } from "./store.ts";

export interface StudySheetsTriggerDeps {
	subscribe(listener: ServerEventListener): () => void;
	enqueue(nodeIds: string[], options?: { force?: boolean }): Promise<void>;
	autoRefreshEnabled?: () => boolean;
	hasReadySheet?: (nodeId: string) => boolean;
	announce?: (nodeId?: string) => void;
}

/** Listen for new and re-linked nodes; returns the unsubscribe function. */
export function startStudySheetsTrigger(deps: StudySheetsTriggerDeps): () => void {
	return deps.subscribe((event) => {
		if (event.type === "graph-nodes-created") {
			const nodeIds = event.nodeIds.filter((id) => typeof id === "string" && id !== "");
			if (nodeIds.length === 0) return;
			void deps.enqueue(nodeIds).catch((err) => console.error("[study-sheets] could not queue new nodes:", err));
			return;
		}
		if (event.type === "graph-nodes-linked") {
			const nodeIds = event.nodeIds.filter((id) => typeof id === "string" && id !== "");
			if (nodeIds.length === 0) return;
			const hasReady = deps.hasReadySheet ?? ((id) => readStudySheet(id)?.status === "ready");
			const readyIds = nodeIds.filter((id) => hasReady(id));
			if (readyIds.length === 0) return;
			const autoRefresh = deps.autoRefreshEnabled?.() ?? false;
			if (autoRefresh) {
				void deps.enqueue(readyIds, { force: true }).catch((err) =>
					console.error("[study-sheets] could not queue re-encountered nodes:", err),
				);
			} else {
				const notify = deps.announce ?? announceStudySheets;
				for (const id of readyIds) notify(id);
			}
		}
	});
}

const STOP = Symbol.for("lh.study-sheets.trigger");
const globalState = globalThis as typeof globalThis & { [STOP]?: () => void };

/** Start the trigger, once per process; never under tests. */
export function registerStudySheetsTrigger(): void {
	if (process.env.NODE_ENV === "test" || globalState[STOP]) return;
	globalState[STOP] = startStudySheetsTrigger({
		subscribe: subscribeToBus,
		enqueue: async (nodeIds, options) => {
			const { studySheetQueue } = await import("./queue.ts");
			studySheetQueue().enqueue(nodeIds, options);
		},
		autoRefreshEnabled: () => readStudySheetSettings().autoRefreshOnReencounter === true,
		hasReadySheet: (nodeId) => readStudySheet(nodeId)?.status === "ready",
		announce: announceStudySheets,
	});
}
