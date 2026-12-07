/**
 * The question bank's interface words (fork feature,
 * docs/questions-and-mastery.md). English here; the interface catalog
 * translates them.
 */
import type {
	BankQuestionKind,
	ChallengeCategory,
	ConfidenceBand,
	MasteryStage,
	MissClass,
	QuestionDifficulty,
	QuestionOrigin,
	QuestionOutcome,
	QuestionRunMode,
	QuestionSort,
	QuestionStatus,
	QuestionWildKind,
	SmartNotebookId,
	TriageSubtype,
} from "@/src/core";

export const KIND_LABEL: Record<BankQuestionKind, string> = {
	mcq: "Multiple choice",
	tf: "True or false",
	open: "Open-ended",
	error_hunt: "Error hunt",
};

/** Fork, Wave 3 (Pillar 3.4a): Wild Mode subtypes. */
export const WILD_KIND_LABEL: Record<QuestionWildKind, string> = {
	distractors: "Irrelevant data",
	missing_premise: "Missing premise",
	rival_tradeoffs: "Rival tradeoffs",
};

export const ORIGIN_LABEL: Record<QuestionOrigin, string> = {
	extracted: "From material",
	generated: "Generated",
	captured: "From a session",
	manual: "Written by me",
	authored: "Authored by me",
};

export const DIFFICULTY_LABEL: Record<QuestionDifficulty, string> = {
	easy: "Easy",
	medium: "Medium",
	hard: "Hard",
};

/** The rung scale (docs/rigor.md, E2). */
export const RUNG_LABEL: Record<number, string> = {
	1: "Recognize",
	2: "Same template",
	3: "Transfer",
	4: "Integrate",
	5: "Justify",
	6: "Construct",
};

export const STATUS_LABEL: Record<QuestionStatus, string> = {
	unsolved: "Not answered",
	wrong: "Missed",
	right: "Got right",
	flagged: "Flagged",
	overconfident: "Sure and wrong",
	lucky: "Right by guessing",
	commented: "With commentary",
	noted: "With my note",
};

export const SMART_LABEL: Record<SmartNotebookId, string> = {
	unrecovered: "Misses to recover",
	overconfident: "Sure and wrong",
	lucky: "Right by guessing",
	ready: "Ready to consolidate",
	aging: "Fading",
	authored: "My creations",
};

export const SMART_DETAIL: Record<SmartNotebookId, string> = {
	unrecovered: "Last answer was a miss.",
	overconfident: "Missed while certain, not yet answered right since.",
	lucky: "Last answer was right, but a guess.",
	ready: "Its topic is proficient and spaced: one more right answer can make it mastered.",
	aging: "Its topic is fading or due for review.",
	authored: "Problems you authored that survived a refutation attempt.",
};

export const SORT_LABEL: Record<QuestionSort, string> = {
	newest: "Newest",
	oldest: "Oldest",
	"most-missed": "Most missed",
	stale: "Longest unseen",
	rung: "Rung",
};

export const MODE_LABEL: Record<QuestionRunMode, string> = {
	drill: "Practice",
	exam: "Exam",
	challenge: "Mastery challenge",
	root_cause: "Prerequisite check",
	triage: "Triage sprint",
};

/** A triage item's subtype (questions/triage.ts). */
export const TRIAGE_SUBTYPE_LABEL: Record<TriageSubtype, string> = {
	first_move: "First move",
	surface_trap: "Surface trap",
	dead_end: "Dead-end radar",
};

/** What each subtype asks, for tooltips. */
export const TRIAGE_SUBTYPE_DETAIL: Record<TriageSubtype, string> = {
	first_move: "Which principle governs, which constraint binds, or which first move works",
	surface_trap: "Same dressing with a different structure, or different dressings with the same one",
	dead_end: "Whether an opening move leads somewhere or stalls",
};

export const OUTCOME_LABEL: Record<QuestionOutcome, string> = {
	correct: "Correct",
	partial: "Partly right",
	incorrect: "Incorrect",
};

export const CONFIDENCE_LABEL: Record<ConfidenceBand, string> = {
	guess: "Guess",
	unsure: "Unsure",
	certain: "Certain",
};

/** The same words as the practice evidence (proposition-evidence.tsx). */
export const MISS_LABEL: Record<MissClass, string> = {
	cue: "Nothing came to mind",
	discrimination: "Picked a similar idea",
	execution: "Right idea, misapplied",
	careless: "Careless slip",
	structural: "Misconception",
};

export const STAGE_LABEL: Record<MasteryStage, string> = {
	not_started: "Not started",
	attempted: "Attempted",
	familiar: "Familiar",
	proficient: "Proficient",
	mastered: "Mastered",
};

export const CATEGORY_LABEL: Record<ChallengeCategory, string> = {
	regressed: "Slipped back",
	leech: "Flashcard leech",
	"linked-miss": "Missed in a linked concept",
	"prereq-alert": "Prerequisite slipped",
	fragile: "Fragile",
	ready: "Ready to master",
	aging: "Fading",
	prerequisite: "Prerequisite",
};

export function formatDuration(ms: number): string {
	const seconds = Math.max(0, Math.round(ms / 1000));
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	const rest = seconds % 60;
	if (minutes < 60) return rest ? `${minutes}m ${rest}s` : `${minutes}m`;
	const hours = Math.floor(minutes / 60);
	return `${hours}h ${minutes % 60}m`;
}

export function percent(part: number, whole: number): string {
	return whole > 0 ? `${Math.round((part / whole) * 100)}%` : "—";
}
