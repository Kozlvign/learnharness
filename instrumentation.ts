/** Plugins use the documented per-server initialization hook. A plugin failure
 * must not prevent access to existing learning data or teaching/practice. */
export async function register() {
	if (process.env.NEXT_RUNTIME === "nodejs") {
		const { initializeModelCatalog } = await import("./src/server/remote-model-catalog.ts");
		initializeModelCatalog();
		const { initializePlugins } = await import("./src/server/plugins.ts");
		try { await initializePlugins(); }
		catch (error) { console.error("[plugins] Initialization failed; plugin management will report the error:", error); }
		await registerAnki();
		await registerStudyTime();
		await registerStudySheets();
		await registerGlossary();
		await registerMastery();
		await registerQuestionCapture();
	}
}

// Fork: Anki cards (docs/anki.md).
/**
 * The fork starts the Anki card pipeline's light trigger when a server
 * instance starts: it listens to the server event bus and loads the
 * pipeline itself only on the first chat event while the feature is on, so
 * the server start never waits for the model stack. Node runtime only;
 * never under tests.
 */
async function registerAnki(): Promise<void> {
	if (process.env.NODE_ENV === "test") return;
	try {
		// The import stays inside its own runtime check: the edge build drops
		// only imports guarded right where they are, and the card pipeline
		// pulls in Node-only modules.
		if (process.env.NEXT_RUNTIME === "nodejs") {
			const { registerAnkiTrigger } = await import("./src/server/anki/trigger.ts");
			registerAnkiTrigger();
		}
	} catch (err) {
		// A broken fork feature must never keep the server from starting.
		console.error("[anki] the card trigger could not start:", err);
	}
}

// Fork: study time (docs/study-time.md).
/**
 * A graceful shutdown ends the running sitting cleanly. The liveness pulse
 * ends one the computer or the app left without that chance (sleep, a
 * Windows shutdown, a crash), so time off the air never counts.
 */
async function registerStudyTime(): Promise<void> {
	if (process.env.NODE_ENV === "test") return;
	try {
		if (process.env.NEXT_RUNTIME === "nodejs") {
			const { onGracefulShutdown } = await import("./src/agent/graceful-shutdown.ts");
			const { finalizeStudyTimeOnShutdown, startStudyTimeLiveness } = await import("./src/server/study-time/store.ts");
			onGracefulShutdown("lh:study-time", () => finalizeStudyTimeOnShutdown());
			startStudyTimeLiveness();
		}
	} catch (err) {
		console.error("[study-time] shutdown hook or liveness pulse could not start:", err);
	}
}

// Fork: study sheets (docs/study-sheets.md).
/**
 * The study sheets' light trigger: it listens for the propositions a
 * session's extraction creates and queues their sheets, loading the queue
 * only on the first announcement. Node runtime only; never under tests.
 */
async function registerStudySheets(): Promise<void> {
	if (process.env.NODE_ENV === "test") return;
	try {
		if (process.env.NEXT_RUNTIME === "nodejs") {
			const { registerStudySheetsTrigger } = await import("./src/server/study-sheets/trigger.ts");
			registerStudySheetsTrigger();
		}
	} catch (err) {
		// A broken fork feature must never keep the server from starting.
		console.error("[study-sheets] the trigger could not start:", err);
	}
}

// Fork: living glossary (docs/glossary.md).
/**
 * The glossary's light trigger: after each turn it queues the session (its
 * new terms are linked to their messages and, with the background extractor
 * on, its new text is read), loading the runner only on the first job.
 * Node runtime only; never under tests.
 */
async function registerGlossary(): Promise<void> {
	if (process.env.NODE_ENV === "test") return;
	try {
		if (process.env.NEXT_RUNTIME === "nodejs") {
			const { registerGlossaryTrigger } = await import("./src/server/glossary/trigger.ts");
			registerGlossaryTrigger();
		}
	} catch (err) {
		// A broken fork feature must never keep the server from starting.
		console.error("[glossary] the trigger could not start:", err);
	}
}

// Fork: mastery ledger (docs/questions-and-mastery.md).
/**
 * The mastery ledger's light trigger: after turns and record changes it
 * folds the sessions that changed into the ledger, loading the ledger only
 * on the first sync. Node runtime only; never under tests.
 */
async function registerMastery(): Promise<void> {
	if (process.env.NODE_ENV === "test") return;
	try {
		if (process.env.NEXT_RUNTIME === "nodejs") {
			const { registerMasteryTrigger } = await import("./src/server/mastery/trigger.ts");
			registerMasteryTrigger();
			// docs/performance.md: the replay cache file is written off the
			// request path; a clean shutdown writes the latest one.
			const { onGracefulShutdown } = await import("./src/agent/graceful-shutdown.ts");
			onGracefulShutdown("lh:mastery", async () => {
				const { flushMasterySnapshot } = await import("./src/server/mastery/store.ts");
				await flushMasterySnapshot();
			});
		}
	} catch (err) {
		// A broken fork feature must never keep the server from starting.
		console.error("[mastery] the trigger could not start:", err);
	}
}

// Fork: question bank mistake auto-capture (docs/questions-and-mastery.md).
async function registerQuestionCapture(): Promise<void> {
	if (process.env.NODE_ENV === "test") return;
	try {
		if (process.env.NEXT_RUNTIME === "nodejs") {
			const { registerQuestionCaptureTrigger } = await import("./src/server/questions/trigger.ts");
			registerQuestionCaptureTrigger();
		}
	} catch (err) {
		console.error("[questions/capture] the trigger could not start:", err);
	}
}
