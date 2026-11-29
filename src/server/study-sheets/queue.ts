/**
 * The study sheet queue (fork feature, docs/study-sheets.md): one sheet is
 * written at a time, in order, with de-duplication by node. Opening a node
 * without a sheet, or "Regenerate", puts it at the front; the sheets of a
 * session's new nodes and "Generate missing sheets" go to the back.
 *
 * The queue itself is light: the writer (./pipeline.ts, which brings in the
 * model stack) is loaded on the first job. The queue lives on globalThis
 * (Next compiles instrumentation and each route as separate module
 * instances; all of them must see one queue). Every change is announced
 * as `study-sheets-changed`, so the panel and the graph chrome re-read.
 */
import { getGraph } from "../../core/graph.ts";
import type { StudySheetStatus, StudySheetsOverview } from "../../core/study-sheets/contract.ts";
import { stores } from "../stores.ts";
import { announceStudySheets, readStudySheet, registerStudySheetCancel } from "./store.ts";

export interface StudySheetJob {
	nodeId: string;
	/** Write it again even when a ready sheet exists ("Regenerate"). */
	force: boolean;
	instruction?: string;
}

export interface StudySheetGenerator {
	generateStudySheet(job: StudySheetJob, signal: AbortSignal): Promise<void>;
}

export interface StudySheetQueueDeps {
	load(): Promise<StudySheetGenerator>;
	hasReadySheet(nodeId: string): boolean;
	announce(nodeId?: string): void;
}

export interface EnqueueOptions {
	/** To the front of the queue (the learner is waiting for it). */
	priority?: boolean;
	force?: boolean;
	instruction?: string;
}

export interface StudySheetQueue {
	enqueue(nodeIds: readonly string[], options?: EnqueueOptions): void;
	/** Drop queued jobs and abort the running one for nodes that are gone. */
	cancel(isGone: (nodeId: string) => boolean): void;
	statusOf(nodeId: string): "generating" | "queued" | null;
	state(): { activeNodeId: string | null; queuedNodeIds: string[] };
	/** Resolves when nothing is queued or running (tests). */
	idle(): Promise<void>;
}

export function createStudySheetQueue(deps: StudySheetQueueDeps): StudySheetQueue {
	const queue: StudySheetJob[] = [];
	let active: { job: StudySheetJob; controller: AbortController } | null = null;
	let draining: Promise<void> | null = null;

	async function drain(): Promise<void> {
		let generator: StudySheetGenerator;
		try {
			generator = await deps.load();
		} catch (err) {
			console.error("[study-sheets] the writer could not be loaded:", err);
			queue.length = 0;
			deps.announce();
			return;
		}
		while (queue.length > 0) {
			const job = queue.shift()!;
			const controller = new AbortController();
			active = { job, controller };
			deps.announce(job.nodeId);
			try {
				await generator.generateStudySheet(job, controller.signal);
			} catch (err) {
				console.error(`[study-sheets ${job.nodeId}] generation failed:`, err);
			}
			active = null;
			deps.announce(job.nodeId);
		}
	}

	function kick(): void {
		if (draining) return;
		draining = drain().finally(() => {
			draining = null;
			// A job queued while the last one finished.
			if (queue.length > 0) kick();
		});
	}

	return {
		enqueue(nodeIds, options = {}) {
			let changed = false;
			const ids = options.priority ? [...nodeIds].reverse() : nodeIds;
			for (const nodeId of ids) {
				if (active?.job.nodeId === nodeId) continue;
				const index = queue.findIndex((job) => job.nodeId === nodeId);
				if (index >= 0) {
					const job = queue[index]!;
					if (options.force) {
						job.force = true;
						job.instruction = options.instruction;
					}
					if (options.priority && index > 0) {
						queue.splice(index, 1);
						queue.unshift(job);
					}
					changed = true;
					continue;
				}
				const force = options.force === true;
				if (!force && deps.hasReadySheet(nodeId)) continue;
				const job: StudySheetJob = { nodeId, force, ...(options.instruction ? { instruction: options.instruction } : {}) };
				if (options.priority) queue.unshift(job);
				else queue.push(job);
				changed = true;
			}
			if (!changed) return;
			deps.announce(nodeIds.length === 1 ? nodeIds[0] : undefined);
			kick();
		},
		cancel(isGone) {
			const before = queue.length;
			for (let i = queue.length - 1; i >= 0; i--) if (isGone(queue[i]!.nodeId)) queue.splice(i, 1);
			if (active && isGone(active.job.nodeId)) active.controller.abort();
			if (queue.length !== before) deps.announce();
		},
		statusOf(nodeId) {
			if (active?.job.nodeId === nodeId) return "generating";
			return queue.some((job) => job.nodeId === nodeId) ? "queued" : null;
		},
		state() {
			return { activeNodeId: active?.job.nodeId ?? null, queuedNodeIds: queue.map((job) => job.nodeId) };
		},
		async idle() {
			while (draining) await draining;
		},
	};
}

const QUEUE = Symbol.for("lh.study-sheets.queue");
const globalState = globalThis as typeof globalThis & { [QUEUE]?: StudySheetQueue };

/** The process's queue, created on first use. */
export function studySheetQueue(): StudySheetQueue {
	let queue = globalState[QUEUE];
	if (!queue) {
		queue = createStudySheetQueue({
			load: () => import("./pipeline.ts"),
			hasReadySheet: (nodeId) => readStudySheet(nodeId)?.status === "ready",
			announce: announceStudySheets,
		});
		globalState[QUEUE] = queue;
		registerStudySheetCancel((isGone) => queue!.cancel(isGone));
	}
	return queue;
}

/** One node's status: the queue's, else its record's. */
export function studySheetStatus(nodeId: string, queue: Pick<StudySheetQueue, "statusOf"> = studySheetQueue()): StudySheetStatus {
	const queued = queue.statusOf(nodeId);
	if (queued) return queued;
	return readStudySheet(nodeId)?.status ?? "missing";
}

/** Every proposition's status, for the graph chrome and the panel. */
export function studySheetsOverview(queue: StudySheetQueue = studySheetQueue()): StudySheetsOverview {
	const statuses: Record<string, StudySheetStatus> = {};
	let missingCount = 0;
	for (const node of getGraph(stores.graphStore).nodes) {
		const status = studySheetStatus(node.id, queue);
		statuses[node.id] = status;
		if (status === "missing" || status === "error") missingCount += 1;
	}
	return { statuses, missingCount, ...queue.state() };
}

/** The nodes "Generate missing sheets" queues: no ready sheet, not queued. */
export function missingStudySheetIds(queue: StudySheetQueue = studySheetQueue()): string[] {
	return getGraph(stores.graphStore).nodes
		.map((node) => node.id)
		.filter((id) => {
			const status = studySheetStatus(id, queue);
			return status === "missing" || status === "error";
		});
}
