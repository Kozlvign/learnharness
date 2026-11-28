/**
 * Study-period activity cross-reference (fork feature, docs/study-time.md).
 *
 * Read-only aggregation over LearnHarness's own persisted records for the
 * selected study period [startMs, endMs):
 *   - practice problems concluded and solved (`practiceEvidenceOf`)
 *   - knowledge-graph propositions born (`createdAt`)
 *   - Anki cards created (`readAnkiLedger`)
 */
import { practiceEvidenceOf } from "../../core/evidence.ts";
import { getGraph } from "../../core/graph.ts";
import type { StudyActivitySummary } from "../../core/study-time/contract.ts";
import { readAnkiLedger } from "../anki/store.ts";
import { stores } from "../stores.ts";

function inRange(iso: string | undefined, startMs: number, endMs: number): boolean {
	if (!iso) return false;
	const ms = Date.parse(iso);
	return Number.isFinite(ms) && ms >= startMs && ms < endMs;
}

export function studyActivityInRange(startMs: number, endMs: number): StudyActivitySummary {
	let problemsConcluded = 0;
	let problemsSolved = 0;
	let propositionsAdded = 0;
	let ankiCardsCreated = 0;

	try {
		const { nodes } = getGraph(stores.graphStore);
		for (const node of nodes.values()) {
			if (inRange(node.createdAt, startMs, endMs)) propositionsAdded += 1;
		}
		for (const summary of stores.chatStore.listChats()) {
			if (summary.kind !== "practice") continue;
			const record = stores.chatStore.getChat(summary.id);
			if (!record) continue;
			for (const item of practiceEvidenceOf(record, nodes)) {
				if (item.outcome === "dismissed") continue;
				if (!Number.isFinite(item.concludedAt) || item.concludedAt < startMs || item.concludedAt >= endMs) continue;
				problemsConcluded += 1;
				if (item.outcome === "solved" || item.outcome === "solvedWithHints") problemsSolved += 1;
			}
		}
	} catch {
		/* never fail study-time stats if graph/chats read fails */
	}

	try {
		const { cards } = readAnkiLedger();
		for (const card of cards) {
			if (card.status === "removed" || card.status === "skipped") continue;
			if (inRange(card.createdAt, startMs, endMs)) ankiCardsCreated += 1;
		}
	} catch {
		/* tolerate missing/unreadable Anki ledger */
	}

	return { problemsConcluded, problemsSolved, propositionsAdded, ankiCardsCreated };
}
