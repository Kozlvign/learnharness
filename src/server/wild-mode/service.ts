/**
 * Wild Mode server service (fork, Wave 3 — Pillar 3.4a):
 * resolves whether Wild Mode is opted in for a session and which active
 * concepts have reached `proficient` or `mastered`, returning the compact
 * cache-safe `<wild_mode>` tutor note (or undefined when off / ineligible).
 */

import type { ChatRecord } from "../../core/contracts/chat.ts";
import { graphEntityKey, type MasteryStage } from "../../core/mastery/contract.ts";
import { isWildEligibleStage, wildModeTutorNote } from "../../core/wild-mode/index.ts";
import { masterySnapshot, readPlanNodeMastery, readPropositionMastery } from "../mastery/store.ts";
import { stores } from "../stores.ts";

export interface WildModeDeps {
	getChat(id: string): ChatRecord | null;
	stageForKeys(chatId: string, kind: "teach" | "practice", keys: readonly string[]): Array<{ title: string; stage: MasteryStage }>;
}

function graphContextIds(record: ChatRecord): string[] {
	const ids: string[] = [];
	for (const msg of record.messages) {
		if (msg.role === "custom" && msg.customType === "graph-context") {
			const details = msg.details as { propositions?: Array<{ id?: unknown }> } | undefined;
			if (Array.isArray(details?.propositions)) {
				for (const prop of details.propositions) {
					if (typeof prop?.id === "string" && prop.id.trim()) ids.push(prop.id.trim());
				}
			}
		}
	}
	return [...new Set(ids)];
}

export const DEFAULT_WILD_MODE_DEPS: WildModeDeps = {
	getChat: (id) => stores.chatStore.getChat(id),
	stageForKeys(chatId, kind, graphIds) {
		const out: Array<{ title: string; stage: MasteryStage }> = [];
		const seen = new Set<string>();
		const push = (key: string, title: string, stage: MasteryStage) => {
			if (seen.has(key)) return;
			seen.add(key);
			out.push({ title, stage });
		};

		if (kind === "teach") {
			const planMap = readPlanNodeMastery(chatId);
			for (const [, view] of planMap) {
				push(view.key, view.title, view.stage);
			}
		}

		const propMap = readPropositionMastery();
		if (graphIds.length > 0) {
			for (const id of graphIds) {
				const view = propMap.get(id) ?? propMap.get(graphEntityKey(id));
				if (view) push(view.key, view.title, view.stage);
			}
		} else if (kind === "practice") {
			// Practice with no pinned graph context: allow Wild Mode on any proficient/mastered concept.
			const snap = masterySnapshot();
			for (const [key, state] of snap.states) {
				if (isWildEligibleStage(state.stage)) {
					const entity = snap.entities[key];
					push(key, entity?.title ?? key, state.stage);
				}
			}
		}
		return out;
	},
};

/**
 * Compute `<wild_mode>` tutor note for one chat turn.
 * Returns `undefined` when Wild Mode is not opted in on the chat OR when no
 * active/target concept has reached `proficient` or `mastered`.
 */
export function wildModeTutorNoteForChat(chatId: string, deps: WildModeDeps = DEFAULT_WILD_MODE_DEPS): string | undefined {
	const record = deps.getChat(chatId);
	if (!record || record.settings?.wildMode !== true) return undefined;
	const mode: "teach" | "practice" = record.kind === "practice" ? "practice" : "teach";
	const candidates = deps.stageForKeys(chatId, mode, graphContextIds(record));
	const eligibleTitles = candidates.filter((c) => isWildEligibleStage(c.stage)).map((c) => c.title);
	return wildModeTutorNote({ mode, eligibleTitles });
}
