/**
 * Fork: living glossary (docs/glossary.md).
 *
 * Rehype plugin that wraps every occurrence of a glossary term (including
 * mixed prose + inline LaTeX like `fechamento de $\mathbb{Q}$`) in a
 * `<span data-glossary-term="<id>">...</span>`.
 *
 * Runs AFTER sanitize/harden and BEFORE `rehypeGluePunctuation` and
 * `rehype-katex` in Streamdown's rehype list, so inline math is still a
 * `code.math-inline` element with raw TeX text children, and `rehype-katex`
 * renders the math in place inside the glossary span.
 */
import type { Element, ElementContent, Root, Text } from "hast";
import type { GlossaryMatch, GlossaryMatcher, GlossaryUnit } from "@/src/core";

export const GLOSSARY_ATTR = "data-glossary-term";

const SKIP_TAGS = new Set(["pre", "a", "script", "style", "textarea", "input", "button", "svg"]);

function hasClass(node: Element, name: string): boolean {
	const cls = node.properties?.className;
	if (Array.isArray(cls)) return cls.includes(name);
	if (typeof cls === "string") return (cls as string).split(/\s+/).includes(name);
	return false;
}

function isInlineMath(node: ElementContent): node is Element {
	if (node.type !== "element") return false;
	if (node.tagName === "pre") return false;
	if (hasClass(node, "math-display")) return false;
	return hasClass(node, "math-inline") || (node.tagName === "code" && hasClass(node, "language-math"));
}

function inlineMathTex(node: Element): string {
	let out = "";
	for (const child of node.children) {
		if (child.type === "text") out += child.value;
	}
	return out;
}

function isAlreadyGlossary(node: Element): boolean {
	return Boolean(node.properties && (GLOSSARY_ATTR in node.properties || "dataGlossaryTerm" in node.properties));
}

interface RunSegment {
	node: Text | Element;
	unit: GlossaryUnit;
}

function applyRunMatches(run: RunSegment[], matches: GlossaryMatch[]): ElementContent[] {
	if (matches.length === 0) return run.map((item) => item.node);
	const out: ElementContent[] = [];
	let cursorUnit = 0;
	let cursorOffset = 0;

	const emitSlice = (
		target: ElementContent[],
		fromUnit: number,
		fromOffset: number,
		toUnit: number,
		toOffset: number,
	) => {
		for (let u = fromUnit; u <= toUnit && u < run.length; u++) {
			const seg = run[u]!;
			const start = u === fromUnit ? fromOffset : 0;
			if (seg.unit.kind === "math") {
				const end = u === toUnit ? toOffset : 1;
				if (start < end) target.push(seg.node);
			} else {
				const textNode = seg.node as Text;
				const end = u === toUnit ? toOffset : textNode.value.length;
				if (end > start) {
					target.push({ type: "text", value: textNode.value.slice(start, end) });
				}
			}
		}
	};

	for (const match of matches) {
		emitSlice(out, cursorUnit, cursorOffset, match.start.unit, match.start.offset);
		const wrapped: ElementContent[] = [];
		emitSlice(wrapped, match.start.unit, match.start.offset, match.end.unit, match.end.offset);
		if (wrapped.length > 0) {
			out.push({
				type: "element",
				tagName: "span",
				properties: { [GLOSSARY_ATTR]: match.entryId },
				children: wrapped,
			});
		}
		cursorUnit = match.end.unit;
		cursorOffset = match.end.offset;
	}

	if (run.length > 0) {
		const lastIdx = run.length - 1;
		const lastSeg = run[lastIdx]!;
		const endOffset = lastSeg.unit.kind === "math" ? 1 : (lastSeg.node as Text).value.length;
		emitSlice(out, cursorUnit, cursorOffset, lastIdx, endOffset);
	}
	return out;
}

function processChildren(parent: Root | Element, matcher: GlossaryMatcher): void {
	const children = parent.children as ElementContent[];
	if (children.length === 0) return;

	const out: ElementContent[] = [];
	let run: RunSegment[] = [];

	const flushRun = () => {
		if (run.length === 0) return;
		const matches = matcher.match(run.map((seg) => seg.unit));
		out.push(...applyRunMatches(run, matches));
		run = [];
	};

	for (const child of children) {
		if (child.type === "text") {
			run.push({ node: child, unit: { kind: "text", text: child.value } });
			continue;
		}
		if (child.type === "element") {
			if (isInlineMath(child)) {
				run.push({ node: child, unit: { kind: "math", tex: inlineMathTex(child) } });
				continue;
			}
			flushRun();
			walk(child, matcher);
			out.push(child);
			continue;
		}
		flushRun();
		out.push(child);
	}
	flushRun();
	parent.children = out;
}

function walk(node: Root | Element, matcher: GlossaryMatcher): void {
	if (node.type === "element") {
		if (SKIP_TAGS.has(node.tagName) || isAlreadyGlossary(node)) return;
		// Skip non-math inline code (`foo_bar`), while allowing inline math
		// (already handled as a run unit in its parent).
		if (node.tagName === "code" && !isInlineMath(node)) return;
		if (hasClass(node, "math-display")) return;
	}
	processChildren(node, matcher);
}

/** Unified rehype plugin attacher: pass `[rehypeGlossary, matcher]`. */
export function rehypeGlossary(matcher?: GlossaryMatcher | null) {
	if (!matcher || matcher.size === 0) return () => {};
	return (tree: Root) => {
		walk(tree, matcher);
	};
}
