"use client";
/**
 * The notebook drawer (fork feature, docs/notebook.md): it takes the place of
 * the composer or question above the session's stats row while open. The
 * docks beneath stay mounted, hidden and inert, so no draft, image or
 * question state is lost; closing the notebook brings them back as they were.
 *
 * - The top handle drags the drawer up and down; dragged low enough it
 *   closes. Double-click (or the expand button) switches between the
 *   comfortable and the tall height. The height is remembered.
 * - Notes, Sketch, or both side by side (stacked on narrow windows), on
 *   pages, in this session's notebook or the global one.
 * - Private: nothing reaches the tutor unless "Send to …" puts it in the
 *   field below (the selected text or the page, and the sketch as an image),
 *   or "Ask for a hint" sends the page to the step's side conversation.
 * - A revealed question or a practice problem can be read in the peek strip;
 *   a check still waiting behind its invitation is never shown. A question's
 *   progressive hints open there too, one at a time.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import { CheckIcon, ChevronDownIcon, Columns2Icon, FilePlus2Icon, FileTextIcon, LightbulbIcon, Maximize2Icon, Minimize2Icon, PenLineIcon, PlusIcon, SendIcon, Trash2Icon, XIcon } from "lucide-react";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { takeDroppedImages } from "@/components/attachments/drop-target";
import { appendToUnderlyingPrimaryInput } from "@/components/dictation";
import { useOptionalInteractionLayers } from "@/components/interaction-layers";
import { Hint } from "@/components/ui/hint";
import { cn } from "@/lib/utils";
import {
	clampNotebookHeight,
	isNotebookTall,
	NOTEBOOK_LIMITS,
	notebookHeightBounds,
	shouldDismissNotebookDrag,
	toggledNotebookHeight,
	type NotebookPage,
	type NotebookScope,
	type NotebookViewMode,
} from "@/src/core";
import { QuestionHints, type QuestionHintsState } from "@/components/question-hints";
import { useReadingPrefs } from "@/components/reading/reading-prefs";
import { NotebookNotes } from "./notebook-notes";
import { exportNotebookSketch } from "./notebook-paint";
import { NotebookSketch } from "./notebook-sketch";
import { useNotebookSnapshot, type DeletedNotebookPage, type NotebookStore } from "./notebook-store";

/** One answer option displayed in the notebook's question strip. */
export interface NotebookPeekOption {
	id: string;
	letter?: string;
	label: string;
	/** Ask-only subtext; never populated on graded quizzes. */
	description?: string;
	/** True for UI-authored labels like True/False that should follow the app locale. */
	translatable?: boolean;
	selected: boolean;
	eliminated?: boolean;
	disabled?: boolean;
	correct?: boolean;
	wrongSelected?: boolean;
}

/** Interactive options attached to the notebook's question strip, synced live
 *  with the underlying question without auto-submitting. */
export interface NotebookPeekOptions {
	multiSelect?: boolean;
	items: readonly NotebookPeekOption[];
	onToggle(id: string): void;
	/** Right-click or Shift+click strikes out / restores an option. */
	onEliminate?(id: string): void;
	dontKnow?: {
		selected: boolean;
		disabled?: boolean;
		onToggle(): void;
	};
}

/** What the peek strip may show: a waiting check is never revealed. */
export type NotebookPeek =
	| { kind: "waiting" }
	| {
		kind: "question" | "practice";
		/** Stable identity for the current question/problem (resets options collapse on change). */
		id?: string;
		/** Card label such as "Prediction", "Check", "Probe", "Question" or "Problem". */
		label?: string;
		text: string;
		/** Optional subtitle/instructions below the question stem. */
		details?: string;
		options?: NotebookPeekOptions;
	};

/** The field "Send to …" fills: the one dictation reaches with the notebook closed. */
export interface NotebookSendTarget {
	label: string;
	/** False where the field takes no images (plugin questions and problems). */
	images: boolean;
}

/** Fork: the side question a hint request asks (docs/notebook.md). Shown in
 *  the learner's bubble, so the interface catalog translates it. */
export const NOTEBOOK_HINT_REQUEST = "Can I have a hint on my working?";

/** Fork: what a hint request sends from the notebook (docs/notebook.md): the
 *  sketch as an image and the notes as text, and where the answer anchors. */
export interface NotebookHintRequest {
	anchor: HTMLElement;
	image: File | null;
	notes: string;
}

/** Whether a hint request from this page in this view mode has anything to send. */
export function notebookShowsWork(page: Pick<NotebookPage, "text" | "strokes"> | null, mode: NotebookViewMode): boolean {
	return !!page && ((mode !== "sketch" && !!page.text.trim()) || (mode !== "notes" && page.strokes.length > 0));
}

/** What a hint request takes from a page in a view mode — what is on screen:
 *  the notes (or their selection) outside the sketch view, the sketch outside
 *  the notes view. Null when that is empty. */
export async function notebookHintContent(page: Pick<NotebookPage, "text" | "strokes">, mode: NotebookViewMode, selection = ""): Promise<{ image: File | null; notes: string } | null> {
	const notes = mode !== "sketch" ? (selection || page.text).trim() : "";
	const sketch = mode !== "notes" && page.strokes.length > 0;
	if (!notes && !sketch) return null;
	return { image: sketch ? await exportNotebookSketch(page.strokes) : null, notes };
}

/** Split shows the panes side by side from this drawer width. */
const SPLIT_SIDE_BY_SIDE = 720;
const KEY_STEP = 24;

const SCOPES: { id: NotebookScope; label: string; hint: string }[] = [
	{ id: "session", label: "Session", hint: "This session's notebook" },
	{ id: "global", label: "Global", hint: "One notebook shared by every session" },
];
const MODES: { id: NotebookViewMode; label: string; icon: typeof FileTextIcon }[] = [
	{ id: "notes", label: "Notes", icon: FileTextIcon },
	{ id: "sketch", label: "Sketch", icon: PenLineIcon },
	{ id: "split", label: "Split", icon: Columns2Icon },
];

/** One line of a question for the folded peek strip. */
export function notebookPeekLine(text: string): string {
	return text.replace(/[`*_#>]+/g, "").replace(/\s+/g, " ").trim();
}

/** Compact page title derived from the current question or problem. */
export function notebookQuestionPageTitle(text: string): string {
	const cleaned = notebookPeekLine(text).replace(/\$+/g, "").replace(/\s+/g, " ").trim();
	if (!cleaned) return "Question";
	const max = 36;
	const snippet = cleaned.length > max ? `${cleaned.slice(0, max - 1).trimEnd()}…` : cleaned;
	return `Q · ${snippet}`;
}

export type NotebookOptionsLayout = "grid-4" | "grid-2" | "stack";

/** Chooses a compact grid for short options so the sketch/notes keep room,
 *  falling back to a vertical list whenever options are long or multi-line. */
export function notebookOptionsLayout(items: readonly NotebookPeekOption[], wide: boolean): NotebookOptionsLayout {
	if (items.length === 0) return "stack";
	let maxLen = 0;
	for (const item of items) {
		if (item.description?.trim()) return "stack";
		if (item.label.includes("\n") || item.label.includes("$$") || item.label.includes("```")) return "stack";
		const len = notebookPeekLine(item.label).length;
		if (len > 42) return "stack";
		if (len > maxLen) maxLen = len;
	}
	if (wide && items.length >= 3 && items.length <= 4 && maxLen <= 18) return "grid-4";
	return "grid-2";
}

function renderSelectedSummary(options: NotebookPeekOptions): ReactNode {
	if (options.dontKnow?.selected) return <span>{"I don't know"}</span>;
	const chosen = options.items.filter((item) => item.selected);
	if (chosen.length === 0) return null;
	if (chosen.every((item) => item.letter)) {
		return <span data-lh-i18n="off">{chosen.map((item) => item.letter).join(", ")}</span>;
	}
	if (chosen.length === 1) {
		const single = chosen[0]!;
		const text = notebookPeekLine(single.label);
		return single.translatable ? <span>{text}</span> : <span data-lh-i18n="off">{text}</span>;
	}
	return <span>{`${chosen.length} selected`}</span>;
}

function isTypingTarget(target: EventTarget | null): boolean {
	return target instanceof HTMLElement && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable);
}

function failure(error: unknown, fallback: string): string {
	return error instanceof Error && error.message ? error.message : fallback;
}

export interface NotebookDrawerProps {
	store: NotebookStore;
	/** The transcript's scroller: the column the drawer's height range follows. */
	columnRef: RefObject<HTMLElement | null>;
	onClose(): void;
	peek: NotebookPeek | null;
	sendTarget: NotebookSendTarget | null;
	/** Fork: sends the page to the current step's side conversation and asks
	 *  for a hint; resolves to an error to show, or null. Absent when there is
	 *  no step to ask about. */
	onAskHint?: (request: NotebookHintRequest) => Promise<string | null>;
	/** Fork: the peeked question's progressive hints (docs/rigor.md). */
	hints?: QuestionHintsState | null;
	/** Fork: the stuck nudge (docs/reading-flow.md), shown above the pages. */
	nudge?: ReactNode;
}

export function NotebookDrawer({ store, columnRef, onClose, peek, sendTarget, onAskHint, hints, nudge }: NotebookDrawerProps) {
	const snapshot = useNotebookSnapshot(store);
	const { prefs, status, doc, page } = snapshot;
	const { prefs: readingPrefs } = useReadingPrefs();
	const controller = useOptionalInteractionLayers();
	const rootRef = useRef<HTMLElement>(null);
	const notesRef = useRef<HTMLTextAreaElement>(null);
	const [column, setColumn] = useState(0);
	const [wide, setWide] = useState(false);
	const [drag, setDrag] = useState<number | null>(null);
	const dragRef = useRef<{ pointerId: number; startY: number; startHeight: number; value: number } | null>(null);
	const [preview, setPreview] = useState(false);
	const [peekOpen, setPeekOpen] = useState(true);
	const [optionsOpen, setOptionsOpen] = useState(false);
	const peekKey = peek && peek.kind !== "waiting" ? (peek.id ?? peek.text) : null;
	const prevPeekKey = useRef(peekKey);
	useEffect(() => {
		if (prevPeekKey.current !== peekKey) {
			prevPeekKey.current = peekKey;
			setOptionsOpen(false);
			setPeekOpen(true);
		}
	}, [peekKey]);
	const prevHintsRevealed = useRef(hints?.revealed ?? 0);
	useEffect(() => {
		const next = hints?.revealed ?? 0;
		if (next > prevHintsRevealed.current) setPeekOpen(true);
		prevHintsRevealed.current = next;
	}, [hints?.revealed]);
	const [notice, setNotice] = useState<string | null>(null);
	const [sending, setSending] = useState(false);
	const [asking, setAsking] = useState(false);
	const [renaming, setRenaming] = useState<string | null>(null);
	const [deleted, setDeleted] = useState<DeletedNotebookPage | null>(null);

	// The height range follows the column; the split follows the drawer's width.
	useEffect(() => {
		const columnEl = columnRef.current;
		const root = rootRef.current;
		const measure = () => {
			if (columnEl) setColumn(columnEl.clientHeight);
			if (root) setWide(root.clientWidth >= SPLIT_SIDE_BY_SIDE);
		};
		measure();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(measure);
		if (columnEl) observer.observe(columnEl);
		if (root) observer.observe(root);
		return () => observer.disconnect();
	}, [columnRef]);

	// A short rise on opening, like the dock's own variants.
	useLayoutEffect(() => {
		rootRef.current?.animate?.(
			[{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "translateY(0)" }],
			{ duration: 160, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
		);
	}, []);

	// Open, ready to type.
	const focused = useRef(false);
	useEffect(() => {
		if (focused.current || status !== "ready") return;
		focused.current = true;
		notesRef.current?.focus({ preventScroll: true });
	}, [status]);

	// An undo offer lasts a few seconds.
	useEffect(() => {
		if (!deleted) return;
		const timer = setTimeout(() => setDeleted(null), 8000);
		return () => clearTimeout(timer);
	}, [deleted]);

	const bounds = notebookHeightBounds(column);
	const height = clampNotebookHeight(prefs.height, column);
	const shown = drag ?? height;
	const dismissing = drag !== null && shouldDismissNotebookDrag(drag);
	const tall = isNotebookTall(height, column);

	const onHandleDown = (e: PointerEvent<HTMLDivElement>) => {
		if (e.button !== 0) return;
		dragRef.current = { pointerId: e.pointerId, startY: e.clientY, startHeight: height, value: height };
		e.currentTarget.setPointerCapture?.(e.pointerId);
		e.preventDefault();
		setDrag(height);
	};
	const onHandleMove = (e: PointerEvent<HTMLDivElement>) => {
		const current = dragRef.current;
		if (!current || current.pointerId !== e.pointerId) return;
		current.value = Math.min(bounds.max, Math.max(48, current.startHeight + current.startY - e.clientY));
		setDrag(current.value);
	};
	const onHandleUp = (e: PointerEvent<HTMLDivElement>) => {
		const current = dragRef.current;
		if (!current || current.pointerId !== e.pointerId) return;
		dragRef.current = null;
		e.currentTarget.releasePointerCapture?.(e.pointerId);
		setDrag(null);
		if (shouldDismissNotebookDrag(current.value)) onClose();
		else if (Math.abs(current.value - current.startHeight) > 1) store.setPrefs({ height: bounds.clamp(current.value) });
	};
	const toggleHeight = () => store.setPrefs({ height: toggledNotebookHeight(height, column) });
	const onHandleKey = (e: KeyboardEvent<HTMLDivElement>) => {
		if (e.key === "ArrowUp" || e.key === "ArrowDown") {
			e.preventDefault();
			store.setPrefs({ height: bounds.clamp(height + (e.key === "ArrowUp" ? KEY_STEP : -KEY_STEP)) });
		} else if (e.key === "Enter") {
			e.preventDefault();
			toggleHeight();
		}
	};

	const onRootKeyDown = (e: KeyboardEvent<HTMLElement>) => {
		if (e.nativeEvent.isComposing) return;
		if (e.key === "Escape" && !e.defaultPrevented) {
			// One Esc, one action: inside the notebook it closes the notebook,
			// never a turn or a dictation.
			controller?.claimEscape(e);
			e.preventDefault();
			e.stopPropagation();
			onClose();
			return;
		}
		// Plain Enter outside a field is the notebook's: never the session's
		// "Enter submits" beneath it.
		if (e.key === "Enter" && !isTypingTarget(e.target)) e.stopPropagation();
	};

	const dictate = useCallback((text: string) => { store.appendText(text); }, [store]);

	const mode = prefs.mode;
	const selectionOf = () => {
		const field = notesRef.current;
		if (!page || !field || preview || field.selectionEnd <= field.selectionStart) return "";
		return page.text.slice(field.selectionStart, field.selectionEnd);
	};
	const sendsText = mode !== "sketch" && !!page?.text.trim();
	const sendsSketch = mode !== "notes" && !!page?.strokes.length;
	const sendHint = mode === "notes"
		? "Puts the selected text, or the whole page, in the field below"
		: mode === "sketch"
			? "Puts the sketch, as an image, in the field below"
			: "Puts the text and the sketch in the field below";

	const send = async () => {
		if (!page || !sendTarget || sending || (!sendsText && !sendsSketch)) return;
		const text = sendsText ? (selectionOf() || page.text).trim() : "";
		setSending(true);
		setNotice(null);
		try {
			let imageRefused = false;
			if (sendsSketch) {
				const file = sendTarget.images ? await exportNotebookSketch(page.strokes) : null;
				imageRefused = !file || takeDroppedImages([file]).size === 0;
			}
			if (imageRefused && !text) {
				setNotice("This field can't take images right now.");
				return;
			}
			if (text && !appendToUnderlyingPrimaryInput(text)) {
				setNotice("No field can take the notes right now.");
				return;
			}
			if (imageRefused) {
				setNotice("The notes were sent. This field can't take images right now.");
				return;
			}
			onClose();
		} catch (error) {
			setNotice(failure(error, "The notebook could not be sent."));
		} finally {
			setSending(false);
		}
	};

	// Fork: the hint request (docs/notebook.md). The notebook stays open; the
	// side conversation opens beside it with the request already sent.
	const askHint = async (anchor: HTMLElement) => {
		if (!page || !onAskHint || asking || (!sendsText && !sendsSketch)) return;
		setAsking(true);
		setNotice(null);
		try {
			const content = await notebookHintContent(page, mode, selectionOf());
			if (!content) return;
			const error = await onAskHint({ anchor, ...content });
			if (error) setNotice(error);
		} catch (error) {
			setNotice(failure(error, "The hint request could not be sent."));
		} finally {
			setAsking(false);
		}
	};

	const deletePage = (id: string) => {
		const removed = store.deletePage(id);
		if (removed) setDeleted(removed);
	};

	const notes = page && (
		<NotebookNotes
			text={page.text}
			preview={preview}
			onPreview={setPreview}
			onChange={(text) => store.setText(text)}
			onDictate={dictate}
			dictationClaim={status === "ready"}
			inputRef={notesRef}
		/>
	);
	const sketch = page && (
		<NotebookSketch
			pageId={page.id}
			strokes={page.strokes}
			pan={page.pan}
			prefs={prefs}
			canUndo={snapshot.canUndo}
			canRedo={snapshot.canRedo}
			onPrefs={(patch) => store.setPrefs(patch)}
			onPan={(pan) => store.setPan(pan)}
			onCommit={(strokes) => store.commitStrokes(strokes)}
			onUndo={() => store.undo()}
			onRedo={() => store.redo()}
			onClear={() => store.clearSketch()}
			calcBlocksGuide={readingPrefs.calcBlocksGuide}
		/>
	);

	return (
		<section
			ref={rootRef}
			data-testid="notebook-drawer"
			data-notebook-mode={mode}
			aria-label="Notebook"
			onKeyDown={onRootKeyDown}
			style={{ height: shown }}
			className={cn(
				"pointer-events-auto relative flex flex-col overflow-hidden rounded-2xl border bg-card text-card-foreground shadow-lg",
				drag === null && "transition-[height] duration-200 ease-out",
				dismissing && "opacity-60",
			)}
		>
			<div
				role="separator"
				aria-orientation="horizontal"
				aria-label="Resize the notebook"
				aria-valuemin={bounds.min}
				aria-valuemax={bounds.max}
				aria-valuenow={Math.round(shown)}
				tabIndex={0}
				data-testid="notebook-handle"
				onPointerDown={onHandleDown}
				onPointerMove={onHandleMove}
				onPointerUp={onHandleUp}
				onPointerCancel={onHandleUp}
				onDoubleClick={toggleHeight}
				onKeyDown={onHandleKey}
				className="group flex h-3 shrink-0 cursor-ns-resize touch-none items-center justify-center outline-none"
			>
				<span className="h-1 w-10 rounded-full bg-border transition-colors group-hover:bg-muted-foreground/50 group-focus-visible:bg-primary" />
			</div>
			<header className="flex shrink-0 flex-wrap items-center gap-1.5 px-2 pb-1">
				<div role="group" aria-label="Which notebook" className="flex items-center rounded-md bg-muted/40 p-0.5 text-xs">
					{SCOPES.map((scope) => (
						<Hint key={scope.id} label={scope.hint} side="top">
							<button
								type="button"
								aria-pressed={prefs.scope === scope.id}
								data-testid={`notebook-scope-${scope.id}`}
								onClick={() => store.setPrefs({ scope: scope.id })}
								className={cn("h-5 rounded px-1.5 transition-colors",
									prefs.scope === scope.id ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}
							>
								{scope.label}
							</button>
						</Hint>
					))}
				</div>
				<div role="group" aria-label="Notebook view" className="flex items-center rounded-md bg-muted/40 p-0.5 text-xs">
					{MODES.map(({ id, label, icon: Icon }) => (
						<button
							key={id}
							type="button"
							aria-pressed={mode === id}
							data-testid={`notebook-mode-${id}`}
							onClick={() => store.setPrefs({ mode: id })}
							className={cn("flex h-5 items-center gap-1 rounded px-1.5 transition-colors",
								mode === id ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}
						>
							<Icon className="size-3" />
							{label}
						</button>
					))}
				</div>
				<span className="flex-1" />
				<span data-testid="notebook-save" role="status" title={snapshot.saveError ?? undefined} className="text-xs text-muted-foreground/70">
					{snapshot.save === "saving" ? "Saving…" : snapshot.save === "error" ? "Not saved yet, trying again" : snapshot.save === "saved" ? "Saved" : ""}
				</span>
				{onAskHint && (
					<Hint label="Sends this page to the step's side conversation and asks for a hint, never the answer" side="top">
						<button
							type="button"
							data-testid="notebook-ask-hint"
							disabled={asking || status !== "ready" || (!sendsText && !sendsSketch)}
							onClick={(event) => { void askHint(event.currentTarget); }}
							className="flex h-6 items-center gap-1 rounded-md border border-border/60 px-2 text-xs text-muted-foreground transition-colors hover:border-border hover:text-foreground disabled:opacity-40"
						>
							<LightbulbIcon className="size-3" />
							Ask for a hint
						</button>
					</Hint>
				)}
				{sendTarget && (
					<Hint label={sendHint} side="top">
						<button
							type="button"
							data-testid="notebook-send"
							disabled={sending || status !== "ready" || (!sendsText && !sendsSketch)}
							onClick={() => { void send(); }}
							className="flex h-6 items-center gap-1 rounded-md border border-border/60 px-2 text-xs text-muted-foreground transition-colors hover:border-border hover:text-foreground disabled:opacity-40"
						>
							<SendIcon className="size-3" />
							{sendTarget.label}
						</button>
					</Hint>
				)}
				<Hint label={tall ? "Restore the height" : "Expand the notebook"} side="top">
					<button
						type="button"
						aria-label={tall ? "Restore the height" : "Expand the notebook"}
						data-testid="notebook-expand"
						onClick={toggleHeight}
						className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
					>
						{tall ? <Minimize2Icon className="size-3.5" /> : <Maximize2Icon className="size-3.5" />}
					</button>
				</Hint>
				<Hint label="Close the notebook" action="toggle-notebook" side="top">
					<button
						type="button"
						aria-label="Close the notebook"
						data-testid="notebook-close"
						onClick={onClose}
						className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
					>
						<XIcon className="size-3.5" />
					</button>
				</Hint>
			</header>
			{doc && page && (
				<div role="tablist" aria-label="Pages" className="flex shrink-0 items-center gap-1 overflow-x-auto px-2 pb-1 text-xs">
					{doc.pages.map((candidate, index) => {
						const active = candidate.id === page.id;
						if (renaming === candidate.id) {
							return (
								<input
									key={candidate.id}
									autoFocus
									aria-label="Page name"
									data-testid="notebook-page-rename"
									defaultValue={candidate.title}
									placeholder={`Page ${index + 1}`}
									maxLength={60}
									onBlur={(e) => { store.renamePage(candidate.id, e.currentTarget.value); setRenaming(null); }}
									onKeyDown={(e) => {
										if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); e.currentTarget.blur(); }
										else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setRenaming(null); }
									}}
									className="h-6 w-28 rounded-md border border-primary/50 bg-background px-1.5 text-xs outline-none"
								/>
							);
						}
						return (
							<Hint key={candidate.id} label="Double-click to rename" side="top">
								<button
									type="button"
									role="tab"
									aria-selected={active}
									data-testid={`notebook-page-${index}`}
									onClick={() => store.selectPage(candidate.id)}
									onDoubleClick={() => setRenaming(candidate.id)}
									className={cn("h-6 max-w-40 shrink-0 truncate rounded-md px-2 transition-colors",
										active ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground")}
								>
									{candidate.title ? <span data-lh-i18n="off">{candidate.title}</span> : `Page ${index + 1}`}
								</button>
							</Hint>
						);
					})}
					<Hint label="New page" side="top">
						<button
							type="button"
							aria-label="New page"
							data-testid="notebook-add-page"
							onClick={() => store.addPage()}
							className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
						>
							<PlusIcon className="size-3.5" />
						</button>
					</Hint>
					{doc.pages.length > 1 && (
						<Hint label="Delete this page" side="top">
							<button
								type="button"
								aria-label="Delete this page"
								data-testid="notebook-delete-page"
								onClick={() => deletePage(page.id)}
								className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent/60 hover:text-destructive"
							>
								<Trash2Icon className="size-3.5" />
							</button>
						</Hint>
					)}
					{deleted && (
						<span className="ml-1 flex shrink-0 items-center gap-1 text-muted-foreground" role="status">
							Page deleted.
							<button
								type="button"
								data-testid="notebook-undo-delete"
								onClick={() => { store.restorePage(deleted); setDeleted(null); }}
								className="underline underline-offset-2 hover:text-foreground"
							>
								Undo
							</button>
						</span>
					)}
				</div>
			)}
			{peek?.kind === "waiting" ? (
				<div data-testid="notebook-peek-waiting" className="flex shrink-0 items-center gap-2 border-t border-border/60 px-3 py-1 text-xs text-muted-foreground">
					<span aria-hidden className="size-1.5 rounded-full bg-primary" />
					<span>A check is waiting below.</span>
					<button type="button" onClick={onClose} className="underline underline-offset-2 hover:text-foreground">
						Back to the check
					</button>
				</div>
			) : peek ? (() => {
				const peekOptions = peek.options && peek.options.items.length > 0 ? peek.options : null;
				const selectionSummary = peekOptions ? renderSelectedSummary(peekOptions) : null;
				const optionsLayout = peekOptions ? notebookOptionsLayout(peekOptions.items, wide) : "stack";
				const allOptionsDisabled = peekOptions ? peekOptions.items.every((item) => item.disabled) : false;
				return (
					<div data-testid="notebook-peek" className="shrink-0 border-t border-border/60 bg-muted/20 px-3 py-1.5">
						<div className="flex min-w-0 items-center gap-2 text-xs">
							<span className="shrink-0 font-medium uppercase tracking-wide text-muted-foreground">
								{peek.label ?? (peek.kind === "practice" ? "Problem" : "Question")}
							</span>
							{peekOptions?.multiSelect && peekOpen && (
								<span className="shrink-0 text-[11px] text-muted-foreground/80">· select all that apply</span>
							)}
							{!peekOpen ? (
								<button
									type="button"
									onClick={() => setPeekOpen(true)}
									data-lh-i18n="off"
									className="min-w-0 flex-1 truncate text-left text-foreground/80 transition-colors hover:text-foreground"
								>
									{notebookPeekLine(peek.text)}
								</button>
							) : (
								<span className="flex-1" />
							)}
							{readingPrefs.calcBlocksGuide && doc && doc.pages.length < NOTEBOOK_LIMITS.pages && (
								<Hint label="Create a clean page named for this question" side="top">
									<button
										type="button"
										data-testid="notebook-new-question-page"
										onClick={() => store.addPage(notebookQuestionPageTitle(peek.text))}
										className="flex h-5 shrink-0 items-center gap-1 rounded-md border border-border/70 bg-card/60 px-2 text-xs text-muted-foreground transition-colors hover:border-border hover:text-foreground"
									>
										<FilePlus2Icon className="size-3 shrink-0" />
										<span>New page for this question</span>
									</button>
								</Hint>
							)}
							{peekOptions && (
								<button
									type="button"
									aria-expanded={optionsOpen}
									data-testid="notebook-options-toggle"
									onClick={() => setOptionsOpen((open) => !open)}
									className={cn(
										"flex h-5 shrink-0 items-center gap-1.5 rounded-md border px-2 text-xs transition-colors",
										optionsOpen
											? "border-primary/50 bg-accent text-foreground"
											: selectionSummary
												? "border-primary/40 bg-primary/10 text-foreground hover:border-primary/60"
												: "border-border/70 bg-card/60 text-muted-foreground hover:border-border hover:text-foreground",
									)}
								>
									<span>{`Options (${peekOptions.items.length})`}</span>
									{selectionSummary && (
										<>
											<span aria-hidden className="text-muted-foreground/60">·</span>
											<span data-testid="notebook-options-selected" className="max-w-28 truncate font-medium text-primary">
												{selectionSummary}
											</span>
										</>
									)}
									<ChevronDownIcon className={cn("size-3 shrink-0 text-muted-foreground transition-transform", optionsOpen && "rotate-180")} />
								</button>
							)}
							<Hint label={peekOpen ? "Collapse question" : "Expand question"} side="top">
								<button
									type="button"
									aria-expanded={peekOpen}
									aria-label={peekOpen ? "Collapse question" : "Expand question"}
									data-testid="notebook-peek-toggle"
									onClick={() => setPeekOpen((open) => !open)}
									className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
								>
									<ChevronDownIcon className={cn("size-3.5 transition-transform", peekOpen && "rotate-180")} />
								</button>
							</Hint>
						</div>
						{peekOpen && (
							<div data-testid="notebook-peek-body" className="max-h-36 overflow-y-auto pt-1 text-sm">
								<div className="font-medium leading-snug text-foreground">
									<ToolContentResponse>{peek.text}</ToolContentResponse>
								</div>
								{peek.details && (
									<div className="mt-1 text-xs text-muted-foreground">
										<ToolContentResponse>{peek.details}</ToolContentResponse>
									</div>
								)}
							</div>
						)}
						{optionsOpen && peekOptions && (
							<div data-testid="notebook-options" data-options-layout={optionsLayout} className="mt-1.5 border-t border-border/50 pt-1.5">
								<div
									role={peekOptions.multiSelect ? "group" : "radiogroup"}
									aria-label="Options"
									className={cn(
										"max-h-40 overflow-y-auto",
										optionsLayout === "grid-4"
											? "grid grid-cols-4 gap-1.5"
											: optionsLayout === "grid-2"
												? "grid grid-cols-1 gap-1.5 sm:grid-cols-2"
												: "flex flex-col gap-1.5",
									)}
								>
									{peekOptions.items.map((opt) => {
										const struck = Boolean(opt.eliminated);
										return (
											<button
												key={opt.id}
												type="button"
												role={peekOptions.multiSelect ? "checkbox" : "radio"}
												aria-checked={opt.selected}
												aria-disabled={opt.disabled || struck || undefined}
												data-testid="notebook-option"
												data-option-id={opt.id}
												data-eliminated={struck ? "true" : undefined}
												disabled={opt.disabled}
												onClick={(event) => {
													if (opt.disabled) return;
													if (event.shiftKey && peekOptions.onEliminate) {
														event.preventDefault();
														peekOptions.onEliminate(opt.id);
														return;
													}
													if (struck) return;
													peekOptions.onToggle(opt.id);
												}}
												onContextMenu={(event) => {
													if (opt.disabled || !peekOptions.onEliminate) return;
													event.preventDefault();
													peekOptions.onEliminate(opt.id);
												}}
												className={cn(
													"flex min-w-0 items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left text-sm transition-colors disabled:cursor-default",
													opt.correct
														? "border-[color:var(--lh-success)] bg-[color:var(--lh-success)]/10"
														: opt.wrongSelected
															? "border-destructive bg-destructive/10"
															: opt.selected
																? "border-primary bg-accent"
																: "border-border/70 bg-card/50",
													!opt.disabled && !opt.selected && !struck && "hover:border-border hover:bg-accent/50",
													struck && !opt.selected && "opacity-60",
												)}
											>
												<span
													aria-hidden
													className={cn(
														"flex size-4 shrink-0 items-center justify-center border",
														peekOptions.multiSelect ? "rounded-sm" : "rounded-full",
														opt.correct
															? "border-[color:var(--lh-success)] bg-[color:var(--lh-success)] text-background"
															: opt.wrongSelected
																? "border-destructive bg-destructive text-destructive-foreground"
																: opt.selected
																	? "border-primary bg-primary text-primary-foreground"
																	: "border-muted-foreground/40",
													)}
												>
													{opt.letter ? (
														<span data-option-letter={opt.letter} className={cn("text-[0.625rem] font-medium leading-none", !opt.selected && !opt.correct && !opt.wrongSelected && "text-muted-foreground/80")}>
															{opt.letter}
														</span>
													) : opt.selected ? (
														<span className={cn(peekOptions.multiSelect ? "text-xs leading-none" : "size-1.5 rounded-full bg-current")}>
															{peekOptions.multiSelect ? "✓" : ""}
														</span>
													) : null}
												</span>
												<span className={cn("min-w-0 flex-1", struck && "text-muted-foreground line-through")}>
													{opt.translatable ? (
														<span className="font-medium">{opt.label}</span>
													) : (
														<ToolContentResponse>{opt.label}</ToolContentResponse>
													)}
													{opt.description && (
														<ToolContentResponse className="lh-prose block text-xs text-muted-foreground">
															{opt.description}
														</ToolContentResponse>
													)}
												</span>
												{opt.correct && <CheckIcon aria-label="Right answer" className="size-3.5 shrink-0 text-[color:var(--lh-success)]" />}
												{opt.wrongSelected && <XIcon aria-label="Your answer" className="size-3.5 shrink-0 text-destructive" />}
											</button>
										);
									})}
								</div>
								{(peekOptions.dontKnow || (peekOptions.onEliminate && !allOptionsDisabled)) && (
									<div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-xs">
										{peekOptions.dontKnow ? (
											<button
												type="button"
												data-testid="notebook-option-dont-know"
												aria-pressed={peekOptions.dontKnow.selected}
												disabled={peekOptions.dontKnow.disabled}
												onClick={peekOptions.dontKnow.onToggle}
												className={cn(
													"flex items-center gap-1.5 rounded-md border border-dashed px-2 py-1 text-xs transition-colors disabled:opacity-50",
													peekOptions.dontKnow.selected
														? "border-primary bg-accent text-foreground"
														: "border-border/70 text-muted-foreground hover:border-border hover:text-foreground",
												)}
											>
												<span
													aria-hidden
													className={cn(
														"flex size-3.5 shrink-0 items-center justify-center rounded-full border",
														peekOptions.dontKnow.selected ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/40",
													)}
												>
													{peekOptions.dontKnow.selected && <span className="size-1 rounded-full bg-current" />}
												</span>
												<span>{"I don't know"}</span>
											</button>
										) : <span />}
										{peekOptions.onEliminate && !allOptionsDisabled && (
											<span className="text-[11px] text-muted-foreground/75">
												Shift+click or right-click strikes out
											</span>
										)}
									</div>
								)}
							</div>
						)}
						{/* Fork: the question's progressive hints (docs/rigor.md). Opening
						    one unfolds the strip, so the hint shows under its question. */}
						{peek.kind === "question" && hints && hints.items.length > 0 && (
							<QuestionHints
								{...hints}
								onReveal={() => { setPeekOpen(true); hints.onReveal(); }}
								className="pt-1"
								shown={peekOpen}
								testId="notebook-hints"
							/>
						)}
					</div>
				);
			})() : null}
			{nudge && <div className="shrink-0 border-t border-border/60 px-3 py-1">{nudge}</div>}
			{notice && (
				<p role="alert" className="shrink-0 border-t border-border/60 px-3 py-1 text-xs text-destructive">{notice}</p>
			)}
			<div className="min-h-0 flex-1 border-t border-border/60">
				{status === "error" ? (
					<div className="flex h-full flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
						<p>{snapshot.error}</p>
						<button type="button" onClick={() => store.retry()} className="rounded-md border px-2 py-1 text-xs hover:text-foreground">Try again</button>
					</div>
				) : status !== "ready" || !page ? (
					<p className="flex h-full items-center justify-center text-sm text-muted-foreground">Opening the notebook…</p>
				) : mode === "notes" ? (
					notes
				) : mode === "sketch" ? (
					sketch
				) : (
					<div data-testid="notebook-split" className={cn("grid h-full min-h-0", wide ? "grid-cols-2 divide-x divide-border/60" : "grid-rows-2 divide-y divide-border/60")}>
						<div className="min-h-0 min-w-0">{notes}</div>
						<div className="min-h-0 min-w-0">{sketch}</div>
					</div>
				)}
			</div>
		</section>
	);
}
