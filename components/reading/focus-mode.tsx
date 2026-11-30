"use client";
/**
 * Block focus mode (fork feature, docs/reading-flow.md): the latest tutor
 * message reads one block at a time — a paragraph, a list, a callout, a
 * collapsed block, a diagram, a worked example. The current block keeps
 * full ink with a quiet bar at its left; the others fade back (app/globals.css).
 *
 * - ↓ or J moves to the next block, ↑ or K back, outside text fields and
 *   while no question is open (an open question owns the arrows); a click
 *   on a faded block moves there. Past the last block, a check waiting
 *   behind "Check your understanding" glows once.
 * - The top bar's button and Mod+Shift+O toggle it; Settings → Reading →
 *   "Start sessions in block focus mode" decides how sessions open.
 * - Off, nothing in the transcript changes: the attributes are removed.
 *
 * The blocks are found in the DOM (the transcript is the source), and a
 * MutationObserver keeps them current while the message streams.
 */
import { useEffect, useRef, useSyncExternalStore } from "react";
import { kbdEventForAction } from "@/src/core";
import { useOptionalInteractionLayers } from "@/components/interaction-layers";
import { isInteractionScopeEligible } from "@/components/plugin-input-focus";
import { useReadingPrefs } from "./reading-prefs";

// ─── the session's on/off ─────────────────────────────────────────────────────

type FocusState = { chatId: string | null; active: boolean };
let focusState: FocusState = { chatId: null, active: false };
type NavState = { index: number; total: number };
let navState: NavState = { index: 0, total: 0 };
const listeners = new Set<() => void>();

function emit() {
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => { listeners.delete(listener); };
}

const SERVER_FOCUS: FocusState = { chatId: null, active: false };
const SERVER_NAV: NavState = { index: 0, total: 0 };

/** Test seam. */
export function resetFocusModeForTests() {
	focusState = { chatId: null, active: false };
	navState = { index: 0, total: 0 };
	mover = null;
	emit();
}

/** On or off for this session: the session's own toggle, else how sessions start. */
export function useFocusMode(chatId: string) {
	const state = useSyncExternalStore(subscribe, () => focusState, () => SERVER_FOCUS);
	const { prefs } = useReadingPrefs();
	const active = state.chatId === chatId ? state.active : prefs.focusMode;
	const set = (next: boolean) => {
		focusState = { chatId, active: next };
		emit();
	};
	return { active, set, toggle: () => set(!active) };
}

/** Where the reading is: block `index` (0-based) of `total`. */
export function useFocusPosition(): NavState {
	return useSyncExternalStore(subscribe, () => navState, () => SERVER_NAV);
}

function publishNav(index: number, total: number) {
	if (navState.index === index && navState.total === total) return;
	navState = { index, total };
	emit();
}

let mover: ((delta: number) => void) | null = null;

/** Moves the focus by `delta` blocks (the top bar's arrows). */
export function moveFocus(delta: number) {
	mover?.(delta);
}

// ─── the blocks ───────────────────────────────────────────────────────────────

const BLOCK = "data-lh-focus-block";
const CURRENT = "data-lh-focus-current";
const ACTIVE = "data-lh-focus-active";
const CUE = "data-lh-focus-cue";

function readable(element: Element): element is HTMLElement {
	if (!(element instanceof HTMLElement) || element.tagName === "HR") return false;
	return (element.textContent ?? "").trim() !== "" || !!element.querySelector("svg, img, canvas, math, .katex");
}

/** A tutor message's reading blocks, in order: the blocks of its prose,
 *  and its anchored materials (worked examples, shown images). */
export function focusBlocksOf(message: Element): HTMLElement[] {
	const content = message.firstElementChild;
	if (!content) return [];
	const blocks: HTMLElement[] = [];
	for (const child of Array.from(content.children)) {
		if (child.classList.contains("lh-source-passage")) {
			const prose = child.querySelector(".lh-prose");
			if (prose) for (const block of Array.from(prose.children)) if (readable(block)) blocks.push(block);
		} else if (child.hasAttribute("data-material-id") && readable(child)) {
			blocks.push(child as HTMLElement);
		}
	}
	return blocks;
}

/** The latest tutor message that has blocks to read, with them. */
export function latestFocusMessage(root: ParentNode): { message: HTMLElement; blocks: HTMLElement[] } | null {
	// Transcript rows only: never a message nested inside another one.
	const messages = Array.from(root.querySelectorAll<HTMLElement>(".is-assistant")).filter((message) => !message.parentElement?.closest(".is-assistant"));
	for (let i = messages.length - 1; i >= 0; i--) {
		const blocks = focusBlocksOf(messages[i]!);
		if (blocks.length) return { message: messages[i]!, blocks };
	}
	return null;
}

/** The next block index, clamped to the message. */
export function stepFocus(index: number, delta: number, total: number): number {
	if (total <= 0) return 0;
	return Math.min(total - 1, Math.max(0, index + delta));
}

function typingTarget(target: EventTarget | null): boolean {
	const element = target as HTMLElement | null;
	if (!element?.tagName) return false;
	const tag = element.tagName;
	return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || element.isContentEditable;
}

function reducedMotion(): boolean {
	return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Mounted by the session view; draws nothing itself. */
export function FocusModeController({ chatId, root }: { chatId: string; root: HTMLElement | null }) {
	const { active, set } = useFocusMode(chatId);
	// A ref: the effect below must not restart (and lose the position) when
	// the interaction context re-renders.
	const controller = useOptionalInteractionLayers();
	const controllerRef = useRef(controller);
	controllerRef.current = controller;

	// Mod+Shift+O (components/keyboard-shortcuts.tsx dispatches it here).
	useEffect(() => {
		const onToggle = () => set(!active);
		const event = kbdEventForAction("toggle-focus-mode");
		window.addEventListener(event, onToggle);
		return () => window.removeEventListener(event, onToggle);
	});

	useEffect(() => {
		if (!active || !root) return;
		let message: HTMLElement | null = null;
		let content: HTMLElement | null = null;
		let blocks: HTMLElement[] = [];
		let current = 0;
		let frame = 0;

		const strip = (list: HTMLElement[]) => {
			for (const block of list) {
				block.removeAttribute(BLOCK);
				block.removeAttribute(CURRENT);
			}
		};
		const paint = () => {
			blocks.forEach((block, index) => {
				if (!block.hasAttribute(BLOCK)) block.setAttribute(BLOCK, "");
				if (index === current) block.setAttribute(CURRENT, "");
				else block.removeAttribute(CURRENT);
			});
			publishNav(current, blocks.length);
		};
		const collect = () => {
			const found = latestFocusMessage(root);
			const nextBlocks = found?.blocks ?? [];
			if (found?.message !== message) {
				strip(blocks);
				content?.removeAttribute(ACTIVE);
				message = found?.message ?? null;
				content = (message?.firstElementChild as HTMLElement | null) ?? null;
				current = 0;
			} else {
				const kept = blocks[current];
				strip(blocks.filter((block) => !nextBlocks.includes(block)));
				const at = kept ? nextBlocks.indexOf(kept) : -1;
				current = at >= 0 ? at : stepFocus(current, 0, nextBlocks.length);
			}
			blocks = nextBlocks;
			content?.setAttribute(ACTIVE, "");
			paint();
		};
		const show = (block: HTMLElement) => {
			const tall = (block.getBoundingClientRect?.().height ?? 0) > root.clientHeight * 0.6;
			block.scrollIntoView?.({ block: tall ? "start" : "center", behavior: reducedMotion() ? "auto" : "smooth" });
		};
		const cueCheck = () => {
			const reveal = document.querySelector<HTMLElement>('[data-testid="teach-check-reveal"]');
			if (!reveal) return;
			reveal.removeAttribute(CUE);
			void reveal.offsetWidth; // restart the animation
			reveal.setAttribute(CUE, "");
			window.setTimeout(() => reveal.removeAttribute(CUE), 2600);
		};
		const move = (delta: number) => {
			if (!blocks.length) return;
			const next = stepFocus(current, delta, blocks.length);
			if (next === current) {
				if (delta > 0) cueCheck();
				return;
			}
			current = next;
			paint();
			show(blocks[current]!);
		};
		mover = move;

		const onKeyDown = (e: KeyboardEvent) => {
			if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || typingTarget(e.target)) return;
			if (!isInteractionScopeEligible(root, controllerRef.current)) return;
			const key = e.key;
			const delta = key === "ArrowDown" || key === "j" || key === "J" ? 1 : key === "ArrowUp" || key === "k" || key === "K" ? -1 : 0;
			if (!delta) return;
			e.preventDefault();
			move(delta);
		};
		const onClick = (e: MouseEvent) => {
			const block = (e.target as Element | null)?.closest?.(`[${BLOCK}]`);
			const index = block ? blocks.indexOf(block as HTMLElement) : -1;
			if (index < 0 || index === current) return;
			current = index;
			paint();
		};

		collect();
		const observer = new MutationObserver(() => {
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(collect);
		});
		observer.observe(root, { childList: true, subtree: true });
		window.addEventListener("keydown", onKeyDown);
		root.addEventListener("click", onClick);
		return () => {
			observer.disconnect();
			cancelAnimationFrame(frame);
			window.removeEventListener("keydown", onKeyDown);
			root.removeEventListener("click", onClick);
			strip(blocks);
			content?.removeAttribute(ACTIVE);
			if (mover === move) mover = null;
			publishNav(0, 0);
		};
	}, [active, root]);

	return null;
}
