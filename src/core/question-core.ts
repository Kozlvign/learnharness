/**
 * question-core — the question contract + pure grading logic. No framework
 * imports, no UI: everything here is deterministic and unit-testable.
 *
 * The TypeBox schemas below are the tool INPUT contracts (agent/tools
 * declares the tools against them); the browser validates, shuffles, and
 * grades with these functions, then sends the verdict back as the tool
 * output via addToolOutput:
 *   1. The teacher model calls the `quiz` tool (question + options +
 *      correctAnswer + explanation). No server execute → the call lands in
 *      the UI as a typed tool part in `input-available` state.
 *   2. The learner answers in the card; the client grades with this module.
 *   3. addToolOutput sends the verdict (selection + correctness + note —
 *      never the explanation, the model authored that) back to the model.
 *
 * Because the pending question IS a persisted message part, a session can be
 * exited and resumed mid-question for free.
 */

import { Type, type Static } from "typebox";
import { stripModelValueDebris } from "./value-debris.ts";
import { expandCitationsForModel } from "./citations.ts";
import type { PluginSubmissionImages } from "./plugin-submissions.ts";
import {
	ERROR_HUNT_LINES_MAX,
	ERROR_HUNT_LINES_MIN,
	ERROR_HUNT_RUNG_MIN,
	ERROR_HUNT_TOOL,
	errorHuntFirstBreakId,
	errorHuntPickLabel,
	gradeErrorHuntAnswer,
	type ErrorHuntGrade,
	type ErrorHuntPick,
	type ErrorHuntSpec,
} from "./questions/error-hunt-core.ts";

// ─── shared types ───────────────────────────────────────────────────────────

export interface QuizOption {
	label: string;
	value: string;
	description?: string;
}

// ─── tool input schemas (the question contract) ─────────────────────────────
// Parameter names mirror the prompt docs exactly — keep them in sync.

/** The option fields every question tool shares: the label and its key. */
const optionIdentityProps = {
	label: Type.String({ description: "Display label for the answer option — a bare claim, no reasoning" }),
	value: Type.Optional(
		Type.String({
			description: "Optional machine-readable value returned for the option. Defaults to the label.",
		}),
	),
};

const optionExplanationDescription =
	"REQUIRED. This option's own explanation, revealed only AFTER the learner answers, in the Why panel beside " +
	"the option: why it is correct, or why it is wrong. Never shown before he answers.";

/** One quiz answer option. Owner ruling (2026-09-26): NO `description`
 *  field — the model reliably used it to leak correctness ("that's not the
 *  gradient", "close but…"), making quizzes answerable by elimination.
 *  Neutral elaboration belongs in the question text or the post-answer
 *  explanations; the option label is a bare claim. Each option carries its
 *  OWN `explanation` (owner, 2026-11-27): revealed only after the answer,
 *  never in the pending dock, so it cannot leak correctness. */
const quizOptionProps = {
	...optionIdentityProps,
	explanation: Type.String({ description: optionExplanationDescription }),
};

/** The DISPLAY variant: records from before per-option explanations carry
 *  none, so the display parse keeps the field optional (Value.Clean keeps
 *  only keys the schema knows — it must still be declared). */
const quizDisplayOptionProps = {
	...optionIdentityProps,
	explanation: Type.Optional(Type.String()),
};

/** One ask answer option — keeps `description`: ask is ungraded preference
 *  collection, there is no correctness to leak. No per-option explanation:
 *  there is nothing to explain. */
const askOptionProps = {
	...optionIdentityProps,
	description: Type.Optional(
		Type.String({ description: "Optional extra detail shown below the option" }),
	),
};

/** GLM wobble guard (owner-approved, 2026-09-26): models sometimes emit
 *  `options` as a JSON-ENCODED STRING instead of an array. Parse it before
 *  use. Shared by the tools' prepareArguments (server, pre-validation) and
 *  normalizeOptions (client — the persisted call keeps the raw string, so
 *  the dock must coerce again). Returns the input untouched when it isn't
 *  a parseable array — validation then reports honestly. */
export function parseOptionsIfString<T>(options: string | T[] | undefined): unknown {
	if (typeof options !== "string") return options;
	try {
		const parsed: unknown = JSON.parse(options);
		if (Array.isArray(parsed)) return parsed;
	} catch {
		/* not JSON — fall through untouched */
	}
	return options;
}

// ─── cross-field authoring validation (tool-schema refinements) ──────────
// Enforced at the tool-call boundary (see the superRefines below): an invalid
// question NEVER reaches the learner — the SDK returns the validation error
// to the teacher as a tool result and the teacher retries. The rules mirror
// the grading path exactly (normalizeOptions / coerceCorrectAnswer /
// resolveCorrect), so schema-valid ⇔ gradeable.

/** Option sanity shared by quiz + ask: labels non-empty, resolved values
 *  (trimmed `value`, falling back to the trimmed label — exactly how
 *  normalizeOptions keys them) distinct. Returns the problems plus the
 *  resolved keys for the correctAnswer check. */
function optionProblems(
	options: Array<{ label: string; value?: string }>,
): { problems: string[]; keys: string[] } {
	const problems: string[] = [];
	const keys: string[] = [];
	options.forEach((option, i) => {
		const label = option.label.trim();
		if (label.length === 0) {
			problems.push(`options[${i}].label is empty — every option needs a label.`);
			return;
		}
		const key = option.value?.trim() || label;
		if (keys.includes(key)) {
			problems.push(`Two options resolve to the same value "${key}" — options must be distinct.`);
		}
		keys.push(key);
	});
	return { problems, keys };
}

/** ask options: the shared sanity, nothing more (ask is not graded). */
export function askOptionProblems(options: Array<{ label: string; value?: string }>): string[] {
	return optionProblems(options).problems;
}

/** The per-option explanation contract, run ONLY at the tool-call boundary
 *  (probe / quiz execute): every option explains itself. Deliberately kept
 *  out of quizInputProblems — the display parse runs that one, and records
 *  from before per-option explanations must keep rendering. */
export function quizOptionExplanationProblems(options: Array<{ explanation?: string }>): string[] {
	return options.flatMap((option, i) =>
		typeof option.explanation === "string" && option.explanation.trim().length > 0
			? []
			: [`options[${i}].explanation is empty — every option needs its own explanation (why it is correct, or why it is wrong).`],
	);
}

/** The per-option explanations of a quiz call, keyed by the option's
 *  resolved value (trimmed `value`, falling back to the trimmed label —
 *  exactly how normalizeOptions keys them). Accepts the persisted call's
 *  raw options, string-encoded ones included. Undefined when no option
 *  carries one (older records). Never part of ClientQuestion. */
export function extractOptionExplanations(options: unknown): Record<string, string> | undefined {
	const coerced = parseOptionsIfString(options as string | unknown[] | undefined);
	if (!Array.isArray(coerced)) return undefined;
	const entries: Array<[string, string]> = [];
	for (const option of coerced) {
		if (!option || typeof option !== "object") continue;
		const { label, value, explanation } = option as { label?: unknown; value?: unknown; explanation?: unknown };
		if (typeof label !== "string" || typeof explanation !== "string") continue;
		const key = (typeof value === "string" ? value.trim() : "") || label.trim();
		const text = explanation.trim();
		if (key && text) entries.push([key, text]);
	}
	// Object.fromEntries defines own keys, so a value like "__proto__" stays data.
	return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/** One option's explanation from the keyed map (own keys only). */
export function optionExplanationFor(explanations: Record<string, string> | undefined, value: string): string | undefined {
	return explanations && Object.hasOwn(explanations, value) ? explanations[value] : undefined;
}

/** The full quiz authoring contract: option sanity + correctAnswer must be
 *  gradeable. Empty result = a quiz the dock can arm and grade faithfully. */
export function quizInputProblems(input: {
	options: Array<{ label: string; value?: string }>;
	correctAnswer: string | string[];
	multiSelect?: boolean;
}): string[] {
	const { problems, keys } = optionProblems(input.options);

	// Preserve exact option keys before trying copy-syntax cleanup — the
	// same option-aware coercion runs at the display and grading seams.
	const entries = coerceCorrectAnswer(input.correctAnswer, keys);
	const unique = [...new Set(entries)];
	if (unique.length === 0 || unique.some((v) => v.length === 0)) {
		problems.push("correctAnswer is required — provide the value (or label) of the correct option(s).");
		return problems;
	}
	for (const v of unique) {
		if (!keys.includes(v)) {
			problems.push(
				`correctAnswer "${v}" does not match any option value. Valid values: ${keys.map((k) => `"${k}"`).join(", ")}. ` +
					"Copy the exact value (or label) of the intended option — never a paraphrase or slug.",
			);
		}
	}
	if (unique.length > 1 && input.multiSelect !== true) {
		problems.push(
				`correctAnswer lists ${unique.length} values but multiSelect is not true — a single-select question with several ` +
					"correct answers can never be answered correctly. Set multiSelect: true, or make exactly one option correct.",
		);
	}
	return problems;
}

// The SHARED quiz authoring fields — everything except `nodeId`. The probe
// and teach agents use DIFFERENT tools under the same name (docs/probe-teach-
// split.md §1): the prober's quiz has NO nodeId field at all (there is no
// map to position on), the teacher's adds it (the position signal — the
// per-session tree validation runs in the tool's execute, tools.ts).
// Grading rules are identical, single-sourced here. The cross-field
// authoring contract (quizInputProblems, above) is enforced at the
// tool-call boundary in execute — TypeBox carries the structure to the
// model, the problems function carries the refinements.
//
// Argument-order ruling (owner, 2026-09-25): the explanation is REASONING,
// and reasoning happens BEFORE the answer is chosen — models emit tool
// args in schema order, so explanation sits immediately BEFORE correctAnswer.
// (All consumers read by key; the order is authoring guidance, nothing else.)
export const quizInputBase = Type.Object({
	question: Type.String({
		description: "The single quiz question to ask.",
	}),
	options: Type.Array(Type.Object(quizOptionProps), {
		minItems: 2,
		description:
			"REQUIRED. The answer options (2 or more) as a JSON ARRAY of option objects — never a " +
			"JSON-encoded string. Options only — there is no free-text mode. " +
			"Give each option a stable `value`; you reference the correct one by that value in correctAnswer. " +
			"Never add your own 'I don't know' option — that choice is added for you.",
	}),
	multiSelect: Type.Optional(
		Type.Boolean({
			description: "Set to true when more than one option is correct and the learner must select all of them.",
		}),
	),
	explanation: Type.String({
		description:
			"REQUIRED. Explanation revealed AFTER the learner answers (shown whether they got it right or wrong). " +
			"Use it to reinforce why the correct answer is correct. It is written BEFORE correctAnswer by design: " +
			"reason it out first, then commit the answer the reasoning supports.",
	}),
	correctAnswer: Type.Union([Type.String(), Type.Array(Type.String())], {
		description:
			"REQUIRED. The correct answer as the option value(s) — the `value` field of the option you intend. " +
			'Single-select: a single string (e.g. "mercury"). Multi-select: an array of strings (e.g. ["belize", "niue"]); ' +
			"the learner is only correct if their selection matches this set exactly. " +
			"Always pass the value, not a position number — this is self-checking and prevents miscounting. " +
			"A value that matches no option fails validation and the call is returned to you to fix.",
	}),
	details: Type.Optional(
		Type.String({ description: "Optional extra context or instructions shown under the question." }),
	),
});

// The TEACH-side quiz object: the shared base + the plan-position field
// + the ROLE field (owner design 2026-10-03, "two questions per teaching
// unit"): `type` declares the question's role in the cycle. The ROLE
// DOCTRINE lives in the system prompt (owner: tool descriptions stay
// purely MECHANICAL — no instructions on what the questions should be);
// the enum's one-liners below say only WHEN each kind fires.
// nodeId means "this question is ABOUT this node" — a position signal,
// never a completion signal (docs/archive/probe-teach-split.md §3). BOTH teaching
// types carry it. The cross-field authoring contract (the Gate-3
// hardening: a quiz whose correctAnswer can't be graded NEVER reaches the
// learner — schema-valid ⇔ gradeable, the rules exactly what the grading
// path accepts) runs at the CALL BOUNDARY in the tool's execute:
// quizInputProblems here, the per-session plan-nodeId validation in
// tools.ts (it reads the live chat record, which this core never touches).
export const QUIZ_QUESTION_TYPES = ["predict", "check"] as const;
export type QuizQuestionType = (typeof QUIZ_QUESTION_TYPES)[number];

/** Normalize a persisted quiz `type` (display seam): old records carry
 *  none, and unhealable wobble degrades to undefined — callers render
 *  "Quiz" and the check-style card. The debris strip (whitehead,
 *  2026-10-09) heals the recorded `"\"predict\""` wobble — a raw
 *  persisted record displays its intended role. */
export function normalizeQuizType(raw: unknown): QuizQuestionType | undefined {
	if (typeof raw !== "string") return undefined;
	const v = stripModelValueDebris(raw);
	return v === "predict" ? "predict" : v === "check" ? "check" : undefined;
}

/** The reveal law as a pure predicate (owner 2026-10-03; explain joined
 *  2026-10-09): a teach-phase CHECK collapses behind the "Check your
 *  understanding" reveal — a prediction NEVER does (it precedes the
 *  teaching and gates it; collapsing it would invert the cycle), and
 *  neither do probe/plan questions or ask. Both teach quizzing tools
 *  (quiz and explain) obey the same law. chat.tsx calls this for its
 *  pending question; the reading-thinking field mounts on the same
 *  truth. Records that predate the `type` field carry none — they render
 *  as checks, the standing default. */
export function questionNeedsReveal(tool: string, rawInput: unknown, phase: string): boolean {
	// Fork, Wave 2: an error hunt is always a check (docs/deep-rigor.md).
	if (tool === ERROR_HUNT_TOOL) return phase === "teach";
	if ((tool !== "quiz" && tool !== "explain") || phase !== "teach") return false;
	return normalizeQuizType((rawInput as { type?: unknown } | null)?.type) !== "predict";
}

/** The teaching-cycle role field, shared VERBATIM by both teach quizzing
 *  tools (owner, 2026-10-09: explain gains the cycle's types — a
 *  free-recall check collapses behind the reveal exactly like a quiz
 *  check; a prediction never does). Bare words, never quoted (the
 *  quote-copy wobble — see the whitehead pins, tests/tool-heal.test.ts). */
const predictCheckType = Type.Union([Type.Literal("predict"), Type.Literal("check")], {
	description:
		"REQUIRED — the question's role in the teaching cycle, as a bare word (no quotes): predict = posed BEFORE " +
		"you teach the step (arrives open, never collapsed); check = posed AFTER the step's teaching is complete " +
		"(arrives collapsed behind the Check your understanding reveal)."
});

// ─── teaching audit tags (fork, docs/rigor.md) ──────────────────────────────
//
// Every teach question declares WHY it is posed and how hard it is, so a
// session can be audited against the rigor doctrine afterwards (the
// teaching-audit fold reads these from the persisted call args). The
// learner never sees them. Mechanics only — when to use each intent and
// rung lives in the teacher's demand/gaps/course doctrine.

/** Why a teach question is posed (docs/rigor.md). */
export const TEACH_INTENTS = ["step", "climb", "challenge", "repair", "review", "exam", "exercise", "detour"] as const;
export type TeachIntent = (typeof TEACH_INTENTS)[number];

/** The rung ladder's bounds (docs/rigor.md, rule E2). */
export const TEACH_RUNG_MIN = 1;
export const TEACH_RUNG_MAX = 6;
/** Minimum rung for a node-closing challenge (docs/rigor.md, rule E7). */
export const CHALLENGE_RUNG_MIN = 4;

/** A gap slug: the plan-slug grammar (lowercase words joined by - or _). */
const GAP_SLUG_RE = /^[a-z0-9]+([_-][a-z0-9]+)*$/;

// Required on the real teacher tools (teachQuizInputObject /
// teachExplainInputObject) so JSON Schema enforces it upfront without an extra
// retry; wrapped in Type.Optional on the bare quiz/explain schemas so legacy
// bare test agents stay valid.
const teachIntentRequiredField = Type.Union(TEACH_INTENTS.map((intent) => Type.Literal(intent)), {
	description:
		"REQUIRED — why you pose this question, as a bare word (no quotes): step = a new reasoning step (its prediction " +
		"or its check); climb = a harder question on an idea the learner just got right; challenge = the problem that " +
		"closes a plan node (type check, rung 4–6); repair = fixing a gap the learner just showed (type check, set gap); " +
		"review = retrieval of earlier material (a new class's opening, a delayed re-check); exam = a unit exam problem; " +
		"exercise = an end-of-section exercise (set source when it comes from the learner's material); detour = a question " +
		"inside a detour the learner chose to explore.",
});
const teachIntentField = Type.Optional(teachIntentRequiredField);

const teachRungField = Type.Optional(
	Type.Integer({
		minimum: TEACH_RUNG_MIN,
		maximum: TEACH_RUNG_MAX,
		description:
			"The difficulty rung, 1–6 (REQUIRED on checks): 1 recognize; 2 same template, other numbers; 3 transfer to a " +
			"new function, context or representation; 4 several steps integrating earlier ideas; 5 justify, derive or " +
			"prove; 6 construct an example or counterexample, find the error, or solve with no method indicated.",
	}),
);

const teachGapField = Type.Optional(
	Type.String({
		description:
			"The gap this question repairs, re-checks or reviews, as a permanent lowercase slug (e.g. " +
			"cancel-keeps-restriction). REQUIRED with intent repair; reuse the same slug every time the gap comes back.",
	}),
);

const teachSourceField = Type.Optional(
	Type.String({
		description:
			'Where the question comes from in the learner\'s material, e.g. "Stewart 2.2 #31, p. 128" — set it on every ' +
			"exercise or example taken from a source; omit it for questions you wrote yourself.",
	}),
);

// ─── progressive hints (fork, docs/rigor.md) ────────────────────────────────
//
// A teach question may carry up to TEACH_HINTS_MAX short hints, revealed to
// the learner one at a time on request, never before. How many were opened
// rides the answer (hintsRevealed / hintsTotal), so the tutor can weigh the
// evidence honestly (E6). Mechanics only — what a hint should say lives in
// the teacher's demand doctrine.

/** At most this many hints per teach question. */
export const TEACH_HINTS_MAX = 3;

const teachHintsField = Type.Optional(
	Type.Array(Type.String(), {
		maxItems: TEACH_HINTS_MAX,
		description:
			`Optional progressive hints (at most ${TEACH_HINTS_MAX}), least revealing first. The learner opens them one at a time, ` +
			"only on request; none is shown up front. Each is a short markdown string (LaTeX allowed) that never states the " +
			"answer. The answer tells you how many he opened (hintsRevealed of hintsTotal).",
	}),
);

/** The hints a persisted teach call carries, as the learner may see them:
 *  trimmed, empty entries dropped, at most TEACH_HINTS_MAX. Lenient over
 *  any input (old records carry none; the display parse keeps the field
 *  only when it is a list of strings). */
export function questionHints(input: unknown): string[] {
	const raw = (input as { hints?: unknown } | null | undefined)?.hints;
	if (!Array.isArray(raw)) return [];
	return raw.flatMap((hint) => (typeof hint === "string" && hint.trim() ? [hint.trim()] : [])).slice(0, TEACH_HINTS_MAX);
}

// ─── productive failure (fork, Wave 2 — docs/deep-rigor.md) ─────────────────
//
// A prediction before a central generator node may run as a short, calm
// productive-failure attempt (Kapur): the learner proposes their best
// hypothesis inside a suggested timebox, then the tutor consolidates by
// contrasting the attempt with the canonical model (audit rule PF1). The
// timebox is informative only — it never locks the field or auto-submits.

/** The suggested timebox's bounds and default, in seconds. */
export const PRODUCTIVE_FAILURE_TIMEBOX_MIN = 30;
export const PRODUCTIVE_FAILURE_TIMEBOX_MAX = 180;
export const PRODUCTIVE_FAILURE_TIMEBOX_DEFAULT = 90;

const productiveFailureField = Type.Optional(
	Type.Boolean({
		description:
			"Optional, predictions only: true runs this prediction as a short productive-failure attempt before a central " +
			"generator node — the learner proposes their best hypothesis in a calm suggested timebox before any teaching. " +
			"Your next teaching turn credits what their attempt got right and shows an explainer contrast " +
			"(intuition-vs-formal or right-vs-trap) between their attempt and the canonical model.",
	}),
);

const timeboxSecField = Type.Optional(
	Type.Integer({
		minimum: PRODUCTIVE_FAILURE_TIMEBOX_MIN,
		maximum: PRODUCTIVE_FAILURE_TIMEBOX_MAX,
		description: `Optional, with productiveFailure only: the suggested timebox in seconds (${PRODUCTIVE_FAILURE_TIMEBOX_MIN}–${PRODUCTIVE_FAILURE_TIMEBOX_MAX}, default ${PRODUCTIVE_FAILURE_TIMEBOX_DEFAULT}). Informative: it never locks or submits.`,
	}),
);

/** A persisted teach call's productive-failure attempt: its timebox in
 *  seconds (clamped, default 90), or null when the call is not one. Lenient
 *  over old records and display parses (only a predict qualifies). */
export function productiveFailureOf(input: unknown): { timeboxSec: number } | null {
	if (!input || typeof input !== "object") return null;
	const raw = input as { productiveFailure?: unknown; timeboxSec?: unknown; type?: unknown };
	if (raw.productiveFailure !== true || normalizeQuizType(raw.type) !== "predict") return null;
	const declared = typeof raw.timeboxSec === "number" && Number.isFinite(raw.timeboxSec) ? Math.round(raw.timeboxSec) : PRODUCTIVE_FAILURE_TIMEBOX_DEFAULT;
	return { timeboxSec: Math.min(PRODUCTIVE_FAILURE_TIMEBOX_MAX, Math.max(PRODUCTIVE_FAILURE_TIMEBOX_MIN, declared)) };
}

/** The audit tags' cross-field rules, run at the teach tools' call
 *  boundary (execute) — the schema carries the shapes. Empty = clean. */
export function teachTagProblems(input: { type?: unknown; intent?: unknown; rung?: unknown; gap?: unknown; productiveFailure?: unknown; timeboxSec?: unknown }): string[] {
	const problems: string[] = [];
	const role = normalizeQuizType(input.type);
	// Fork, Wave 2: a productive-failure attempt is a prediction.
	if (input.productiveFailure === true && role !== "predict") {
		problems.push('productiveFailure is for predictions only — use type "predict" (the attempt comes BEFORE the teaching), or drop productiveFailure.');
	}
	if (input.timeboxSec !== undefined && input.productiveFailure !== true) {
		problems.push("timeboxSec goes with productiveFailure: true only — drop it, or mark the prediction as a productive-failure attempt.");
	}
	if (input.intent === undefined) {
		problems.push(`intent is required — declare why you pose this question (${TEACH_INTENTS.join(", ")}).`);
	}
	if (role === "check" && input.rung === undefined) {
		problems.push(`rung is required on checks — declare the difficulty rung (${TEACH_RUNG_MIN}–${TEACH_RUNG_MAX}) this check sits at.`);
	}
	if (input.intent === "challenge") {
		if (role !== "check") {
			problems.push('intent challenge must use type "check" — a node-closing challenge is a check, not a prediction.');
		}
		if (typeof input.rung === "number" && input.rung < CHALLENGE_RUNG_MIN) {
			problems.push(`intent challenge needs rung ${CHALLENGE_RUNG_MIN}–${TEACH_RUNG_MAX} (got ${input.rung}) — a node-closing challenge integrates or proves, never a routine check.`);
		}
	}
	if (input.intent === "repair" && role !== "check") {
		problems.push('intent repair must use type "check" — repairs verify a step after teaching, not predictions.');
	}
	const gap = typeof input.gap === "string" ? input.gap.trim() : undefined;
	if (input.intent === "repair" && !gap) {
		problems.push("gap is required with intent repair — name the gap being repaired with a permanent lowercase slug (e.g. cancel-keeps-restriction).");
	}
	if (gap !== undefined && gap.length > 0 && !GAP_SLUG_RE.test(gap)) {
		problems.push(`gap \`${gap}\` must be a lowercase slug (a-z, 0-9, joined by hyphens or underscores), reused verbatim whenever the gap comes back.`);
	}
	return problems;
}

/** The course decisions an ask can carry (docs/rigor.md): each purpose
 *  fixes its options' values, so the decision is auditable and the
 *  server can act on it (create_course reads the `course` answer). */
export const ASK_PURPOSE_VALUES = {
	detour: ["explore", "save", "skip"],
	reading: ["read-first", "direct"],
	course: ["create", "skip"],
	atlas: ["accept", "customize", "single"],
} as const;
export type AskPurpose = keyof typeof ASK_PURPOSE_VALUES;
export const ASK_PURPOSES = Object.keys(ASK_PURPOSE_VALUES) as AskPurpose[];

/** The purpose rule: a purposeful ask offers exactly its fixed values
 *  (any order, labels free), single-select. Empty = clean. */
export function askPurposeProblems(input: { purpose?: unknown; options?: Array<{ value?: string }>; multiSelect?: boolean }): string[] {
	if (input.purpose === undefined) return [];
	const expected = ASK_PURPOSE_VALUES[input.purpose as AskPurpose] as readonly string[] | undefined;
	if (!expected) return [`purpose must be one of ${ASK_PURPOSES.join(", ")}.`];
	const values = (input.options ?? []).map((option) => option.value ?? "");
	const same = values.length === expected.length && expected.every((value) => values.includes(value));
	const problems: string[] = [];
	if (!same) {
		problems.push(`purpose ${String(input.purpose)} needs exactly the options with values ${expected.join(", ")} (labels in the learner's language).`);
	}
	if (input.multiSelect === true) problems.push(`purpose ${String(input.purpose)} is a single choice — drop multiSelect.`);
	return problems;
}


/** The TEACH-side quiz object. The required pair leads the property
 *  order (owner, 2026-10-09): glm-5.3 dropped `type`/`nodeId` on long
 *  calls BECAUSE they trailed every content field — fields generated
 *  first get dropped least. The order is also the authoring order:
 *  commit to the node and the question's role, then write the question. */
export const quizInputObject = Type.Object({
	type: predictCheckType,
	nodeId: Type.String({
		description:
			"REQUIRED plan-tree node id this question is about — must EXACTLY match one of this session's " +
			"plan_init node slugs (validated at call time; a mismatched id is rejected back to you). " +
			"The lesson's position on the map derives from these tags (the node the latest tagged question is about is " +
			"where the map stands; earlier ones count as visited). A node takes as many questions as it deserves: stay on " +
			"one node for as many turns as the understanding needs — one reasoning step at a time, never rush forward. " +
			"For off-map checks use ask_user_question.",
	}),
	// Fork: the audit tags (docs/rigor.md) follow the required pair —
	// declared before the content, so they are generated early.
	intent: teachIntentField,
	rung: teachRungField,
	...quizInputBase.properties,
	hints: teachHintsField,
	gap: teachGapField,
	source: teachSourceField,
});

/** The real teacher's quiz schema: identical property order to quizInputObject,
 *  with `intent` declared required in JSON Schema so the model supplies it on
 *  the first call without burning a retry round-trip. */
export const teachQuizInputObject = Type.Object({
	type: predictCheckType,
	nodeId: quizInputObject.properties.nodeId,
	intent: teachIntentRequiredField,
	rung: teachRungField,
	...quizInputBase.properties,
	hints: teachHintsField,
	gap: teachGapField,
	source: teachSourceField,
	// Fork, Wave 2 (docs/deep-rigor.md): productive failure.
	productiveFailure: productiveFailureField,
	timeboxSec: timeboxSecField,
});

/** The PROBE-side quiz declaration: the shared authoring contract, no
 *  nodeId and no `type` field at all — the session's map doesn't exist
 *  yet, and probing has exactly ONE question role (owner 2026-10-03: the
 *  prober keeps its own tool; the teaching cycle's types stay with the
 *  teacher, so nothing invites misuse). Structurally identical to
 *  quizInputBase (the old superRefine never reached the wire — it ran at
 *  the call boundary, where quizInputProblems runs now). */
export const probeQuizInputSchema = quizInputBase;

/** The DISPLAY parse for persisted quiz calls (tool-parts.ts): the base
 *  + `type` as an OPTIONAL plain string (old records carry none, and
 *  Value.Clean keeps a key only when the schema knows it — the dock would
 *  otherwise lose the role it renders and gates by). Normalization is
 *  normalizeQuizType at the read seam; nodeId stays stripped (unknown
 *  key). The PROBE quiz parses against the bare base — probe calls carry
 *  no type. Options use the DISPLAY option shape: each option's
 *  `explanation` is optional here (older records carry none). */
export const quizDisplayInputSchema = Type.Object({
	...quizInputBase.properties,
	options: Type.Array(Type.Object(quizDisplayOptionProps), { minItems: 2 }),
	type: Type.Optional(Type.String()),
	rung: Type.Optional(Type.Integer()),
	// Fork: progressive hints (questionHints sanitizes for display).
	hints: Type.Optional(Type.Array(Type.String())),
	// Fork, Wave 2: productive failure (productiveFailureOf sanitizes).
	productiveFailure: Type.Optional(Type.Boolean()),
	timeboxSec: Type.Optional(Type.Number()),
});

// ─── the explain tool (free-recall quizzing, owner 2026-09-27) ─────────────
//
// Quiz mechanics WITHOUT options: the learner answers in his own words.
// The SYCOPHANCY MITIGATION is structural — the model commits to the full
// correct answer BEFORE posing (the commitment rides the persisted call
// args, is revealed to the learner on submit, and is restated in the answer
// result the model grades against; the client never grades free text).
// ONE committed answer, reasoning included (owner ruling 2026-09-27: the
// separate explanation field was quiz remnant — collapsed away).
// Mechanics doctrine lives in the TOOL DESCRIPTIONS (pi-native ruling),
// not in the system prompt.

export const explainInputBase = Type.Object({
	question: Type.String({
		description: "The single question to ask.",
	}),
	correctAnswer: Type.String({
		description:
			"REQUIRED. The full correct answer in your own words, reasoning included — COMMITTED before the learner " +
			"ever sees the question. The commitment is immutable: when his answer returns, grade it strictly against this " +
			"text — never revise the commitment after seeing his words, and never mark a wrong answer right to be kind. " +
			"It is shown to him on submit; your next reply grades the nuance of what he wrote.",
	}),
	details: Type.Optional(
		Type.String({ description: "Optional extra context or instructions shown under the question." }),
	),
});

/** The TEACH-side explain object: base + the plan-position field (same
 *  semantics as the quiz's nodeId — the seam recognizes BOTH tools). */
/** The TEACH-side explain object: base + the teaching-cycle role field
 *  and the plan-position field (same semantics as the quiz's — the seam
 *  recognizes BOTH tools). The required pair leads the property order,
 *  exactly as the teach quiz's (owner, 2026-10-09). */
export const explainInputObject = Type.Object({
	type: predictCheckType,
	nodeId: Type.String({
		description:
			"REQUIRED plan-tree node id this question is about — must EXACTLY match one of this session's " +
			"plan_init node slugs (validated at call time; a mismatched id is rejected back to you). " +
			"The lesson's position on the map derives from these tags (the node the latest tagged question is about is " +
			"where the map stands; earlier ones count as visited). A node takes as many questions as it deserves: stay on " +
			"one node for as many turns as the understanding needs — one reasoning step at a time, never rush forward. " +
			"For off-map checks use ask_user_question.",
	}),
	// Fork: the audit tags (docs/rigor.md), exactly as the teach quiz's.
	intent: teachIntentField,
	rung: teachRungField,
	...explainInputBase.properties,
	hints: teachHintsField,
	gap: teachGapField,
	source: teachSourceField,
});

/** The real teacher's explain schema: identical property order to
 *  explainInputObject, with `intent` declared required in JSON Schema. */
export const teachExplainInputObject = Type.Object({
	type: predictCheckType,
	nodeId: explainInputObject.properties.nodeId,
	intent: teachIntentRequiredField,
	rung: teachRungField,
	...explainInputBase.properties,
	hints: teachHintsField,
	gap: teachGapField,
	source: teachSourceField,
	// Fork, Wave 2 (docs/deep-rigor.md): productive failure.
	productiveFailure: productiveFailureField,
	timeboxSec: timeboxSecField,
});

/** The DISPLAY parse for persisted explain calls (tool-parts.ts): the
 *  base + `type` as an OPTIONAL plain string — exactly the quiz display
 *  pattern. Old records carry none; questionNeedsReveal treats them as
 *  checks (the standing default). nodeId stays stripped (unknown key).
 *  The PROBE recall parses against the bare base. */
export const explainDisplayInputSchema = Type.Object({
	...explainInputBase.properties,
	type: Type.Optional(Type.String()),
	rung: Type.Optional(Type.Integer()),
	// Fork: progressive hints (questionHints sanitizes for display).
	hints: Type.Optional(Type.Array(Type.String())),
	// Fork, Wave 2: productive failure (productiveFailureOf sanitizes).
	productiveFailure: Type.Optional(Type.Boolean()),
	timeboxSec: Type.Optional(Type.Number()),
});

/** The explain authoring contract: the commitment must exist. Empty
 *  result = an explain the dock can arm and the model can grade against. */
export function explainInputProblems(input: { correctAnswer: string }): string[] {
	if (input.correctAnswer.trim().length === 0) {
		return ["correctAnswer is required — commit to the full correct answer BEFORE posing the question."];
	}
	return [];
}

/** The tool names that carry the quizzing mechanic — the teach seam
 *  (phases), the plan-position fold, and the pending gate all recognize
 *  whichever is armed. */
export const QUIZ_TOOL_NAMES = ["quiz", "explain"] as const;

/** The teach phase's graded questions (fork, Wave 2): the quizzing pair
 *  plus the error hunt (docs/deep-rigor.md), which grades like explain —
 *  its pick on the client, its prose by the tutor's record_check_verdict. */
export const TEACH_QUESTION_TOOLS = ["quiz", "explain", ERROR_HUNT_TOOL] as const;
export function isTeachQuestionTool(name: string): boolean {
	return (TEACH_QUESTION_TOOLS as readonly string[]).includes(name);
}
/** The teach questions graded by the tutor's verdict (free response). */
export function isVerdictGradedTool(name: string): boolean {
	return name === "explain" || name === ERROR_HUNT_TOOL;
}

// ─── the teacher's error hunt (fork, Wave 2 — docs/deep-rigor.md, EH1) ──────

const errorHuntFaultCategoryField = Type.Union(
	[
		Type.Literal("silent-hypothesis"),
		Type.Literal("logic-quantifier-flip"),
		Type.Literal("boundary-edge-case"),
		Type.Literal("bias-confounding"),
		Type.Literal("algebraic-execution"),
	],
	{
		description:
			"Flawed only, REQUIRED then — the class of the first break: silent-hypothesis (a domain violation or unchecked " +
			"hypothesis), logic-quantifier-flip (a flipped quantifier, reversed implication, causal fallacy), boundary-edge-case " +
			"(an edge case, extreme, off-by-one), bias-confounding (selection bias, confounding, unwarranted extrapolation), " +
			"algebraic-execution (an invalid manipulation, code semantics, units).",
	},
);

/** The teacher's error_hunt schema: the required tags lead (nodeId,
 *  intent, rung 4–6 — always a check), then the hunt itself. */
export const errorHuntInputObject = Type.Object({
	nodeId: explainInputObject.properties.nodeId,
	intent: teachIntentRequiredField,
	rung: Type.Integer({
		minimum: ERROR_HUNT_RUNG_MIN,
		maximum: TEACH_RUNG_MAX,
		description:
			"REQUIRED — the rung, 4–6: 4 = find the first broken line and name its class; 5–6 = also write a minimal " +
			"counterexample and a minimal repair (set minimalCounterexample and minimalRepair on a flawed hunt).",
	}),
	claim: Type.String({ description: "The claim proved or the problem solved by the worked solution (Markdown, LaTeX)." }),
	lines: Type.Array(Type.String(), {
		minItems: ERROR_HUNT_LINES_MIN,
		maxItems: ERROR_HUNT_LINES_MAX,
		description: `The worked solution, ${ERROR_HUNT_LINES_MIN}–${ERROR_HUNT_LINES_MAX} lines, one atomic checkable step each, no numbering (the learner sees L1, L2, …). Plausible from start to end.`,
	}),
	isSolid: Type.Boolean({
		description: "True when EVERY line is valid — a counterintuitive but sound solution. Pose solid hunts too (about one in four): a hunt that always has a bug teaches suspicion, not rigor.",
	}),
	firstBreakIndex: Type.Optional(
		Type.Integer({ minimum: 0, description: "Flawed only, REQUIRED then — the 0-based index of the FIRST line where validity breaks (every earlier line valid)." }),
	),
	faultCategory: Type.Optional(errorHuntFaultCategoryField),
	breakExplanation: Type.String({ description: "Why the first broken line breaks — or, for a solid hunt, why the suspicious-looking step holds. Never shown before the answer." }),
	minimalCounterexample: Type.Optional(Type.String({ description: "Flawed, rung 5–6: the smallest case that breaks the first broken line." })),
	minimalRepair: Type.Optional(Type.String({ description: "Flawed, rung 5–6: the smallest change that makes the solution valid." })),
	irrecoverableThesis: Type.Optional(Type.Boolean({ description: "Flawed only: the claim itself is false, so no repair saves it." })),
	cleanVersion: Type.String({ description: "The complete valid (repaired) solution — always shown at the close, more prominent than the broken line." }),
	bugSlug: Type.Optional(Type.String({ description: "Flawed only: a short kebab-case slug of the planted bug (e.g. drop-domain-restriction); reuse one from <learner_mastery> when it is the learner's own bug." })),
	hints: teachHintsField,
	gap: teachGapField,
	source: teachSourceField,
});

/** The DISPLAY parse for persisted error_hunt calls (tool-parts.ts):
 *  lenient over the tags, strict over the hunt's own shape. */
export const errorHuntDisplayInputSchema = Type.Object({
	claim: Type.String(),
	lines: Type.Array(Type.String()),
	isSolid: Type.Boolean(),
	firstBreakIndex: Type.Optional(Type.Integer()),
	faultCategory: Type.Optional(Type.String()),
	breakExplanation: Type.String(),
	minimalCounterexample: Type.Optional(Type.String()),
	minimalRepair: Type.Optional(Type.String()),
	irrecoverableThesis: Type.Optional(Type.Boolean()),
	cleanVersion: Type.String(),
	bugSlug: Type.Optional(Type.String()),
	rung: Type.Optional(Type.Integer()),
	hints: Type.Optional(Type.Array(Type.String())),
});

/** The TEACHER's quiz declaration (base + the position field). */
export const quizInputSchema = quizInputObject;

export const askInputSchema = Type.Object({
	// No `mode` param — the pi original has none: the mode is inferred from
	// whether options are present (the dock does exactly this). One less
	// knob for the model to misuse.
	question: Type.String({
		description: "The single question to ask the learner.",
	}),
	details: Type.Optional(
		Type.String({ description: "Optional extra context or instructions shown under the question." }),
	),
	options: Type.Optional(
		Type.Array(Type.Object(askOptionProps), {
			minItems: 2,
			description:
				"Optional multiple-choice options. Omit for free-form text input. " +
				"The learner can always choose 'Other' and type a custom answer when options are provided.",
		}),
	),
	multiSelect: Type.Optional(
		Type.Boolean({ description: "Set to true to allow multiple answers to the same question." }),
	),
	// Fork (docs/rigor.md): a course decision, auditable by its fixed values.
	purpose: Type.Optional(
		Type.Union(ASK_PURPOSES.map((purpose) => Type.Literal(purpose)), {
			description:
				"Optional — set it only when this question is one of these course decisions; its options must then carry " +
				"exactly these values (labels in the learner's language): detour = offer a detour (explore, save, skip); " +
				"reading = offer to read a source section before the lesson (read-first, direct); course = propose a " +
				"separate new course (create, skip); atlas = propose splitting or expanding the course into multiple " +
				"interconnected plans (accept, customize, single).",
		}),
	),
});
// Ask's option sanity (labels non-empty, values distinct — ask is not
// graded, but duplicate values break the dock's value keying) runs at the
// call boundary in execute (askOptionProblems, above).

/** The quiz input as consumers read it (parseQuizInput, the dock): the
 *  teacher's shape, but each option's `explanation` is optional — the
 *  display parse accepts records from before per-option explanations. */
export type QuizToolInput = Omit<Static<typeof quizInputObject>, "options"> & {
	options: Static<typeof quizDisplayInputSchema>["options"];
};
export type AskToolInput = Static<typeof askInputSchema>;
export type ExplainToolInput = Static<typeof explainInputObject>;
export type ProbeExplainToolInput = Static<typeof explainInputBase>;


/** A real selected answer, in the order the options were displayed. */
export interface OptionAnswer {
	label: string;
	value: string;
	index: number; // 1-based display index
}

export type QuestionKind = "quiz" | "ask" | "explain";
export type SelectMode = "single-select" | "multi-select";
export type QuestionMode = SelectMode | "text";

/** Displayed letter → one-based position in the authored options array. */
export type OptionOrder = Record<string, number>;

/** Full question data — stored in the `lh_question` custom entry. */
export interface QuestionData {
	id: string;
	kind: QuestionKind;
	/** quiz only (teach phase, owner 2026-10-03): the question's role in
	 *  the cycle — predict (before the teaching, never collapsed) or check
	 *  (after it, behind the reveal). Absent on probe quizzes and old
	 *  records — everything check-shaped. */
	questionType?: QuizQuestionType;
	question: string;
	context?: string;
	mode: QuestionMode;
	options: QuizOption[]; // display order (post-shuffle)
	optionOrder?: OptionOrder;
	// quiz only. NEVER send to the client before answering:
	correctIndices?: number[];
	// explain only. NEVER send to the client before answering:
	committedAnswer?: string;
	// quiz only (the MC "why"). NEVER send to the client before answering:
	explanation?: string;
	// quiz only: each option's own "why", keyed by option value
	// (extractOptionExplanations). NEVER send to the client before answering:
	optionExplanations?: Record<string, string>;
	/** Fork: the teach call's progressive hints (questionHints), revealed
	 *  one at a time on request. Absent when the call carries none. */
	hints?: string[];
	/** Fork, Wave 2: an error hunt (explain-shaped; docs/deep-rigor.md). The
	 *  spec is the key — never sent to the client before answering. */
	errorHunt?: { spec: ErrorHuntSpec; rung?: number };
	createdAt: string;
}

/** What an answered error hunt keeps: the pick and its zero-token grade
 *  (Acts 1–2a); the prose of Acts 2b–3 rides `text`. */
export interface QuestionErrorHuntAnswer extends Omit<ErrorHuntGrade, "missClass"> {
	pick: ErrorHuntPick;
	/** The picked line's id (`L3`) or "solid". */
	pickLabel: string;
	isSolid: boolean;
	/** The planted first break's id. */
	firstBreak?: string;
	missClass?: ErrorHuntGrade["missClass"];
}

/** The learner's answer — full structured record, stored in `lh_question_answered`.
 *  NO questionId (owner, tool-result diet 2026-10-02): it was the
 *  toolCallId restated — the toolResult message already carries it. */
export interface QuestionAnswerData {
	kind: QuestionKind;
	/** The persisted call's tool NAME (owner, 2026-10-09): probe-phase
	 *  calls are `probe`/`recall`, teach calls `quiz`/`explain` — the
	 *  cards label by it ("Probe"/"Recall"), so the phase boundary is
	 *  visible in the transcript. Absent on pre-rename records: they
	 *  keep the kind-based labels. */
	tool?: string;
	/** quiz only (teach phase): the role snapshot for rendering (a
	 *  prediction tucks its explanation) and later calibration splits.
	 *  Absent on old records and probe answers. */
	questionType?: QuizQuestionType;
	questionText: string;
	/** Snapshot for rendering. Quiz options also carry their own post-answer
	 *  `explanation` when the call authored one (absent on older records). */
	options?: { index: number; label: string; explanation?: string }[];
	optionOrder?: OptionOrder; // snapshot; absent on older or unlettered answers
	dontKnow: boolean;
	answers: OptionAnswer[];
	other?: string; // ask: "Other" free text
	text?: string; // ask/explain: text-mode answer
	/** The learner's reasoning on the QUESTION (renamed from `note`, owner
	 *  2026-10-03 — "that's what it is"). */
	thinking?: string;
	/** @deprecated the pre-rename key — never written again; old records
	 *  replay through the same types, so it stays declared. Read via
	 *  `thinking ?? note`. */
	note?: string;
	/** The learner's thinking WHILE READING the teaching prose (owner
	 *  2026-10-03) — a separate channel from `thinking`, captured by the
	 *  reading field and riding the check answer. Absent when empty. */
	readingThinking?: string;
	/** Host-owned explicit image channels; never inferred from text or paths. */
	images?: PluginSubmissionImages;
	/** Fork: the learner's attached images by name, per channel (docs/images.md).
	 *  Separate from upstream's inline `images`; empty channels are omitted. */
	attachments?: AnswerAttachments;
	confidence?: number; // quiz only: the learner's stated probability (0-100, raw) that his selected answer is correct — never sent on "I don't know" (owner, 2026-10-01)
	correct?: boolean; // quiz only
	correctIndices?: number[]; // quiz only (rendering)
	committed?: string; // explain only (rendering): the model's committed answer
	explanation?: string; // quiz only (rendering)
	/** Fork: how many of the question's progressive hints the learner opened
	 *  before answering, of how many it carried. Absent when none was opened. */
	hintsRevealed?: number;
	hintsTotal?: number;
	/** Fork, Wave 2: an error hunt's pick and its grade (docs/deep-rigor.md). */
	errorHunt?: QuestionErrorHuntAnswer;
	dismissed?: boolean;
	answeredAt: string;
}

/** Client-facing question payload — deliberately omits the answer. */
export interface ClientQuestion {
	id: string;
	kind: QuestionKind;
	question: string;
	context?: string;
	mode: QuestionMode;
	options: QuizOption[];
	/** Fork: progressive hints — learner-visible on request, never a key. */
	hints?: string[];
}

/** What the server passes to the bridge when the learner answers. */
export interface AnswerRequest {
	dontKnow?: boolean;
	values?: string[]; // option values
	other?: string; // ask "Other"
	text?: string; // ask text-mode
	thinking?: string; // the reasoning-on-the-question channel (was `note`)
	readingThinking?: string; // the thinking-while-reading channel (check answers)
	confidence?: number; // quiz only: 0-100 raw probability — 50 is a real coin flip, always sent (owner, 2026-10-01)
	/** Fork: the dock field's attached images by name (docs/images.md): the
	 *  answer's in text mode, the thinking's in select modes. buildAnswer
	 *  ignores them; the caller files them under `attachments`. */
	attachments?: readonly string[];
	/** Fork: how many progressive hints the learner opened before answering. */
	hintsRevealed?: number;
	/** Fork, Wave 2: an error hunt's pick (docs/deep-rigor.md). */
	errorHuntPick?: ErrorHuntPick;
}

/** The confidence slider's snap stops (owner, 2026-10-01): raw probability
 *  that the selected answer is correct, uneven on purpose — resolution
 *  concentrates at the top where the calibration signal lives (90 vs 100
 *  separates knows from mastered). 50 is a genuine coin flip and the
 *  resting default — untouched and deliberate 50 are the same number. */
export const CONFIDENCE_STOPS: readonly number[] = [0, 30, 50, 70, 90, 100];
export const DEFAULT_CONFIDENCE_INDEX = 2;

// ─── dock selection (the client state machine, pure for tests) ─────────────

/** The question dock's selection state (0-based indices in display order). */
export interface DockSelection {
	selected: Set<number>;
	otherSelected: boolean;
	dontKnow: boolean;
}

export const emptyDockSelection = (): DockSelection => ({ selected: new Set(), otherSelected: false, dontKnow: false });

/** In-memory submission snapshot: survives the question form's optimistic
 * unmount, never written to storage. Indices use the call's stable shuffle. */
export interface QuestionFormDraft {
	selection: DockSelection;
	thinking: string;
	other: string;
	text: string;
	confidenceIndex: number;
	/** Fork: the field's attached images by name (docs/images.md): "Your
	 *  thinking" in select modes, "Your answer" in text mode. */
	attachments?: readonly string[];
	/** Fork, Wave 2: an error hunt's pick (docs/deep-rigor.md). */
	errorHuntPick?: ErrorHuntPick;
}

export interface QuestionDraft {
	form?: QuestionFormDraft;
	readingThinking?: string;
	/** Fork: the reading field's attached images by name (docs/images.md). */
	readingAttachments?: readonly string[];
}

/** Fork: an answer's attached images by name, per channel (docs/images.md). */
export interface AnswerAttachments {
	answer?: string[];
	thinking?: string[];
	readingThinking?: string[];
}

/** Fork: the channels that hold images, or undefined when none do. */
export function answerAttachments(channels: { answer?: readonly string[]; thinking?: readonly string[]; readingThinking?: readonly string[] }): AnswerAttachments | undefined {
	const out: AnswerAttachments = {};
	for (const key of ["answer", "thinking", "readingThinking"] as const) {
		const names = channels[key];
		if (names?.length) out[key] = [...names];
	}
	return Object.keys(out).length ? out : undefined;
}

/**
 * Toggling a listed option. Single-select: the option becomes THE answer and
 * displaces "Other". Multi-select: the option toggles alongside its siblings
 * AND "Other" — selections are independent (picking options must never clear
 * a custom answer, and picking the custom row must never clear them).
 */
export function toggleOption(mode: SelectMode, sel: DockSelection, idx: number): DockSelection {
	if (mode === "multi-select") {
		const selected = new Set(sel.selected);
		if (selected.has(idx)) selected.delete(idx);
		else selected.add(idx);
		return { selected, otherSelected: sel.otherSelected, dontKnow: false };
	}
	return { selected: new Set([idx]), otherSelected: false, dontKnow: false };
}

/**
 * Toggling the ask "Other…" row. Single-select: picking it makes it THE
 * answer, displacing the listed options (the typed text always survives).
 * Multi-select: it toggles alongside the listed selections and clears
 * nothing.
 */
export function toggleOther(mode: SelectMode, sel: DockSelection): DockSelection {
	if (mode === "multi-select") return { ...sel, otherSelected: !sel.otherSelected, dontKnow: false };
	return { selected: new Set(), otherSelected: true, dontKnow: false };
}

// ─── options ────────────────────────────────────────────────────────────────

type RawOptions = string | Array<{ label: string; value?: string; description?: string }> | undefined;

export function normalizeOptions(options: RawOptions): QuizOption[] {
	return normalizeWithPositions(options).map(({ option }) => option);
}

function normalizeWithPositions(options: RawOptions): { option: QuizOption; position: number }[] {
	const seen = new Set<string>();
	// The persisted tool call can carry GLM's string-encoded options —
	// parseOptionsIfString is the same coercion the server's
	// prepareArguments runs pre-validation (see parseOptionsIfString).
	const coerced = parseOptionsIfString(options);
	const list = Array.isArray(coerced)
		? (coerced as Array<{ label: string; value?: string; description?: string }>)
		: [];
	return list
		.map((option, i) => ({
			position: i + 1,
			option: {
				label: option.label.trim(),
				value: option.value?.trim() || option.label.trim(),
				description: option.description?.trim() || undefined,
			},
		}))
		.filter(({ option }) => {
			if (option.label.length === 0) return false;
			if (seen.has(option.value)) throw new Error(`duplicate option value "${option.value}"`);
			seen.add(option.value);
			return true;
		});
}

/** Fisher-Yates over a copy. correctAnswer is keyed by value, so display
 *  order can be shuffled safely before resolving indices. */
// ─── options ────────────────────────────────────────────────────────────────

/** mulberry32 seeded by a string — deterministic shuffle for hydration-safe rendering. */
export function seededRandom(seed: string): () => number {
	let h = 2166136261;
	for (let i = 0; i < seed.length; i++) {
		h ^= seed.charCodeAt(i);
		h = Math.imul(h, 16777619);
	}
	let a = h >>> 0;
	return () => {
		a |= 0;
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/**
 * Fisher–Yates with an injectable RNG. Pass `seededRandom(toolCallId)` in
 * rendered components: Math.random() shuffles differently on server vs client
 * and breaks hydration (React #418). A per-toolCallId seed keeps the order
 * stable across reloads while still varying it per question.
 */
export function shuffleOptions(options: QuizOption[], rand: () => number = Math.random): QuizOption[] {
	const out = [...options];
	for (let i = out.length - 1; i > 0; i--) {
		const j = Math.floor(rand() * (i + 1));
		const a = out[i]!;
		const b = out[j]!;
		out[i] = b;
		out[j] = a;
	}
	return out;
}

const OPTION_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** Shared by the pending dock and the open side-chat snapshot. Only
 *  quizzes shuffle; keep the shuffle seed and grading keys unchanged. */
export function questionDisplayOptions(raw: RawOptions, kind: QuestionKind, multi: boolean, toolCallId: string): {
	options: QuizOption[]; optionOrder?: OptionOrder;
} {
	const authored = normalizeWithPositions(raw);
	const options = authored.map(({ option }) => option);
	const displayed = kind === "quiz" ? shuffleOptions(options, seededRandom(toolCallId)) : options;
	if (kind === "explain" || multi || displayed.length === 0 || displayed.length > OPTION_LETTERS.length) return { options: displayed };
	const positions = new Map(authored.map(({ option, position }) => [option, position]));
	const optionOrder = Object.fromEntries(displayed.map((option, i) => [OPTION_LETTERS[i]!, positions.get(option)!]));
	return { options: displayed, optionOrder };
}

export function optionLetterAt(displayIndex: number): string | undefined {
	return OPTION_LETTERS[displayIndex - 1];
}

/** Resolve a letter from a mapping. Compact results only use the saved map. */
export function displayedOptionLetter(order: OptionOrder | undefined, displayIndex: number): string | undefined {
	const letter = optionLetterAt(displayIndex);
	return letter && order && Object.hasOwn(order, letter) ? letter : undefined;
}

// ─── quiz grading ───────────────────────────────────────────────────────────

/** Preserve an exact option key before trying copy-syntax cleanup: a
 *  label's final period, quotes, or backticks can be CONTENT (calculus
 *  incident, 2026-10-12), not model debris. The actual option values are
 *  required so no caller can strip a valid answer before membership.
 *  Non-matches keep the existing whitehead heal (`[":parmenides"]`) and
 *  JSON-stringified multi-select coercion. Shared by boundary, display,
 *  and grading; canonical option keys are never rewritten. */
export function coerceCorrectAnswer(
	correctAnswer: string | string[],
	optionValues: readonly string[],
): string[] {
	const clean = (value: string): string => {
		const trimmed = value.trim();
		return optionValues.includes(trimmed) ? trimmed : stripModelValueDebris(value);
	};
	if (Array.isArray(correctAnswer)) return correctAnswer.map(clean);
	const trimmed = correctAnswer.trim();
	// An exact string key can itself look like a JSON array.
	if (optionValues.includes(trimmed)) return [trimmed];
	if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
		try {
			const parsed = JSON.parse(trimmed);
			if (Array.isArray(parsed)) return parsed.map((v) => clean(String(v)));
		} catch {
			// not valid JSON — treat as a single literal value
		}
	}
	return [clean(correctAnswer)];
}

/** Resolve author-supplied value(s) to 1-based display indices. Keying by
 *  value (not position) makes a typo a hard error instead of a silent wrong
 *  grade. Must run AFTER shuffling. */
export function resolveCorrect(
	correctAnswer: string | string[] | undefined,
	options: QuizOption[],
): { indices: number[]; error?: string } {
	if (correctAnswer === undefined) return { indices: [], error: "correctAnswer is required" };
	const arr = coerceCorrectAnswer(correctAnswer, options.map((o) => o.value));
	if (arr.length === 0) return { indices: [], error: "correctAnswer is required" };
	const byValue = new Map(options.map((o, i) => [o.value, i + 1]));
	const indices: number[] = [];
	for (const raw of arr) {
		const v = typeof raw === "string" ? raw.trim() : raw;
		const idx = byValue.get(v);
		if (idx === undefined) {
			const known = options.map((o) => `"${o.value}"`).join(", ");
			return { indices: [], error: `correctAnswer "${v}" does not match any option value (${known})` };
		}
		indices.push(idx);
	}
	return { indices: Array.from(new Set(indices)).sort((a, b) => a - b) };
}

/** Exact-set match: same number of selections, same indices. */
export function isCorrect(selectedIndices: number[], correctIndices: number[]): boolean {
	if (selectedIndices.length !== correctIndices.length) return false;
	const a = [...selectedIndices].sort((x, y) => x - y);
	const b = [...correctIndices].sort((x, y) => x - y);
	return a.every((v, i) => v === b[i]);
}

// ─── arming + answering ─────────────────────────────────────────────────────

export function toClientQuestion(qd: QuestionData): ClientQuestion {
	return {
		id: qd.id,
		kind: qd.kind,
		question: qd.question,
		context: qd.context,
		mode: qd.mode,
		options: qd.options,
		...(qd.hints?.length ? { hints: qd.hints } : {}),
	};
}

function formatOptionRef(options: QuizOption[], index: number): string {
	const opt = options.find((o, i) => i + 1 === index);
	return `${index}. ${opt ? opt.label : "(unknown)"}`;
}

/**
 * Turn an AnswerRequest into the full answer record + the user message the
 * agent will see. Quiz answers are graded here; ask answers are not.
 */
export function buildAnswer(qd: QuestionData, req: AnswerRequest, tool?: string): QuestionAnswerData {
	const base: QuestionAnswerData = {
		kind: qd.kind,
		...(tool ? { tool } : {}),
		questionType: qd.questionType,
		questionText: qd.question,
		options: qd.options.map((o, i) => {
			const explanation = qd.kind === "quiz" ? optionExplanationFor(qd.optionExplanations, o.value) : undefined;
			return { index: i + 1, label: o.label, ...(explanation ? { explanation } : {}) };
		}),
		...(qd.optionOrder ? { optionOrder: qd.optionOrder } : {}),
		dontKnow: req.dontKnow === true,
		answers: [],
		thinking: req.thinking?.trim() || undefined,
		readingThinking: req.readingThinking?.trim() || undefined,
		answeredAt: new Date().toISOString(),
	};
	// resolve selected option values → OptionAnswer (in display order)
	if (req.values && req.values.length > 0) {
		const byValue = new Map(qd.options.map((o, i) => [o.value, { ...o, index: i + 1 }]));
		for (const v of req.values) {
			const opt = byValue.get(v);
			if (!opt) continue; // unknown value — ignore
			base.answers.push({ label: opt.label, value: opt.value, index: opt.index });
		}
		base.answers.sort((a, b) => a.index - b.index);
	}
	if (req.other?.trim()) base.other = req.other.trim();
	if (req.text?.trim()) base.text = req.text.trim();

	if (qd.kind === "quiz") {
		base.correctIndices = qd.correctIndices ?? [];
		base.explanation = qd.explanation;
		base.correct = base.dontKnow ? false : isCorrect(base.answers.map((a) => a.index), qd.correctIndices ?? []);
		// The confidence slider rides on real quiz answers only — never on
		// "I don't know" (no answer, no probability). Clamped defensively;
		// the dock snaps to the grid, the record accepts any integer.
		if (!base.dontKnow && req.confidence !== undefined) {
			base.confidence = Math.max(0, Math.min(100, Math.round(req.confidence)));
		}
	}
	if (qd.kind === "explain") {
		// No client grading — the model grades in its reply, against the
		// commitment. The commitment snapshots for the reveal + rendering.
		base.committed = qd.committedAnswer;
		// Fork, Wave 2: an error hunt grades its pick here, zero tokens.
		if (qd.errorHunt && req.errorHuntPick && !base.dontKnow) base.errorHunt = errorHuntAnswerOf(qd.errorHunt.spec, req.errorHuntPick, qd.errorHunt.rung);
	}
	// Fork: progressive hints — recorded only when the learner opened some,
	// clamped to what the question carried.
	const hintsTotal = qd.hints?.length ?? 0;
	const hintsRevealed = Math.min(hintsTotal, Math.max(0, Math.floor(req.hintsRevealed ?? 0)));
	if (hintsRevealed > 0) {
		base.hintsRevealed = hintsRevealed;
		base.hintsTotal = hintsTotal;
	}
	return base;
}

/** An error hunt's answer record: the pick, its label and its grade. */
export function errorHuntAnswerOf(spec: ErrorHuntSpec, pick: ErrorHuntPick, rung?: number): QuestionErrorHuntAnswer {
	const grade = gradeErrorHuntAnswer(spec, pick, rung);
	const firstBreak = errorHuntFirstBreakId(spec);
	return { ...grade, pick, pickLabel: errorHuntPickLabel(spec, pick), isSolid: spec.isSolid, ...(firstBreak ? { firstBreak } : {}) };
}

/**
 * The MODEL-VISIBLE answer record (owner, tool-result diet 2026-10-02):
 * the tool call already carries everything the model itself authored —
 * the question, every option, the correct answer, the explanation, the
 * explain commitment — so the result returns ONLY what the learner added:
 * his selection or words, the graded verdict, his stated confidence, his
 * note. The full graded QuestionAnswerData rides `details` for the record
 * and the UI; this is the JSON the agent actually reads.
 */
/** The dismissal record (ESC-abort from a pending question, owner
 *  2026-10-02): the minimum honest answer. The model sees
 *  {kind, dismissed:true} via compactAnswerForModel; the answered card
 *  renders the question text + "skipped". Rides the same answer path —
 *  the teacher acknowledges the skip in its next turn, exactly like any
 *  answer. */
export function dismissedAnswer(kind: QuestionKind, questionText: string): QuestionAnswerData {
	return {
		kind,
		questionText,
		dontKnow: false,
		answers: [],
		dismissed: true,
		answeredAt: new Date().toISOString(),
	};
}

export function compactAnswerForModel(ad: QuestionAnswerData): Record<string, unknown> {
	if (ad.dismissed) return { kind: ad.kind, dismissed: true };
	const out: Record<string, unknown> = { kind: ad.kind };
	if (ad.dontKnow) out.dontKnow = true;
	// Array.isArray: the seam is called with `unknown` answers (test
	// fixtures, foreign records) — degrade to omission, never crash.
	if (ad.optionOrder) out.optionOrder = ad.optionOrder;
	if (Array.isArray(ad.answers) && ad.answers.length > 0)
		out.answers = ad.answers.map((a) => {
			const letter = displayedOptionLetter(ad.optionOrder, a.index);
			return { index: a.index, label: a.label, ...(letter ? { letter } : {}) };
		});
	if (ad.text) out.text = expandCitationsForModel(ad.text);
	if (ad.other) out.other = expandCitationsForModel(ad.other);
	// The verdict + stated confidence are the learner's PERFORMANCE — new
	// information the model needs for its next move. (dontKnow implies
	// incorrect and carries no confidence: both stay implicit.)
	if (ad.correct !== undefined && !ad.dontKnow) out.correct = ad.correct;
	if (ad.confidence !== undefined) out.confidence = ad.confidence;
	// Two DISTINCT thinking channels, clearly keyed so the model never
	// conflates them (owner 2026-10-03): reasoning on the question vs
	// thinking while reading the teaching. `note` is the pre-rename key —
	// old records replay through here too, so both feed `thinking`.
	const thinking = ad.thinking ?? ad.note;
	if (thinking) out.thinking = expandCitationsForModel(thinking);
	if (ad.readingThinking) out.thinkingWhileReading = expandCitationsForModel(ad.readingThinking);
	// Fork: the hints he opened before answering — assisted evidence (E6).
	if (typeof ad.hintsRevealed === "number" && ad.hintsRevealed > 0) {
		out.hintsRevealed = ad.hintsRevealed;
		if (typeof ad.hintsTotal === "number") out.hintsTotal = ad.hintsTotal;
	}
	// Fork, Wave 2: the hunt's pick and its zero-token grade; the tutor
	// grades the prose (text) and records the verdict.
	const hunt = ad.errorHunt;
	if (hunt && typeof hunt === "object" && typeof hunt.pickLabel === "string") {
		out.errorHunt = {
			pick: hunt.pickLabel,
			...(hunt.pick?.kind === "line" && hunt.pick.category ? { category: hunt.pick.category } : {}),
			grade: hunt.outcome,
			located: hunt.located,
			...(hunt.categoryCorrect !== undefined ? { categoryCorrect: hunt.categoryCorrect } : {}),
			...(hunt.falsePositive ? { falsePositive: true } : {}),
			...(hunt.falseNegative ? { falseNegative: true } : {}),
			...(hunt.lateBy ? { lateBy: hunt.lateBy } : {}),
			...(hunt.needsOpenGrade ? { needsOpenGrade: true } : {}),
		};
	}
	return out;
}
