/**
 * The causal diff of a blank-canvas recall (fork, Wave 3 — Pillar 3.1).
 * Deterministic and model-free; the optional semantic alignment only
 * replaces the text alignment of free nodes.
 *
 *  1. Align the learner's nodes to the reference: given nodes by their
 *     canonical id; free nodes (level 2 slots, level 3 generators) by text
 *     overlap with the label, statement and aliases, one-to-one.
 *  2. Diff every reference argument `P ⇒ C`:
 *     - green `exact_match`: one learner argument with exactly P ⇒ C;
 *     - amber `split_joint_premise`: P's members linked to C separately,
 *       never as one conjunction;
 *     - amber `partial_premises`: a conjunction into C missing (or adding)
 *       co-premises;
 *     - amber `inverted_direction`: C ⇒ p for a premise p (cause ↔ effect,
 *       necessary ↔ sufficient);
 *     - red `missing_link`: nothing.
 *     A learner argument not in the reference is a neutral extra.
 *  3. Metrics, suggestions and the ledger's evidence.
 *
 * Pure; browser-safe.
 */

import type { MasteryEventDraft } from "../mastery/contract.ts";
import {
	RECALL_LEVEL_RUNG,
	type RecallArgumentVerdict,
	type RecallCanvasSubmission,
	type RecallDiff,
	type RecallDiffMetrics,
	type RecallExtraArgument,
	type RecallLevel,
	type RecallNodeAlignment,
	type RecallReference,
	type RecallRefNode,
	type RecallStudentNode,
	type RecallSuggestion,
	type RecallVerdictKind,
} from "./contract.ts";

// ─── text alignment ─────────────────────────────────────────────────────────

const STOPWORDS = new Set(
	[
		"the", "and", "for", "are", "with", "that", "this", "from", "into", "its", "has", "have", "was", "were", "not", "but", "any", "all", "can", "when", "then", "than", "each", "every", "via", "per",
		"uma", "um", "dos", "das", "nos", "nas", "com", "por", "para", "que", "como", "sao", "ser", "seu", "sua", "seus", "suas", "pelo", "pela", "mais", "menos", "entre", "sobre", "quando", "cada", "todo", "toda",
	],
);

/** Lowercase, accents stripped, words of 3+ characters (or digits), light
 *  plural folding. */
export function recallTokens(text: string): Set<string> {
	const words = text
		.normalize("NFKD")
		.replace(/[̀-ͯ]/g, "")
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter((word) => (word.length >= 3 || /^\d+$/.test(word)) && !STOPWORDS.has(word))
		.map((word) => (word.length > 4 && word.endsWith("s") ? word.slice(0, -1) : word));
	return new Set(words);
}

function dice(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
	if (a.size === 0 || b.size === 0) return 0;
	let shared = 0;
	for (const token of a) if (b.has(token)) shared += 1;
	return (2 * shared) / (a.size + b.size);
}

/** How well a learner's free text names a reference node: the best Dice
 *  overlap against its label, statement and aliases (0–1). */
export function recallTextSimilarity(student: Pick<RecallStudentNode, "label" | "statement">, node: RecallRefNode): number {
	const own = recallTokens(`${student.label} ${student.statement ?? ""}`);
	const label = recallTokens(student.label);
	let best = 0;
	for (const candidate of [node.label, node.statement ?? "", ...node.aliases]) {
		if (!candidate) continue;
		const tokens = recallTokens(candidate);
		best = Math.max(best, dice(own, tokens), dice(label, tokens));
	}
	return Math.round(best * 100) / 100;
}

/** A free node is aligned at or above this overlap… */
export const RECALL_ALIGN_THRESHOLD = 0.45;
/** …or, filling a level-2 slot, at or above this one with the node the
 *  slot hides. */
export const RECALL_SLOT_ALIGN_THRESHOLD = 0.3;

/**
 * One reference node per learner node at most, one learner node per
 * reference node at most. `slotAnswers` maps a level-2 slot to the node it
 * hides; `semantic` (the optional model alignment) overrides text for free
 * nodes.
 */
export function alignRecallNodes(
	students: readonly RecallStudentNode[],
	reference: RecallReference,
	options: { slotAnswers?: Readonly<Record<string, string>>; semantic?: ReadonlyMap<string, { canonicalId: string | null; confidence: number }> } = {},
): RecallNodeAlignment[] {
	const refIds = new Set(reference.nodes.map((node) => node.id));
	const taken = new Set<string>();
	const out = new Map<string, RecallNodeAlignment>();
	for (const student of students) {
		if (student.canonicalId && refIds.has(student.canonicalId) && !taken.has(student.canonicalId)) {
			taken.add(student.canonicalId);
			out.set(student.id, { studentNodeId: student.id, canonicalId: student.canonicalId, confidence: 1, method: "given" });
		}
	}
	const free = students.filter((student) => !out.has(student.id));
	// The model's alignment first, when it is confident enough.
	for (const student of free) {
		const verdict = options.semantic?.get(student.id);
		if (verdict?.canonicalId && refIds.has(verdict.canonicalId) && !taken.has(verdict.canonicalId) && verdict.confidence >= 0.6) {
			taken.add(verdict.canonicalId);
			out.set(student.id, { studentNodeId: student.id, canonicalId: verdict.canonicalId, confidence: Math.round(verdict.confidence * 100) / 100, method: "semantic" });
		}
	}
	// A slot with its own hidden node, at the lower threshold.
	for (const student of free) {
		if (out.has(student.id)) continue;
		const hidden = options.slotAnswers?.[student.id];
		const node = hidden ? reference.nodes.find((candidate) => candidate.id === hidden) : undefined;
		if (!node || taken.has(node.id)) continue;
		const similarity = recallTextSimilarity(student, node);
		if (similarity >= RECALL_SLOT_ALIGN_THRESHOLD) {
			taken.add(node.id);
			out.set(student.id, { studentNodeId: student.id, canonicalId: node.id, confidence: similarity, method: "text" });
		}
	}
	// Everything else, best pairs first.
	const pairs: Array<{ student: string; node: string; score: number }> = [];
	for (const student of free) {
		if (out.has(student.id)) continue;
		for (const node of reference.nodes) {
			if (taken.has(node.id)) continue;
			const score = recallTextSimilarity(student, node);
			if (score >= RECALL_ALIGN_THRESHOLD) pairs.push({ student: student.id, node: node.id, score });
		}
	}
	pairs.sort((a, b) => b.score - a.score || a.student.localeCompare(b.student) || a.node.localeCompare(b.node));
	for (const pair of pairs) {
		if (out.has(pair.student) || taken.has(pair.node)) continue;
		taken.add(pair.node);
		out.set(pair.student, { studentNodeId: pair.student, canonicalId: pair.node, confidence: pair.score, method: "text" });
	}
	return students.map((student) => out.get(student.id) ?? { studentNodeId: student.id, canonicalId: null, confidence: 0, method: "none" });
}

// ─── the argument diff ──────────────────────────────────────────────────────

interface CanonicalArgument {
	id: string;
	premises: Set<string>;
	conclusion: string | null;
	complete: boolean;
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
	if (a.size !== b.size) return false;
	for (const item of a) if (!b.has(item)) return false;
	return true;
}

export function diffRecallArguments(
	reference: RecallReference,
	submission: Pick<RecallCanvasSubmission, "arguments">,
	alignment: readonly RecallNodeAlignment[],
): { verdicts: RecallArgumentVerdict[]; extras: RecallExtraArgument[] } {
	const canonicalOf = new Map(alignment.map((entry) => [entry.studentNodeId, entry.canonicalId]));
	const learner: CanonicalArgument[] = submission.arguments.map((arg) => {
		const premises = arg.premiseNodeIds.map((id) => canonicalOf.get(id) ?? null);
		const conclusion = canonicalOf.get(arg.conclusionNodeId) ?? null;
		return {
			id: arg.id,
			premises: new Set(premises.filter((id): id is string => id !== null)),
			conclusion,
			complete: conclusion !== null && premises.every((id) => id !== null),
		};
	});
	const used = new Set<string>();
	const verdicts: RecallArgumentVerdict[] = [];
	// Exact matches first, so a learner argument is never spent on a weaker
	// verdict when it is the exact match of another reference argument.
	const pending: typeof reference.arguments = [];
	for (const ref of reference.arguments) {
		const premises = new Set(ref.premiseIds);
		const exact = learner.find((arg) => !used.has(arg.id) && arg.complete && arg.conclusion === ref.conclusionId && sameSet(arg.premises, premises));
		if (exact) {
			used.add(exact.id);
			verdicts.push({ refArgumentId: ref.id, premiseIds: ref.premiseIds, conclusionId: ref.conclusionId, kind: "exact_match", studentArgumentIds: [exact.id] });
		} else pending.push(ref);
	}
	for (const ref of pending) {
		const premises = new Set(ref.premiseIds);
		const into = learner.filter((arg) => !used.has(arg.id) && arg.conclusion === ref.conclusionId && [...arg.premises].some((id) => premises.has(id)));
		let kind: RecallVerdictKind = "missing_link";
		let studentArgumentIds: string[] = [];
		let missingPremiseIds: string[] | undefined;
		let extraPremiseIds: string[] | undefined;
		if (into.length > 0) {
			const covered = new Set(into.flatMap((arg) => [...arg.premises].filter((id) => premises.has(id))));
			const extras = [...new Set(into.flatMap((arg) => [...arg.premises].filter((id) => !premises.has(id))))];
			const allSingle = into.every((arg) => arg.premises.size === 1);
			const missing = ref.premiseIds.filter((id) => !covered.has(id));
			studentArgumentIds = into.map((arg) => arg.id);
			if (premises.size >= 2 && allSingle && into.length >= 2 && missing.length === 0 && extras.length === 0) {
				// Every co-premise linked, but each on its own: A ⇒ C, B ⇒ C.
				kind = "split_joint_premise";
			} else {
				kind = "partial_premises";
				if (missing.length > 0) missingPremiseIds = missing;
				if (extras.length > 0) extraPremiseIds = extras;
			}
		} else {
			const inverted = learner.filter((arg) => !used.has(arg.id) && arg.conclusion !== null && premises.has(arg.conclusion) && arg.premises.has(ref.conclusionId));
			if (inverted.length > 0) {
				kind = "inverted_direction";
				studentArgumentIds = inverted.map((arg) => arg.id);
			}
		}
		for (const id of studentArgumentIds) used.add(id);
		verdicts.push({
			refArgumentId: ref.id,
			premiseIds: ref.premiseIds,
			conclusionId: ref.conclusionId,
			kind,
			...(missingPremiseIds ? { missingPremiseIds } : {}),
			...(extraPremiseIds ? { extraPremiseIds } : {}),
			studentArgumentIds,
		});
	}
	// Keep the reference's order.
	const order = new Map(reference.arguments.map((arg, index) => [arg.id, index]));
	verdicts.sort((a, b) => (order.get(a.refArgumentId) ?? 0) - (order.get(b.refArgumentId) ?? 0));
	const extras = learner.filter((arg) => !used.has(arg.id)).map((arg) => ({ studentArgumentId: arg.id, unmatchedNode: !arg.complete }));
	return { verdicts, extras };
}

const VERDICT_CREDIT: Readonly<Record<RecallVerdictKind, number>> = {
	exact_match: 1,
	inverted_direction: 0.5,
	split_joint_premise: 0.5,
	partial_premises: 0.5,
	missing_link: 0,
};

export function recallDiffMetrics(
	reference: RecallReference,
	submission: Pick<RecallCanvasSubmission, "arguments">,
	verdicts: readonly RecallArgumentVerdict[],
	extras: readonly RecallExtraArgument[],
	alignment: readonly RecallNodeAlignment[],
): RecallDiffMetrics {
	const count = (kind: RecallVerdictKind) => verdicts.filter((verdict) => verdict.kind === kind).length;
	const exact = count("exact_match");
	const joint = reference.arguments.filter((arg) => arg.premiseIds.length >= 2);
	const jointIds = new Set(joint.map((arg) => arg.id));
	const jointExact = verdicts.filter((verdict) => verdict.kind === "exact_match" && jointIds.has(verdict.refArgumentId)).length;
	const ratio = (n: number, d: number) => Math.round((n / d) * 100) / 100;
	const credit = verdicts.reduce((sum, verdict) => sum + VERDICT_CREDIT[verdict.kind], 0);
	return {
		referenceArguments: reference.arguments.length,
		studentArguments: submission.arguments.length,
		exact,
		inverted: count("inverted_direction"),
		split: count("split_joint_premise"),
		partial: count("partial_premises"),
		missing: count("missing_link"),
		extra: extras.length,
		precision: submission.arguments.length > 0 ? ratio(exact, submission.arguments.length) : null,
		recall: reference.arguments.length > 0 ? ratio(exact, reference.arguments.length) : 0,
		jointPremiseAccuracy: joint.length > 0 ? ratio(jointExact, joint.length) : null,
		matchedNodes: alignment.filter((entry) => entry.canonicalId !== null).length,
		referenceNodes: reference.nodes.length,
		score: verdicts.length > 0 ? Math.round((credit / verdicts.length) * 100) : 0,
	};
}

/** What to do next: review the nodes the misses are about (at most 6). */
export function recallSuggestions(reference: RecallReference, verdicts: readonly RecallArgumentVerdict[]): RecallSuggestion[] {
	const byId = new Map(reference.nodes.map((node) => [node.id, node]));
	const out: RecallSuggestion[] = [];
	const seen = new Set<string>();
	const push = (kind: RecallSuggestion["kind"], id: string) => {
		const node = byId.get(id);
		const key = `${kind}:${id}`;
		if (!node || seen.has(key) || out.length >= 6) return;
		seen.add(key);
		out.push({ kind, entityKey: node.entityKey, label: node.label });
	};
	for (const verdict of verdicts) {
		if (verdict.kind === "exact_match") continue;
		push("review-node", verdict.conclusionId);
		for (const id of verdict.missingPremiseIds ?? []) push("review-node", id);
	}
	for (const verdict of verdicts) {
		if (verdict.kind === "missing_link") push("bank-question", verdict.conclusionId);
		if (verdict.kind === "inverted_direction" || verdict.kind === "split_joint_premise") push("flashcard-cue", verdict.conclusionId);
	}
	return out;
}

/** The whole diff of one submission. */
export function computeRecallDiff(
	reference: RecallReference,
	submission: RecallCanvasSubmission,
	options: Parameters<typeof alignRecallNodes>[2] = {},
): RecallDiff {
	const alignment = alignRecallNodes(submission.nodes, reference, options);
	const { verdicts, extras } = diffRecallArguments(reference, submission, alignment);
	return {
		verdicts,
		extras,
		alignment,
		metrics: recallDiffMetrics(reference, submission, verdicts, extras, alignment),
		suggestions: recallSuggestions(reference, verdicts),
	};
}

// ─── the ledger's evidence ──────────────────────────────────────────────────

/** The gap slug a verdict leaves, when it is a miss. */
export function recallGapOf(verdict: RecallArgumentVerdict): string | undefined {
	switch (verdict.kind) {
		case "inverted_direction":
			return `causal-inversion:${verdict.conclusionId}`.slice(0, 120);
		case "split_joint_premise":
			return `joint-premise-split:${verdict.refArgumentId}`.slice(0, 120);
		case "partial_premises":
			return `partial-premises:${verdict.refArgumentId}`.slice(0, 120);
		case "missing_link":
			return `missing-link:${verdict.refArgumentId}`.slice(0, 120);
		default:
			return undefined;
	}
}

/**
 * One ledger event per reference argument (the soft hook for the bug
 * library and FIRe): a green argument credits its conclusion and premises
 * (the engine attenuates secondary entities); an amber one is a structural
 * miss, a red one a cue miss, both on the conclusion only. The dedupe key
 * is the session and the argument, so a semantic regrade replaces them.
 */
export function recallMasteryDrafts(input: {
	sessionId: string;
	level: RecallLevel;
	at: string;
	reference: RecallReference;
	verdicts: readonly RecallArgumentVerdict[];
	title: string;
}): MasteryEventDraft[] {
	const entityOf = new Map(input.reference.nodes.map((node) => [node.id, node.entityKey]));
	const labelOf = new Map(input.reference.nodes.map((node) => [node.id, node.label]));
	const drafts: MasteryEventDraft[] = [];
	for (const verdict of input.verdicts) {
		const conclusion = entityOf.get(verdict.conclusionId);
		if (!conclusion) continue;
		const correct = verdict.kind === "exact_match";
		const premiseKeys = verdict.premiseIds.map((id) => entityOf.get(id)).filter((key): key is string => Boolean(key));
		const entityKeys = correct ? [...new Set([conclusion, ...premiseKeys])] : [conclusion];
		const gap = recallGapOf(verdict);
		const premiseLabels = verdict.premiseIds.map((id) => labelOf.get(id) ?? id).join(" ∧ ");
		drafts.push({
			dedupeKey: `graph_recall:${input.sessionId}:${verdict.refArgumentId}`.slice(0, 400),
			at: input.at,
			source: "graph_recall",
			entityKeys,
			outcome: correct ? "correct" : verdict.kind === "partial_premises" ? "partial" : "incorrect",
			mixedContext: true,
			rung: RECALL_LEVEL_RUNG[input.level],
			format: "open",
			reasoning: true,
			...(correct ? {} : { missClass: verdict.kind === "missing_link" ? ("cue" as const) : ("structural" as const) }),
			...(gap ? { gap } : {}),
			ref: { recallSessionId: input.sessionId },
			label: `Recall: ${premiseLabels} ⇒ ${labelOf.get(verdict.conclusionId) ?? verdict.conclusionId}`,
		});
	}
	return drafts;
}
