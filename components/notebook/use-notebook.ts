"use client";
/**
 * The session dock's notebook (fork feature, docs/notebook.md): one store per
 * session view, the open state, and the Ctrl+. shortcut (⌘. on macOS).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { kbdEventForAction } from "@/src/core";
import { useOptionalInteractionLayers } from "@/components/interaction-layers";
import { isInteractionScopeEligible } from "@/components/plugin-input-focus";
import { NotebookStore } from "./notebook-store";

export interface NotebookDock {
	store: NotebookStore;
	open: boolean;
	setOpen(open: boolean): void;
	toggle(): void;
}

export function useNotebookDock({ chatId, scopeRef }: {
	chatId: string;
	/** The dock: the shortcut acts only while it is the interaction scope. */
	scopeRef: RefObject<HTMLElement | null>;
}): NotebookDock {
	const controller = useOptionalInteractionLayers();
	const store = useMemo(() => new NotebookStore(chatId), [chatId]);
	useEffect(() => store.attach(), [store]);
	// Leaving the page saves what is still waiting.
	useEffect(() => {
		const save = () => { void store.flush({ keepalive: true }); };
		window.addEventListener("pagehide", save);
		return () => window.removeEventListener("pagehide", save);
	}, [store]);

	// Open for one session only: another session starts closed.
	const [openFor, setOpenFor] = useState<string | null>(null);
	const open = openFor === chatId;
	const setOpen = useCallback((next: boolean) => {
		if (next) {
			void store.ensureLoaded();
			setOpenFor(chatId);
		} else {
			void store.flush();
			setOpenFor(null);
		}
	}, [store, chatId]);
	const openRef = useRef(open);
	openRef.current = open;
	const toggle = useCallback(() => setOpen(!openRef.current), [setOpen]);

	useEffect(() => {
		const onToggle = () => {
			if (isInteractionScopeEligible(scopeRef.current, controller)) toggle();
		};
		const event = kbdEventForAction("toggle-notebook");
		window.addEventListener(event, onToggle);
		return () => window.removeEventListener(event, onToggle);
	}, [toggle, scopeRef, controller]);

	return { store, open, setOpen, toggle };
}
