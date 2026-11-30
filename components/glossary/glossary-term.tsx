"use client";
/**
 * Fork: living glossary (docs/glossary.md).
 *
 * Inline highlighted term inside rendered Markdown (`data-glossary-term`).
 * Uses a plain `<span>` with `tabIndex={0}` (NOT `<button>` or `role="button"`)
 * so `components/selection-text.ts` keeps the term's text selectable for
 * citations, side questions, and copy.
 *
 * Interaction:
 *  - Teaching / Study Sheets / Side-chat: hover (~150 ms) opens a preview card
 *    that stays open while the pointer is inside it; clicking pins it open.
 *  - Practice / Probe (`spoilerGuard`): hover shows only a subtle pill
 *    "Click to reveal definition"; clicking reveals the card and logs the lookup.
 */
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { MenuShell } from "@/components/menu-shell";
import { useOptionalInteractionLayers } from "@/components/interaction-layers";
import { isInteractionScopeEligible } from "@/components/plugin-input-focus";
import { GlossaryCard } from "./glossary-card";
import { useGlossarySurface } from "./glossary-context";

const HOVER_OPEN_MS = 150;
const HOVER_CLOSE_MS = 180;

export interface GlossaryTermMarkProps {
	entryId: string;
	children: ReactNode;
}

export function GlossaryTermMark({ entryId, children }: GlossaryTermMarkProps) {
	const surface = useGlossarySurface();
	const entry = surface?.byId.get(entryId);
	const controller = useOptionalInteractionLayers();

	const [hoverOpen, setHoverOpen] = useState(false);
	const [pinned, setPinned] = useState(false);
	const [revealed, setRevealed] = useState(false);

	const anchorRef = useRef<HTMLSpanElement>(null);
	const cardRef = useRef<HTMLDivElement>(null);
	const openTimer = useRef<number | null>(null);
	const closeTimer = useRef<number | null>(null);

	const clearTimers = useCallback(() => {
		if (openTimer.current !== null) {
			window.clearTimeout(openTimer.current);
			openTimer.current = null;
		}
		if (closeTimer.current !== null) {
			window.clearTimeout(closeTimer.current);
			closeTimer.current = null;
		}
	}, []);

	useEffect(() => clearTimers, [clearTimers]);

	const closeAll = useCallback(() => {
		clearTimers();
		setHoverOpen(false);
		setPinned(false);
		setRevealed(false);
	}, [clearTimers]);

	// Outside click dismisses a pinned card.
	useEffect(() => {
		if (!pinned) return;
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target;
			if (!(target instanceof Node)) return;
			if (anchorRef.current?.contains(target) || cardRef.current?.contains(target)) return;
			if (!isInteractionScopeEligible(cardRef.current, controller)) return;
			closeAll();
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [pinned, controller, closeAll]);

	if (!surface || !entry || !surface.enabled) {
		return <>{children}</>;
	}

	const spoilerGuard = surface.spoilerGuard;
	const isOpen = pinned || hoverOpen;
	const showDefinition = !spoilerGuard || revealed;

	const scheduleOpen = () => {
		if (closeTimer.current !== null) {
			window.clearTimeout(closeTimer.current);
			closeTimer.current = null;
		}
		if (pinned || hoverOpen) return;
		openTimer.current = window.setTimeout(() => {
			openTimer.current = null;
			setHoverOpen(true);
			if (!spoilerGuard) surface.onLookup?.(entry.id, false);
		}, HOVER_OPEN_MS);
	};

	const scheduleClose = () => {
		if (openTimer.current !== null) {
			window.clearTimeout(openTimer.current);
			openTimer.current = null;
		}
		if (pinned) return;
		closeTimer.current = window.setTimeout(() => {
			closeTimer.current = null;
			setHoverOpen(false);
		}, HOVER_CLOSE_MS);
	};

	const activate = () => {
		// Don't hijack a drag-selection over the term.
		const sel = window.getSelection();
		if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;

		clearTimers();
		if (pinned && showDefinition) {
			closeAll();
			return;
		}
		if (spoilerGuard) {
			setRevealed(true);
			setPinned(true);
			setHoverOpen(false);
			surface.onLookup?.(entry.id, true);
		} else {
			setPinned(true);
			setHoverOpen(false);
			surface.onLookup?.(entry.id, false);
		}
	};

	const onKeyDown = (event: KeyboardEvent<HTMLSpanElement>) => {
		if (event.key === "Enter" || event.key === " ") {
			event.preventDefault();
			activate();
		} else if (event.key === "Escape" && isOpen) {
			event.preventDefault();
			closeAll();
		}
	};

	return (
		<span
			ref={anchorRef}
			tabIndex={0}
			data-glossary-term={entry.id}
			data-glossary-scope={entry.scope}
			data-glossary-pinned={pinned ? "true" : undefined}
			className="lh-glossary-term"
			onMouseEnter={scheduleOpen}
			onMouseLeave={scheduleClose}
			onClick={activate}
			onKeyDown={onKeyDown}
		>
			{children}
			{isOpen && (
				<MenuShell
					anchorRef={anchorRef}
					onClose={() => {
						closeAll();
						return "closed";
					}}
					testid={showDefinition ? "glossary-popover" : "glossary-spoiler-pill"}
					preferredSide="up"
					align="left"
					menuClass={
						showDefinition
							? "w-80 max-w-[min(22rem,calc(100vw-1rem))] rounded-xl border bg-popover p-3 text-popover-foreground shadow-xl"
							: "rounded-lg border bg-popover px-2.5 py-1.5 text-xs text-muted-foreground shadow-lg"
					}
				>
					<div
						ref={cardRef}
						onMouseEnter={() => {
							if (closeTimer.current !== null) {
								window.clearTimeout(closeTimer.current);
								closeTimer.current = null;
							}
						}}
						onMouseLeave={scheduleClose}
						onClick={(event) => event.stopPropagation()}
					>
						{showDefinition ? (
							<GlossaryCard
								entry={entry}
								inSession={Boolean(surface.chatId)}
								ankiEnabled={surface.ankiEnabled}
								onJumpToMessage={surface.onJumpToMessage}
								onAskSideChat={
									surface.onAskSideChat
										? (item) => surface.onAskSideChat?.(item, anchorRef.current)
										: undefined
								}
								onOpenStudySheet={surface.onOpenStudySheet}
								onSendToAnki={surface.onSendToAnki}
								onEdit={surface.onEdit}
								onDelete={surface.onDelete}
								onMute={surface.onMute}
								onClose={closeAll}
							/>
						) : (
							<button
								type="button"
								data-testid="glossary-reveal-button"
								className="cursor-pointer font-medium text-foreground hover:underline"
								onClick={() => {
									clearTimers();
									setRevealed(true);
									setPinned(true);
									setHoverOpen(false);
									surface.onLookup?.(entry.id, true);
								}}
							>
								Click to reveal definition
							</button>
						)}
					</div>
				</MenuShell>
			)}
		</span>
	);
}
