/**
 * Cache-safe per-turn `<wild_mode>` tutor note (fork, Wave 3 — Pillar 3.4a).
 * Rides `withTutorState` (`src/core/tutor-state.ts`), never the system prompt.
 */

import type { WildProblemKind } from "./contract.ts";

export interface WildModeTutorNoteInput {
	mode: "teach" | "practice";
	eligibleTitles: readonly string[];
	subtype?: WildProblemKind;
}

const MAX_TITLES = 12;

function cleanAttr(text: string): string {
	return text.replace(/["<>]/g, "").replace(/\s+/g, " ").trim().slice(0, 80);
}

/**
 * Build the compact `<wild_mode>` note when the learner has explicitly opted
 * in AND at least one active/target concept is `proficient` or `mastered`.
 * Returns `undefined` when no concept is eligible so the gate is enforced.
 */
export function wildModeTutorNote(input: WildModeTutorNoteInput): string | undefined {
	const titles = [...new Set(input.eligibleTitles.map(cleanAttr).filter(Boolean))].slice(0, MAX_TITLES);
	if (titles.length === 0) return undefined;
	const subtypeLine = input.subtype
		? `Preferred subtype: ${input.subtype}.`
		: "Vary subtypes naturally across checks: distractors (2-3 plausible irrelevant givens), missing_premise (omit one crucial hypothesis so the learner must name what is missing before solving), or rival_tradeoffs (two viable routes under competing constraints).";
	return [
		`<wild_mode mode="${input.mode}">`,
		`Opt-in active ONLY for proficient/mastered concepts: ${titles.join("; ")}.`,
		"Keep novice/developing concepts clean and well-posed; apply Wild Mode framing exclusively to the proficient/mastered concepts above.",
		subtypeLine,
		"For missing_premise items, never silently fill the gap in the answer key: the expected answer must first name the missing condition.",
		"</wild_mode>",
	].join("\n");
}
