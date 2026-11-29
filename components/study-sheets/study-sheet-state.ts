/**
 * Fork: study sheets (docs/study-sheets.md). The graph's study sheet
 * panel, as a pure state machine:
 *
 *  - "open" shows a node's sheet (opening the panel if it was closed). A
 *    different node than the one shown pushes the shown one onto the back
 *    history and clears the forward one, like a browser.
 *  - "toggle" closes an open panel; a closed one opens on the node shown
 *    last, else on the fallback (the node whose card is open), else empty.
 *  - "back" / "forward" walk the history.
 *  - "prune" drops nodes that no longer exist; a gone node on screen is
 *    replaced by the newest surviving one behind it.
 *
 * The width is remembered on this device, apart from the session side
 * panel's (`lh:study-sheet-width`); the rest lives as long as the page.
 */
import { SIDE_PANEL_DEFAULT_WIDTH, SIDE_PANEL_MIN_WIDTH } from "../side-panel-state.ts";

export interface StudySheetPanelState {
	open: boolean;
	/** The node shown (kept while closed: Ctrl+E reopens it). */
	nodeId: string | null;
	back: string[];
	forward: string[];
}

export type StudySheetPanelAction =
	| { type: "open"; nodeId: string }
	| { type: "toggle"; fallbackId: string | null }
	| { type: "close" }
	| { type: "back" }
	| { type: "forward" }
	| { type: "prune"; alive: ReadonlySet<string> };

export const CLOSED_STUDY_SHEET_PANEL: StudySheetPanelState = { open: false, nodeId: null, back: [], forward: [] };

/** The history is capped; the oldest entries fall off. */
const HISTORY_MAX = 50;

function pushed(list: readonly string[], id: string | null): string[] {
	if (id === null) return [...list];
	const next = [...list.filter((entry) => entry !== id), id];
	return next.slice(-HISTORY_MAX);
}

export function studySheetPanelReducer(state: StudySheetPanelState, action: StudySheetPanelAction): StudySheetPanelState {
	switch (action.type) {
		case "open": {
			if (action.nodeId === state.nodeId) return state.open ? state : { ...state, open: true };
			return { open: true, nodeId: action.nodeId, back: pushed(state.back, state.nodeId), forward: [] };
		}
		case "toggle": {
			if (state.open) return { ...state, open: false };
			if (state.nodeId !== null || action.fallbackId === null) return { ...state, open: true };
			return { open: true, nodeId: action.fallbackId, back: state.back, forward: [] };
		}
		case "close":
			return state.open ? { ...state, open: false } : state;
		case "back": {
			const target = state.back.at(-1);
			if (target === undefined) return state;
			return {
				...state,
				nodeId: target,
				back: state.back.slice(0, -1),
				forward: state.nodeId === null ? state.forward : [...state.forward, state.nodeId],
			};
		}
		case "forward": {
			const target = state.forward.at(-1);
			if (target === undefined) return state;
			return {
				...state,
				nodeId: target,
				forward: state.forward.slice(0, -1),
				back: pushed(state.back, state.nodeId),
			};
		}
		case "prune": {
			const back = state.back.filter((id) => action.alive.has(id));
			const forward = state.forward.filter((id) => action.alive.has(id));
			if (state.nodeId === null || action.alive.has(state.nodeId)) {
				if (back.length === state.back.length && forward.length === state.forward.length) return state;
				return { ...state, back, forward };
			}
			const replacement = back.at(-1) ?? null;
			return { ...state, nodeId: replacement, back: replacement === null ? back : back.slice(0, -1), forward };
		}
	}
}

export const STUDY_SHEET_WIDTH_KEY = "lh:study-sheet-width";

/** The stored width, or the session side panel's default. Pure. */
export function parseStudySheetWidth(raw: string | null): number {
	const width = raw === null ? Number.NaN : Number(raw);
	return Number.isFinite(width) && width >= SIDE_PANEL_MIN_WIDTH ? Math.round(width) : SIDE_PANEL_DEFAULT_WIDTH;
}

export interface SheetChainView {
	/** Premise groups that conclude the node (each group used together). */
	derivedFrom: Array<Array<{ id: string; name: string }>>;
	/** Conclusions the node helps reach, with the premises it joins. */
	leadsTo: Array<{ id: string; name: string; together: Array<{ id: string; name: string }> }>;
}

/** The node's place in the reasoning chains, from the graph snapshot's
 *  stored chains and propositions. Duplicate conclusions keep their first
 *  chain. Pure. */
export function studySheetChains(
	nodeId: string,
	chains: ReadonlyArray<{ premises: readonly string[]; conclusion: string }>,
	propositions: ReadonlyArray<{ id: string; name: string }>,
): SheetChainView {
	const names = new Map(propositions.map((node) => [node.id, node.name]));
	const named = (id: string) => {
		const name = names.get(id);
		return name === undefined ? [] : [{ id, name }];
	};
	const derivedFrom = chains
		.filter((chain) => chain.conclusion === nodeId)
		.map((chain) => chain.premises.flatMap(named))
		.filter((group) => group.length > 0);
	const seen = new Set<string>();
	const leadsTo = chains.flatMap((chain) => {
		if (!chain.premises.includes(nodeId) || seen.has(chain.conclusion)) return [];
		const conclusion = named(chain.conclusion)[0];
		if (!conclusion) return [];
		seen.add(chain.conclusion);
		return [{ ...conclusion, together: chain.premises.filter((id) => id !== nodeId).flatMap(named) }];
	});
	return { derivedFrom, leadsTo };
}
