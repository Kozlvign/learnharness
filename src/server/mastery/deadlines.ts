/**
 * Exam deadlines on the server (fork feature, docs/questions-and-mastery.md,
 * "Exam deadlines"): the entities each deadline covers, and its projection
 * for the views. The deadlines themselves live in `<data>/mastery/settings.json`.
 *
 *  - A course deadline (`chat`) covers the session's plan nodes.
 *  - A topic deadline covers the bank topic and every topic under it.
 */

import { parseEntityKey, type MasteryDeadline } from "../../core/mastery/contract.ts";
import { projectDeadline, type DeadlineProjection } from "../../core/mastery/deadline.ts";
import type { MasteryLedgerView } from "../../core/mastery/views.ts";
import type { QuestionTopic } from "../../core/questions/contract.ts";
import { topicWithDescendants } from "../../core/questions/filter.ts";
import { readBank } from "../questions/store.ts";

/** The entity keys a deadline covers. */
export function deadlineScopeKeys(
	deadline: MasteryDeadline,
	ledger: Pick<MasteryLedgerView, "entities" | "states">,
	topics: readonly Pick<QuestionTopic, "id" | "parentId">[],
): Set<string> {
	const out = new Set<string>();
	if (deadline.scopeKind === "chat") {
		for (const [key, entity] of Object.entries(ledger.entities)) if (entity.kind === "plan" && entity.chatId === deadline.scopeId) out.add(key);
		for (const key of ledger.states.keys()) {
			const parsed = parseEntityKey(key);
			if (parsed?.kind === "plan" && parsed.chatId === deadline.scopeId) out.add(key);
		}
		return out;
	}
	for (const id of topicWithDescendants(topics as readonly QuestionTopic[], [deadline.scopeId])) out.add(`topic:${id}`);
	return out;
}

function bankTopics(): readonly QuestionTopic[] {
	try {
		return readBank().topics;
	} catch (err) {
		console.error("[mastery] could not read the bank's topics for the deadlines:", err);
		return [];
	}
}

/** A scope resolver over the ledger and the bank's topics as they are now. */
export function deadlineScopeResolver(ledger: Pick<MasteryLedgerView, "entities" | "states">): (deadline: MasteryDeadline) => Set<string> {
	let topics: readonly QuestionTopic[] | null = null;
	const cache = new Map<string, Set<string>>();
	return (deadline) => {
		const cached = cache.get(deadline.id);
		if (cached) return cached;
		if (deadline.scopeKind === "topic") topics ??= bankTopics();
		const keys = deadlineScopeKeys(deadline, ledger, topics ?? []);
		cache.set(deadline.id, keys);
		return keys;
	};
}

/** Every deadline's projection at `nowMs`, soonest exam first (past ones last). */
export function deadlineProjectionsOf(ledger: MasteryLedgerView, deadlines: readonly MasteryDeadline[], nowMs: number): DeadlineProjection[] {
	if (deadlines.length === 0) return [];
	const scopeOf = deadlineScopeResolver(ledger);
	return deadlines
		.map((deadline) =>
			projectDeadline({ deadline, keys: scopeOf(deadline), states: ledger.states, nowMs, calibration: ledger.calibration ?? null, dag: ledger.dag }),
		)
		.sort((a, b) => Number(b.active) - Number(a.active) || (a.active ? a.targetAt.localeCompare(b.targetAt) : b.targetAt.localeCompare(a.targetAt)));
}
