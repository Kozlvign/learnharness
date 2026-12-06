/**
 * What the study sheet writer reads about one node (fork feature,
 * docs/study-sheets.md), gathered deterministically from the graph and the
 * node's source session:
 *
 *   - the node itself (name, statement, other phrasings);
 *   - the reasoning chains around it: the premise groups that conclude it
 *     and the conclusions it helps reach;
 *   - the session it came from: the tutor's explanations around the
 *     passage the node is anchored to (its first provenance point in a
 *     session that still exists), about SESSION_EXCERPT_CHARS of them,
 *     more after the passage than before (the explanation follows it);
 *   - that session's demos, figures, shown images and diagrams, with short
 *     ids the writer may cite;
 *   - that session's worked examples (the tutor's worked_example cards,
 *     docs/worked-examples.md), the nearest to the passage first.
 *
 * Imported notes are not kept as text (the browser uploaded them), so a
 * node from notes is written from its statement and the graph alone.
 */
import type { ChatRecord } from "../../core/contracts.ts";
import type { GraphChain, GraphNode, NotesSource } from "../../core/contracts/graph.ts";
import { messageViewLines } from "../../core/coverage.ts";
import { getGraph } from "../../core/graph.ts";
import { failedOutputCallIds } from "../../core/native-messages.ts";
import { sessionMaterials, type SessionMaterial } from "../../core/session-materials.ts";
import { textPartMessageId } from "../../core/session-navigation.ts";
import type { LhMessage } from "../../core/native-messages.ts";
import { projectView, type LhViewMessage } from "../../core/view.ts";
import type {
	StudySheetIdea,
	StudySheetMaterialChoice,
	StudySheetSessionExample,
	StudySheetWriterContext,
} from "../../agent/subagents/study-sheet-writer.ts";

/** About how much of the primary session the writer reads (characters). */
export const SESSION_EXCERPT_CHARS = 12_000;
/** Shared character budget for later sessions where the idea reappeared. */
const ADDITIONAL_SESSIONS_BUDGET = 4_000;
const ADDITIONAL_SESSIONS_MAX = 2;
/** The most materials offered to the writer. */
const MATERIALS_MAX = 12;
/** How much of a material's brief is shown. */
const ABOUT_CHARS = 300;
/** The most worked examples offered to the writer (each one whole). */
export const WORKED_EXAMPLES_MAX = 3;

export interface StudySheetContextDeps {
	readNodes(): GraphNode[];
	readChains(): GraphChain[];
	readSources(): NotesSource[];
	getChat(chatId: string): ChatRecord | null;
}

export interface BuiltStudySheetContext {
	context: StudySheetWriterContext;
	/** The session the sheet is written from, when there is one. */
	sourceChatId?: string;
	sourceMessageId?: string;
	/** Snapshot counts for live staleness detection. */
	provenanceCount: number;
	workedExamplesCount: number;
	pitfallsCount: number;
}

const ideaOf = (node: GraphNode): StudySheetIdea => ({ id: node.id, name: node.name, statement: node.statement });

/** The tutor's prose around the anchor, as passages in transcript order.
 *  The anchor's passage comes first in the budget, then two passages after
 *  it for each one before it. Pure over the record. */
export function sessionExcerpt(record: ChatRecord, anchorId: string | undefined, budget = SESSION_EXCERPT_CHARS): string {
	const failed = failedOutputCallIds(record.messages);
	const passages = record.messages.flatMap((message) => {
		const text = messageViewLines(message, message.id, failed)
			.map((line) => line.replace(/^TEACHER \[[^\]]*\] /, ""))
			.join("\n\n")
			.trim();
		return text ? [{ id: message.id, text }] : [];
	});
	if (passages.length === 0) return "";
	let anchor = anchorId ? passages.findIndex((p) => p.id === anchorId) : -1;
	if (anchor < 0) anchor = 0;
	const chosen = new Set<number>([anchor]);
	let used = passages[anchor]!.text.length;
	let before = anchor - 1;
	let after = anchor + 1;
	let turn = 0;
	while ((before >= 0 || after < passages.length) && used < budget) {
		// after, after, before, after, after, before, …
		const takeAfter = after < passages.length && (turn % 3 !== 2 || before < 0);
		const index = takeAfter ? after++ : before--;
		turn += 1;
		const length = passages[index]!.text.length;
		if (used + length > budget && chosen.size > 0) {
			if (takeAfter) after = passages.length;
			else before = -1;
			continue;
		}
		chosen.add(index);
		used += length;
	}
	const ordered = [...chosen].sort((a, b) => a - b);
	const parts: string[] = [];
	let previous = -1;
	for (const index of ordered) {
		if (previous >= 0 && index > previous + 1) parts.push("[…]");
		const passage = passages[index]!;
		const text = passage.text.length > budget ? `${passage.text.slice(0, budget)}…` : passage.text;
		parts.push(index === anchor ? `⟶ ${text}` : text);
		previous = index;
	}
	return parts.join("\n\n");
}

/** Each material's NATIVE message index, for "before / after the passage"
 *  (the view merges a turn's tutor messages into one; the anchor is a
 *  native message id). Text parts name their native message in their id
 *  ("<id>-t<n>"); a shown image, the message that called the tool. */
function materialIndex(messages: readonly LhMessage[]): (item: SessionMaterial) => number | undefined {
	const byMessage = new Map<string, number>();
	const byToolCall = new Map<string, number>();
	messages.forEach((message, index) => {
		byMessage.set(message.id, index);
		const content = (message as { content?: unknown }).content;
		if (!Array.isArray(content)) return;
		for (const block of content as Array<{ type?: unknown; id?: unknown }>) {
			if (block?.type === "toolCall" && typeof block.id === "string") byToolCall.set(block.id, index);
		}
	});
	return (item) => {
		switch (item.kind) {
			case "demo":
			case "figure":
				return byMessage.get(item.messageId);
			case "image":
			case "worked-example":
			case "explainer":
				return byToolCall.get(item.toolCallId);
			case "diagram": {
				const messageId = textPartMessageId(item.textPartId) ?? item.textPartId.replace(/:\d+$/, "");
				return byMessage.get(messageId);
			}
			default:
				return undefined;
		}
	};
}

/** What each demo and figure was made to show: the dispatching call's brief. */
function briefsOf(view: readonly LhViewMessage[]): Map<string, string> {
	const byCall = new Map<string, string>();
	for (const message of view) {
		for (const part of message.parts) {
			const brief = (part.input as { brief?: unknown } | undefined)?.brief;
			if ((part.type === "tool-demo" || part.type === "tool-visual") && part.toolCallId && typeof brief === "string") byCall.set(part.toolCallId, brief);
		}
	}
	const byMessage = new Map<string, string>();
	for (const message of view) {
		const toolCallId = (message.metadata as { subagentResult?: { toolCallId?: string } } | undefined)?.subagentResult?.toolCallId;
		const brief = toolCallId ? byCall.get(toolCallId) : undefined;
		if (brief) byMessage.set(message.id, brief);
	}
	return byMessage;
}

function position(index: number | undefined, anchor: number): string {
	if (index === undefined || anchor < 0) return "in the session";
	if (index === anchor) return "at the passage";
	const distance = Math.abs(index - anchor);
	const messages = distance === 1 ? "1 message" : `${distance} messages`;
	return index < anchor ? `${messages} before the passage` : `${messages} after the passage`;
}

/** Items with their native index, the nearest to the anchor first (in
 *  transcript order without an anchor), ties in transcript order. */
function nearestFirst<T extends SessionMaterial>(items: readonly T[], indexOf: (item: SessionMaterial) => number | undefined, anchor: number) {
	return items
		.map((item, order) => ({ item, order, index: indexOf(item) }))
		.sort((a, b) => anchor < 0 || a.index === undefined || b.index === undefined
			? a.order - b.order
			: Math.abs(a.index - anchor) - Math.abs(b.index - anchor) || a.order - b.order);
}

function clip(text: string, max: number): string {
	const flat = text.replace(/\s+/g, " ").trim();
	return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/** The session's materials the writer may cite, nearest to the passage
 *  first (at most MATERIALS_MAX), then numbered in transcript order. */
export function sessionMaterialChoices(record: ChatRecord, anchorId: string | undefined): StudySheetMaterialChoice[] {
	const view = projectView(record.messages);
	const items = sessionMaterials(view, { plan: false }).filter((item): item is Extract<SessionMaterial, { kind: "demo" | "figure" | "image" | "diagram" | "explainer" }> =>
		item.kind === "demo" || item.kind === "figure" || item.kind === "image" || item.kind === "diagram" || item.kind === "explainer");
	if (items.length === 0) return [];
	const indexOf = materialIndex(record.messages);
	const anchor = anchorId ? record.messages.findIndex((m) => m.id === anchorId) : -1;
	const briefs = briefsOf(view);
	const nearest = nearestFirst(items, indexOf, anchor)
		.slice(0, MATERIALS_MAX)
		.sort((a, b) => a.order - b.order);
	return nearest.map(({ item, index }, n) => {
		let about: string | undefined;
		if (item.kind === "demo" || item.kind === "figure") about = briefs.get(item.messageId);
		else if (item.kind === "diagram") about = item.chart;
		else if (item.kind === "explainer") about = `${item.explainer.kind}: ${item.explainer.core}`;
		return {
			localId: `M${n + 1}`,
			chatId: record.id,
			materialId: item.id,
			kind: item.kind,
			...(item.title ? { title: item.title } : {}),
			...(about ? { about: clip(about, ABOUT_CHARS) } : {}),
			position: position(index, anchor),
		};
	});
}

/** The session's worked examples, the nearest to the passage first (at
 *  most WORKED_EXAMPLES_MAX), each with where it sits. */
export function sessionWorkedExamples(record: ChatRecord, anchorId: string | undefined): StudySheetSessionExample[] {
	const items = sessionMaterials(projectView(record.messages), { plan: false })
		.filter((item): item is Extract<SessionMaterial, { kind: "worked-example" }> => item.kind === "worked-example");
	if (items.length === 0) return [];
	const anchor = anchorId ? record.messages.findIndex((m) => m.id === anchorId) : -1;
	return nearestFirst(items, materialIndex(record.messages), anchor)
		.slice(0, WORKED_EXAMPLES_MAX)
		.map(({ item, index }) => ({ position: position(index, anchor), example: item.example }));
}

/** The writer's context for one node, or null when the node is gone. */
export function buildStudySheetContext(
	nodeId: string,
	deps: StudySheetContextDeps,
	instruction?: string,
	personalPitfalls?: readonly string[],
): BuiltStudySheetContext | null {
	const graph = getGraph(deps);
	const node = graph.nodes.find((n) => n.id === nodeId);
	if (!node) return null;
	const byId = new Map(graph.nodes.map((n) => [n.id, n]));
	const derivedFrom = graph.chains
		.filter((chain) => chain.conclusion === nodeId)
		.map((chain) => chain.premises.flatMap((id) => {
			const premise = byId.get(id);
			return premise ? [ideaOf(premise)] : [];
		}))
		.filter((group) => group.length > 0);
	const leadsTo = graph.chains.flatMap((chain) => {
		if (!chain.premises.includes(nodeId)) return [];
		const conclusion = byId.get(chain.conclusion);
		if (!conclusion) return [];
		const together = chain.premises.flatMap((id) => {
			const premise = id === nodeId ? undefined : byId.get(id);
			return premise ? [ideaOf(premise)] : [];
		});
		return [{ conclusion: ideaOf(conclusion), together }];
	});

	// Gather all distinct live provenance sessions (first = primary birth session,
	// later ones = multi-session reappearances).
	const liveSessions: Array<{ chat: ChatRecord; anchorId?: string }> = [];
	const seenChats = new Set<string>();
	for (const point of node.provenance) {
		if (point.chatId.startsWith("src_") || seenChats.has(point.chatId)) continue;
		const chat = deps.getChat(point.chatId);
		if (!chat) continue;
		seenChats.add(point.chatId);
		liveSessions.push({ chat, anchorId: point.messageId || undefined });
	}
	const primary = liveSessions[0] ?? null;
	const record = primary?.chat ?? null;
	const anchorId = primary?.anchorId;

	let notesFile: string | undefined;
	if (!record) {
		const sourceId = node.provenance.find((point) => point.chatId.startsWith("src_"))?.chatId;
		notesFile = sourceId ? deps.readSources().find((s) => s.id === sourceId)?.filePath : undefined;
	}

	const additionalSessions: Array<{ title: string; excerpt: string }> = [];
	const extras = liveSessions.slice(1, 1 + ADDITIONAL_SESSIONS_MAX);
	if (extras.length > 0) {
		const perSessionBudget = Math.floor(ADDITIONAL_SESSIONS_BUDGET / extras.length);
		for (const extra of extras) {
			const excerpt = sessionExcerpt(extra.chat, extra.anchorId, perSessionBudget);
			if (excerpt) additionalSessions.push({ title: extra.chat.title ?? "", excerpt });
		}
	}

	// Collect worked examples across all live sessions (primary nearest first, then later sessions).
	const workedExamples: StudySheetSessionExample[] = [];
	let totalWorkedExamples = 0;
	for (const entry of liveSessions) {
		const found = sessionWorkedExamples(entry.chat, entry.anchorId);
		totalWorkedExamples += found.length;
		for (const item of found) {
			if (workedExamples.length < WORKED_EXAMPLES_MAX) workedExamples.push(item);
		}
	}

	const cleanedPitfalls = (personalPitfalls ?? []).map((p) => p.trim()).filter(Boolean).slice(0, 8);

	const context: StudySheetWriterContext = {
		idea: { ...ideaOf(node), aliases: node.aliases },
		derivedFrom,
		leadsTo,
		session: record ? { title: record.title ?? "", excerpt: sessionExcerpt(record, anchorId) } : null,
		...(additionalSessions.length > 0 ? { additionalSessions } : {}),
		...(notesFile ? { notesFile } : {}),
		materials: record ? sessionMaterialChoices(record, anchorId) : [],
		workedExamples,
		...(cleanedPitfalls.length > 0 ? { personalPitfalls: cleanedPitfalls } : {}),
		...(instruction?.trim() ? { instruction: instruction.trim() } : {}),
	};
	return {
		context,
		...(record ? { sourceChatId: record.id } : {}),
		...(anchorId ? { sourceMessageId: anchorId } : {}),
		provenanceCount: liveSessions.length,
		workedExamplesCount: totalWorkedExamples,
		pitfallsCount: cleanedPitfalls.length,
	};
}
