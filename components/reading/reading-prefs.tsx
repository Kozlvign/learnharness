"use client";
/**
 * Reading flow preferences in the browser (fork feature, docs/reading-flow.md).
 *
 * The server file (`<data>/reading.json`) is the truth, because the tutor
 * reads the pace from it. The root layout reads it before the first paint
 * (it also puts `data-lh-math-align` on <html>) and hands it to
 * `ReadingRuntime`, which seeds this store, keeps <html> in step and loads
 * the file again on mount. Like the language runtime it mounts beside the
 * app rather than around it, so upstream's layout keeps its shape.
 */
import { useCallback, useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import {
	applyReadingPrefsPatch,
	DEFAULT_READING_PREFS,
	READING_HEADER,
	sanitizeReadingPrefs,
	type ReadingPrefs,
	type ReadingPrefsPatch,
} from "@/src/core";

type Snapshot = {
	/** null until the stored preferences arrive (from the layout or the API). */
	prefs: ReadingPrefs | null;
	error: string | null;
};

let snapshot: Snapshot = { prefs: null, error: null };
const listeners = new Set<() => void>();
const SERVER_SNAPSHOT: Snapshot = { prefs: null, error: null };
const FALLBACK = sanitizeReadingPrefs(DEFAULT_READING_PREFS);

function publish(next: Partial<Snapshot>) {
	snapshot = { ...snapshot, ...next };
	applyDocument(snapshot.prefs);
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => { listeners.delete(listener); };
}

/** What <html> carries for the CSS (app/globals.css). */
function applyDocument(prefs: ReadingPrefs | null) {
	if (typeof document === "undefined" || !prefs) return;
	const root = document.documentElement;
	if (prefs.leftAlignMath) root.setAttribute("data-lh-math-align", "left");
	else root.removeAttribute("data-lh-math-align");
}

/** The preferences now (defaults before they load). For event handlers. */
export function currentReadingPrefs(): ReadingPrefs {
	return snapshot.prefs ?? FALLBACK;
}

/** Test seam: start from a known state. */
export function resetReadingPrefsForTests(prefs: ReadingPrefs | null = null) {
	snapshot = { prefs, error: null };
	for (const listener of listeners) listener();
}

async function readResponse(response: Response): Promise<ReadingPrefs> {
	if (!response.ok) throw new Error(`status ${response.status}`);
	return sanitizeReadingPrefs(((await response.json()) as { prefs?: unknown }).prefs);
}

export async function loadReadingPrefs(): Promise<void> {
	try {
		publish({ prefs: await readResponse(await fetch("/api/reading", { cache: "no-store" })), error: null });
	} catch {
		// Keep what the layout gave; the next change will try the server again.
	}
}

/** Applies the change at once and saves it; on failure the previous state
 *  comes back with an error. Resolves to whether it was saved. */
export async function updateReadingPrefs(patch: ReadingPrefsPatch): Promise<boolean> {
	const before = currentReadingPrefs();
	const optimistic = applyReadingPrefsPatch(before, patch);
	if (!optimistic) return false;
	publish({ prefs: optimistic, error: null });
	try {
		const saved = await readResponse(await fetch("/api/reading", {
			method: "PUT",
			headers: { "content-type": "application/json", [READING_HEADER]: "1" },
			body: JSON.stringify(patch),
		}));
		publish({ prefs: saved, error: null });
		return true;
	} catch {
		publish({ prefs: before, error: "The reading preferences could not be saved. Try again." });
		return false;
	}
}

export function ReadingRuntime({ initial }: { initial: ReadingPrefs }) {
	// Before the first paint: the layout's copy (it also rendered <html>'s attribute).
	useLayoutEffect(() => {
		if (!snapshot.prefs) publish({ prefs: sanitizeReadingPrefs(initial) });
	}, [initial]);
	// Then the stored truth (another window may have changed it).
	useEffect(() => { void loadReadingPrefs(); }, []);
	return null;
}

export function useReadingPrefs() {
	const state = useSyncExternalStore(subscribe, () => snapshot, () => SERVER_SNAPSHOT);
	const update = useCallback((patch: ReadingPrefsPatch) => updateReadingPrefs(patch), []);
	return { prefs: state.prefs ?? FALLBACK, loaded: state.prefs !== null, error: state.error, update };
}
