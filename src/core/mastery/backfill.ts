/**
 * Mastery evidence folded out of session records (fork feature,
 * docs/questions-and-mastery.md). Pure: one chat record in, its evidence
 * drafts, entity snapshots and plan edges out. The server ledger stamps and
 * stores them; folding the same record again gives the same drafts (stable
 * dedupe keys), so ingestion is idempotent and old sessions backfill.
 *
 *  - Teaching: every answered teach check (quiz, explain, teach-variant
 *    plugin questions) tagged with a plan node. Predictions are left out:
 *    they come before the step is taught. A quiz answer is graded by its
 *    option; "I don't know" is a miss; a free-recall answer the tutor
 *    grades only in prose is `ungraded`.
 *  - Practice: every concluded problem with targets (src/core/evidence.ts).
 *    Dismissed problems are no practice.
 *  - A teach miss keeps its autopsy (bugs.ts) from `record_check_verdict`;
 *    a confident miss with a gap slug and no bug named takes the gap as its
 *    bug.
 *
 * Browser-safe.
 */

import { healEncodedArguments } from "../argument-heal.ts";
import type { ChatRecord } from "../contracts/chat.ts";
import type { GraphNode } from "../contracts/graph.ts";
import { MISS_CLASSES, practiceEvidenceOf, type MissClass } from "../evidence.ts";
import { PRACTICE_PROBLEM_TOOL, type LhMessage } from "../native-messages.ts";
import { readPluginQuestionMessageAnnotation } from "../plugin-questions.ts";
import { normalizeQuizType, questionHints, TEACH_INTENTS } from "../question-core.ts";
import { ERROR_HUNT_TOOL } from "../questions/error-hunt-core.ts";
import {
	CHECK_VERDICT_TOOL,
	CONFIDENCE_CERTAIN_FROM,
	clipMasteryLabel,
	graphEntityKey,
	MASTERY_ELAPSED_MS_MAX,
	normalizeBugSlug,
	parseCheckVerdictDetails,
	parseEntityKey,
	planEntityKey,
	type CheckVerdictRecord,
	type MasteryAutopsy,
	type MasteryEntity,
	type MasteryEventDraft,
} from "./contract.ts";
import { planDagEdges, type MasteryDagEdge } from "./dag.ts";

/** An entity's snapshot as a fold sees it; the ledger adds the dates. */
export type MasteryEntityDraft = Omit<MasteryEntity, "firstSeenAt" | "updatedAt" | "missing">;

export interface MasteryChatFold {
	events: MasteryEventDraft[];
	/** Teaching: every node of the session's plans, touched or not.
	 *  Practice: the propositions its problems targeted. */
	entities: MasteryEntityDraft[];
	/** Teaching: the session's prerequisite edges. */
	edges: MasteryDagEdge[];
}

export type MasteryFoldRecord = Pick<ChatRecord, "id" | "title" | "kind" | "messages" | "tree" | "atlas">;
export type MasteryFoldNode = Pick<GraphNode, "id" | "name"> & Partial<Pick<GraphNode, "statement">>;

const TEACH_HEAL_SCHEMA = {
	properties: {
		type: { anyOf: [{ const: "predict" }, { const: "check" }] },
		intent: { anyOf: TEACH_INTENTS.map((intent) => ({ const: intent })) },
		rung: { type: "integer" },
		hints: { type: "array" },
	},
};

const MIXED_INTENTS = new Set(["review", "exam"]);

function record(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function text(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function finiteNumber(value: unknown): number | undefined {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
	return undefined;
}

function isoOf(ms: unknown): string | null {
	return typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null;
}

type ToolResultMessage = Extract<LhMessage, { role: "toolResult" }>;

/** A teach miss's autopsy: what `record_check_verdict` named, and for a
 *  confident miss with a gap slug and no bug named, the gap as its bug. */
function teachAutopsyOf(
	verdict: CheckVerdictRecord | undefined,
	miss: { incorrect: boolean; confidence?: number; gap?: string; at: string },
): MasteryAutopsy | undefined {
	if (!miss.incorrect) return undefined;
	const confident = miss.confidence !== undefined && miss.confidence >= CONFIDENCE_CERTAIN_FROM;
	const bugSlug = verdict?.bugSlug ?? (confident ? normalizeBugSlug(miss.gap) : undefined);
	const assumedRule = verdict?.assumedRule;
	const confusedWithKey = verdict?.confusedWithKey;
	if (!bugSlug && !assumedRule && !confusedWithKey) return undefined;
	return {
		...(assumedRule ? { assumedRule } : {}),
		...(bugSlug ? { bugSlug } : {}),
		...(confusedWithKey ? { confusedWithKey } : {}),
		recordedAt: miss.at,
	};
}

/** A teach error hunt's answer record (question-core QuestionErrorHuntAnswer),
 *  read defensively: its zero-token grade and its soft hooks. */
function teachErrorHuntOf(details: Record<string, unknown>): { outcome?: "correct" | "partial" | "incorrect"; needsOpenGrade: boolean; firstBreak?: string; falsePositive: boolean; missClass?: MissClass } | null {
	const hunt = record(details.errorHunt);
	if (!hunt) return null;
	const outcome = hunt.outcome === "correct" || hunt.outcome === "partial" || hunt.outcome === "incorrect" ? hunt.outcome : undefined;
	const missClass = typeof hunt.missClass === "string" && (MISS_CLASSES as readonly string[]).includes(hunt.missClass) ? (hunt.missClass as MissClass) : undefined;
	return {
		...(outcome ? { outcome } : {}),
		needsOpenGrade: hunt.needsOpenGrade === true,
		...(text(hunt.firstBreak) ? { firstBreak: text(hunt.firstBreak) } : {}),
		falsePositive: hunt.falsePositive === true,
		...(missClass ? { missClass } : {}),
	};
}

/** The session's answered teach checks tagged with a plan node. */
export function teachMasteryEvents(rec: Pick<ChatRecord, "id" | "kind" | "messages">): MasteryEventDraft[] {
	if (rec.kind === "practice") return [];
	const results = new Map<string, ToolResultMessage>();
	const verdicts = new Map<string, CheckVerdictRecord>();
	for (const message of rec.messages) {
		if (message.role === "toolResult") {
			results.set(message.toolCallId, message);
			if (!message.isError && message.toolName === CHECK_VERDICT_TOOL) {
				const parsed = parseCheckVerdictDetails(message.details);
				if (parsed) verdicts.set(parsed.toolCallId, parsed);
			}
		}
	}
	const drafts: MasteryEventDraft[] = [];
	const seen = new Set<string>();
	for (const message of rec.messages) {
		if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
		for (const [contentIndex, block] of message.content.entries()) {
			if (block.type !== "toolCall" || seen.has(block.id)) continue;
			const annotation = readPluginQuestionMessageAnnotation(message, contentIndex);
			let rawInput: unknown;
			if (annotation.status !== "absent") {
				if (annotation.status !== "posed" || annotation.snapshot.variant !== "teach") continue;
				rawInput = annotation.snapshot.input;
			} else if (block.name === "quiz" || block.name === "explain" || block.name === ERROR_HUNT_TOOL) {
				rawInput = block.arguments;
			} else {
				continue;
			}
			const args = record(healEncodedArguments(rawInput ?? {}, TEACH_HEAL_SCHEMA)) ?? {};
			if (normalizeQuizType(args.type) === "predict") continue;
			const nodeId = text(args.nodeId);
			if (!nodeId) continue;
			const entityKey = planEntityKey(rec.id, nodeId);
			if (!parseEntityKey(entityKey)) continue;
			const result = results.get(block.id);
			if (!result || result.isError) continue;
			const details = record(result.details);
			if (!details || details.dismissed === true) continue;

			const dontKnow = details.dontKnow === true;
			const verdict = !dontKnow && typeof details.correct !== "boolean" ? verdicts.get(block.id) : undefined;
			// Fork, Wave 2 (docs/deep-rigor.md): an error hunt's pick grades
			// itself; the tutor's verdict, when recorded, has the last word.
			const hunt = block.name === ERROR_HUNT_TOOL && !dontKnow ? teachErrorHuntOf(details) : null;
			const huntOutcome = hunt?.outcome && !hunt.needsOpenGrade ? hunt.outcome : undefined;
			const outcome = typeof details.correct === "boolean"
				? (details.correct ? "correct" : "incorrect")
				: dontKnow
					? "incorrect"
					: verdict
						? verdict.verdict
						: huntOutcome ?? "ungraded";
			const at = isoOf(result.timestamp) ?? isoOf(message.timestamp);
			if (!at) continue;
			seen.add(block.id);
			const intent = text(args.intent);
			const rung = finiteNumber(args.rung);
			const gap = text(args.gap);
			const confidence = finiteNumber(details.confidence);
			const elapsedMs = finiteNumber(details.elapsedMs);
			// The autopsy rides on any answered check's verdict (a quiz's too).
			const miss = outcome === "incorrect" || outcome === "partial";
			const plantedBug = block.name === ERROR_HUNT_TOOL && miss ? normalizeBugSlug(args.bugSlug) : undefined;
			const autopsy = teachAutopsyOf(verdicts.get(block.id), {
				incorrect: miss,
				...(confidence !== undefined && !dontKnow ? { confidence } : {}),
				...(gap ? { gap } : {}),
				at,
			}) ?? (plantedBug ? { bugSlug: plantedBug, recordedAt: at } : undefined);
			const missClass = verdict?.missClass ?? (miss && !verdict ? hunt?.missClass : undefined);
			const hintsRevealed = finiteNumber(details.hintsRevealed);
			const hintsTotal = finiteNumber(details.hintsTotal) ?? questionHints(args).length;
			const format =
				block.name === "explain" || block.name === ERROR_HUNT_TOOL || (typeof details.correct !== "boolean" && Boolean(text(details.text) ?? text(details.other)))
					? "open"
					: "mcq";
			const hasImageBlocks =
				Array.isArray(result.content) && result.content.some((block) => block.type === "image");
			const attachments = record(details.attachments);
			const hasAnswerImages =
				(Array.isArray(attachments?.answer) && attachments.answer.length > 0) ||
				(Array.isArray(record(details.images)?.answer) && (record(details.images)!.answer as unknown[]).length > 0);
			const hasThinkingImages =
				(Array.isArray(attachments?.thinking) && attachments.thinking.length > 0) ||
				(Array.isArray(record(details.images)?.thinking) && (record(details.images)!.thinking as unknown[]).length > 0);
			const hasThinking = Boolean(text(details.thinking) ?? text(details.note)) || hasThinkingImages || (format === "mcq" && hasImageBlocks);
			const reasoning =
				hunt !== null ||
				(format === "open"
					? Boolean(text(details.text) ?? text(details.other)) || hasAnswerImages || hasImageBlocks
					: hasThinking);
			const label = clipMasteryLabel(text(args.question) ?? text(args.claim));
			drafts.push({
				// Stable dedupeKey without `:verdict` suffix so a later `record_check_verdict`
				// cleanly replaces the initial `ungraded` event in the ledger instead of duplicating it.
				dedupeKey: `teach:${rec.id}:${block.id}`,
				at,
				source: "teach",
				entityKeys: [entityKey],
				outcome,
				mixedContext: intent !== undefined && MIXED_INTENTS.has(intent),
				format,
				...(reasoning ? { reasoning: true } : {}),
				...(rung !== undefined && Number.isInteger(rung) && rung >= 1 && rung <= 6 ? { rung } : {}),
				...(hintsRevealed !== undefined && hintsRevealed > 0 ? { hintsRevealed: Math.floor(hintsRevealed) } : {}),
				...(hintsTotal > 0 ? { hintsTotal: Math.floor(hintsTotal) } : {}),
				...(confidence !== undefined && !dontKnow ? { confidence: Math.max(0, Math.min(100, confidence)) } : {}),
				...(dontKnow ? { dontKnow: true } : {}),
				...(missClass ? { missClass } : {}),
				...(intent ? { intent } : {}),
				...(gap ? { gap } : {}),
				ref: { chatId: rec.id, callId: block.id },
				...(label ? { label } : {}),
				...(elapsedMs !== undefined && elapsedMs > 0 ? { elapsedMs: Math.min(MASTERY_ELAPSED_MS_MAX, Math.round(elapsedMs)) } : {}),
				...(autopsy ? { autopsy } : {}),
				...(block.name === ERROR_HUNT_TOOL
					? {
							activityTag: "error_hunt" as const,
							...(hunt?.firstBreak ? { firstBreak: hunt.firstBreak } : {}),
							...(hunt?.falsePositive ? { falsePositive: true } : {}),
						}
					: {}),
			});
		}
	}
	return drafts;
}

function problemStatements(messages: readonly LhMessage[]): Map<string, string> {
	const statements = new Map<string, string>();
	for (const message of messages) {
		if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
		for (const block of message.content) {
			if (block.type !== "toolCall" || block.name !== PRACTICE_PROBLEM_TOOL) continue;
			const args = record(healEncodedArguments(block.arguments ?? {}, { properties: {} }));
			const statement = text(args?.statement);
			if (statement) statements.set(block.id, statement);
		}
	}
	return statements;
}

/** The session's concluded practice problems with targets. */
export function practiceMasteryEvents(
	rec: Pick<ChatRecord, "id" | "kind" | "messages">,
	nodes: readonly MasteryFoldNode[],
): MasteryEventDraft[] {
	if (rec.kind !== "practice") return [];
	const statements = problemStatements(rec.messages);
	const drafts: MasteryEventDraft[] = [];
	for (const item of practiceEvidenceOf(rec, nodes)) {
		if (item.outcome === "dismissed" || item.targets.length === 0) continue;
		const at = isoOf(item.concludedAt) ?? isoOf(item.posedAt);
		if (!at) continue;
		const entityKeys = item.targets.map(graphEntityKey).filter((key) => parseEntityKey(key) !== null);
		if (entityKeys.length === 0) continue;
		const label = clipMasteryLabel(statements.get(item.problemCallId));
		drafts.push({
			dedupeKey: `practice:${rec.id}:${item.problemCallId}`,
			at,
			source: "practice",
			entityKeys,
			outcome: item.outcome === "solved" || item.outcome === "solvedWithHints" ? "correct" : "incorrect",
			mixedContext: item.targetContext !== "only-pick",
			format: "open",
			reasoning: true,
			...(item.mode ? { practiceMode: item.mode } : {}),
			...(item.rung ? { hintRung: item.rung } : {}),
			...(item.missClass ? { missClass: item.missClass } : {}),
			...(item.targetContext === "only-pick" ? { givenAway: true } : {}),
			ref: {
				chatId: rec.id,
				callId: item.problemCallId,
				...(item.concludeCallId ? { concludeCallId: item.concludeCallId } : {}),
			},
			...(label ? { label } : {}),
		});
	}
	return drafts;
}

/** Every node of the session's plans (an Atlas's, or the single plan). */
export function planMasteryEntities(rec: Pick<ChatRecord, "id" | "title" | "tree" | "atlas">): MasteryEntityDraft[] {
	const out: MasteryEntityDraft[] = [];
	const seen = new Set<string>();
	const push = (draft: MasteryEntityDraft) => {
		if (seen.has(draft.key) || !parseEntityKey(draft.key)) return;
		seen.add(draft.key);
		out.push(draft);
	};
	if (rec.atlas) {
		rec.atlas.plans.forEach((plan, planOrder) => {
			plan.tree?.nodes.forEach((node, nodeOrder) => {
				push({
					key: planEntityKey(rec.id, node.id),
					kind: "plan",
					title: node.title || node.id,
					...(node.summary ? { detail: node.summary } : {}),
					chatId: rec.id,
					chatTitle: rec.title,
					courseTitle: rec.atlas!.title,
					planId: plan.id,
					planTitle: plan.title,
					planOrder,
					nodeId: node.id,
					nodeOrder,
				});
			});
		});
		return out;
	}
	rec.tree?.nodes.forEach((node, nodeOrder) => {
		push({
			key: planEntityKey(rec.id, node.id),
			kind: "plan",
			title: node.title || node.id,
			...(node.summary ? { detail: node.summary } : {}),
			chatId: rec.id,
			chatTitle: rec.title,
			nodeId: node.id,
			nodeOrder,
		});
	});
	return out;
}

export function graphMasteryEntity(node: MasteryFoldNode): MasteryEntityDraft {
	return {
		key: graphEntityKey(node.id),
		kind: "graph",
		title: node.name || node.id,
		...(node.statement ? { detail: node.statement } : {}),
		propositionId: node.id,
	};
}

/** One session's evidence, entities and edges. */
export function masteryFoldOfChat(rec: MasteryFoldRecord, nodes: readonly MasteryFoldNode[]): MasteryChatFold {
	if (rec.kind === "practice") {
		const events = practiceMasteryEvents(rec, nodes);
		const byId = new Map(nodes.map((node) => [node.id, node]));
		const touched = new Set(events.flatMap((event) => event.entityKeys));
		const entities: MasteryEntityDraft[] = [];
		for (const key of touched) {
			const parsed = parseEntityKey(key);
			const node = parsed?.kind === "graph" ? byId.get(parsed.propositionId) : undefined;
			if (node) entities.push(graphMasteryEntity(node));
		}
		return { events, entities, edges: [] };
	}
	return { events: teachMasteryEvents(rec), entities: planMasteryEntities(rec), edges: planDagEdges(rec.id, rec) };
}
