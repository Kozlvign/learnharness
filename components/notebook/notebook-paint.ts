"use client";
/**
 * Painting the notebook's sketches (fork feature, docs/notebook.md), on the
 * screen canvas and into the PNG sent to the tutor. Adapted from
 * plugins/drawing-pad/src/strokes.ts: pen strokes are round segments whose
 * width follows the pressure; a highlighter stroke is one translucent path,
 * so its overlaps never darken.
 */
import {
	NOTEBOOK_HIGHLIGHTER_ALPHA,
	notebookExportGeometry,
	notebookStrokeWidth,
	type NotebookInk,
	type NotebookStroke,
} from "@/src/core";

export type InkPalette = Record<NotebookInk, string>;

const LIGHT: Omit<InkPalette, "auto"> = { blue: "#2563eb", red: "#dc2626", green: "#15803d", amber: "#b45309" };
const DARK: Omit<InkPalette, "auto"> = { blue: "#60a5fa", red: "#f87171", green: "#4ade80", amber: "#fbbf24" };

/** The ink colors on a light or dark surface; "auto" is the theme's text color. */
export function inkPalette(dark: boolean, foreground: string): InkPalette {
	return { auto: foreground, ...(dark ? DARK : LIGHT) };
}

/** The exported image is always dark ink on white, whatever the theme. */
export const EXPORT_PALETTE: InkPalette = inkPalette(false, "#1f2328");

export function paintNotebookStroke(context: CanvasRenderingContext2D, stroke: NotebookStroke, palette: InkPalette): void {
	const color = palette[stroke.color] ?? palette.auto;
	const points = stroke.points;
	const first = points[0];
	if (!first) return;
	context.save();
	context.lineCap = "round";
	context.lineJoin = "round";
	context.strokeStyle = color;
	context.fillStyle = color;
	if (stroke.kind === "highlighter") {
		context.globalAlpha = NOTEBOOK_HIGHLIGHTER_ALPHA;
		context.lineWidth = notebookStrokeWidth("highlighter", stroke.size);
		context.beginPath();
		context.moveTo(first[0], first[1]);
		if (points.length === 1) context.lineTo(first[0] + 0.01, first[1]);
		for (let i = 1; i < points.length; i++) context.lineTo(points[i]![0], points[i]![1]);
		context.stroke();
	} else {
		for (let i = 0; i < points.length; i++) {
			const a = points[Math.max(0, i - 1)]!, b = points[i]!;
			const width = notebookStrokeWidth("pen", stroke.size, (a[2] + b[2]) / 2);
			context.beginPath();
			if (a[0] === b[0] && a[1] === b[1]) {
				context.arc(b[0], b[1], width / 2, 0, Math.PI * 2);
				context.fill();
			} else {
				context.lineWidth = width;
				context.moveTo(a[0], a[1]);
				context.lineTo(b[0], b[1]);
				context.stroke();
			}
		}
	}
	context.restore();
}

export function paintNotebookStrokes(context: CanvasRenderingContext2D, strokes: readonly NotebookStroke[], palette: InkPalette, skip?: ReadonlySet<string>): void {
	for (const stroke of strokes) if (!skip?.has(stroke.id)) paintNotebookStroke(context, stroke, palette);
}

/** Probes a CSS color (any syntax the canvas accepts) as RGB. */
export function cssColorRgb(color: string): [number, number, number] | null {
	if (typeof document === "undefined") return null;
	const canvas = document.createElement("canvas");
	canvas.width = canvas.height = 1;
	const context = canvas.getContext("2d", { willReadFrequently: true });
	if (!context) return null;
	context.fillStyle = "#000";
	context.fillStyle = color;
	context.fillRect(0, 0, 1, 1);
	const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data;
	return [r, g, b];
}

/** True when the surface color reads as dark (relative luminance). */
export function isDarkSurface(color: string): boolean {
	const rgb = cssColorRgb(color);
	if (!rgb) return false;
	const [r, g, b] = rgb.map((v) => {
		const c = v / 255;
		return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	}) as [number, number, number];
	return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.35;
}

/** The sketch as a PNG cropped to its ink, on white. Null for an empty page. */
export async function exportNotebookSketch(strokes: readonly NotebookStroke[], name = "notebook-sketch.png"): Promise<File | null> {
	const geometry = notebookExportGeometry(strokes);
	if (!geometry) return null;
	const canvas = document.createElement("canvas");
	canvas.width = geometry.width;
	canvas.height = geometry.height;
	const context = canvas.getContext("2d");
	if (!context) throw new Error("The sketch could not be exported.");
	context.fillStyle = "#ffffff";
	context.fillRect(0, 0, canvas.width, canvas.height);
	const sx = geometry.width / geometry.bounds.width;
	const sy = geometry.height / geometry.bounds.height;
	context.setTransform(sx, 0, 0, sy, -geometry.bounds.x * sx, -geometry.bounds.y * sy);
	paintNotebookStrokes(context, strokes, EXPORT_PALETTE);
	const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
	if (!blob) throw new Error("The sketch could not be exported.");
	return new File([blob], name, { type: "image/png" });
}
