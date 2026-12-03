/**
 * The notebook (fork feature, docs/notebook.md): a private study notebook
 * that opens from the session's bottom dock, with text notes and vector
 * sketches on several pages. One notebook per session, plus one global
 * notebook shared by every session.
 *
 * Pure: the record shapes, their sanitizer (the server's write gate and the
 * client's read gate), the stroke geometry, and the drawer's height rules.
 * The stroke mechanics follow plugins/drawing-pad/src/strokes.ts (pressure
 * modulated round segments, whole-stroke erasing, cropped export).
 */

/** Same-origin write header (docs/notebook.md, like the other fork controls). */
export const NOTEBOOK_HEADER = "x-learnharness-notebook";
export const NOTEBOOK_VERSION = 1;

export const NOTEBOOK_SCOPES = ["session", "global"] as const;
export const NOTEBOOK_VIEW_MODES = ["notes", "sketch", "split"] as const;
export const NOTEBOOK_PAPERS = ["plain", "dotted", "grid", "ruled", "blocks"] as const;
export const NOTEBOOK_INKS = ["auto", "blue", "red", "green", "amber"] as const;
export const NOTEBOOK_TOOLS = ["pen", "highlighter", "eraser", "hand"] as const;
export const NOTEBOOK_SIZES = ["fine", "medium", "bold"] as const;

export type NotebookScope = (typeof NOTEBOOK_SCOPES)[number];
export type NotebookViewMode = (typeof NOTEBOOK_VIEW_MODES)[number];
export type NotebookPaper = (typeof NOTEBOOK_PAPERS)[number];
export type NotebookInk = (typeof NOTEBOOK_INKS)[number];
export type NotebookTool = (typeof NOTEBOOK_TOOLS)[number];
export type NotebookSize = (typeof NOTEBOOK_SIZES)[number];
export type NotebookStrokeKind = "pen" | "highlighter";

/** World coordinates in CSS pixels, and the pen's pressure (0..1). */
export type NotebookPoint = [x: number, y: number, pressure: number];

export interface NotebookStroke {
	id: string;
	kind: NotebookStrokeKind;
	color: NotebookInk;
	size: NotebookSize;
	points: NotebookPoint[];
}

export interface NotebookPage {
	id: string;
	/** Empty until the learner names the page; the UI shows "Page N". */
	title: string;
	text: string;
	strokes: NotebookStroke[];
	/** Where the sketch was moved to: the page origin's offset on screen, in
	 *  CSS pixels. A page opens there again (docs/notebook.md). */
	pan: NotebookPan;
	updatedAt: string;
}

export interface NotebookPan { x: number; y: number }

export interface NotebookDocument {
	version: typeof NOTEBOOK_VERSION;
	activePageId: string;
	pages: NotebookPage[];
	updatedAt: string;
}

export interface NotebookPrefs {
	version: typeof NOTEBOOK_VERSION;
	/** The drawer's chosen height in px; null keeps the comfortable default. */
	height: number | null;
	scope: NotebookScope;
	mode: NotebookViewMode;
	paper: NotebookPaper;
	tool: NotebookTool;
	ink: NotebookInk;
	size: NotebookSize;
}

export const DEFAULT_NOTEBOOK_PREFS: NotebookPrefs = {
	version: NOTEBOOK_VERSION,
	height: null,
	scope: "session",
	mode: "notes",
	paper: "grid",
	tool: "pen",
	ink: "auto",
	size: "medium",
};

/** Caps that keep one notebook file small enough to save on every pause. */
export const NOTEBOOK_LIMITS = {
	pages: 50,
	title: 60,
	text: 100_000,
	strokes: 5_000,
	pointsPerStroke: 5_000,
	points: 250_000,
	coordinate: 1_000_000,
} as const;

/** The request body cap for a whole notebook (the points cap, as JSON, fits). */
export const NOTEBOOK_MAX_BODY = 8 * 1024 * 1024;

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const CHAT_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** A chat id that may name a notebook file (the chat store's own id rule). */
export function isNotebookChatId(value: unknown): value is string {
	return typeof value === "string" && CHAT_ID.test(value);
}

function isObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function pick<T extends string>(values: readonly T[], value: unknown, fallback: T): T {
	return typeof value === "string" && (values as readonly string[]).includes(value) ? (value as T) : fallback;
}

export function newNotebookId(prefix: string): string {
	const random = globalThis.crypto?.randomUUID?.().replace(/-/g, "").slice(0, 10)
		?? Math.random().toString(36).slice(2, 12);
	return `${prefix}_${Date.now().toString(36)}${random}`;
}

function isoOr(value: unknown, fallback: string): string {
	return typeof value === "string" && value.length <= 40 && Number.isFinite(Date.parse(value)) ? value : fallback;
}

export function emptyNotebookPage(now: Date = new Date()): NotebookPage {
	return { id: newNotebookId("page"), title: "", text: "", strokes: [], pan: { x: 0, y: 0 }, updatedAt: now.toISOString() };
}

export function emptyNotebookDocument(now: Date = new Date()): NotebookDocument {
	const page = emptyNotebookPage(now);
	return { version: NOTEBOOK_VERSION, activePageId: page.id, pages: [page], updatedAt: now.toISOString() };
}

const round = (value: number, step: number) => Math.round(value / step) * step;

/** A coordinate inside the cap, to a tenth of a pixel. */
function notebookCoordinate(value: number): number {
	const limit = NOTEBOOK_LIMITS.coordinate;
	return Number(round(Math.min(limit, Math.max(-limit, value)), 0.1).toFixed(1));
}

function sanitizePoint(value: unknown): NotebookPoint | null {
	if (!Array.isArray(value) || value.length < 2) return null;
	const [x, y, p] = value as unknown[];
	if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) return null;
	const pressure = typeof p === "number" && Number.isFinite(p) ? Math.min(1, Math.max(0, p)) : 0.5;
	return [notebookCoordinate(x), notebookCoordinate(y), Number(pressure.toFixed(2))];
}

/** A page's sketch position; anything unreadable (or a file from before
 *  positions were kept) opens at the origin. */
export function sanitizeNotebookPan(value: unknown): NotebookPan {
	if (!isObject(value)) return { x: 0, y: 0 };
	const { x, y } = value;
	if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) return { x: 0, y: 0 };
	// `+ 0` turns a rounded -0 into 0.
	return { x: notebookCoordinate(x) + 0, y: notebookCoordinate(y) + 0 };
}

function sanitizeStroke(value: unknown, budget: { points: number }, ids: Set<string>): NotebookStroke | null {
	if (!isObject(value) || !Array.isArray(value.points)) return null;
	const points: NotebookPoint[] = [];
	for (const raw of value.points) {
		if (points.length >= NOTEBOOK_LIMITS.pointsPerStroke || budget.points <= 0) break;
		const point = sanitizePoint(raw);
		if (!point) continue;
		points.push(point);
		budget.points -= 1;
	}
	if (points.length === 0) return null;
	let id = typeof value.id === "string" && ID.test(value.id) ? value.id : newNotebookId("stroke");
	while (ids.has(id)) id = newNotebookId("stroke");
	ids.add(id);
	return {
		id,
		kind: value.kind === "highlighter" ? "highlighter" : "pen",
		color: pick(NOTEBOOK_INKS, value.color, "auto"),
		size: pick(NOTEBOOK_SIZES, value.size, "medium"),
		points,
	};
}

function sanitizePage(value: unknown, budget: { points: number }, ids: Set<string>, now: string): NotebookPage | null {
	if (!isObject(value)) return null;
	let id = typeof value.id === "string" && ID.test(value.id) ? value.id : newNotebookId("page");
	while (ids.has(id)) id = newNotebookId("page");
	ids.add(id);
	const strokeIds = new Set<string>();
	const strokes: NotebookStroke[] = [];
	if (Array.isArray(value.strokes)) {
		for (const raw of value.strokes) {
			if (strokes.length >= NOTEBOOK_LIMITS.strokes || budget.points <= 0) break;
			const stroke = sanitizeStroke(raw, budget, strokeIds);
			if (stroke) strokes.push(stroke);
		}
	}
	return {
		id,
		title: typeof value.title === "string" ? value.title.replace(/\s+/g, " ").trim().slice(0, NOTEBOOK_LIMITS.title) : "",
		text: typeof value.text === "string" ? value.text.slice(0, NOTEBOOK_LIMITS.text) : "",
		strokes,
		pan: sanitizeNotebookPan(value.pan),
		updatedAt: isoOr(value.updatedAt, now),
	};
}

/** The one gate for stored and submitted notebooks: unknown fields drop,
 *  bad values take defaults, and every cap applies. Null for a non-object.
 *  A notebook always keeps at least one page. */
export function sanitizeNotebookDocument(value: unknown, now: Date = new Date()): NotebookDocument | null {
	if (!isObject(value)) return null;
	const stamp = now.toISOString();
	const budget = { points: NOTEBOOK_LIMITS.points };
	const ids = new Set<string>();
	const pages: NotebookPage[] = [];
	if (Array.isArray(value.pages)) {
		for (const raw of value.pages) {
			if (pages.length >= NOTEBOOK_LIMITS.pages) break;
			const page = sanitizePage(raw, budget, ids, stamp);
			if (page) pages.push(page);
		}
	}
	if (pages.length === 0) pages.push(emptyNotebookPage(now));
	const activePageId = typeof value.activePageId === "string" && pages.some((page) => page.id === value.activePageId)
		? value.activePageId
		: pages[0]!.id;
	return { version: NOTEBOOK_VERSION, activePageId, pages, updatedAt: isoOr(value.updatedAt, stamp) };
}

export function sanitizeNotebookPrefs(value: unknown, base: NotebookPrefs = DEFAULT_NOTEBOOK_PREFS): NotebookPrefs {
	const raw = isObject(value) ? value : {};
	const height = raw.height === null
		? null
		: typeof raw.height === "number" && Number.isFinite(raw.height)
			? Math.round(Math.min(4000, Math.max(NOTEBOOK_MIN_HEIGHT, raw.height)))
			: base.height;
	return {
		version: NOTEBOOK_VERSION,
		height,
		scope: pick(NOTEBOOK_SCOPES, raw.scope, base.scope),
		mode: pick(NOTEBOOK_VIEW_MODES, raw.mode, base.mode),
		paper: pick(NOTEBOOK_PAPERS, raw.paper, base.paper),
		tool: pick(NOTEBOOK_TOOLS, raw.tool, base.tool),
		ink: pick(NOTEBOOK_INKS, raw.ink, base.ink),
		size: pick(NOTEBOOK_SIZES, raw.size, base.size),
	};
}

export function notebookPageHasContent(page: NotebookPage): boolean {
	return page.text.trim().length > 0 || page.strokes.length > 0;
}

/** Whether the notebook holds anything the learner wrote or drew. */
export function notebookHasContent(doc: NotebookDocument | null | undefined): boolean {
	return !!doc && doc.pages.some(notebookPageHasContent);
}

// ─── strokes ─────────────────────────────────────────────────────────────────

const PEN_WIDTH: Record<NotebookSize, number> = { fine: 1.6, medium: 2.8, bold: 5 };
const HIGHLIGHTER_WIDTH: Record<NotebookSize, number> = { fine: 10, medium: 16, bold: 24 };
/** Highlighter strokes paint at this opacity, as one path. */
export const NOTEBOOK_HIGHLIGHTER_ALPHA = 0.32;
/** The eraser's contact radius around its path, in px. */
export const NOTEBOOK_ERASER_RADIUS = 10;

/** A segment's width. A pen thins and thickens with pressure (a mouse's
 *  steady 0.5 draws the nominal width); a highlighter keeps one width. */
export function notebookStrokeWidth(kind: NotebookStrokeKind, size: NotebookSize, pressure = 0.5): number {
	if (kind === "highlighter") return HIGHLIGHTER_WIDTH[size];
	const p = Math.min(1, Math.max(0, pressure));
	return PEN_WIDTH[size] * (0.55 + 0.9 * p);
}

export interface NotebookBounds { x: number; y: number; width: number; height: number }

/** Painted extent of the strokes, round caps included. */
export function notebookInkBounds(strokes: readonly NotebookStroke[]): NotebookBounds | null {
	let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
	for (const stroke of strokes) {
		for (let i = 0; i < stroke.points.length; i++) {
			const a = stroke.points[Math.max(0, i - 1)]!, b = stroke.points[i]!;
			const radius = notebookStrokeWidth(stroke.kind, stroke.size, (a[2] + b[2]) / 2) / 2;
			left = Math.min(left, a[0] - radius, b[0] - radius);
			top = Math.min(top, a[1] - radius, b[1] - radius);
			right = Math.max(right, a[0] + radius, b[0] + radius);
			bottom = Math.max(bottom, a[1] + radius, b[1] + radius);
		}
	}
	return left === Infinity ? null : { x: left, y: top, width: right - left, height: bottom - top };
}

type XY = { x: number; y: number };

function pointSegmentDistanceSquared(p: XY, a: XY, b: XY): number {
	const dx = b.x - a.x, dy = b.y - a.y;
	const lengthSquared = dx * dx + dy * dy;
	const t = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSquared));
	return (p.x - a.x - t * dx) ** 2 + (p.y - a.y - t * dy) ** 2;
}

function segmentDistanceSquared(a: XY, b: XY, c: XY, d: XY): number {
	const dx = b.x - a.x, dy = b.y - a.y, ex = d.x - c.x, ey = d.y - c.y;
	const determinant = dx * ey - dy * ex;
	if (determinant !== 0) {
		const t = ((c.x - a.x) * ey - (c.y - a.y) * ex) / determinant;
		const u = ((c.x - a.x) * dy - (c.y - a.y) * dx) / determinant;
		if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return 0;
	}
	return Math.min(pointSegmentDistanceSquared(a, c, d), pointSegmentDistanceSquared(b, c, d),
		pointSegmentDistanceSquared(c, a, b), pointSegmentDistanceSquared(d, a, b));
}

const xy = (point: NotebookPoint): XY => ({ x: point[0], y: point[1] });

/** Whole-stroke erasing: the ids of the strokes the eraser's path touches. */
export function notebookStrokesTouched(strokes: readonly NotebookStroke[], eraser: readonly XY[], radius = NOTEBOOK_ERASER_RADIUS): Set<string> {
	const touched = new Set<string>();
	if (eraser.length === 0) return touched;
	let eLeft = Infinity, eTop = Infinity, eRight = -Infinity, eBottom = -Infinity;
	for (const p of eraser) {
		eLeft = Math.min(eLeft, p.x); eTop = Math.min(eTop, p.y);
		eRight = Math.max(eRight, p.x); eBottom = Math.max(eBottom, p.y);
	}
	for (const stroke of strokes) {
		const bounds = notebookInkBounds([stroke]);
		if (!bounds) continue;
		const reach = radius + 1e-6;
		if (bounds.x - reach > eRight || bounds.x + bounds.width + reach < eLeft
			|| bounds.y - reach > eBottom || bounds.y + bounds.height + reach < eTop) continue;
		let hit = false;
		for (let i = 0; i < stroke.points.length && !hit; i++) {
			const a = xy(stroke.points[Math.max(0, i - 1)]!), b = xy(stroke.points[i]!);
			const contact = radius + notebookStrokeWidth(stroke.kind, stroke.size, (stroke.points[i]![2])) / 2;
			for (let j = 0; j < eraser.length; j++) {
				if (segmentDistanceSquared(a, b, eraser[Math.max(0, j - 1)]!, eraser[j]!) <= contact * contact) { hit = true; break; }
			}
		}
		if (hit) touched.add(stroke.id);
	}
	return touched;
}

/** Longest side of an exported sketch: the models' own scaling limit
 *  (docs/images.md), so the upload is never scaled again. */
export const NOTEBOOK_EXPORT_MAX_SIDE = 1568;
export const NOTEBOOK_EXPORT_PADDING = 24;

/** The cropped export: the ink's bounds plus padding, rendered at up to 2x
 *  and never past the longest-side cap. Null for an empty sketch. */
export function notebookExportGeometry(strokes: readonly NotebookStroke[], pixelRatio = 2): { bounds: NotebookBounds; width: number; height: number; scale: number } | null {
	const ink = notebookInkBounds(strokes);
	if (!ink) return null;
	const pad = NOTEBOOK_EXPORT_PADDING;
	const bounds = {
		x: Math.floor(ink.x - pad),
		y: Math.floor(ink.y - pad),
		width: Math.ceil(ink.width + 2 * pad),
		height: Math.ceil(ink.height + 2 * pad),
	};
	const ratio = Number.isFinite(pixelRatio) && pixelRatio > 0 ? pixelRatio : 1;
	const scale = Math.min(ratio, NOTEBOOK_EXPORT_MAX_SIDE / bounds.width, NOTEBOOK_EXPORT_MAX_SIDE / bounds.height);
	return {
		bounds,
		scale,
		width: Math.max(1, Math.min(NOTEBOOK_EXPORT_MAX_SIDE, Math.round(bounds.width * scale))),
		height: Math.max(1, Math.min(NOTEBOOK_EXPORT_MAX_SIDE, Math.round(bounds.height * scale))),
	};
}

// ─── the drawer's height ─────────────────────────────────────────────────────

export const NOTEBOOK_MIN_HEIGHT = 200;
export const NOTEBOOK_COMFORTABLE_HEIGHT = 340;
/** Dragged below this, releasing the handle closes the notebook. */
export const NOTEBOOK_DISMISS_HEIGHT = 110;
export const NOTEBOOK_MAX_RATIO = 0.78;
export const NOTEBOOK_TALL_RATIO = 0.72;

/** The height range for a column of `available` px. */
export function notebookHeightBounds(available: number) {
	const column = Number.isFinite(available) && available > 0 ? available : 800;
	const max = Math.max(Math.floor(column * NOTEBOOK_MAX_RATIO), 140);
	const min = Math.min(NOTEBOOK_MIN_HEIGHT, max);
	const clamp = (h: number) => Math.round(Math.min(max, Math.max(min, h)));
	const comfortable = clamp(NOTEBOOK_COMFORTABLE_HEIGHT);
	const tall = clamp(Math.max(column * NOTEBOOK_TALL_RATIO, comfortable));
	return { min, max, comfortable, tall, clamp };
}

/** The height the drawer shows: the chosen one, or the comfortable default,
 *  always inside the column's range. */
export function clampNotebookHeight(height: number | null, available: number): number {
	const bounds = notebookHeightBounds(available);
	return bounds.clamp(height ?? bounds.comfortable);
}

/** A drag released below the dismiss line closes the notebook. */
export function shouldDismissNotebookDrag(height: number): boolean {
	return height < NOTEBOOK_DISMISS_HEIGHT;
}

/** Double-click / the expand button: comfortable ↔ tall. */
export function toggledNotebookHeight(current: number, available: number): number {
	const { comfortable, tall } = notebookHeightBounds(available);
	return current < (comfortable + tall) / 2 ? tall : comfortable;
}

/** Whether the drawer currently counts as expanded (for the toggle's icon). */
export function isNotebookTall(current: number, available: number): boolean {
	const { comfortable, tall } = notebookHeightBounds(available);
	return tall > comfortable && current >= (comfortable + tall) / 2;
}
