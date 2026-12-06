"use client";
/**
 * Fork: study sheets (docs/study-sheets.md). The graph's right-hand panel:
 * one node's study sheet at a time, with back/forward through the sheets
 * opened, Regenerate (with an optional request), "Generate missing
 * sheets", and a resizable width shared across visits. The graph view owns
 * its state (./study-sheet-state.ts) and portals it beside the canvas, so
 * opening it narrows the graph instead of covering it.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronLeftIcon, ChevronRightIcon, ListChecksIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { messageAnchorId, type GlossaryResolvedEntry, type GraphNode, type StudySheetsOverview, type StudySheetView } from "@/src/core";
// Fork: living glossary (docs/glossary.md).
import { GlossarySurfaceContext, useGlossary, type GlossarySurfaceValue } from "@/components/glossary/glossary-context";
import { STUDY_SHEET_INSTRUCTION_MAX } from "@/src/core";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/hint";
import { INTERACTION_LAYER_Z_BASE } from "@/components/host-dialog";
import { usePopoverDismiss } from "@/components/popover-dismiss";
import { useServerResync } from "@/components/server-events";
import { useCoalescedRefresh } from "@/components/use-coalesced-refresh";
import { SidePanelContext } from "@/components/side-panel-context";
import { clampSidePanelWidth } from "@/components/side-panel-state";
import { fetchStudySheet, generateStudySheet } from "./api";
import { StudySheetBody, type SheetSource } from "./study-sheet-body";
import type { SheetChainView, StudySheetPanelState } from "./study-sheet-state";

/** One node's sheet, kept fresh: read on open, re-read when the server
 *  announces a change to it. A node without a sheet is queued first, once
 *  per node while the graph stays open (imported notes, older nodes). */
function useStudySheetView(nodeId: string | null) {
	const [view, setView] = useState<StudySheetView | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const requested = useRef(new Set<string>());
	const current = useRef(nodeId);
	current.current = nodeId;

	const read = useCallback((id: string) => {
		fetchStudySheet(id).then(
			(next) => {
				if (current.current !== id) return;
				setView(next);
				setError(null);
				if (next.status === "missing" && !requested.current.has(id)) {
					requested.current.add(id);
					void generateStudySheet(id).then((queued) => { if (current.current === id) setView(queued); }).catch(() => {});
				}
			},
			(err: unknown) => { if (current.current === id) setError(err instanceof Error ? err.message : "Could not load the study sheet."); },
		);
	}, []);

	useEffect(() => {
		setView(null);
		setError(null);
		if (nodeId) read(nodeId);
	}, [nodeId, read]);

	const PANEL_EVENTS = useMemo(() => ["study-sheets-changed", "mastery-changed", "questions-changed"] as const, []);
	useCoalescedRefresh(
		PANEL_EVENTS,
		() => {
			const id = current.current;
			if (id) read(id);
		},
		{
			accept: (type, payload) => {
				const id = current.current;
				if (!id) return false;
				if (type === "study-sheets-changed") {
					const nodeTarget = (payload as { nodeId?: string }).nodeId;
					return !nodeTarget || nodeTarget === id;
				}
				return true;
			},
		},
	);
	useServerResync(() => { if (current.current) read(current.current); });

	const generate = useCallback((options: { force?: boolean; instruction?: string } = {}) => {
		const id = current.current;
		if (!id) return;
		setBusy(true);
		generateStudySheet(id, options)
			.then((next) => { if (current.current === id) { setView(next); setError(null); } })
			.catch((err: unknown) => { if (current.current === id) setError(err instanceof Error ? err.message : "Could not start the study sheet."); })
			.finally(() => setBusy(false));
	}, []);

	return { view, error, busy, generate };
}

/** Regenerate, with an optional request for what should change. */
function RegenerateControl({ disabled, onRegenerate }: { disabled: boolean; onRegenerate: (instruction: string) => void }) {
	const [open, setOpen] = useState(false);
	const [instruction, setInstruction] = useState("");
	const rootRef = useRef<HTMLDivElement>(null);
	const panelRef = useRef<HTMLDivElement>(null);
	const close = useCallback(() => setOpen(false), []);
	const layer = usePopoverDismiss(rootRef, open, close, { layerRootRef: panelRef });
	const confirm = () => {
		onRegenerate(instruction.trim());
		setInstruction("");
		setOpen(false);
	};
	return (
		<div ref={rootRef} className="relative">
			<Hint label="Regenerate this sheet" side="bottom">
				<Button type="button" size="icon-xs" variant="ghost" aria-label="Regenerate this sheet" aria-expanded={open} data-testid="study-sheet-regenerate"
					disabled={disabled} onClick={() => setOpen((value) => !value)}>
					<RefreshCwIcon aria-hidden />
				</Button>
			</Hint>
			{open && (
				<div ref={panelRef} data-testid="study-sheet-regenerate-popover" style={{ zIndex: INTERACTION_LAYER_Z_BASE + layer.order }}
					className="absolute right-0 top-full mt-2 flex w-72 max-w-[calc(100vw-1.5rem)] flex-col gap-2 rounded-xl border bg-card p-3 text-xs shadow-lg">
					<label htmlFor="study-sheet-instruction" className="text-muted-foreground">What should change? (optional)</label>
					<textarea
						id="study-sheet-instruction"
						value={instruction}
						maxLength={STUDY_SHEET_INSTRUCTION_MAX}
						autoFocus
						data-testid="study-sheet-instruction"
						placeholder="Simpler, another example with negative numbers…"
						onChange={(event) => setInstruction(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Enter" && !event.shiftKey) {
								event.preventDefault();
								event.stopPropagation();
								confirm();
							}
						}}
						className="lh-input field-sizing-content min-h-16 w-full resize-none rounded-lg border border-border bg-background px-2 py-1.5 text-xs outline-none placeholder:text-muted-foreground focus:border-ring"
					/>
					<div className="flex justify-end gap-1.5">
						<Button type="button" size="xs" variant="ghost" onClick={close}>Cancel</Button>
						<Button type="button" size="xs" data-testid="study-sheet-regenerate-confirm" onClick={confirm}>Regenerate</Button>
					</div>
				</div>
			)}
		</div>
	);
}

export function StudySheetPanel({
	state,
	width,
	node,
	sources,
	chains,
	overview,
	onResize,
	onCommitWidth,
	onBack,
	onForward,
	onClose,
	onOpenNode,
	onPractice,
	onGenerateMissing,
}: {
	state: StudySheetPanelState;
	width: number;
	/** The shown node, from the graph (null: none, or gone). */
	node: GraphNode | null;
	sources: SheetSource[];
	chains: SheetChainView;
	overview: StudySheetsOverview | null;
	onResize: (width: number) => void;
	onCommitWidth: (width: number) => void;
	onBack: () => void;
	onForward: () => void;
	onClose: () => void;
	onOpenNode: (id: string) => void;
	onPractice?: (node: GraphNode) => void;
	onGenerateMissing: () => void;
}) {
	const asideRef = useRef<HTMLElement>(null);
	const [dragging, setDragging] = useState(false);
	const [areaWidth, setAreaWidth] = useState<number | null>(null);
	const { view, error, busy, generate } = useStudySheetView(node?.id ?? null);
	// Fork: living glossary (docs/glossary.md) — highlight terms inside study sheets,
	// prioritizing the sheet's source session when present.
	const sourceChatId = view?.sheet?.sourceChatId;
	const glossary = useGlossary(sourceChatId);
	const jumpToGlossarySession = useCallback((entry: GlossaryResolvedEntry) => {
		if (!entry.chatId || entry.chatDeleted) return;
		const hash = entry.sourceMessageId ? `#${messageAnchorId(entry.sourceMessageId)}` : "";
		window.location.assign(`/chat/${entry.chatId}${hash}`);
	}, []);
	const glossarySurface = useMemo<GlossarySurfaceValue>(() => ({
		enabled: glossary.settings?.enabled ?? true,
		entries: glossary.entries,
		byId: glossary.byId,
		matcher: glossary.matcher,
		spoilerGuard: false,
		ankiEnabled: glossary.ankiEnabled,
		onJumpToMessage: jumpToGlossarySession,
		onOpenStudySheet: onOpenNode,
		onSendToAnki: glossary.sendToAnki,
		onEdit: glossary.editEntry,
		onDelete: glossary.deleteEntry,
	}), [
		glossary.settings?.enabled,
		glossary.entries,
		glossary.byId,
		glossary.matcher,
		glossary.ankiEnabled,
		glossary.sendToAnki,
		glossary.editEntry,
		glossary.deleteEntry,
		jumpToGlossarySession,
		onOpenNode,
	]);

	// The panel never takes more than 60% of the home area.
	useLayoutEffect(() => {
		const area = asideRef.current?.closest<HTMLElement>("[data-study-sheet-area]");
		if (!area) return;
		const measure = () => setAreaWidth(area.getBoundingClientRect().width);
		measure();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(measure);
		observer.observe(area);
		return () => observer.disconnect();
	}, []);
	const shownWidth = areaWidth ? clampSidePanelWidth(width, areaWidth) : width;

	// Scroll back to the top when another sheet opens.
	const bodyRef = useRef<HTMLDivElement>(null);
	useEffect(() => { if (bodyRef.current) bodyRef.current.scrollTop = 0; }, [node?.id]);

	const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
		const aside = asideRef.current;
		const area = aside?.closest<HTMLElement>("[data-study-sheet-area]");
		if (event.button !== 0 || !aside || !area) return;
		event.preventDefault();
		const handle = event.currentTarget;
		const startX = event.clientX;
		const startWidth = aside.getBoundingClientRect().width;
		const total = area.getBoundingClientRect().width;
		let last = startWidth;
		handle.setPointerCapture(event.pointerId);
		setDragging(true);
		const move = (e: PointerEvent) => {
			last = clampSidePanelWidth(startWidth + (startX - e.clientX), total);
			onResize(last);
		};
		const end = () => {
			handle.removeEventListener("pointermove", move);
			handle.removeEventListener("pointerup", end);
			handle.removeEventListener("pointercancel", end);
			setDragging(false);
			onCommitWidth(Math.round(last));
		};
		handle.addEventListener("pointermove", move);
		handle.addEventListener("pointerup", end);
		handle.addEventListener("pointercancel", end);
	};

	const pending = view?.status === "generating" || view?.status === "queued";
	const missing = overview?.missingCount ?? 0;
	return (
		// Cards inside the sheet show no "Open in side panel" control.
		<SidePanelContext.Provider value={null}>
			<aside
				ref={asideRef}
				aria-label="Study sheet"
				data-testid="study-sheet-panel"
				style={{ width: shownWidth }}
				className={cn("lh-no-drag relative flex h-full min-w-[320px] shrink-0 flex-col border-l border-border bg-background", dragging && "select-none")}
			>
				{/* The header shares the home's top band; on Windows and Linux its
				    right end clears the native window buttons (lh-wco-gutter). */}
				<div className="lh-drag lh-wco-gutter flex h-13 shrink-0 select-none items-center gap-1 border-b border-border pl-2">
					<div className="lh-no-drag flex items-center gap-0.5">
						<Hint label="Previous sheet" side="bottom">
							<Button type="button" size="icon-xs" variant="ghost" aria-label="Previous sheet" data-testid="study-sheet-back"
								disabled={state.back.length === 0} onClick={onBack}>
								<ChevronLeftIcon aria-hidden />
							</Button>
						</Hint>
						<Hint label="Next sheet" side="bottom">
							<Button type="button" size="icon-xs" variant="ghost" aria-label="Next sheet" data-testid="study-sheet-forward"
								disabled={state.forward.length === 0} onClick={onForward}>
								<ChevronRightIcon aria-hidden />
							</Button>
						</Hint>
					</div>
					<span className="min-w-0 flex-1 truncate px-1 font-ui text-xs font-medium uppercase tracking-wide text-muted-foreground">Study sheet</span>
					<div className="lh-no-drag flex items-center gap-0.5">
						{missing > 0 && (
							<Hint label={`Generate missing sheets (${missing})`} side="bottom">
								<Button type="button" size="icon-xs" variant="ghost" aria-label={`Generate missing sheets (${missing})`} data-testid="study-sheet-generate-missing"
									onClick={onGenerateMissing}>
									<ListChecksIcon aria-hidden />
								</Button>
							</Hint>
						)}
						<RegenerateControl
							disabled={!node || pending || busy || !view || view.status === "missing"}
							onRegenerate={(instruction) => generate({ force: true, ...(instruction ? { instruction } : {}) })}
						/>
						<Hint label="Close study sheet" action="toggle-side-panel" side="bottom">
							<Button type="button" size="icon-xs" variant="ghost" aria-label="Close study sheet" data-testid="study-sheet-close" onClick={onClose}>
								<XIcon aria-hidden />
							</Button>
						</Hint>
					</div>
				</div>
				{/* After the header in the DOM: the drag band never re-covers it. */}
				<div aria-hidden="true" data-testid="study-sheet-resize" onPointerDown={startResize}
					className="lh-no-drag absolute inset-y-0 -left-1 z-20 w-2 cursor-ew-resize touch-none" />
				<div ref={bodyRef} data-testid="study-sheet-body" className="min-h-0 flex-1 overflow-y-auto">
					{node ? (
						<GlossarySurfaceContext.Provider value={glossarySurface}>
							<StudySheetBody
								node={node}
								sources={sources}
								chains={chains}
								view={view}
								loadError={error}
								busy={busy}
								onGenerate={() => generate({ force: true })}
								onOpenNode={onOpenNode}
								onPractice={onPractice ? () => onPractice(node) : undefined}
							/>
						</GlossarySurfaceContext.Provider>
					) : (
						<p data-testid="study-sheet-empty" className="px-4 py-6 text-sm text-muted-foreground">
							Click a node in the graph to see its study sheet.
						</p>
					)}
				</div>
			</aside>
		</SidePanelContext.Provider>
	);
}
