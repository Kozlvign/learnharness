"use client";
/**
 * The notebook's client state (fork feature, docs/notebook.md): one store per
 * session view, outside React so typing in the notebook re-renders only the
 * drawer, never the dock beneath it.
 *
 * - Loads the preferences and the dock button's "has notes" flag when the
 *   session opens, and a notebook (session or global) on first use.
 * - Every edit lands locally at once and saves after a short pause, one save
 *   at a time per notebook, in order. Closing, switching scope, leaving the
 *   session and hiding the page save right away.
 * - Undo/redo keep each page's previous sketches for as long as the session
 *   view lives.
 */
import { useSyncExternalStore } from "react";
import {
	DEFAULT_NOTEBOOK_PREFS,
	NOTEBOOK_LIMITS,
	emptyNotebookDocument,
	emptyNotebookPage,
	notebookHasContent,
	sanitizeNotebookPan,
	sanitizeNotebookPrefs,
	type NotebookDocument,
	type NotebookPage,
	type NotebookPan,
	type NotebookPrefs,
	type NotebookScope,
	type NotebookStroke,
} from "@/src/core";
import { httpNotebookTransport, type NotebookTransport } from "./api";

export type NotebookLoad = "idle" | "loading" | "ready" | "error";
export type NotebookSave = "idle" | "saving" | "saved" | "error";

export interface NotebookSnapshot {
	prefs: NotebookPrefs;
	/** The notebook of the scope shown (prefs.scope). */
	status: NotebookLoad;
	error: string | null;
	doc: NotebookDocument | null;
	page: NotebookPage | null;
	save: NotebookSave;
	saveError: string | null;
	/** The dock button's dot. */
	hasSessionContent: boolean;
	canUndo: boolean;
	canRedo: boolean;
}

export interface DeletedNotebookPage {
	scope: NotebookScope;
	page: NotebookPage;
	index: number;
}

const SAVE_DELAY_MS = 600;
const PREFS_DELAY_MS = 400;
const RETRY_DELAY_MS = 5000;
const HISTORY_LIMIT = 100;

/** Appends dictated or sent text to a page: on a new line's start as is,
 *  otherwise after one space (the dictation join). */
export function joinNotebookText(current: string, addition: string): string {
	const text = addition.trim();
	if (!text) return current;
	if (!current) return text;
	if (/\n[ \t]*$/.test(current)) return current.replace(/[ \t]+$/, "") + text;
	return current.replace(/[ \t]+$/, "") + " " + text;
}

export function normalizeNotebookTitle(title: string): string {
	return title.replace(/\s+/g, " ").trim().slice(0, NOTEBOOK_LIMITS.title);
}

function message(error: unknown, fallback: string): string {
	return error instanceof Error && error.message ? error.message : fallback;
}

export class NotebookStore {
	private listeners = new Set<() => void>();
	private prefs: NotebookPrefs = { ...DEFAULT_NOTEBOOK_PREFS };
	private prefsPatch: Partial<NotebookPrefs> = {};
	private prefsLoaded = false;
	private prefsLoad: Promise<void> | null = null;
	private prefsDirty = false;
	private prefsTimer: ReturnType<typeof setTimeout> | undefined;
	private docs: Partial<Record<NotebookScope, NotebookDocument>> = {};
	private loads: Partial<Record<NotebookScope, Promise<void>>> = {};
	private loadState: Record<NotebookScope, { status: NotebookLoad; error: string | null }> = {
		session: { status: "idle", error: null },
		global: { status: "idle", error: null },
	};
	private dirty = new Set<NotebookScope>();
	private revision: Record<NotebookScope, number> = { session: 0, global: 0 };
	private chains: Record<NotebookScope, Promise<void>> = { session: Promise.resolve(), global: Promise.resolve() };
	private saveTimer: ReturnType<typeof setTimeout> | undefined;
	private saveState: NotebookSave = "idle";
	private saveError: string | null = null;
	private history = new Map<string, { undo: NotebookStroke[][]; redo: NotebookStroke[][] }>();
	private summary = false;
	private started = false;
	private snapshot: NotebookSnapshot;

	constructor(readonly chatId: string, private readonly transport: NotebookTransport = httpNotebookTransport) {
		this.snapshot = this.compute();
	}

	subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		return () => { this.listeners.delete(listener); };
	};

	getSnapshot = (): NotebookSnapshot => this.snapshot;

	private compute(): NotebookSnapshot {
		const scope = this.prefs.scope;
		const doc = this.docs[scope] ?? null;
		const page = doc ? doc.pages.find((candidate) => candidate.id === doc.activePageId) ?? doc.pages[0] ?? null : null;
		const history = page ? this.history.get(`${scope}:${page.id}`) : undefined;
		return {
			prefs: this.prefs,
			status: this.loadState[scope].status,
			error: this.loadState[scope].error,
			doc,
			page,
			save: this.saveState,
			saveError: this.saveError,
			hasSessionContent: this.docs.session ? notebookHasContent(this.docs.session) : this.summary,
			canUndo: !!history?.undo.length,
			canRedo: !!history?.redo.length,
		};
	}

	private emit(): void {
		this.snapshot = this.compute();
		for (const listener of this.listeners) listener();
	}

	/** Starts the session's background reads; the returned detach saves. */
	attach(): () => void {
		if (!this.started) {
			this.started = true;
			void this.loadPrefs();
			this.transport.fetchNotebookSummary(this.chatId).then((has) => {
				this.summary = has;
				this.emit();
			}, () => { /* no dot until the notebook is opened */ });
		}
		return () => { void this.flush(); };
	}

	private loadPrefs(): Promise<void> {
		if (!this.prefsLoad) {
			this.prefsLoad = this.transport.fetchNotebookPrefs().then(
				(saved) => {
					const patched = Object.keys(this.prefsPatch).length > 0;
					this.prefs = sanitizeNotebookPrefs({ ...saved, ...this.prefsPatch }, saved);
					this.prefsLoaded = true;
					this.prefsPatch = {};
					if (patched) this.schedulePrefsSave();
					this.emit();
				},
				() => {
					// Unreadable preferences keep the defaults; later changes still save.
					this.prefsLoaded = true;
					if (Object.keys(this.prefsPatch).length > 0) this.schedulePrefsSave();
					this.prefsPatch = {};
				},
			);
		}
		return this.prefsLoad;
	}

	/** Called when the drawer opens: the preferences, then the notebook they show. */
	async ensureLoaded(): Promise<void> {
		await this.loadPrefs();
		await this.loadDoc(this.prefs.scope);
	}

	/** Retries a notebook that could not be loaded. */
	retry(): void {
		void this.loadDoc(this.prefs.scope);
	}

	private loadDoc(scope: NotebookScope): Promise<void> {
		if (this.docs[scope]) return Promise.resolve();
		const running = this.loads[scope];
		if (running) return running;
		this.loadState[scope] = { status: "loading", error: null };
		this.emit();
		const load = this.transport.fetchNotebook(scope, this.chatId).then(
			(doc) => {
				this.docs[scope] = doc ?? emptyNotebookDocument();
				this.loadState[scope] = { status: "ready", error: null };
				this.emit();
			},
			(error: unknown) => {
				delete this.loads[scope];
				this.loadState[scope] = { status: "error", error: message(error, "The notebook could not be loaded.") };
				this.emit();
			},
		);
		this.loads[scope] = load;
		return load;
	}

	// ─── preferences ─────────────────────────────────────────────────────────

	setPrefs(patch: Partial<NotebookPrefs>): void {
		const previousScope = this.prefs.scope;
		const next = sanitizeNotebookPrefs({ ...this.prefs, ...patch }, this.prefs);
		if (JSON.stringify(next) === JSON.stringify(this.prefs)) return;
		this.prefs = next;
		if (!this.prefsLoaded) this.prefsPatch = { ...this.prefsPatch, ...patch };
		else this.schedulePrefsSave();
		this.emit();
		if (next.scope !== previousScope) {
			void this.flush();
			void this.loadDoc(next.scope);
		}
	}

	private schedulePrefsSave(): void {
		this.prefsDirty = true;
		clearTimeout(this.prefsTimer);
		this.prefsTimer = setTimeout(() => { void this.flushPrefs(); }, PREFS_DELAY_MS);
	}

	private async flushPrefs(options: { keepalive?: boolean } = {}): Promise<void> {
		clearTimeout(this.prefsTimer);
		if (!this.prefsDirty) return;
		this.prefsDirty = false;
		try {
			await this.transport.putNotebookPrefs(this.prefs, options);
		} catch {
			// Preferences are a convenience: the next change tries again.
			this.prefsDirty = true;
		}
	}

	// ─── edits ───────────────────────────────────────────────────────────────

	private mutate(change: (doc: NotebookDocument) => NotebookDocument | null): boolean {
		const scope = this.prefs.scope;
		const doc = this.docs[scope];
		if (!doc) return false;
		const next = change(doc);
		if (!next || next === doc) return false;
		this.docs[scope] = { ...next, updatedAt: new Date().toISOString() };
		this.dirty.add(scope);
		this.revision[scope] += 1;
		this.scheduleSave(SAVE_DELAY_MS);
		this.emit();
		return true;
	}

	private mutatePage(change: (page: NotebookPage) => NotebookPage | null): boolean {
		return this.mutate((doc) => {
			const index = doc.pages.findIndex((page) => page.id === doc.activePageId);
			const page = doc.pages[index];
			if (!page) return null;
			const next = change(page);
			if (!next || next === page) return null;
			const pages = doc.pages.slice();
			pages[index] = { ...next, updatedAt: new Date().toISOString() };
			return { ...doc, pages };
		});
	}

	setText(text: string): void {
		const capped = text.slice(0, NOTEBOOK_LIMITS.text);
		this.mutatePage((page) => (page.text === capped ? null : { ...page, text: capped }));
	}

	/** Dictation's and the notes' append. False while no notebook is loaded. */
	appendText(text: string): boolean {
		let applied = false;
		this.mutatePage((page) => {
			const joined = joinNotebookText(page.text, text).slice(0, NOTEBOOK_LIMITS.text);
			if (joined === page.text) return null;
			applied = true;
			return { ...page, text: joined };
		});
		return applied;
	}

	private historyFor(pageId: string) {
		const key = `${this.prefs.scope}:${pageId}`;
		let history = this.history.get(key);
		if (!history) {
			history = { undo: [], redo: [] };
			this.history.set(key, history);
		}
		return history;
	}

	/** A finished pen stroke, an erase, or a clear: one undo step each. */
	commitStrokes(strokes: NotebookStroke[]): boolean {
		if (strokes.length > NOTEBOOK_LIMITS.strokes) return false;
		const page = this.snapshot.page;
		if (!page || page.strokes === strokes) return false;
		const history = this.historyFor(page.id);
		const applied = this.mutatePage((current) => ({ ...current, strokes }));
		if (applied) {
			history.undo.push(page.strokes);
			if (history.undo.length > HISTORY_LIMIT) history.undo.shift();
			history.redo = [];
			this.emit();
		}
		return applied;
	}

	clearSketch(): void {
		if (this.snapshot.page?.strokes.length) this.commitStrokes([]);
	}

	/** Where the sketch was moved to. Saved like an edit, but no undo step,
	 *  and the page's updatedAt stays (a position is not content). */
	setPan(pan: NotebookPan): void {
		const next = sanitizeNotebookPan(pan);
		this.mutate((doc) => {
			const index = doc.pages.findIndex((page) => page.id === doc.activePageId);
			const page = doc.pages[index];
			if (!page || (page.pan.x === next.x && page.pan.y === next.y)) return null;
			const pages = doc.pages.slice();
			pages[index] = { ...page, pan: next };
			return { ...doc, pages };
		});
	}

	undo(): void {
		const page = this.snapshot.page;
		if (!page) return;
		const history = this.historyFor(page.id);
		const previous = history.undo.pop();
		if (!previous) return;
		history.redo.push(page.strokes);
		this.mutatePage((current) => ({ ...current, strokes: previous }));
	}

	redo(): void {
		const page = this.snapshot.page;
		if (!page) return;
		const history = this.historyFor(page.id);
		const next = history.redo.pop();
		if (!next) return;
		history.undo.push(page.strokes);
		this.mutatePage((current) => ({ ...current, strokes: next }));
	}

	// ─── pages ───────────────────────────────────────────────────────────────

	addPage(title?: string): void {
		this.mutate((doc) => {
			if (doc.pages.length >= NOTEBOOK_LIMITS.pages) return null;
			const cleanTitle = typeof title === "string" ? title.replace(/\s+/g, " ").trim().slice(0, NOTEBOOK_LIMITS.title) : "";
			const page = { ...emptyNotebookPage(), title: cleanTitle };
			return { ...doc, pages: [...doc.pages, page], activePageId: page.id };
		});
	}

	selectPage(id: string): void {
		this.mutate((doc) => (doc.activePageId === id || !doc.pages.some((page) => page.id === id) ? null : { ...doc, activePageId: id }));
	}

	renamePage(id: string, title: string): void {
		const clean = normalizeNotebookTitle(title);
		this.mutate((doc) => {
			const index = doc.pages.findIndex((page) => page.id === id);
			const page = doc.pages[index];
			if (!page || page.title === clean) return null;
			const pages = doc.pages.slice();
			pages[index] = { ...page, title: clean, updatedAt: new Date().toISOString() };
			return { ...doc, pages };
		});
	}

	/** Deletes a page (never the last one); the result restores it. */
	deletePage(id: string): DeletedNotebookPage | null {
		let deleted: DeletedNotebookPage | null = null;
		const scope = this.prefs.scope;
		this.mutate((doc) => {
			if (doc.pages.length <= 1) return null;
			const index = doc.pages.findIndex((page) => page.id === id);
			const page = doc.pages[index];
			if (!page) return null;
			const pages = doc.pages.filter((candidate) => candidate.id !== id);
			deleted = { scope, page, index };
			const activePageId = doc.activePageId === id ? (pages[Math.max(0, index - 1)] ?? pages[0]!).id : doc.activePageId;
			return { ...doc, pages, activePageId };
		});
		return deleted;
	}

	restorePage(deleted: DeletedNotebookPage): void {
		if (deleted.scope !== this.prefs.scope) return;
		this.mutate((doc) => {
			if (doc.pages.length >= NOTEBOOK_LIMITS.pages || doc.pages.some((page) => page.id === deleted.page.id)) return null;
			const pages = doc.pages.slice();
			pages.splice(Math.min(deleted.index, pages.length), 0, deleted.page);
			return { ...doc, pages, activePageId: deleted.page.id };
		});
	}

	// ─── saving ──────────────────────────────────────────────────────────────

	private scheduleSave(delay: number): void {
		clearTimeout(this.saveTimer);
		this.saveTimer = setTimeout(() => { void this.flush(); }, delay);
	}

	/** Saves every changed notebook now (and the preferences). */
	async flush(options: { keepalive?: boolean } = {}): Promise<void> {
		clearTimeout(this.saveTimer);
		const scopes = [...this.dirty];
		const saves = scopes.map((scope) => this.saveScope(scope, options));
		await Promise.all([...saves, this.flushPrefs(options)]);
	}

	private saveScope(scope: NotebookScope, options: { keepalive?: boolean }): Promise<void> {
		const run = this.chains[scope].then(async () => {
			const doc = this.docs[scope];
			if (!doc || !this.dirty.has(scope)) return;
			const revision = this.revision[scope];
			this.dirty.delete(scope);
			this.saveState = "saving";
			this.emit();
			try {
				await this.transport.putNotebook(scope, this.chatId, doc, options);
				if (this.revision[scope] !== revision) this.dirty.add(scope);
				if (this.dirty.size === 0) {
					this.saveState = "saved";
					this.saveError = null;
				}
			} catch (error) {
				this.dirty.add(scope);
				this.saveState = "error";
				this.saveError = message(error, "The notebook could not be saved.");
				this.scheduleSave(RETRY_DELAY_MS);
			}
			this.emit();
		});
		this.chains[scope] = run.catch(() => undefined);
		return run;
	}
}

export function useNotebookSnapshot(store: NotebookStore): NotebookSnapshot {
	return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}
