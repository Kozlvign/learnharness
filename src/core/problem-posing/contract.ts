/**
 * Problem posing (fork, Wave 3 — Pillar 3.3,
 * docs/wave3-synthesis-and-transfer.md).
 *
 * The learner authors at Rung 6+ (Silver, 1994; the constructive /
 * interactive ceiling of ICAP, Chi & Wylie, 2014) in three formats:
 *
 *  - counterexample: an object that keeps some conditions and breaks a
 *    conclusion (satisfy A, B; violate C);
 *  - distractor: a plausible wrong answer built to catch whoever forgets a
 *    hypothesis H, with why it fails and the miss it reveals;
 *  - break_system: the worst case (an input, a vulnerable step) that
 *    brings down a conjecture, a proof sketch or a design.
 *
 * A rigorous refuter (never a flatterer) tries to break each creation and
 * checks every constraint; what survives can be saved to the question
 * bank in one click (`origin: "authored"`). Challenges come from the lab
 * in /questions (generated or free) or from the tutor's
 * `problem_posing_challenge` card in Teaching and Practice.
 *
 * Pure types, constants and parsers; browser-safe.
 */
import { MISS_CLASSES, type MissClass } from "../evidence.ts";
import { parseEntityKey } from "../mastery/contract.ts";
import { QUESTION_POSING_KINDS, type BankQuestionDraft, type QuestionPosingKind } from "../questions/contract.ts";

/** Writes carry this header (the fork controls' same-origin pattern). */
export const PROBLEM_POSING_HEADER = "x-learnharness-posing";

/** The tutor's tool (Teaching and Practice): shows a posing card in the chat. */
export const PROBLEM_POSING_TOOL = "problem_posing_challenge";

export const POSING_KINDS = QUESTION_POSING_KINDS;
export type PosingKind = QuestionPosingKind;

/** Problem posing is Rung 6 evidence (docs/rigor.md). */
export const POSING_RUNG = 6;

/** The tag every saved creation carries (beside its format). */
export const POSING_BANK_TAG = "learner-authored";

/**
 * A constraint's role in the checklist:
 *  - satisfy: the creation must meet it;
 *  - violate: the creation must break it (a counterexample's conclusion);
 *  - target: what the creation must exploit (the hypothesis a distractor
 *    preys on, the claim a break-system case brings down).
 */
export const POSING_CONSTRAINT_ROLES = ["satisfy", "violate", "target"] as const;
export type PosingConstraintRole = (typeof POSING_CONSTRAINT_ROLES)[number];

export const POSING_CONSTRAINTS_MAX = 6;
export const POSING_TITLE_MAX = 200;
export const POSING_CONTEXT_MAX = 4000;
export const POSING_TASK_MAX = 1000;
export const POSING_CONSTRAINT_MAX = 400;
export const POSING_CREATION_MAX = 6000;
export const POSING_JUSTIFICATION_MAX = 4000;
export const POSING_NOTE_MAX = 600;
export const POSING_REFUTATION_MAX = 4000;
export const POSING_LINKS_MAX = 6;
/** Attempts kept on one challenge (each is a refutation). */
export const POSING_ATTEMPTS_MAX = 12;

export interface PosingConstraint {
	/** `c1`…, stable within the challenge. */
	id: string;
	text: string;
	role: PosingConstraintRole;
}

/** What the learner is asked to create. */
export interface PosingChallengeSpec {
	kind: PosingKind;
	title: string;
	/** The setting: a concept's statement, a conjecture, a proof sketch, a
	 *  design. */
	context: string;
	/** What to create, in a sentence or two. */
	task: string;
	/** The explicit checklist the refuter tests (may be empty in free mode:
	 *  the format's own requirements apply). */
	constraints: PosingConstraint[];
}

/** Where the challenge was opened. */
export const POSING_ORIGINS = ["lab", "chat"] as const;
export type PosingOrigin = (typeof POSING_ORIGINS)[number];

/**
 * How its constraints came to be:
 *  - generated: a model wrote them on request (after a token preflight);
 *  - free: the learner brings their own creation to the refuter;
 *  - tutor: the tutor wrote them in its tool call (no extra model call).
 */
export const POSING_MODES = ["generated", "free", "tutor"] as const;
export type PosingMode = (typeof POSING_MODES)[number];

/** The learner's creation. */
export interface PosingSubmission {
	/** The object, the wrong answer, the breaking case. */
	creation: string;
	/** Why it meets the constraints; why the distractor is tempting and
	 *  wrong; how the case breaks the claim. */
	justification: string;
	/** Distractors: the miss it is built to reveal. */
	missClass?: MissClass;
}

export const POSING_VERDICTS = ["survived", "partial", "refuted"] as const;
export type PosingVerdictKind = (typeof POSING_VERDICTS)[number];

/** The refuter's answer to one creation. */
export interface PosingRefutationVerdict {
	/** True when the creation survived the refutation attempt. */
	survived: boolean;
	verdict: PosingVerdictKind;
	/** The refuter's attempt to break the creation, in full. */
	refutationAttempt: string;
	/** Each constraint, met or not. */
	constraintResults: Array<{ constraint: string; met: boolean; note: string }>;
	/** The smallest nudge to iterate (partial or refuted). */
	refinementNudge?: string;
	/** Ready for a one-click save to /questions (survived only). */
	suggestedBankDraft?: BankQuestionDraft;
	evaluatedAt: string;
	/** Provider-qualified model id. */
	model?: string;
}

export interface PosingAttempt {
	/** `a1`…, in order. */
	id: string;
	at: string;
	submission: PosingSubmission;
	verdict: PosingRefutationVerdict;
	masteryEventIds?: string[];
}

/** One challenge, as `<data>/problem-posing/challenges.jsonl` keeps it. */
export interface PosingChallengeRecord {
	id: string;
	version: 1;
	origin: PosingOrigin;
	mode: PosingMode;
	spec: PosingChallengeSpec;
	/** The mastery keys (plan nodes, propositions) it is about. */
	links: string[];
	/** A bank topic it is about (its saved creation files under it). */
	topicId?: string;
	/** The chat card's session and call (chat origin). */
	chat?: { chatId: string; toolCallId?: string };
	attempts: PosingAttempt[];
	/** The bank question its survivor became (one-click save). */
	savedQuestionId?: string;
	createdAt: string;
	updatedAt: string;
}

/** The format's requirement when a challenge has no explicit constraint. */
export const POSING_DEFAULT_TASK: Readonly<Record<PosingKind, string>> = {
	counterexample: "Build a concrete counterexample: say which conditions it keeps, which conclusion it breaks, and why.",
	distractor: "Craft a plausible wrong answer that catches someone who forgets a hypothesis, and explain why it fails.",
	break_system: "Find the input, case or step that breaks the claim, and show exactly how it breaks.",
};

export const POSING_KIND_LABEL: Readonly<Record<PosingKind, string>> = {
	counterexample: "Counterexample",
	distractor: "Distractor",
	break_system: "Break system",
};

// ─── parsers ────────────────────────────────────────────────────────────────

const CHALLENGE_ID_RE = /^pp_[a-z0-9]{6,40}$/;

function isObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Trimmed, capped text; inner newlines kept (creations are often multi-line). */
export function posingText(value: unknown, max: number): string {
	if (typeof value !== "string") return "";
	const clean = value.replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").trim();
	return clean.length > max ? clean.slice(0, max) : clean;
}

export function isPosingKind(value: unknown): value is PosingKind {
	return typeof value === "string" && (POSING_KINDS as readonly string[]).includes(value);
}

export function isPosingChallengeId(value: unknown): value is string {
	return typeof value === "string" && CHALLENGE_ID_RE.test(value);
}

export function newPosingChallengeId(random: () => number = Math.random): string {
	let tail = "";
	for (let i = 0; i < 8; i++) tail += Math.floor(random() * 36).toString(36);
	return `pp_${Date.now().toString(36)}${tail}`;
}

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

/** The checklist, with stable ids; at most six, blanks dropped. */
export function parsePosingConstraints(raw: unknown): PosingConstraint[] {
	if (!Array.isArray(raw)) return [];
	const out: PosingConstraint[] = [];
	for (const item of raw) {
		if (out.length >= POSING_CONSTRAINTS_MAX) break;
		if (!isObject(item)) continue;
		const text = posingText(item.text, POSING_CONSTRAINT_MAX);
		const role = (POSING_CONSTRAINT_ROLES as readonly string[]).includes(item.role as string) ? (item.role as PosingConstraintRole) : null;
		if (!text || !role) continue;
		out.push({ id: `c${out.length + 1}`, text, role });
	}
	return out;
}

/** What a format's checklist must hold (empty = fine: free mode). */
export function posingConstraintProblem(kind: PosingKind, constraints: readonly PosingConstraint[]): string | null {
	if (constraints.length === 0) return null;
	const has = (role: PosingConstraintRole) => constraints.some((constraint) => constraint.role === role);
	if (kind === "counterexample" && (!has("satisfy") || !has("violate"))) return "A counterexample needs at least one condition to keep (satisfy) and one conclusion to break (violate).";
	if (kind !== "counterexample" && !has("target")) return `A ${POSING_KIND_LABEL[kind].toLowerCase()} needs the hypothesis or claim it targets (role target).`;
	return null;
}

export function parsePosingSpec(raw: unknown): Parsed<PosingChallengeSpec> {
	if (!isObject(raw)) return { ok: false, error: "Expected a challenge." };
	if (!isPosingKind(raw.kind)) return { ok: false, error: `kind must be one of ${POSING_KINDS.join(", ")}.` };
	const title = posingText(raw.title, POSING_TITLE_MAX).replace(/\s+/g, " ");
	if (!title) return { ok: false, error: "The challenge needs a title." };
	const context = posingText(raw.context, POSING_CONTEXT_MAX);
	const task = posingText(raw.task, POSING_TASK_MAX) || POSING_DEFAULT_TASK[raw.kind];
	const constraints = parsePosingConstraints(raw.constraints);
	const problem = posingConstraintProblem(raw.kind, constraints);
	if (problem) return { ok: false, error: problem };
	return { ok: true, value: { kind: raw.kind, title, context, task, constraints } };
}

export function parsePosingSubmission(raw: unknown): Parsed<PosingSubmission> {
	if (!isObject(raw)) return { ok: false, error: "Expected your creation." };
	const creation = posingText(raw.creation, POSING_CREATION_MAX);
	if (!creation) return { ok: false, error: "Write your creation first." };
	const justification = posingText(raw.justification, POSING_JUSTIFICATION_MAX);
	if (!justification) return { ok: false, error: "Say why your creation works: the refuter tests your reasoning too." };
	const submission: PosingSubmission = { creation, justification };
	if (typeof raw.missClass === "string" && (MISS_CLASSES as readonly string[]).includes(raw.missClass)) submission.missClass = raw.missClass as MissClass;
	return { ok: true, value: submission };
}

/** Plan-node and proposition keys only, deduplicated, at most six. */
export function parsePosingLinks(raw: unknown): string[] {
	if (!Array.isArray(raw)) return [];
	const out: string[] = [];
	for (const key of raw) {
		const parsed = parseEntityKey(key);
		if (!parsed || parsed.kind === "topic" || out.includes(key as string)) continue;
		out.push(key as string);
		if (out.length >= POSING_LINKS_MAX) break;
	}
	return out;
}

export function parsePosingChallengeRecord(raw: unknown): PosingChallengeRecord | null {
	if (!isObject(raw) || !isPosingChallengeId(raw.id) || typeof raw.createdAt !== "string" || typeof raw.updatedAt !== "string") return null;
	if (!(POSING_ORIGINS as readonly string[]).includes(raw.origin as string) || !(POSING_MODES as readonly string[]).includes(raw.mode as string)) return null;
	if (!isObject(raw.spec) || !isPosingKind(raw.spec.kind) || !Array.isArray(raw.attempts) || !Array.isArray(raw.links)) return null;
	return raw as unknown as PosingChallengeRecord;
}

// ─── views ──────────────────────────────────────────────────────────────────

/** The latest attempt, or null before the first. */
export function latestPosingAttempt(record: Pick<PosingChallengeRecord, "attempts">): PosingAttempt | null {
	return record.attempts[record.attempts.length - 1] ?? null;
}

/** The newest attempt that survived (what a save writes), or null. */
export function survivingPosingAttempt(record: Pick<PosingChallengeRecord, "attempts">): PosingAttempt | null {
	for (let i = record.attempts.length - 1; i >= 0; i--) {
		const attempt = record.attempts[i]!;
		if (attempt.verdict.survived) return attempt;
	}
	return null;
}

/** A history row. */
export interface PosingChallengeSummary {
	id: string;
	origin: PosingOrigin;
	mode: PosingMode;
	kind: PosingKind;
	title: string;
	attempts: number;
	/** The latest verdict, or null before the first attempt. */
	verdict: PosingVerdictKind | null;
	savedQuestionId?: string;
	createdAt: string;
	updatedAt: string;
}

export function posingChallengeSummary(record: PosingChallengeRecord): PosingChallengeSummary {
	return {
		id: record.id,
		origin: record.origin,
		mode: record.mode,
		kind: record.spec.kind,
		title: record.spec.title,
		attempts: record.attempts.length,
		verdict: latestPosingAttempt(record)?.verdict.verdict ?? null,
		...(record.savedQuestionId ? { savedQuestionId: record.savedQuestionId } : {}),
		createdAt: record.createdAt,
		updatedAt: record.updatedAt,
	};
}

/** Something to pose a problem about (a plan node, a proposition, a bank
 *  topic), as the lab's picker shows it. */
export interface PosingTargetOption {
	entityKey: string;
	kind: "plan" | "graph" | "topic";
	title: string;
	/** Where it lives: the course or session, or "Graph" / "Question bank". */
	where: string;
	/** Its mastery stage, when the ledger knows it. */
	stage?: string;
}

/** The `problem_posing_challenge` tool result's details (the chat card
 *  reads its challenge by id). */
export type PosingToolDetails = { ok: true; challengeId: string; kind: PosingKind; title: string } | { ok: false; error: string };
