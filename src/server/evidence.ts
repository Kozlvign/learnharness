/**
 * Practice evidence, server side (fork feature, docs/evidence.md): a read
 * over the practice session records and the graph. Nothing is stored on
 * disk; each session's items are cached in memory until its record or the
 * graph changes (docs/performance.md).
 */

import {
	practiceEvidenceOf,
	propositionEvidenceOf,
	type PracticeEvidence,
	type PropositionEvidence,
} from "../core/evidence.ts";
import { getGraph } from "../core/graph.ts";
import { stores } from "./stores.ts";

/** Every proposition's view, including the ones never practiced (their
 *  stage says whether they were taught or imported). */
export function propositionEvidenceView(): Record<string, PropositionEvidence> {
	const { nodes } = getGraph(stores.graphStore);
	const graphRevision = stores.graphStore.revision?.() ?? null;
	const live = new Set<string>();
	const items: PracticeEvidence[] = stores.chatStore
		.listChats()
		.filter((summary) => summary.kind === "practice")
		.flatMap((summary) => {
			live.add(summary.id);
			const chatRevision = stores.chatStore.revision?.(summary.id) ?? null;
			const cached = evidenceCache.get(summary.id);
			if (cached && chatRevision !== null && graphRevision !== null && cached.chatRevision === chatRevision && cached.graphRevision === graphRevision) {
				return cached.items;
			}
			const record = stores.chatStore.getChat(summary.id);
			const fresh = record ? practiceEvidenceOf(record, nodes) : [];
			if (chatRevision !== null && graphRevision !== null) evidenceCache.set(summary.id, { chatRevision, graphRevision, items: fresh });
			return fresh;
		});
	for (const id of evidenceCache.keys()) if (!live.has(id)) evidenceCache.delete(id);
	const imported = new Set(stores.graphStore.readSources().map((source) => source.id));
	return propositionEvidenceOf(items, nodes, imported);
}

/** One practice session's items, by the revisions they were read at. */
const evidenceCache = new Map<string, { chatRevision: string; graphRevision: string; items: PracticeEvidence[] }>();

/** Forget the cached items (tests). */
export function clearEvidenceCacheForTests(): void {
	evidenceCache.clear();
}

/** Only the propositions with practice items: what the node card needs. */
export function practicedPropositionEvidence(): Record<string, PropositionEvidence> {
	return Object.fromEntries(Object.entries(propositionEvidenceView()).filter(([, view]) => view.items.length > 0));
}
