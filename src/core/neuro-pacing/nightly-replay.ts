/**
 * The nightly 3-minute replay (fork, Wave 3 — Pillar 3.4b): up to five
 * closed-memory prompts on the generators learned or repaired in the
 * current study day, chosen deterministically (zero tokens):
 *
 *  - what was flagged "review tomorrow" in the previous replay, first;
 *  - propositions created today, the ones more chains start from first
 *    (generators);
 *  - entities that recovered today (a repaired gap), or climbed to
 *    familiar, proficient or mastered today;
 *  - a plan whose handover recorded "clicks" today lifts its nodes.
 *
 * Pure; browser-safe.
 */
import type { GraphChain } from "../contracts/graph.ts";
import type { MasteryEntity, MasteryTransition } from "../mastery/contract.ts";
import { NIGHTLY_REPLAY_MAX, type NightlyReplayItem } from "./contract.ts";

export interface NightlyReplayInput {
	/** The study day's bounds (study-time's day start hour). */
	dayStartMs: number;
	dayEndMs: number;
	propositions: ReadonlyArray<{ id: string; name: string; statement: string; createdAt: string }>;
	chains: readonly GraphChain[];
	transitions: ReadonlyArray<Pick<MasteryTransition, "at" | "entityKey" | "direction" | "to">>;
	entities: Readonly<Record<string, Pick<MasteryEntity, "key" | "kind" | "title" | "detail">>>;
	/** A plan node's dependents' titles (what it unlocks). */
	planDependents?: (entityKey: string) => string[];
	/** Plan node keys whose plan recorded handover clicks today. */
	clickedPlanKeys?: ReadonlySet<string>;
	/** Entity keys marked "review" in the previous replay. */
	flagged?: readonly string[];
	max?: number;
}

const PROGRESS_STAGES = new Set(["familiar", "proficient", "mastered"]);

function inDay(iso: string, input: Pick<NightlyReplayInput, "dayStartMs" | "dayEndMs">): boolean {
	const ms = Date.parse(iso);
	return Number.isFinite(ms) && ms >= input.dayStartMs && ms < input.dayEndMs;
}

function promptFor(kind: "graph" | "plan", title: string): string {
	return kind === "graph"
		? `Without your notes: state the core idea of “${title}” and what it generates.`
		: `Without your notes: what is “${title}” about, and what does it unlock?`;
}

export function buildNightlyReplay(input: NightlyReplayInput): NightlyReplayItem[] {
	const max = Math.max(1, Math.min(NIGHTLY_REPLAY_MAX, input.max ?? NIGHTLY_REPLAY_MAX));
	const byId = new Map(input.propositions.map((node) => [node.id, node]));
	const outChains = new Map<string, GraphChain[]>();
	for (const chain of input.chains) {
		for (const premise of new Set(chain.premises)) outChains.set(premise, [...(outChains.get(premise) ?? []), chain]);
	}
	const generatesOf = (key: string): string[] => {
		if (key.startsWith("graph:")) {
			const id = key.slice("graph:".length);
			return [...new Set((outChains.get(id) ?? []).map((chain) => byId.get(chain.conclusion)?.name).filter((name): name is string => Boolean(name)))].slice(0, 3);
		}
		return (input.planDependents?.(key) ?? []).slice(0, 3);
	};
	const itemOf = (key: string, reason: NightlyReplayItem["reason"]): NightlyReplayItem | null => {
		const kind = key.startsWith("graph:") ? "graph" : key.startsWith("plan:") ? "plan" : null;
		if (!kind) return null;
		const node = kind === "graph" ? byId.get(key.slice("graph:".length)) : undefined;
		const entity = input.entities[key];
		const title = node?.name ?? entity?.title;
		if (!title) return null;
		const reveal = node?.statement ?? entity?.detail ?? "";
		return { entityKey: key, kind, title, reveal, generates: generatesOf(key), reason, prompt: promptFor(kind, title) };
	};

	type Candidate = { key: string; reason: NightlyReplayItem["reason"]; score: number; at: number };
	const candidates = new Map<string, Candidate>();
	const offer = (candidate: Candidate) => {
		const current = candidates.get(candidate.key);
		if (!current || candidate.score > current.score) candidates.set(candidate.key, candidate);
	};
	for (const node of input.propositions) {
		if (!inDay(node.createdAt, input)) continue;
		offer({ key: `graph:${node.id}`, reason: "new", score: 10 + (outChains.get(node.id)?.length ?? 0) * 3, at: Date.parse(node.createdAt) });
	}
	for (const transition of input.transitions) {
		if (!inDay(transition.at, input)) continue;
		const at = Date.parse(transition.at);
		if (transition.direction === "recovered") offer({ key: transition.entityKey, reason: "repaired", score: 9, at });
		else if (transition.direction === "up" && PROGRESS_STAGES.has(transition.to)) offer({ key: transition.entityKey, reason: "progressed", score: 6 + (transition.to === "proficient" ? 1 : transition.to === "mastered" ? 2 : 0), at });
	}
	for (const candidate of candidates.values()) {
		if (input.clickedPlanKeys?.has(candidate.key)) candidate.score += 4;
		if (candidate.key.startsWith("graph:")) candidate.score += Math.min(6, (outChains.get(candidate.key.slice(6))?.length ?? 0) * 2);
	}

	const items: NightlyReplayItem[] = [];
	const taken = new Set<string>();
	for (const key of input.flagged ?? []) {
		if (items.length >= max || taken.has(key)) continue;
		const item = itemOf(key, "flagged");
		if (item) {
			items.push(item);
			taken.add(key);
		}
	}
	const ranked = [...candidates.values()].sort((a, b) => b.score - a.score || b.at - a.at || a.key.localeCompare(b.key));
	for (const candidate of ranked) {
		if (items.length >= max) break;
		if (taken.has(candidate.key)) continue;
		const item = itemOf(candidate.key, candidate.reason);
		if (item) {
			items.push(item);
			taken.add(candidate.key);
		}
	}
	return items;
}
