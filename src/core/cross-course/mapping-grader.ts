/**
 * The inverted structural mapping card, graded deterministically (fork,
 * Wave 3 — Pillar 3.2, docs/wave3-synthesis-and-transfer.md): the learner
 * links each Course A item to a shuffled Course B item and states where
 * the isomorphism breaks; the pairs are scored one-to-one, then the
 * reference (matches, roles, known breaks) is revealed. The break
 * statement is checked by the learner against the reference (self-check)
 * or, on request, by a model.
 *
 * The ledger's evidence: one event per pair on both sides' entities (Rung
 * 4, mcq; a miss is a discrimination miss), and one open Rung 5 event for
 * the break statement on all the bridge's entities.
 *
 * Pure; browser-safe.
 */
import type { MasteryEventDraft } from "../mastery/contract.ts";
import {
	BREAK_STATEMENT_MAX,
	BRIDGE_BREAK_RUNG,
	BRIDGE_PAIR_RUNG,
	bridgeBHandle,
	bridgeEntityKeys,
	synthesisText,
	type BridgeBreakCheck,
	type BridgeMappingAttempt,
	type CrossCourseBridge,
} from "./contract.ts";

/** A fresh display order for the B column: never the A column's own order
 *  when there is any other. */
export function newBridgeBOrder(pairIds: readonly string[], random: () => number = Math.random): string[] {
	const order = [...pairIds];
	for (let i = order.length - 1; i > 0; i--) {
		const j = Math.floor(random() * (i + 1));
		[order[i], order[j]] = [order[j]!, order[i]!];
	}
	if (order.length > 1 && order.every((id, index) => id === pairIds[index])) order.push(order.shift()!);
	return order;
}

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

/** The learner's links (A pair id → B handle) and break statement. Every A
 *  item must appear (null for blank); a B handle is used at most once. */
export function parseBridgeMapping(
	bridge: Pick<CrossCourseBridge, "pairs" | "bOrder">,
	raw: unknown,
): Parsed<{ mapping: Record<string, string | null>; breakStatement: string }> {
	const r = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
	if (!r) return { ok: false, error: "Send the mapping and the break statement." };
	const links = r.mapping && typeof r.mapping === "object" && !Array.isArray(r.mapping) ? (r.mapping as Record<string, unknown>) : null;
	if (!links) return { ok: false, error: "The mapping is missing." };
	const handles = new Set(bridge.bOrder.map((_, index) => bridgeBHandle(index)));
	const used = new Set<string>();
	const mapping: Record<string, string | null> = {};
	for (const pair of bridge.pairs) {
		const value = links[pair.id];
		if (value === null || value === undefined || value === "") {
			mapping[pair.id] = null;
			continue;
		}
		if (typeof value !== "string" || !handles.has(value)) return { ok: false, error: `Unknown item linked to ${pair.id}.` };
		if (used.has(value)) return { ok: false, error: "Each item of the second course can be linked once." };
		used.add(value);
		mapping[pair.id] = value;
	}
	for (const key of Object.keys(links)) {
		if (!bridge.pairs.some((pair) => pair.id === key)) return { ok: false, error: `Unknown item ${key}.` };
	}
	const breakStatement = synthesisText(r.breakStatement, BREAK_STATEMENT_MAX);
	if (!breakStatement) return { ok: false, error: "Say where the isomorphism breaks before the reveal." };
	return { ok: true, value: { mapping, breakStatement } };
}

/** Score the links one-to-one. */
export function gradeBridgeMapping(
	bridge: Pick<CrossCourseBridge, "pairs" | "bOrder">,
	mapping: Readonly<Record<string, string | null>>,
): { correctPairIds: string[]; score: number } {
	const handleOf = new Map(bridge.bOrder.map((pairId, index) => [pairId, bridgeBHandle(index)]));
	const correctPairIds = bridge.pairs.filter((pair) => mapping[pair.id] != null && mapping[pair.id] === handleOf.get(pair.id)).map((pair) => pair.id);
	return { correctPairIds, score: bridge.pairs.length > 0 ? correctPairIds.length / bridge.pairs.length : 0 };
}

/** One event per pair (on both sides' entities); pairs without an entity
 *  are skipped. */
export function bridgePairDrafts(bridge: Pick<CrossCourseBridge, "id" | "title" | "pairs">, attempt: Pick<BridgeMappingAttempt, "at" | "correctPairIds">): MasteryEventDraft[] {
	const correct = new Set(attempt.correctPairIds);
	const drafts: MasteryEventDraft[] = [];
	for (const pair of bridge.pairs) {
		const entityKeys = [pair.domainAEntityKey, pair.domainBEntityKey].filter((key): key is string => Boolean(key));
		if (entityKeys.length === 0) continue;
		const hit = correct.has(pair.id);
		drafts.push({
			dedupeKey: `synthesis:bridge:${bridge.id}:pair:${pair.id}`,
			at: attempt.at,
			source: "synthesis",
			entityKeys: [...new Set(entityKeys)],
			outcome: hit ? "correct" : "incorrect",
			mixedContext: true,
			rung: BRIDGE_PAIR_RUNG,
			format: "mcq",
			...(hit ? {} : { missClass: "discrimination" as const }),
			ref: { bridgeId: bridge.id },
			label: `${pair.domainALabel} ↔ ${pair.domainBLabel}`,
		});
	}
	return drafts;
}

/** The break statement's event, on every entity of the bridge: correct
 *  when it names a reference break. */
export function bridgeBreakDraft(bridge: Pick<CrossCourseBridge, "id" | "title" | "pairs">, check: Pick<BridgeBreakCheck, "at" | "namesBreak">): MasteryEventDraft | null {
	const entityKeys = bridgeEntityKeys(bridge);
	if (entityKeys.length === 0) return null;
	return {
		dedupeKey: `synthesis:bridge:${bridge.id}:break`,
		at: check.at,
		source: "synthesis",
		entityKeys,
		outcome: check.namesBreak ? "correct" : "incorrect",
		mixedContext: true,
		rung: BRIDGE_BREAK_RUNG,
		format: "open",
		reasoning: true,
		ref: { bridgeId: bridge.id },
		label: `Where it breaks: ${bridge.title}`,
	};
}

/** The reference breaks the learner says their statement covers (indexes). */
export function parseCoveredBreaks(bridge: Pick<CrossCourseBridge, "knownBreaks">, raw: unknown): number[] | null {
	if (!Array.isArray(raw)) return null;
	const out = new Set<number>();
	for (const value of raw) {
		if (!Number.isInteger(value) || (value as number) < 0 || (value as number) >= bridge.knownBreaks.length) return null;
		out.add(value as number);
	}
	return [...out].sort((a, b) => a - b);
}
