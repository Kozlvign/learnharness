/**
 * Wild Mode contract (fork, Wave 3 — Pillar 3.4a,
 * docs/wave3-synthesis-and-transfer.md): ill-structured, real-world problem
 * framing (irrelevant distractors, missing premise, or rival tradeoffs) for
 * concepts the learner has already brought to `proficient` or `mastered`.
 * Pure and browser-safe.
 */

import type { MasteryStage } from "../mastery/contract.ts";
import { QUESTION_WILD_KINDS, type QuestionWildKind } from "../questions/contract.ts";

export const WILD_KINDS = QUESTION_WILD_KINDS;
export type WildProblemKind = QuestionWildKind;

export const WILD_BANK_TAG = "wild-mode";

export const WILD_KIND_LABELS: Record<WildProblemKind, string> = {
	distractors: "Irrelevant data",
	missing_premise: "Missing premise",
	rival_tradeoffs: "Rival tradeoffs",
};

export const WILD_KIND_DESCRIPTIONS: Record<WildProblemKind, string> = {
	distractors: "Includes plausible but irrelevant givens that must be filtered out.",
	missing_premise: "Omits a crucial condition; the learner must identify what is missing before solving.",
	rival_tradeoffs: "Admits two valid approaches with competing tradeoffs; requires justifying the choice.",
};

export function isWildProblemKind(value: unknown): value is WildProblemKind {
	return typeof value === "string" && (WILD_KINDS as readonly string[]).includes(value);
}

/** Wild Mode unlocks only once a concept is at least `proficient`. */
export function isWildEligibleStage(stage: MasteryStage | null | undefined): boolean {
	return stage === "proficient" || stage === "mastered";
}

export interface WildEligibilityCandidate {
	key: string;
	title: string;
	stage: MasteryStage;
}

export interface WildEligibilitySummary {
	eligible: boolean;
	eligibleKeys: string[];
	eligibleTitles: string[];
	blockedTitles: string[];
}

export function evaluateWildEligibility(candidates: readonly WildEligibilityCandidate[]): WildEligibilitySummary {
	const eligibleKeys: string[] = [];
	const eligibleTitles: string[] = [];
	const blockedTitles: string[] = [];
	const seen = new Set<string>();
	for (const c of candidates) {
		if (seen.has(c.key)) continue;
		seen.add(c.key);
		if (isWildEligibleStage(c.stage)) {
			eligibleKeys.push(c.key);
			eligibleTitles.push(c.title);
		} else {
			blockedTitles.push(c.title);
		}
	}
	return {
		eligible: eligibleKeys.length > 0,
		eligibleKeys,
		eligibleTitles,
		blockedTitles,
	};
}

/**
 * Heuristic check (audit rule W1 / Commit & Check guard): a `missing_premise`
 * Wild Mode check must explicitly require or discuss the missing premise /
 * unstated condition rather than silently assuming it.
 */
const MISSING_PREMISE_RE =
	/\b(missing|omit(?:ted|s)?|unstated|unspecified|insufficient|underdetermined|cannot be determined|not enough information|need(?:s|ed)? to know|additional (?:premise|assumption|condition|hypothesis|datum|data)|falt(?:a|am|ando)|omitid[ao]s?|insuficiente|condi[cç][aã]o|premissa|hip[oó]tese)\b/i;

export function namesMissingPremise(text: string): boolean {
	return MISSING_PREMISE_RE.test(text);
}
