/**
 * Worked examples: fading, subgoals and the expertise-reversal scaffold
 * (fork feature, docs/worked-examples.md, "Fading and subgoals"). Pure,
 * deterministic, browser-safe.
 *
 *  - Subgoals (Catrambone 1998): consecutive steps sharing a `subgoal` are
 *    grouped under it; the steps keep one numbering.
 *  - Faded steps: the learner completes them before their detail shows.
 *    `full` fades nothing; steps marked `faded` fade (with `backward`,
 *    `targeted` or no mode); `backward` with no marked step fades the last
 *    `fadedCount` steps (by default 1, or 2 from four steps on), always
 *    keeping the first step worked.
 *  - The scaffold for the learner's level (Kalyuga 2003, expertise
 *    reversal): a full example for a new, fragile or broken topic, with no
 *    required self-explanation (Barbieri et al. 2023); backward fading once
 *    familiar; only the bottleneck step for a proficient but labored topic;
 *    no worked example once proficient and automatic, or mastered and fresh.
 */

import type { MasteryEntityView } from "./mastery/views.ts";
import { stageRank } from "./mastery/contract.ts";
import type { WorkedExampleData, WorkedExampleStep } from "./worked-example.ts";

// ─── subgoals ───────────────────────────────────────────────────────────────

export interface WorkedExampleSubgoalGroup {
	/** Null for steps outside any subgoal. */
	subgoal: string | null;
	/** The group's steps with their index in the example. */
	steps: Array<{ step: WorkedExampleStep; index: number }>;
}

const oneLine = (value: string): string => value.replace(/\s+/g, " ").trim();

/** Consecutive steps sharing a subgoal, in order. One group with a null
 *  subgoal when no step has one. */
export function groupWorkedExampleSubgoals(steps: readonly WorkedExampleStep[]): WorkedExampleSubgoalGroup[] {
	const groups: WorkedExampleSubgoalGroup[] = [];
	steps.forEach((step, index) => {
		const subgoal = step.subgoal ? oneLine(step.subgoal) || null : null;
		const last = groups.at(-1);
		if (last && last.subgoal === subgoal) last.steps.push({ step, index });
		else groups.push({ subgoal, steps: [{ step, index }] });
	});
	return groups;
}

/** Whether any step names a subgoal. */
export function hasWorkedExampleSubgoals(example: Pick<WorkedExampleData, "steps">): boolean {
	return example.steps.some((step) => Boolean(step.subgoal?.trim()));
}

// ─── faded steps ────────────────────────────────────────────────────────────

/** `backward` with no `fadedCount`: one final step, or two from this many steps on. */
export const WORKED_EXAMPLE_BACKWARD_TWO_FROM = 4;

/** The steps the learner completes before seeing them (indexes, ascending). */
export function fadedStepIndexes(example: Pick<WorkedExampleData, "steps" | "fadingMode" | "fadedCount">): number[] {
	const total = example.steps.length;
	if (example.fadingMode === "full" || total === 0) return [];
	const marked = example.steps.flatMap((step, index) => (step.faded ? [index] : []));
	if (marked.length > 0) return marked;
	if (example.fadingMode !== "backward" || total < 2) return [];
	const wanted = example.fadedCount ?? (total >= WORKED_EXAMPLE_BACKWARD_TWO_FROM ? 2 : 1);
	const count = Math.max(1, Math.min(wanted, total - 1));
	return Array.from({ length: count }, (_, i) => total - count + i);
}

/** The example's effective mode: what the learner will see. */
export function effectiveFadingMode(example: Pick<WorkedExampleData, "steps" | "fadingMode" | "fadedCount">): "full" | "backward" | "targeted" {
	if (fadedStepIndexes(example).length === 0) return "full";
	return example.fadingMode === "targeted" ? "targeted" : "backward";
}

// ─── the scaffold for the learner's level ───────────────────────────────────

export const WORKED_EXAMPLE_SCAFFOLDS = ["full", "backward", "targeted", "skip"] as const;
export type WorkedExampleScaffold = (typeof WORKED_EXAMPLE_SCAFFOLDS)[number];

export type WorkedExampleScaffoldInput = Pick<MasteryEntityView, "stage" | "peakStage" | "regressedAt" | "openGaps" | "fluency"> &
	Partial<Pick<MasteryEntityView, "freshness">>;

/** The worked-example scaffold for a topic at this level. */
export function workedExampleScaffoldFor(view: WorkedExampleScaffoldInput): WorkedExampleScaffold {
	const regressed = Boolean(view.regressedAt) && stageRank(view.stage) < stageRank(view.peakStage);
	if (regressed || view.openGaps.length > 0) return "full";
	switch (view.stage) {
		case "not_started":
		case "attempted":
			return "full";
		case "familiar":
			return "backward";
		case "proficient":
			if (view.fluency?.state === "labored") return "targeted";
			if (view.fluency?.state === "automatic") return "skip";
			return "backward";
		case "mastered":
			return !view.freshness || view.freshness.state === "fresh" ? "skip" : "backward";
	}
}

/** What the tutor is told for each scaffold (the `<learner_mastery>` line). */
export const WORKED_EXAMPLE_SCAFFOLD_GUIDANCE: Readonly<Record<WorkedExampleScaffold, string>> = {
	full: "full worked_example with clear subgoal labels; no written self-explanation asked",
	backward: "backward-faded worked_example (fadingMode \"backward\": fade the last 1–2 steps, each with a short prompt or 2–3 choices)",
	targeted: "targeted worked_example (fadingMode \"targeted\": fade only the bottleneck step)",
	skip: "skip the worked_example: go straight to an open problem or a challenge",
};

/** One compact line for the active node, e.g. `- [node: chain-rule] familiar → …`. */
export function workedExampleScaffoldLine(nodeId: string, view: WorkedExampleScaffoldInput): string {
	const scaffold = workedExampleScaffoldFor(view);
	const level = view.stage === "proficient" && view.fluency ? `proficient, ${view.fluency.state}` : view.stage;
	return `- [node: ${nodeId}] ${level} → ${WORKED_EXAMPLE_SCAFFOLD_GUIDANCE[scaffold]}`;
}

/** The scaffold in force when a worked example was shown, as its record
 *  keeps it (the audit's WE1). */
export interface WorkedExamplePrescription {
	nodeId: string;
	scaffold: WorkedExampleScaffold;
}

export function parseWorkedExamplePrescription(raw: unknown): WorkedExamplePrescription | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const r = raw as Record<string, unknown>;
	if (typeof r.nodeId !== "string" || !r.nodeId.trim()) return null;
	if (typeof r.scaffold !== "string" || !(WORKED_EXAMPLE_SCAFFOLDS as readonly string[]).includes(r.scaffold)) return null;
	return { nodeId: r.nodeId, scaffold: r.scaffold as WorkedExampleScaffold };
}
