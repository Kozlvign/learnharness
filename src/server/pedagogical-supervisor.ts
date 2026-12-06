/**
 * Fork (docs/rigor.md, "The supervisor"): the supervisor's read of a
 * teaching turn — the current class (`src/core/pedagogical-supervisor.ts`)
 * against the session's plan nodes in the mastery ledger and the depth of
 * their Atlas plans. The chat handler passes the report to the teacher
 * (`pedagogicalSupervisor`), which guards its questions and adds the
 * `<pedagogical_supervisor>` note to the turn's tutor state.
 */

import { atlasNodeIndex, getAtlasPlan } from "../core/atlas.ts";
import type { ChatRecord } from "../core/contracts/chat.ts";
import type { LhMessage } from "../core/native-messages.ts";
import {
	superviseClass,
	supervisorNodeMasteryOf,
	type PedagogicalSupervisorReport,
	type SupervisorNodeMastery,
} from "../core/pedagogical-supervisor.ts";
import { readPlanNodeMastery } from "./mastery/store.ts";

/** The report for a teaching turn, or undefined when it cannot be read
 *  (the turn then runs without the supervisor). */
export function superviseTeachingTurn(
	record: Pick<ChatRecord, "id" | "tree" | "atlas">,
	messages: readonly LhMessage[],
	readMastery: (chatId: string) => ReadonlyMap<string, Parameters<typeof supervisorNodeMasteryOf>[0]> = readPlanNodeMastery,
): PedagogicalSupervisorReport | undefined {
	try {
		const mastery = new Map<string, SupervisorNodeMastery>();
		for (const [nodeId, view] of readMastery(record.id)) mastery.set(nodeId, supervisorNodeMasteryOf(view));
		const nodeTitles = new Map<string, string>();
		for (const node of record.tree?.nodes ?? []) if (node.title) nodeTitles.set(node.id, node.title);
		const atlas = record.atlas;
		if (atlas) {
			for (const plan of atlas.plans) for (const node of plan.tree?.nodes ?? []) if (node.title && !nodeTitles.has(node.id)) nodeTitles.set(node.id, node.title);
		}
		const planOf = atlas ? atlasNodeIndex(atlas) : null;
		return superviseClass({
			messages,
			mastery,
			nodeTitles,
			depthOf: (nodeId) => {
				const planId = planOf?.get(nodeId);
				return atlas && planId ? getAtlasPlan(atlas, planId)?.depth : undefined;
			},
		});
	} catch (err) {
		console.error("[supervisor] could not read the class:", err);
		return undefined;
	}
}
