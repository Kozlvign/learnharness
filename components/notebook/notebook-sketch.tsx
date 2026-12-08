"use client";
/**
 * The notebook's sketch pane (fork feature, docs/notebook.md): an endless
 * page of vector ink. Pen and highlighter follow the stylus's pressure (a
 * mouse draws the nominal width), the eraser removes whole strokes, and the
 * hand tool, the right or the middle mouse button pan the page, which opens
 * again where it was left. A stylus's eraser end erases too. Ctrl+Z /
 * Ctrl+Shift+Z (⌘ on macOS) undo and redo while the sketch has focus.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import { EraserIcon, HandIcon, HighlighterIcon, LocateFixedIcon, PenLineIcon, Redo2Icon, Trash2Icon, Undo2Icon } from "lucide-react";
import { Hint } from "@/components/ui/hint";
import { cn } from "@/lib/utils";
import {
	NOTEBOOK_INKS,
	NOTEBOOK_LIMITS,
	NOTEBOOK_PAPERS,
	NOTEBOOK_SIZES,
	newNotebookId,
	notebookStrokesTouched,
	type NotebookInk,
	type NotebookPaper,
	type NotebookPoint,
	type NotebookPrefs,
	type NotebookSize,
	type NotebookStroke,
	type NotebookTool,
} from "@/src/core";
import { inkPalette, isDarkSurface, paintNotebookStroke, paintNotebookStrokes, type InkPalette } from "./notebook-paint";

type XY = { x: number; y: number };
type Gesture =
	| { kind: "draw"; pointerId: number; stroke: NotebookStroke }
	| { kind: "erase"; pointerId: number; path: XY[]; touched: Set<string> }
	| { kind: "pan"; pointerId: number; start: XY; origin: XY };

const TOOLS: { id: NotebookTool; label: string; icon: typeof PenLineIcon }[] = [
	{ id: "pen", label: "Pen", icon: PenLineIcon },
	{ id: "highlighter", label: "Highlighter", icon: HighlighterIcon },
	{ id: "eraser", label: "Eraser", icon: EraserIcon },
	{ id: "hand", label: "Move the page", icon: HandIcon },
];
const INK_LABELS: Record<NotebookInk, string> = { auto: "Theme ink", blue: "Blue", red: "Red", green: "Green", amber: "Amber" };
const SIZE_LABELS: Record<NotebookSize, string> = { fine: "Fine", medium: "Medium", bold: "Bold" };
const SIZE_DOTS: Record<NotebookSize, string> = { fine: "size-1", medium: "size-1.5", bold: "size-2.5" };
const PAPER_LABELS: Record<NotebookPaper, string> = {
	plain: "Plain",
	dotted: "Dotted",
	grid: "Grid",
	ruled: "Ruled",
	blocks: "Calculation blocks",
};
/** The smallest pointer travel that adds a point. */
const MIN_STEP = 0.75;

/** The paper pattern, as a background that moves with the page. */
export function notebookPaperStyle(paper: NotebookPaper, pan: XY): CSSProperties {
	const line = "color-mix(in oklab, var(--foreground) 10%, transparent)";
	const dot = "color-mix(in oklab, var(--foreground) 24%, transparent)";
	switch (paper) {
		case "dotted":
		case "blocks":
			return { backgroundImage: `radial-gradient(circle, ${dot} 1px, transparent 1.4px)`, backgroundSize: "20px 20px", backgroundPosition: `${pan.x - 10}px ${pan.y - 10}px` };
		case "grid":
			return {
				backgroundImage: `linear-gradient(to right, ${line} 1px, transparent 1px), linear-gradient(to bottom, ${line} 1px, transparent 1px)`,
				backgroundSize: "20px 20px",
				backgroundPosition: `${pan.x}px ${pan.y}px`,
			};
		case "ruled":
			return { backgroundImage: `linear-gradient(to bottom, transparent 27px, ${line} 27px)`, backgroundSize: "100% 28px", backgroundPosition: `0 ${pan.y}px` };
		default:
			return {};
	}
}

function pressureOf(e: PointerEvent<HTMLCanvasElement> | globalThis.PointerEvent): number {
	return e.pointerType === "pen" && e.pressure > 0 ? e.pressure : 0.5;
}

export interface NotebookSketchProps {
	pageId: string;
	strokes: NotebookStroke[];
	/** Where this page was left: the sketch opens there. */
	pan: XY;
	prefs: NotebookPrefs;
	canUndo: boolean;
	canRedo: boolean;
	onPrefs(patch: Partial<NotebookPrefs>): void;
	/** A finished move of the page, or Back to start. */
	onPan(pan: XY): void;
	onCommit(strokes: NotebookStroke[]): void;
	onUndo(): void;
	onRedo(): void;
	onClear(): void;
	/** Whether the "Calculation blocks" paper layout is offered. */
	calcBlocksGuide?: boolean;
}

export function NotebookSketch({ pageId, strokes, pan: savedPan, prefs, canUndo, canRedo, onPrefs, onPan, onCommit, onUndo, onRedo, onClear, calcBlocksGuide = true }: NotebookSketchProps) {
	const wrapRef = useRef<HTMLDivElement>(null);
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const layerRef = useRef<HTMLCanvasElement | null>(null);
	const layerValid = useRef(false);
	const frame = useRef(0);
	const size = useRef({ width: 0, height: 0, ratio: 1 });
	// Moves stay local while the page is dragged; onPan saves where it ends.
	const [pan, setPan] = useState<XY>(savedPan);
	const panRef = useRef(pan);
	const savedPanRef = useRef(savedPan);
	savedPanRef.current = savedPan;
	const strokesRef = useRef(strokes);
	const gesture = useRef<Gesture | null>(null);
	const [palette, setPalette] = useState<InkPalette>(() => inkPalette(false, "#1f2328"));
	const paletteRef = useRef(palette);
	const prefsRef = useRef(prefs);
	prefsRef.current = prefs;

	const present = useCallback(() => {
		frame.current = 0;
		const canvas = canvasRef.current;
		const context = canvas?.getContext?.("2d");
		if (!canvas || !context) return;
		const { ratio } = size.current;
		const origin = panRef.current;
		const live = gesture.current;
		if (!layerValid.current) {
			const layer = layerRef.current ?? (layerRef.current = document.createElement("canvas"));
			if (layer.width !== canvas.width || layer.height !== canvas.height) {
				layer.width = canvas.width;
				layer.height = canvas.height;
			}
			const layerContext = layer.getContext("2d");
			if (!layerContext) return;
			layerContext.setTransform(1, 0, 0, 1, 0, 0);
			layerContext.clearRect(0, 0, layer.width, layer.height);
			layerContext.setTransform(ratio, 0, 0, ratio, origin.x * ratio, origin.y * ratio);
			paintNotebookStrokes(layerContext, strokesRef.current, paletteRef.current, live?.kind === "erase" ? live.touched : undefined);
			layerValid.current = true;
		}
		context.setTransform(1, 0, 0, 1, 0, 0);
		context.clearRect(0, 0, canvas.width, canvas.height);
		if (layerRef.current) context.drawImage(layerRef.current, 0, 0);
		if (live?.kind === "draw") {
			context.setTransform(ratio, 0, 0, ratio, origin.x * ratio, origin.y * ratio);
			paintNotebookStroke(context, live.stroke, paletteRef.current);
		}
	}, []);

	const schedule = useCallback((invalidate = false) => {
		if (invalidate) layerValid.current = false;
		if (!frame.current && typeof requestAnimationFrame === "function") frame.current = requestAnimationFrame(present);
	}, [present]);

	useEffect(() => () => { if (frame.current) cancelAnimationFrame(frame.current); }, []);

	useLayoutEffect(() => {
		strokesRef.current = strokes;
		schedule(true);
	}, [strokes, schedule]);

	// Each page opens where it was left (a new page, at its origin).
	useLayoutEffect(() => {
		panRef.current = savedPanRef.current;
		setPan(panRef.current);
		schedule(true);
	}, [pageId, schedule]);

	// The canvas follows its box at the screen's density (at most 2x).
	useEffect(() => {
		const wrap = wrapRef.current;
		const canvas = canvasRef.current;
		if (!wrap || !canvas || typeof ResizeObserver === "undefined") return;
		const fit = () => {
			const ratio = Math.min(2, window.devicePixelRatio || 1);
			const width = wrap.clientWidth, height = wrap.clientHeight;
			size.current = { width, height, ratio };
			canvas.width = Math.max(1, Math.round(width * ratio));
			canvas.height = Math.max(1, Math.round(height * ratio));
			schedule(true);
		};
		fit();
		const observer = new ResizeObserver(fit);
		observer.observe(wrap);
		return () => observer.disconnect();
	}, [schedule]);

	// Ink follows the theme: "theme ink" is the text color, the others
	// switch to their light or dark variants.
	useEffect(() => {
		const wrap = wrapRef.current;
		if (!wrap || typeof window === "undefined" || typeof MutationObserver === "undefined") return;
		const read = () => {
			const surface = wrap.closest<HTMLElement>("[data-testid='notebook-drawer']") ?? wrap;
			const styles = getComputedStyle(wrap);
			const next = inkPalette(isDarkSurface(getComputedStyle(surface).backgroundColor), styles.color || "#1f2328");
			paletteRef.current = next;
			setPalette(next);
			schedule(true);
		};
		read();
		const observer = new MutationObserver(read);
		observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style", "data-theme"] });
		const media = window.matchMedia?.("(prefers-color-scheme: dark)");
		media?.addEventListener?.("change", read);
		return () => {
			observer.disconnect();
			media?.removeEventListener?.("change", read);
		};
	}, [schedule]);

	const local = (e: { clientX: number; clientY: number }): XY => {
		const rect = canvasRef.current!.getBoundingClientRect();
		return { x: e.clientX - rect.left - panRef.current.x, y: e.clientY - rect.top - panRef.current.y };
	};

	const onPointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
		if (gesture.current) return;
		const { tool, ink, size: nib } = prefsRef.current;
		const stylusEraser = e.pointerType === "pen" && (e.button === 5 || (e.buttons & 32) !== 0);
		const panning = e.button === 1 || e.button === 2 || (e.button === 0 && tool === "hand");
		if (!panning && e.button !== 0 && !stylusEraser) return;
		wrapRef.current?.focus({ preventScroll: true });
		const at = local(e);
		if (panning) gesture.current = { kind: "pan", pointerId: e.pointerId, start: { x: e.clientX, y: e.clientY }, origin: panRef.current };
		else if (tool === "eraser" || stylusEraser) gesture.current = { kind: "erase", pointerId: e.pointerId, path: [at], touched: notebookStrokesTouched(strokesRef.current, [at]) };
		else {
			const point: NotebookPoint = [at.x, at.y, pressureOf(e)];
			gesture.current = { kind: "draw", pointerId: e.pointerId, stroke: { id: newNotebookId("stroke"), kind: tool === "highlighter" ? "highlighter" : "pen", color: ink, size: nib, points: [point] } };
		}
		e.currentTarget.setPointerCapture?.(e.pointerId);
		e.preventDefault();
		schedule(gesture.current.kind === "erase");
	};

	const onPointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
		const live = gesture.current;
		if (!live || live.pointerId !== e.pointerId) return;
		if (live.kind === "pan") {
			panRef.current = { x: live.origin.x + e.clientX - live.start.x, y: live.origin.y + e.clientY - live.start.y };
			setPan(panRef.current);
			schedule(true);
			return;
		}
		const events = (e.nativeEvent.getCoalescedEvents?.() ?? []).filter((event) => event.pointerId === e.pointerId);
		const samples = events.length ? events : [e.nativeEvent];
		if (live.kind === "draw") {
			for (const sample of samples) {
				const points = live.stroke.points;
				if (points.length >= NOTEBOOK_LIMITS.pointsPerStroke) break;
				const at = local(sample);
				const last = points[points.length - 1]!;
				if (Math.hypot(at.x - last[0], at.y - last[1]) < MIN_STEP) continue;
				points.push([at.x, at.y, pressureOf(sample)]);
			}
			schedule();
			return;
		}
		let grew = false;
		for (const sample of samples) {
			const at = local(sample);
			const previous = live.path[live.path.length - 1]!;
			live.path.push(at);
			for (const id of notebookStrokesTouched(strokesRef.current, [previous, at])) {
				if (!live.touched.has(id)) { live.touched.add(id); grew = true; }
			}
		}
		if (grew) schedule(true);
	};

	const finish = (e: PointerEvent<HTMLCanvasElement>) => {
		const live = gesture.current;
		if (!live || live.pointerId !== e.pointerId) return;
		gesture.current = null;
		e.currentTarget.releasePointerCapture?.(e.pointerId);
		if (live.kind === "draw") {
			const points = live.stroke.points.map((point) => [Number(point[0].toFixed(1)), Number(point[1].toFixed(1)), Number(point[2].toFixed(2))] as NotebookPoint);
			onCommit([...strokesRef.current, { ...live.stroke, points }]);
		} else if (live.kind === "erase" && live.touched.size > 0) {
			onCommit(strokesRef.current.filter((stroke) => !live.touched.has(stroke.id)));
		} else if (live.kind === "pan" && (panRef.current.x !== live.origin.x || panRef.current.y !== live.origin.y)) {
			onPan(panRef.current);
		}
		schedule(true);
	};

	// Undo, Redo and Clear disable themselves once there is nothing left to
	// do, which drops their focus to the page; move it to the sheet then so
	// the shortcuts below keep working (same as the drawing pad, #1030).
	const refocusCanvas = () => wrapRef.current?.focus({ preventScroll: true });
	const refocusAfter = useRef<HTMLButtonElement | null>(null);
	const refocusing = (action: () => void) => (e: MouseEvent<HTMLButtonElement>) => {
		refocusAfter.current = e.currentTarget;
		action();
	};
	// The store re-renders synchronously, so the commit after the click shows
	// whether the button ended up disabled.
	useEffect(() => {
		const button = refocusAfter.current;
		if (!button) return;
		refocusAfter.current = null;
		const active = typeof document === "undefined" ? null : document.activeElement;
		if (button.disabled && (!active || active === button || active === document.body)) refocusCanvas();
	});

	// On the whole sketch, so the shortcuts also work from the toolbar's
	// buttons; text fields and the paper picker keep their own.
	const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
		if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
		const target = e.target as HTMLElement;
		if (target.isContentEditable || ["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName)) return;
		const key = e.key.toLowerCase();
		if (key === "z" || key === "y") {
			e.preventDefault();
			e.stopPropagation();
			if (key === "y" || e.shiftKey) onRedo();
			else onUndo();
		}
	};

	const recenter = () => {
		panRef.current = { x: 0, y: 0 };
		setPan(panRef.current);
		onPan(panRef.current);
		schedule(true);
	};
	const panned = Math.abs(pan.x) > 0.5 || Math.abs(pan.y) > 0.5;
	const availablePapers = calcBlocksGuide ? NOTEBOOK_PAPERS : NOTEBOOK_PAPERS.filter((paper) => paper !== "blocks");
	const effectivePaper: NotebookPaper = !calcBlocksGuide && prefs.paper === "blocks" ? "grid" : prefs.paper;

	return (
		<div data-testid="notebook-sketch" onKeyDown={onKeyDown} className="flex h-full min-h-0 flex-col">
			<div role="toolbar" aria-label="Sketch tools" className="flex flex-wrap items-center gap-1 border-b border-border/60 px-2 py-1">
				{TOOLS.map(({ id, label, icon: Icon }) => (
					<Hint key={id} label={label} side="top">
						<button
							type="button"
							aria-label={label}
							aria-pressed={prefs.tool === id}
							data-testid={`notebook-tool-${id}`}
							onClick={() => onPrefs({ tool: id })}
							className={cn("flex size-6 items-center justify-center rounded-md transition-colors",
								prefs.tool === id ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground")}
						>
							<Icon className="size-3.5" />
						</button>
					</Hint>
				))}
				<span aria-hidden className="mx-1 h-4 w-px bg-border" />
				{NOTEBOOK_INKS.map((ink) => (
					<Hint key={ink} label={INK_LABELS[ink]} side="top">
						<button
							type="button"
							aria-label={INK_LABELS[ink]}
							aria-pressed={prefs.ink === ink}
							data-testid={`notebook-ink-${ink}`}
							onClick={() => onPrefs({ ink, ...(prefs.tool === "eraser" || prefs.tool === "hand" ? { tool: "pen" as const } : {}) })}
							className={cn("flex size-6 items-center justify-center rounded-md transition-colors",
								prefs.ink === ink ? "bg-accent" : "hover:bg-accent/60")}
						>
							<span className="size-3 rounded-full border border-border/70" style={{ background: palette[ink] }} />
						</button>
					</Hint>
				))}
				<span aria-hidden className="mx-1 h-4 w-px bg-border" />
				{NOTEBOOK_SIZES.map((nib) => (
					<Hint key={nib} label={SIZE_LABELS[nib]} side="top">
						<button
							type="button"
							aria-label={SIZE_LABELS[nib]}
							aria-pressed={prefs.size === nib}
							data-testid={`notebook-size-${nib}`}
							onClick={() => onPrefs({ size: nib })}
							className={cn("flex size-6 items-center justify-center rounded-md transition-colors",
								prefs.size === nib ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/60")}
						>
							<span className={cn("rounded-full bg-current", SIZE_DOTS[nib])} />
						</button>
					</Hint>
				))}
				<span aria-hidden className="mx-1 h-4 w-px bg-border" />
				<select
					aria-label="Paper"
					data-testid="notebook-paper"
					value={effectivePaper}
					onChange={(e) => onPrefs({ paper: e.target.value as NotebookPaper })}
					className="h-6 rounded-md border border-border/60 bg-card px-1 text-xs text-muted-foreground outline-none hover:text-foreground"
				>
					{availablePapers.map((paper) => <option key={paper} value={paper}>{PAPER_LABELS[paper]}</option>)}
				</select>
				<span className="flex-1" />
				<Hint label="Undo" binding="mod+z" side="top">
					<button type="button" aria-label="Undo" data-testid="notebook-undo" disabled={!canUndo} onClick={refocusing(onUndo)}
						className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground disabled:opacity-40">
						<Undo2Icon className="size-3.5" />
					</button>
				</Hint>
				<Hint label="Redo" binding="mod+shift+z" side="top">
					<button type="button" aria-label="Redo" data-testid="notebook-redo" disabled={!canRedo} onClick={refocusing(onRedo)}
						className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground disabled:opacity-40">
						<Redo2Icon className="size-3.5" />
					</button>
				</Hint>
				<Hint label="Clear the sketch" side="top">
					<button type="button" aria-label="Clear the sketch" data-testid="notebook-clear" disabled={strokes.length === 0} onClick={refocusing(onClear)}
						className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground disabled:opacity-40">
						<Trash2Icon className="size-3.5" />
					</button>
				</Hint>
			</div>
			<div
				ref={wrapRef}
				tabIndex={0}
				aria-label="Sketch"
				data-testid="notebook-canvas"
				className="relative min-h-0 flex-1 overflow-hidden text-foreground outline-none"
				style={notebookPaperStyle(effectivePaper, pan)}
			>
				{effectivePaper === "blocks" && (
					<div
						aria-hidden
						data-testid="notebook-blocks-guide"
						style={{ transform: `translate(${pan.x}px, ${pan.y}px)` }}
						className="pointer-events-none absolute left-3 top-3 grid w-[680px] select-none grid-cols-2 gap-3"
					>
						<div className="min-h-[150px] rounded-lg border border-dashed border-border/55 bg-background/20 p-2">
							<span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground/65">
								1 · Part 1 / Numerator
							</span>
						</div>
						<div className="min-h-[150px] rounded-lg border border-dashed border-border/55 bg-background/20 p-2">
							<span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground/65">
								2 · Part 2 / Denominator
							</span>
						</div>
						<div className="col-span-2 min-h-[115px] rounded-lg border border-dashed border-border/55 bg-background/20 p-2">
							<span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground/65">
								3 · Combine + Size / sign check
							</span>
						</div>
					</div>
				)}
				<canvas
					ref={canvasRef}
					className={cn("absolute inset-0 size-full touch-none", prefs.tool === "hand" ? "cursor-grab" : prefs.tool === "eraser" ? "cursor-cell" : "cursor-crosshair")}
					onPointerDown={onPointerDown}
					onPointerMove={onPointerMove}
					onPointerUp={finish}
					onPointerCancel={finish}
					onContextMenu={(e) => e.preventDefault()}
				/>
				{strokes.length === 0 && (
					<p
						className={cn(
							"pointer-events-none absolute inset-x-0 text-center text-xs text-muted-foreground/60",
							effectivePaper === "blocks" ? "bottom-2" : "top-1/2 -translate-y-1/2",
						)}
					>
						Draw with the pen or mouse. Right-drag moves the page.
					</p>
				)}
				{panned && (
					<button
						type="button"
						onClick={recenter}
						data-testid="notebook-recenter"
						className="absolute bottom-2 right-2 flex items-center gap-1 rounded-full border border-border/60 bg-card/90 px-2 py-0.5 text-xs text-muted-foreground shadow-sm transition-colors hover:text-foreground"
					>
						<LocateFixedIcon className="size-3" />
						Back to start
					</button>
				)}
			</div>
		</div>
	);
}
