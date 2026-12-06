/**
 * The canonical bridge between the three mastery universes (fork feature,
 * docs/questions-and-mastery.md, "Linked concepts"): a lesson's plan node,
 * the knowledge-graph propositions it taught, and the question-bank topics
 * that practice it are often the same idea under three keys. The bridge
 * links them, deterministically and without a model:
 *
 *  - `plan ↔ graph` (provenance): a proposition remembers every (session,
 *    message) where it came up. The message is placed in the lesson: the
 *    node of a teach check posed in that message, else of the next teach
 *    check in the same turn, else the node the lesson was on (the plan's
 *    cursor). A point with no message anchor, or one the transcript cannot
 *    place, falls back to a title match: the proposition's name or an alias
 *    equal to exactly one node's title (`title`).
 *  - `topic ↔ plan/graph` (question links): a topic is linked to an entity
 *    when at least 2 of its questions, or at least half of them, link it.
 *
 * Links are symmetric. The engine propagates evidence over one link
 * (engine.ts, `applyBridgedEvidence`); the DAG crosses links when it looks
 * for root causes (dag.ts). Pure; browser-safe.
 */

import { healEncodedArguments } from "../argument-heal.ts";
import type { CourseAtlas } from "../contracts/atlas.ts";
import type { GraphNode } from "../contracts/graph.ts";
import type { PlanTree } from "../contracts/plan.ts";
import type { LhMessage } from "../native-messages.ts";
import { readPluginQuestionMessageAnnotation } from "../plugin-questions.ts";
import { graphEntityKey, parseEntityKey, planEntityKey, topicEntityKey } from "./contract.ts";

/** How a link was found, strongest first. */
export const MASTERY_BRIDGE_ORIGINS = ["provenance", "question-link", "title"] as const;
export type MasteryBridgeOrigin = (typeof MASTERY_BRIDGE_ORIGINS)[number];

/** One link between two entities of different kinds. `weight` is how many
 *  pieces of evidence support it (provenance points or questions). */
export interface MasteryBridge {
	a: string;
	b: string;
	origin: MasteryBridgeOrigin;
	weight: number;
}

export interface MasteryEquivalent {
	key: string;
	origin: MasteryBridgeOrigin;
	weight: number;
}

export interface MasteryBridgeIndex {
	/** Each entity's linked entities, by key. */
	equivalents: ReadonlyMap<string, readonly MasteryEquivalent[]>;
}

export const EMPTY_MASTERY_BRIDGE_INDEX: MasteryBridgeIndex = { equivalents: new Map() };

/** A topic is linked to an entity this many of its questions link… */
export const TOPIC_LINK_MIN_QUESTIONS = 2;
/** …or this share of them. */
export const TOPIC_LINK_MIN_SHARE = 0.5;

function originRank(origin: MasteryBridgeOrigin): number {
	return MASTERY_BRIDGE_ORIGINS.indexOf(origin);
}

/** The symmetric index of a list of links. A pair found twice keeps the
 *  stronger origin and the larger weight. Deterministic order. */
export function buildMasteryBridgeIndex(bridges: Iterable<MasteryBridge>): MasteryBridgeIndex {
	const byKey = new Map<string, Map<string, MasteryEquivalent>>();
	const add = (from: string, to: string, origin: MasteryBridgeOrigin, weight: number) => {
		const list = byKey.get(from) ?? byKey.set(from, new Map()).get(from)!;
		const prior = list.get(to);
		if (!prior) {
			list.set(to, { key: to, origin, weight });
			return;
		}
		list.set(to, {
			key: to,
			origin: originRank(origin) < originRank(prior.origin) ? origin : prior.origin,
			weight: Math.max(prior.weight, weight),
		});
	};
	for (const bridge of bridges) {
		if (!bridge.a || !bridge.b || bridge.a === bridge.b) continue;
		const a = parseEntityKey(bridge.a);
		const b = parseEntityKey(bridge.b);
		if (!a || !b || a.kind === b.kind) continue;
		add(bridge.a, bridge.b, bridge.origin, bridge.weight);
		add(bridge.b, bridge.a, bridge.origin, bridge.weight);
	}
	const equivalents = new Map<string, MasteryEquivalent[]>();
	for (const key of [...byKey.keys()].sort()) {
		equivalents.set(key, [...byKey.get(key)!.values()].sort((x, y) => x.key.localeCompare(y.key)));
	}
	return { equivalents };
}

/** The keys linked to an entity (none when the index has no entry). */
export function equivalentKeysOf(index: MasteryBridgeIndex, key: string): string[] {
	return (index.equivalents.get(key) ?? []).map((equivalent) => equivalent.key);
}

// ─── plan ↔ graph ───────────────────────────────────────────────────────────

const LOOKBACK_HEAL_SCHEMA = {
	properties: {
		nodeId: { type: "string" },
		intent: { type: "string" },
	},
};

interface TeachCheck {
	index: number;
	turn: number;
	nodeId: string;
	/** The plan's cursor after this check: a review or exam check tests an
	 *  earlier node without moving it (plan.ts, derivePlanStatusesLh). */
	cursor: string;
}

/** Every plan node of a session (an Atlas's plans, or its single plan). */
function planNodesOf(record: { tree?: PlanTree; atlas?: CourseAtlas }): Array<{ id: string; title: string }> {
	const out: Array<{ id: string; title: string }> = [];
	const seen = new Set<string>();
	const trees = record.atlas ? record.atlas.plans.map((plan) => plan.tree) : [record.tree];
	for (const tree of trees) {
		for (const node of tree?.nodes ?? []) {
			if (seen.has(node.id)) continue;
			seen.add(node.id);
			out.push({ id: node.id, title: node.title || node.id });
		}
	}
	return out;
}

/** The teach checks (quiz, explain and teach-variant plugin questions,
 *  predictions included) tagged with a node of the plan, in order. */
function teachChecksOf(messages: readonly LhMessage[], nodeIds: ReadonlySet<string>): { checks: TeachCheck[]; turns: number[] } {
	const checks: TeachCheck[] = [];
	const turns: number[] = [];
	let turn = 0;
	for (const [index, message] of messages.entries()) {
		if (message.role === "user") turn += 1;
		turns.push(turn);
		if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
		for (const [contentIndex, block] of message.content.entries()) {
			if (block.type !== "toolCall") continue;
			const annotation = readPluginQuestionMessageAnnotation(message, contentIndex);
			let input: unknown;
			if (annotation.status !== "absent") {
				if (annotation.status !== "posed" || annotation.snapshot.variant !== "teach") continue;
				input = annotation.snapshot.input;
			} else if (block.name === "quiz" || block.name === "explain") {
				input = block.arguments;
			} else {
				continue;
			}
			const healed = healEncodedArguments(input ?? {}, LOOKBACK_HEAL_SCHEMA) as { nodeId?: unknown; intent?: unknown } | undefined;
			const nodeId = typeof healed?.nodeId === "string" ? healed.nodeId.trim() : "";
			if (!nodeId || !nodeIds.has(nodeId)) continue;
			const previous = checks.at(-1)?.cursor;
			const lookback = healed?.intent === "review" || healed?.intent === "exam";
			checks.push({ index, turn, nodeId, cursor: previous && lookback ? previous : nodeId });
		}
	}
	return { checks, turns };
}

/** The lesson's node at each message (see the header), or null. */
function nodeAtMessage(index: number, turns: readonly number[], checks: readonly TeachCheck[]): string | null {
	// The first check posed in this message or later in the same turn.
	for (const check of checks) {
		if (check.index < index) continue;
		if (check.turn !== turns[index]) break;
		return check.nodeId;
	}
	// Else the lesson's position: the cursor after the latest check before it.
	for (let i = checks.length - 1; i >= 0; i--) {
		if (checks[i]!.index < index) return checks[i]!.cursor;
	}
	return null;
}

/** Lowercase, no accents, words separated by single spaces. */
export function normalizeBridgeTitle(text: string): string {
	return text
		.normalize("NFD")
		.replace(/\p{M}+/gu, "")
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, " ")
		.trim();
}

export type PlanGraphNode = Pick<GraphNode, "id" | "name" | "aliases" | "provenance">;

/**
 * One session's `plan ↔ graph` links. `nodes` may be the whole graph: only
 * provenance points in this session count.
 */
export function planGraphBridgesOfChat(
	record: { id: string; messages: readonly LhMessage[]; tree?: PlanTree; atlas?: CourseAtlas },
	nodes: readonly PlanGraphNode[],
): MasteryBridge[] {
	const planNodes = planNodesOf(record);
	if (planNodes.length === 0) return [];
	const nodeIds = new Set(planNodes.map((node) => node.id));
	const byTitle = new Map<string, string[]>();
	for (const node of planNodes) {
		const title = normalizeBridgeTitle(node.title);
		if (!title) continue;
		(byTitle.get(title) ?? byTitle.set(title, []).get(title)!).push(node.id);
	}
	let placed: { indexOf: Map<string, number>; turns: number[]; checks: TeachCheck[] } | null = null;
	const place = () => {
		if (placed) return placed;
		const indexOf = new Map<string, number>();
		for (const [index, message] of record.messages.entries()) {
			const id = (message as { id?: unknown }).id;
			if (typeof id === "string" && id) indexOf.set(id, index);
		}
		const { checks, turns } = teachChecksOf(record.messages, nodeIds);
		placed = { indexOf, turns, checks };
		return placed;
	};
	const counts = new Map<string, { a: string; b: string; origin: MasteryBridgeOrigin; weight: number }>();
	const count = (planNode: string, propositionId: string, origin: MasteryBridgeOrigin) => {
		const a = planEntityKey(record.id, planNode);
		const b = graphEntityKey(propositionId);
		if (!parseEntityKey(a) || !parseEntityKey(b)) return;
		const id = `${a}\u0000${b}`;
		const prior = counts.get(id);
		if (!prior) counts.set(id, { a, b, origin, weight: 1 });
		else counts.set(id, { a, b, origin: originRank(origin) < originRank(prior.origin) ? origin : prior.origin, weight: prior.weight + 1 });
	};
	for (const node of nodes) {
		let titleMatch: string | null | undefined;
		const titleNode = () => {
			if (titleMatch !== undefined) return titleMatch;
			const matches = new Set<string>();
			for (const text of [node.name, ...(node.aliases ?? [])]) {
				for (const id of byTitle.get(normalizeBridgeTitle(text ?? "")) ?? []) matches.add(id);
			}
			titleMatch = matches.size === 1 ? [...matches][0]! : null;
			return titleMatch;
		};
		for (const point of node.provenance ?? []) {
			if (point.chatId !== record.id) continue;
			let planNode: string | null = null;
			if (point.messageId) {
				const { indexOf, turns, checks } = place();
				const index = indexOf.get(point.messageId);
				if (index !== undefined) planNode = nodeAtMessage(index, turns, checks);
			}
			if (planNode) {
				count(planNode, node.id, "provenance");
				continue;
			}
			const byName = titleNode();
			if (byName) count(byName, node.id, "title");
		}
	}
	return [...counts.values()].sort((x, y) => x.a.localeCompare(y.a) || x.b.localeCompare(y.b));
}

/** FNV-1a over a string, as 8 hex digits: a cheap, stable fingerprint. */
function fingerprint(text: string): string {
	let hash = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) {
		hash ^= text.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return hash.toString(16).padStart(8, "0");
}

/** Per session, the propositions with provenance in it and a fingerprint
 *  of those points (and of the names and aliases a title match reads): a
 *  session's links need recomputing when its fingerprint changes. */
export function provenanceIndex<T extends PlanGraphNode>(nodes: readonly T[]): Map<string, { fingerprint: string; nodes: T[] }> {
	const parts = new Map<string, { lines: string[]; nodes: T[] }>();
	for (const node of nodes) {
		const chats = new Set<string>();
		for (const point of node.provenance ?? []) {
			const entry = parts.get(point.chatId) ?? parts.set(point.chatId, { lines: [], nodes: [] }).get(point.chatId)!;
			entry.lines.push(`${node.id}@${point.messageId}|${node.name}|${(node.aliases ?? []).join("|")}`);
			if (!chats.has(point.chatId)) {
				chats.add(point.chatId);
				entry.nodes.push(node);
			}
		}
	}
	const out = new Map<string, { fingerprint: string; nodes: T[] }>();
	for (const [chatId, entry] of parts) {
		out.set(chatId, { fingerprint: `${entry.lines.length}:${fingerprint(entry.lines.sort().join("\n"))}`, nodes: entry.nodes });
	}
	return out;
}

// ─── topic ↔ plan / graph ───────────────────────────────────────────────────

/** The bank's `topic ↔ plan/graph` links, from its questions' topics and
 *  links (see the header for the threshold). */
export function topicBridgesOfQuestions(questions: ReadonlyArray<{ topicId?: string; links: readonly string[] }>): MasteryBridge[] {
	const totals = new Map<string, number>();
	const linked = new Map<string, Map<string, number>>();
	for (const question of questions) {
		if (!question.topicId) continue;
		const topic = topicEntityKey(question.topicId);
		if (!parseEntityKey(topic)) continue;
		totals.set(topic, (totals.get(topic) ?? 0) + 1);
		const counts = linked.get(topic) ?? linked.set(topic, new Map()).get(topic)!;
		for (const key of new Set(question.links)) {
			const parsed = parseEntityKey(key);
			if (!parsed || parsed.kind === "topic") continue;
			counts.set(key, (counts.get(key) ?? 0) + 1);
		}
	}
	const out: MasteryBridge[] = [];
	for (const [topic, counts] of linked) {
		const total = totals.get(topic) ?? 0;
		for (const [key, n] of counts) {
			if (n >= TOPIC_LINK_MIN_QUESTIONS || (total > 0 && n / total >= TOPIC_LINK_MIN_SHARE)) {
				out.push({ a: topic, b: key, origin: "question-link", weight: n });
			}
		}
	}
	return out.sort((x, y) => x.a.localeCompare(y.a) || x.b.localeCompare(y.b));
}
