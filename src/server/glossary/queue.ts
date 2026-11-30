/**
 * The glossary's background queue (fork feature, docs/glossary.md): one
 * session at a time, in order, de-duplicated by session. After each turn a
 * session is queued (light work: its new `glossary_term` calls are linked
 * to their messages; with the background extractor on, its new text is
 * read too); "Extract glossary" queues it as a manual job, which reads
 * everything not read yet.
 *
 * The queue itself is light: the runner (./pipeline.ts, which brings in the
 * model stack) is loaded on the first job. It lives on globalThis (Next
 * compiles instrumentation and each route as separate module instances).
 */
import { announceGlossary } from "./store.ts";

export interface GlossaryJob {
	chatId: string;
	/** "Extract glossary": read everything not read yet, now. */
	manual: boolean;
}

export interface GlossaryRunner {
	runGlossaryJob(job: GlossaryJob, signal: AbortSignal): Promise<void>;
}

export interface GlossaryQueueDeps {
	load(): Promise<GlossaryRunner>;
	announce(chatId: string): void;
}

export interface GlossaryQueueStatus {
	running: boolean;
	queued: boolean;
	error?: string;
}

export interface GlossaryQueue {
	enqueue(chatId: string, options?: { manual?: boolean }): void;
	/** Drop the session's queued job and stop its running one. */
	cancel(chatId: string): void;
	status(chatId: string): GlossaryQueueStatus;
	/** Resolves when nothing is queued or running (tests). */
	idle(): Promise<void>;
}

export function createGlossaryQueue(deps: GlossaryQueueDeps): GlossaryQueue {
	const queue: GlossaryJob[] = [];
	const errors = new Map<string, string>();
	let active: { job: GlossaryJob; controller: AbortController } | null = null;
	let draining: Promise<void> | null = null;

	async function drain(): Promise<void> {
		let runner: GlossaryRunner;
		try {
			runner = await deps.load();
		} catch (err) {
			console.error("[glossary] the extractor could not be loaded:", err);
			const dropped = queue.splice(0);
			for (const job of dropped) {
				if (job.manual) errors.set(job.chatId, "The glossary extractor could not start.");
				deps.announce(job.chatId);
			}
			return;
		}
		while (queue.length > 0) {
			const job = queue.shift()!;
			const controller = new AbortController();
			active = { job, controller };
			deps.announce(job.chatId);
			try {
				await runner.runGlossaryJob(job, controller.signal);
				errors.delete(job.chatId);
			} catch (err) {
				if (!controller.signal.aborted) {
					const message = err instanceof Error && err.message ? err.message : "The glossary could not be extracted.";
					errors.set(job.chatId, message);
					console.error(`[glossary ${job.chatId}] extraction failed:`, err);
				}
			} finally {
				active = null;
				deps.announce(job.chatId);
			}
		}
	}

	function kick(): void {
		if (draining) return;
		draining = drain().finally(() => {
			draining = null;
			if (queue.length > 0) kick();
		});
	}

	return {
		enqueue(chatId, options = {}) {
			const manual = options.manual === true;
			const queued = queue.find((job) => job.chatId === chatId);
			if (queued) {
				queued.manual ||= manual;
			} else {
				queue.push({ chatId, manual });
			}
			if (manual) errors.delete(chatId);
			deps.announce(chatId);
			kick();
		},
		cancel(chatId) {
			for (let i = queue.length - 1; i >= 0; i--) if (queue[i]!.chatId === chatId) queue.splice(i, 1);
			if (active?.job.chatId === chatId) active.controller.abort();
			errors.delete(chatId);
		},
		status(chatId) {
			const error = errors.get(chatId);
			return {
				running: active?.job.chatId === chatId,
				queued: queue.some((job) => job.chatId === chatId),
				...(error ? { error } : {}),
			};
		},
		async idle() {
			while (draining) await draining;
		},
	};
}

const QUEUE = Symbol.for("lh.glossary.queue");
const globalState = globalThis as typeof globalThis & { [QUEUE]?: GlossaryQueue };

/** The process's queue. */
export function glossaryQueue(): GlossaryQueue {
	return (globalState[QUEUE] ??= createGlossaryQueue({
		load: () => import("./pipeline.ts"),
		announce: (chatId) => announceGlossary(chatId),
	}));
}

/** Stop a deleted session's work, if the queue exists yet. */
export function cancelGlossaryWork(chatId: string): void {
	globalState[QUEUE]?.cancel(chatId);
}
