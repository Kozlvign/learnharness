"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { Streamdown, type ExtraProps, type PluginConfig } from "streamdown";
import { streamdownPlugins } from "@/components/ai-elements/message";
import { MarkdownStrong } from "@/components/md-blocks";
import { cn } from "@/lib/utils";
import { repairMathForDisplay, transformMathDelimiters } from "@/src/core";

// Transform the renderer's parsed Markdown, not a whitespace-flattened source:
// flattening first destroys code fences and significant spaces in inline code.
// These are parser-owned nodes; the question/answer source is never modified.
type PreviewNode = {
	type: string;
	value?: string;
	children?: PreviewNode[];
	alt?: string | null;
	url?: string;
	data?: { hName: string; hProperties: Record<string, unknown>; hChildren?: PreviewNode[] };
};
// Carry link labels through the shared sanitizer without relaxing its schema.
// The local span renderer consumes this marker; it never becomes a tooltip.
const linkLabelMarker = "lh-question-preview-link";
const cutMarker = "lh-question-preview-cut";

// Display math as the inline math node remark-math itself would build, so the
// math plugin typesets it in text style inside the line.
function inlineMath(value: string): PreviewNode {
	return {
		type: "inlineMath", value,
		data: { hName: "code", hProperties: { className: ["language-math", "math-inline"] }, hChildren: [{ type: "text", value }] },
	};
}

function remarkQuestionPreviewPrefix({ cutBeforeMath, snippet = false }: {
	cutBeforeMath: number | null;
	/** Fork: question bank (docs/questions-and-mastery.md). A list row keeps
	 *  the whole statement: display math goes inline, code blocks and images
	 *  become [code] and [image]. The dock's prefix stops at the first block. */
	snippet?: boolean;
}) {
	return (tree: { children: PreviewNode[] }) => {
		let stopped = false;
		let mathIndex = 0;
		const prefix = (nodes: PreviewNode[]): PreviewNode[] => {
			const out: PreviewNode[] = [];
			for (const node of nodes) {
				if (stopped) break;
				switch (node.type) {
					case "code":
						if (snippet) out.push({ type: "text", value: "[code] " });
						else stopped = true;
						break;
					case "math":
						if (snippet) out.push(inlineMath(node.value ?? ""), { type: "text", value: " " });
						else stopped = true;
						break;
					case "text":
						out.push({ ...node, value: node.value?.replace(/\s+/g, " ") });
						break;
					case "inlineCode":
						out.push(node);
						break;
					case "inlineMath":
						if (cutBeforeMath !== null && mathIndex++ >= cutBeforeMath) stopped = true;
						else out.push(node);
						break;
					case "emphasis":
					case "strong":
					case "delete":
						out.push({ ...node, children: prefix(node.children ?? []) });
						break;
					case "link":
					case "linkReference":
						// Retain link styling/labels, not navigation or safety dialogs.
						out.push({
							type: "link", url: "", children: prefix(node.children ?? []),
							data: { hName: "span", hProperties: { title: linkLabelMarker, href: undefined } },
						});
						break;
					case "image":
					case "imageReference":
						out.push({ type: "text", value: snippet ? "[image]" : node.alt ?? "" });
						break;
					case "break":
						out.push({ type: "text", value: " " });
						break;
					case "html":
					case "definition":
						break;
					default:
						if (node.children) {
							const content = prefix(node.children);
							if (content.length) out.push(...content, { type: "text", value: " " });
						}
				}
			}
			return out;
		};
		const children = prefix(tree.children);
		tree.children = [{
			type: "paragraph", children,
			data: { hName: "p", hProperties: { title: stopped ? cutMarker : "" } },
		}];
	};
}

const previewComponents = {
	p: ({ children, title }: ComponentProps<"p"> & ExtraProps) => <span data-preview-cut={title === cutMarker}>{children}</span>,
	span: ({ children, title, node: _node, ...props }: ComponentProps<"span"> & ExtraProps) => title === linkLabelMarker
		? <span className="text-primary underline underline-offset-4">{children}</span>
		: <span title={title} {...props}>{children}</span>,
	code: ({ children }: ComponentProps<"code"> & ExtraProps) => (
		<code data-streamdown="inline-code" className="inline-block align-middle whitespace-pre rounded px-1.5 py-0.5 font-mono leading-none">{children}</code>
	),
	strong: MarkdownStrong,
};

/** A single inert line inside the dock's expand button. No block renderers,
 * media, links, copy buttons or streaming block splitting belong in a teaser. */
export function QuestionPreview({ children, multiline = false }: {
	children: string;
	/** Fork: reading flow (docs/reading-flow.md). Up to three wrapped lines
	 *  instead of one measured line: the waiting check's invitation shows
	 *  what the question asks, so the learner can read the lesson looking
	 *  for it. */
	multiline?: boolean;
}) {
	if (multiline) return <MultilineQuestionPreview source={children} />;
	// A new question must be measured in full, independently of the old cutoff.
	return <MeasuredQuestionPreview key={children} source={children} />;
}

/** Fork: question bank (docs/questions-and-mastery.md). A statement in a list
 * row (the bank, a run's report, the Atlas panel), math typeset, clamped to
 * `lines` lines. Unlike the dock's preview it keeps going past display math
 * (shown inline) and code blocks or images ([code], [image]). */
export function QuestionSnippet({ children, lines }: { children: string; lines: 1 | 2 }) {
	return (
		<span data-question-snippet className="block min-w-0">
			<ClampedPreview source={children} plugins={snippetPluginConfig()} clamp={lines === 1 ? "line-clamp-1" : "line-clamp-2"} />
		</span>
	);
}

// Fork: reading flow (docs/reading-flow.md). The same inline prefix as the
// one-line teaser (it stops at a code block or display math), wrapped and
// clamped to three lines by CSS: nothing to measure. Built on first use:
// the message module (streamdownPlugins) may still be loading at import time.
let multilinePlugins: PluginConfig | null = null;
function multilinePluginConfig(): PluginConfig {
	multilinePlugins ??= prefixPluginConfig({ cutBeforeMath: null });
	return multilinePlugins;
}

let snippetPlugins: PluginConfig | null = null;
function snippetPluginConfig(): PluginConfig {
	snippetPlugins ??= prefixPluginConfig({ cutBeforeMath: null, snippet: true });
	return snippetPlugins;
}

function prefixPluginConfig(options: Parameters<typeof remarkQuestionPreviewPrefix>[0]): PluginConfig {
	return {
		cjk: {
			...streamdownPlugins.cjk!,
			remarkPluginsAfter: [...streamdownPlugins.cjk!.remarkPluginsAfter, [remarkQuestionPreviewPrefix, options]],
		},
		math: streamdownPlugins.math,
	} satisfies PluginConfig;
}

function MultilineQuestionPreview({ source }: { source: string }) {
	return (
		<span data-question-preview data-multiline="" className="block min-w-0">
			<ClampedPreview source={source} plugins={multilinePluginConfig()} clamp="line-clamp-3" />
		</span>
	);
}

function ClampedPreview({ source, plugins, clamp }: { source: string; plugins: PluginConfig; clamp: string }) {
	return (
		<Streamdown
			mode="static"
			plugins={plugins}
			components={previewComponents}
			controls={false}
			skipHtml
			className={cn("lh-prose min-w-0 break-words text-[length:inherit]! leading-snug! [&_.katex]:max-w-full", clamp)}
		>
			{transformMathDelimiters(repairMathForDisplay(source))}
		</Streamdown>
	);
}

function MeasuredQuestionPreview({ source }: { source: string }) {
	const slotRef = useRef<HTMLSpanElement>(null);
	const [fit, setFit] = useState({ cutBeforeMath: Infinity, ready: false, truncated: false });
	const previewPlugins = useMemo(() => ({
		cjk: {
			...streamdownPlugins.cjk!,
			// Streamdown caches processors by plugin name + serialized options,
			// not closure identity. Keep the cutoff in explicit plugin options.
			remarkPluginsAfter: [...streamdownPlugins.cjk!.remarkPluginsAfter, [remarkQuestionPreviewPrefix, {
				cutBeforeMath: Number.isFinite(fit.cutBeforeMath) ? fit.cutBeforeMath : null,
			}]],
		},
		math: streamdownPlugins.math,
	} satisfies PluginConfig), [fit.cutBeforeMath]);

	useLayoutEffect(() => {
		if (fit.ready || !slotRef.current) return;
		const slot = slotRef.current;
		const box = slot.getBoundingClientRect();
		const height = box.height;
		if (height <= 0) return; // Hidden/unlaid-out dock: measure when it gains size.
		// Include KaTeX error fallbacks so their indexes still match inlineMath AST
		// nodes. Measure actual typesetting, not a list of guessed TeX commands.
		const math = [...slot.querySelectorAll<HTMLElement>(".katex, .katex-error")];
		const tall = math.findIndex((node) => node.getBoundingClientRect().height > height);
		const content = slot.querySelector<HTMLElement>(".lh-prose");
		// Nested math can hide overflow from the line's scrollWidth. Compare
		// against the remaining SLOT, not its intrinsic box: small font overhangs
		// inside an otherwise roomy line must not produce spurious dots.
		const overflows = (node: HTMLElement) => node.scrollWidth > Math.ceil(box.right - node.getBoundingClientRect().left);
		const truncated = tall >= 0 || !!slot.querySelector('[data-preview-cut="true"]') ||
			!!(content && overflows(content)) || math.some(overflows);
		setFit({ cutBeforeMath: tall < 0 ? Infinity : tall, ready: true, truncated });
	}, [fit]);

	useEffect(() => {
		const slot = slotRef.current;
		if (!slot) return;
		const reset = () => setFit({ cutBeforeMath: Infinity, ready: false, truncated: false });
		let previous = slot.getBoundingClientRect();
		const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => {
			const next = slot.getBoundingClientRect();
			if (next.width !== previous.width || next.height !== previous.height) {
				previous = next;
				reset();
			}
		});
		observer?.observe(slot);
		const fonts = slot.ownerDocument.fonts;
		fonts?.addEventListener("loadingdone", reset);
		return () => {
			observer?.disconnect();
			fonts?.removeEventListener("loadingdone", reset);
		};
	}, []);

	// One compact, math-friendly line, reserved even for an empty teaser. The
	// absolute content cannot grow the slot. Zero KaTeX leading removes only
	// extra line-box space: its own struts retain the full, unscaled glyph height.
	return (
		<span
			ref={slotRef}
			data-question-preview
			data-ready={fit.ready}
			className="relative block h-[1.6em] min-w-0 overflow-hidden"
			style={{ visibility: fit.ready ? "visible" : "hidden" }}
		>
			<span data-preview-line className="absolute inset-x-0 top-1/2 flex min-w-0 -translate-y-1/2 items-center overflow-hidden">
				<Streamdown
					mode="static"
					plugins={previewPlugins}
					components={previewComponents}
					controls={false}
					skipHtml
					className="lh-prose w-max min-w-0 max-w-full shrink overflow-hidden whitespace-nowrap text-[length:inherit]! leading-[inherit]! [&_.katex]:inline-block [&_.katex]:max-w-full [&_.katex]:overflow-hidden [&_.katex]:align-middle [&_.katex]:leading-[0]!"
				>
					{transformMathDelimiters(repairMathForDisplay(source))}
				</Streamdown>
				{fit.truncated && <span data-preview-ellipsis className="shrink-0">...</span>}
			</span>
		</span>
	);
}
