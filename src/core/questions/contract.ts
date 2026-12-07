/**
 * Question bank contract (fork feature, docs/questions-and-mastery.md):
 * questions, topics, notebooks, runs, attempts and settings, with the
 * validators the server applies to every write. Browser-safe.
 *
 *  - A question is multiple choice (`mcq`, one right option of 2–6),
 *    true/false (`tf`) or open (`open`: a book exercise, a calculation, a
 *    proof, graded by the learner against the reference solution) or an
 *    error hunt (`error_hunt`: find the first broken line of a worked
 *    solution, or declare it solid; error-hunt.ts).
 *  - Its topic (`topicId`) and links (plan nodes, graph propositions) are
 *    the mastery entities an answer counts for.
 *  - A run is one sitting: a drill (feedback after each answer), an exam
 *    (feedback at the end), a mastery challenge, a root-cause battery or a
 *    triage sprint (triage.ts).
 *  - An attempt is one graded answer; it is also the ledger's evidence.
 */

import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { MISS_CLASSES, type MissClass } from "../evidence.ts";
import {
	CONFIDENCE_BANDS,
	parseEntityKey,
	parseMasteryAutopsy,
	type ConfidenceBand,
	type MasteryAutopsy,
	type MasteryGateRequirement,
	type MasteryStage,
} from "../mastery/contract.ts";
import { parseQuestionTriage, withTriageTags, type QuestionTriageMeta } from "./triage.ts";
import {
	ERROR_HUNT_LINES_MAX,
	errorHuntSpecProblems,
	parseErrorHuntPick,
	parseErrorHuntSpec,
	type ErrorHuntPick,
	type ErrorHuntSpec,
} from "./error-hunt.ts";

/** Writes carry this header (with the same-origin rule). */
export const QUESTIONS_HEADER = "x-learnharness-questions";

export const QUESTIONS_STORE_VERSION = 1;

export const QUESTION_KINDS = ["mcq", "tf", "open", "error_hunt"] as const;
export type BankQuestionKind = (typeof QUESTION_KINDS)[number];

/** `authored`: the learner's own creation that survived a refutation
 *  attempt (Wave 3 problem posing, docs/wave3-synthesis-and-transfer.md). */
export const QUESTION_ORIGINS = ["extracted", "generated", "captured", "manual", "authored"] as const;
export type QuestionOrigin = (typeof QUESTION_ORIGINS)[number];

/** Wave 3.3: the three problem-posing formats a learner can author. */
export const QUESTION_POSING_KINDS = ["counterexample", "distractor", "break_system"] as const;
export type QuestionPosingKind = (typeof QUESTION_POSING_KINDS)[number];

/** Wave 3.4a: the three "wild world" (messy problem) subtypes. */
export const QUESTION_WILD_KINDS = ["distractors", "missing_premise", "rival_tradeoffs"] as const;
export type QuestionWildKind = (typeof QUESTION_WILD_KINDS)[number];

export const QUESTION_DIFFICULTIES = ["easy", "medium", "hard"] as const;
export type QuestionDifficulty = (typeof QUESTION_DIFFICULTIES)[number];

export const QUESTION_RUN_MODES = ["drill", "exam", "challenge", "root_cause", "triage"] as const;
export type QuestionRunMode = (typeof QUESTION_RUN_MODES)[number];

export const QUESTION_OUTCOMES = ["correct", "partial", "incorrect"] as const;
export type QuestionOutcome = (typeof QUESTION_OUTCOMES)[number];

/** The difficulty rung scale (docs/rigor.md, rule E2). */
export const QUESTION_RUNG_MIN = 1;
export const QUESTION_RUNG_MAX = 6;

export const QUESTION_OPTIONS_MIN = 2;
export const QUESTION_OPTIONS_MAX = 6;
export const QUESTION_HINTS_MAX = 3;
export const QUESTION_STEPS_MAX = 20;
export const QUESTION_LINKS_MAX = 12;
export const QUESTION_TAGS_MAX = 12;
export const QUESTION_TAG_MAX = 40;
export const QUESTION_STEM_MAX = 20_000;
export const QUESTION_TEXT_MAX = 20_000;
export const QUESTION_NOTE_MAX = 4_000;
export const QUESTION_SOURCE_LABEL_MAX = 200;
export const QUESTION_TOPIC_NAME_MAX = 120;
export const QUESTION_NOTEBOOK_NAME_MAX = 120;
/** An open answer's draft kept with the attempt. */
export const QUESTION_ANSWER_TEXT_MAX = 20_000;
/** Questions in one run. */
export const QUESTION_RUN_MAX = 500;

/** Option letters, by position. */
export const OPTION_LETTERS = ["A", "B", "C", "D", "E", "F"] as const;

export interface QuestionOption {
	/** Stable within the question: attempts refer to it. */
	id: string;
	text: string;
	correct: boolean;
	/** Why it is right, or why it tempts and fails. */
	explanation?: string;
	/** The kind of miss picking this distractor shows. */
	missClass?: MissClass;
}

export interface QuestionTrueFalse {
	answer: boolean;
	explanation?: string;
	/** The kind of miss a wrong verdict shows. */
	missClass?: MissClass;
}

/** One step of a worked solution (the worked-example shape). */
export interface QuestionStep {
	label: string;
	detail: string;
}

export interface QuestionSource {
	/** "Stewart 2.2 #31, p. 128", "FCC 2023 — TRT", … */
	label: string;
	page?: number;
	year?: number;
	board?: string;
	fileName?: string;
	/** Captured from a session. */
	chatId?: string;
	callId?: string;
}

export interface QuestionRecord {
	id: string;
	kind: BankQuestionKind;
	origin: QuestionOrigin;
	/** Markdown (math, code, diagrams). */
	stem: string;
	options?: QuestionOption[];
	tf?: QuestionTrueFalse;
	/** Worked solution, revealed one step at a time. */
	steps?: QuestionStep[];
	/** The final answer in a line (open questions). */
	answer?: string;
	/** The full commented solution. */
	commentary?: string;
	/** Progressive hints, least revealing first. */
	hints: string[];
	topicId?: string;
	/** Mastery entity keys (plan nodes, graph propositions). */
	links: string[];
	tags: string[];
	rung?: number;
	difficulty?: QuestionDifficulty;
	source?: QuestionSource;
	/** Checked by the learner or a reviewer. */
	verified?: { at: string; note?: string };
	/** The Anki card made from it ("Send to Anki"). */
	ankiCardId?: string;
	/** Marked for review. */
	flagged: boolean;
	/** The learner's own note. */
	note?: string;
	/** A structural triage item (multiple choice only; triage.ts). */
	triage?: QuestionTriageMeta;
	/** The hunt (error hunts only; error-hunt.ts). */
	errorHunt?: ErrorHuntSpec;
	/** Wave 3.3: the learner's authoring format (problem posing). */
	posingKind?: QuestionPosingKind;
	/** Wave 3.4a: a "wild world" item's subtype (Wild Mode). */
	wildKind?: QuestionWildKind;
	/** Wave 3.4c: the parent question an anti-rote variant was morphed from. */
	variantOf?: string;
	archived: boolean;
	createdAt: string;
	updatedAt: string;
}

/** What the editor sends: the question without its bookkeeping. */
export type BankQuestionDraft = Omit<QuestionRecord, "id" | "createdAt" | "updatedAt" | "ankiCardId">;

export interface QuestionTopic {
	id: string;
	name: string;
	/** null for a subject (a root). */
	parentId: string | null;
	createdAt: string;
	updatedAt: string;
}

export interface QuestionNotebook {
	id: string;
	name: string;
	questionIds: string[];
	createdAt: string;
	updatedAt: string;
}

export type QuestionAnswer =
	| { kind: "mcq"; optionId: string }
	| { kind: "tf"; value: boolean }
	| { kind: "open"; text: string }
	| { kind: "error_hunt"; pick: ErrorHuntPick; counterexample?: string; repair?: string }
	| { kind: "dontKnow" };

/** How the learner graded an open answer against the solution. */
export interface QuestionSelfGrade {
	outcome: QuestionOutcome;
	missClass?: MissClass;
}

/** What the runner sends with an answer. */
export interface QuestionAnswerInput {
	questionId: string;
	answer: QuestionAnswer;
	selfGrade?: QuestionSelfGrade;
	confidence?: ConfidenceBand;
	hintsRevealed: number;
	glossaryReveals: number;
	/** Learner chose to reveal the hidden topic during a blind mixed run. */
	topicRevealed?: boolean;
	elapsedMs: number;
	/** Options struck out before answering. */
	eliminated?: string[];
}

/** Structured feedback from optional AI grading of an open-ended answer. */
export interface QuestionAiFeedback {
	summary: string;
	firstBreak?: string;
	hint?: string;
	model?: string;
	gradedAt: string;
}

export interface QuestionAttempt {
	id: string;
	questionId: string;
	runId: string;
	mode: QuestionRunMode;
	/** When the answer was given. */
	at: string;
	mixedContext: boolean;
	answer: QuestionAnswer;
	outcome: QuestionOutcome;
	gradedBy: "auto" | "self" | "ai";
	confidence?: ConfidenceBand;
	hintsRevealed: number;
	hintsTotal: number;
	glossaryReveals: number;
	/** Learner revealed the hidden topic before answering (counts as given away). */
	topicRevealed?: boolean;
	elapsedMs: number;
	eliminated?: string[];
	missClass?: MissClass;
	/** Optional image attachments submitted with an open-ended answer. */
	attachments?: string[];
	/** Feedback when graded by AI. */
	aiFeedback?: QuestionAiFeedback;
	/** The ledger event recorded for it (absent when the question has no
	 *  topic or link). */
	masteryEventId?: string;
	/** Set when the grade was changed after the fact. */
	regradedAt?: string;
	/** The learner's autopsy of a miss (mastery/bugs.ts); the grade is unchanged. */
	autopsy?: MasteryAutopsy;
	/** An error hunt's verdict on Acts 1–2a, kept as answered (the question
	 *  can be edited later). */
	errorHunt?: QuestionErrorHuntResult;
}

/** What an error-hunt attempt keeps of its hunt. */
export interface QuestionErrorHuntResult {
	/** The hunted solution was solid. */
	isSolid: boolean;
	/** The first break found (or "solid" rightly declared). */
	located: boolean;
	/** The fault's class named right. */
	categoryCorrect?: boolean;
	/** Flagged a solid solution as wrong. */
	falsePositive?: boolean;
	/** Let a broken solution through. */
	falseNegative?: boolean;
	/** The planted first break's line id (`L3`). */
	firstBreak?: string;
	/** The planted bug's slug (the Bug Library). */
	bugSlug?: string;
}

/** An exam answer held until the exam is finished. */
export interface QuestionRunDraft {
	answer: QuestionAnswer;
	selfGrade?: QuestionSelfGrade;
	confidence?: ConfidenceBand;
	hintsRevealed: number;
	glossaryReveals: number;
	topicRevealed?: boolean;
	elapsedMs: number;
	eliminated?: string[];
	at: string;
}

/**
 * What a question must be for a correct, independent, confident answer to
 * move an entity through its pending mastery gate (or, past mastered, to
 * reaffirm its stability). Derived from the engine's next gate
 * (challenge.ts `deriveGateSpec`); also what gate-targeted generation asks for.
 */
export interface QuestionGateSpec {
	/** The stage the gate leads to; null when mastered (reaffirmation). */
	nextStage: MasteryStage | null;
	/** The gate's requirements still pending. */
	missingCodes: MasteryGateRequirement["code"][];
	/** Lowest rung that counts… */
	minRung?: number;
	/** …except open questions, which count from this rung when lower. */
	openMinRung?: number;
	/** Highest rung worth asking now (no extreme jumps). */
	maxRung?: number;
	/** Formats the gate rewards most, best first. */
	preferredKinds: BankQuestionKind[];
	/** Formats that cannot move the gate. */
	excludeKinds?: BankQuestionKind[];
	/** Questions already credited toward this gate (a distinct item is needed). */
	excludeQuestionIds?: string[];
}

/** A topic the challenge could not serve with a question. */
export interface QuestionGap {
	entityKey: string;
	/** no-questions: none linked; no-unseen-questions: every linked one was
	 *  already answered (a repeat may have been used); no-gate-matching-questions:
	 *  a question was used, but none can move the pending gate. */
	reason: "no-questions" | "no-unseen-questions" | "no-gate-matching-questions";
	category: ChallengeCategory;
	/** What the missing questions should be. */
	gateSpec?: QuestionGateSpec;
}

/** Why a challenge picked a topic, in priority order: slipped back, a
 *  flashcard leech, missed in a linked concept, a prerequisite knocked out
 *  (fire.ts), fragile, ready to master, fading; `prerequisite` for the
 *  root-cause battery. */
export const CHALLENGE_CATEGORIES = ["regressed", "leech", "linked-miss", "prereq-alert", "fragile", "ready", "aging", "prerequisite"] as const;
export type ChallengeCategory = (typeof CHALLENGE_CATEGORIES)[number];

export interface QuestionRun {
	id: string;
	mode: QuestionRunMode;
	title: string;
	questionIds: string[];
	/** immediate: graded after each answer; end: graded when finished. */
	feedback: "immediate" | "end";
	/** The questions span more than one topic: which idea applies is not
	 *  given away. */
	mixedContext: boolean;
	timeLimitMs?: number;
	/** The entity a root-cause battery is about. */
	entityKey?: string;
	/** Why each challenge question was picked, by question id: whether it can
	 *  move the entity's pending gate, and what the gate still lacks. */
	reasons?: Record<
		string,
		{ entityKey: string; category: ChallengeCategory; gateMatched?: boolean; missingCodes?: MasteryGateRequirement["code"][] }
	>;
	gaps?: QuestionGap[];
	/** Exam answers, before the exam is finished. */
	drafts?: Record<string, QuestionRunDraft>;
	/** Every answer needs a confidence, whatever the setting (a
	 *  reconsolidation check, mastery/bugs.ts). */
	forceConfidence?: boolean;
	/** The reconsolidation tasks the run checks. */
	reconsolidationTaskIds?: string[];
	/** The confusable pair a discrimination vaccine is for (`A|B`). */
	vaccinePairId?: string;
	createdAt: string;
	finishedAt?: string;
}

export interface QuestionBankSettings {
	/** Every answer needs a confidence (guess, unsure, certain). */
	requireConfidence: boolean;
	/** Automatically capture missed teach checks and failed practice problems. */
	autoCaptureMistakes: boolean;
	/** Optional model override for extraction, generation, grading and side-chat. Unset follows the Strong slot. */
	model?: { provider: string; id: string };
	/** Optional thinking level override. */
	thinkingLevel?: ThinkingLevel;
}

const QUESTION_THINKING_LEVELS: readonly ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as ThinkingLevel[];

export const DEFAULT_QUESTION_BANK_SETTINGS: QuestionBankSettings = {
	requireConfidence: false,
	autoCaptureMistakes: false,
};

export function parseQuestionBankSettings(raw: unknown): QuestionBankSettings {
	const r = isObject(raw) ? raw : {};
	const out: QuestionBankSettings = {
		requireConfidence: typeof r.requireConfidence === "boolean" ? r.requireConfidence : DEFAULT_QUESTION_BANK_SETTINGS.requireConfidence,
		autoCaptureMistakes: typeof r.autoCaptureMistakes === "boolean" ? r.autoCaptureMistakes : DEFAULT_QUESTION_BANK_SETTINGS.autoCaptureMistakes,
	};
	if (isObject(r.model) && typeof r.model.provider === "string" && r.model.provider.trim() && typeof r.model.id === "string" && r.model.id.trim()) {
		out.model = { provider: r.model.provider.trim(), id: r.model.id.trim() };
	}
	if (typeof r.thinkingLevel === "string" && (QUESTION_THINKING_LEVELS as readonly string[]).includes(r.thinkingLevel)) {
		out.thinkingLevel = r.thinkingLevel as ThinkingLevel;
	}
	return out;
}

// ─── ids ─────────────────────────────────────────────────────────────────────

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** Provider tool-call ids can contain `|` and exceed 64 chars (e.g. OpenAI Responses `call_...|fc_...`). */
const SOURCE_CALL_ID_RE = /^[^\s\x00-\x1F\x7F]{1,160}$/;

export function isQuestionId(value: unknown): value is string {
	return typeof value === "string" && ID_RE.test(value);
}

export function isSourceCallId(value: unknown): value is string {
	return typeof value === "string" && SOURCE_CALL_ID_RE.test(value);
}

/** A sortable, unique id: `<prefix>_<time36><random>`. */
export function newQuestionBankId(prefix: "q" | "t" | "nb" | "run" | "qa" | "o" | "src" | "job" | "sm", random: () => number = Math.random): string {
	let tail = "";
	for (let i = 0; i < 6; i++) tail += Math.floor(random() * 36).toString(36);
	return `${prefix}_${Date.now().toString(36)}${tail}`;
}

export function topicMasteryKey(topicId: string): string {
	return `topic:${topicId}`;
}

/** The mastery entities an answer to the question counts for. */
export function questionEntityKeys(question: Pick<QuestionRecord, "topicId" | "links">): string[] {
	const keys = [...(question.topicId ? [topicMasteryKey(question.topicId)] : []), ...question.links];
	return [...new Set(keys)].filter((key) => parseEntityKey(key) !== null);
}

// ─── validation ──────────────────────────────────────────────────────────────

function isObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown, max: number): string | undefined {
	if (typeof value !== "string") return undefined;
	const clean = value.replace(/\r\n?/g, "\n").trim();
	return clean && clean.length <= max ? clean : undefined;
}

function member<T extends string>(values: readonly T[], value: unknown): T | undefined {
	return typeof value === "string" && (values as readonly string[]).includes(value) ? (value as T) : undefined;
}

function int(value: unknown, min: number, max: number): number | undefined {
	return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : undefined;
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const fail = <T>(error: string): Parsed<T> => ({ ok: false, error });

function parseTags(raw: unknown): string[] {
	if (!Array.isArray(raw)) return [];
	const seen = new Set<string>();
	const out: string[] = [];
	for (const item of raw) {
		const tag = text(item, QUESTION_TAG_MAX)?.replace(/\s+/g, " ");
		if (!tag || seen.has(tag.toLocaleLowerCase())) continue;
		seen.add(tag.toLocaleLowerCase());
		out.push(tag);
		if (out.length >= QUESTION_TAGS_MAX) break;
	}
	return out;
}

function parseSource(raw: unknown): Parsed<QuestionSource | undefined> {
	if (raw === undefined || raw === null) return { ok: true, value: undefined };
	if (!isObject(raw)) return fail("source must be an object.");
	const label = text(raw.label, QUESTION_SOURCE_LABEL_MAX);
	if (!label) return fail(`source.label is required (up to ${QUESTION_SOURCE_LABEL_MAX} characters).`);
	const source: QuestionSource = { label };
	const page = int(raw.page, 1, 100_000);
	if (page !== undefined) source.page = page;
	const year = int(raw.year, 1000, 9999);
	if (year !== undefined) source.year = year;
	const board = text(raw.board, 120);
	if (board) source.board = board;
	const fileName = text(raw.fileName, 260);
	if (fileName) source.fileName = fileName;
	if (isQuestionId(raw.chatId)) source.chatId = raw.chatId;
	if (isSourceCallId(raw.callId)) source.callId = raw.callId;
	return { ok: true, value: source };
}

/**
 * Validate a question as the editor (or an importer) sends it. Option ids
 * are kept when valid and unique, otherwise assigned by position; the
 * topic's existence is the store's check.
 */
export function parseQuestionDraft(raw: unknown): Parsed<BankQuestionDraft> {
	if (!isObject(raw)) return fail("Expected a question object.");
	const kind = member(QUESTION_KINDS, raw.kind);
	if (!kind) return fail(`kind must be one of ${QUESTION_KINDS.join(", ")}.`);
	const origin = member(QUESTION_ORIGINS, raw.origin) ?? "manual";
	const stem = text(raw.stem, QUESTION_STEM_MAX);
	if (!stem) return fail("The statement (stem) is required.");

	const draft: BankQuestionDraft = {
		kind,
		origin,
		stem,
		hints: [],
		links: [],
		tags: parseTags(raw.tags),
		flagged: raw.flagged === true,
		archived: raw.archived === true,
	};

	if (kind === "mcq") {
		if (!Array.isArray(raw.options) || raw.options.length < QUESTION_OPTIONS_MIN || raw.options.length > QUESTION_OPTIONS_MAX) {
			return fail(`A multiple-choice question needs ${QUESTION_OPTIONS_MIN} to ${QUESTION_OPTIONS_MAX} options.`);
		}
		const usedIds = new Set<string>();
		const options: QuestionOption[] = [];
		for (const [index, item] of raw.options.entries()) {
			if (!isObject(item)) return fail(`Option ${OPTION_LETTERS[index]} is not an object.`);
			const optionText = text(item.text, QUESTION_TEXT_MAX);
			if (!optionText) return fail(`Option ${OPTION_LETTERS[index]} needs a text.`);
			let id = typeof item.id === "string" && ID_RE.test(item.id) && !usedIds.has(item.id) ? item.id : `o${index + 1}`;
			while (usedIds.has(id)) id = `${id}x`;
			usedIds.add(id);
			const option: QuestionOption = { id, text: optionText, correct: item.correct === true };
			const explanation = text(item.explanation, QUESTION_TEXT_MAX);
			if (explanation) option.explanation = explanation;
			const missClass = member(MISS_CLASSES, item.missClass);
			if (missClass && !option.correct) option.missClass = missClass;
			options.push(option);
		}
		if (options.filter((option) => option.correct).length !== 1) return fail("Mark exactly one option as correct.");
		draft.options = options;
		const triage = parseQuestionTriage(raw.triage);
		if (triage) {
			draft.triage = triage;
			draft.tags = withTriageTags(draft.tags, triage, QUESTION_TAGS_MAX);
		}
	} else if (kind === "tf") {
		if (!isObject(raw.tf) || typeof raw.tf.answer !== "boolean") return fail("A true/false question needs its answer (true or false).");
		const tf: QuestionTrueFalse = { answer: raw.tf.answer };
		const explanation = text(raw.tf.explanation, QUESTION_TEXT_MAX);
		if (explanation) tf.explanation = explanation;
		const missClass = member(MISS_CLASSES, raw.tf.missClass);
		if (missClass) tf.missClass = missClass;
		draft.tf = tf;
	} else if (kind === "error_hunt") {
		// The claim defaults to the stem; open-rung flawed hunts need the reference counterexample and repair.
		const hunt = isObject(raw.errorHunt) ? { claim: stem, ...raw.errorHunt } : raw.errorHunt;
		const problems = errorHuntSpecProblems(hunt, int(raw.rung, QUESTION_RUNG_MIN, QUESTION_RUNG_MAX));
		if (problems.length > 0) return fail(`An error hunt needs its spec: ${problems.join(" ")}`);
		draft.errorHunt = parseErrorHuntSpec(hunt)!;
	}

	if (raw.steps !== undefined && raw.steps !== null) {
		if (!Array.isArray(raw.steps) || raw.steps.length > QUESTION_STEPS_MAX) return fail(`steps must be a list of up to ${QUESTION_STEPS_MAX}.`);
		const steps: QuestionStep[] = [];
		for (const [index, item] of raw.steps.entries()) {
			const label = isObject(item) ? text(item.label, 400) : undefined;
			const detail = isObject(item) ? text(item.detail, QUESTION_TEXT_MAX) : undefined;
			if (!label || !detail) return fail(`Step ${index + 1} needs a label and a detail.`);
			steps.push({ label, detail });
		}
		if (steps.length > 0) draft.steps = steps;
	}
	const answer = text(raw.answer, QUESTION_TEXT_MAX);
	if (answer) draft.answer = answer;
	const commentary = text(raw.commentary, QUESTION_TEXT_MAX);
	if (commentary) draft.commentary = commentary;
	if (kind === "open" && !draft.answer && !draft.steps && !draft.commentary) {
		return fail("An open question needs a reference: a final answer, solution steps or a commented solution.");
	}

	if (raw.hints !== undefined && raw.hints !== null) {
		if (!Array.isArray(raw.hints)) return fail("hints must be a list.");
		const hints = raw.hints.map((hint) => text(hint, QUESTION_TEXT_MAX)).filter((hint): hint is string => Boolean(hint));
		if (hints.length > QUESTION_HINTS_MAX) return fail(`Up to ${QUESTION_HINTS_MAX} hints.`);
		draft.hints = hints;
	}

	if (raw.topicId !== undefined && raw.topicId !== null && raw.topicId !== "") {
		if (!isQuestionId(raw.topicId)) return fail("Not a topic id.");
		draft.topicId = raw.topicId;
	}
	if (raw.links !== undefined && raw.links !== null) {
		if (!Array.isArray(raw.links)) return fail("links must be a list of mastery keys.");
		const links: string[] = [];
		for (const key of raw.links) {
			const parsed = parseEntityKey(key);
			if (!parsed || parsed.kind === "topic") return fail(`Not a plan node or proposition key: ${String(key)}.`);
			if (!links.includes(key as string)) links.push(key as string);
		}
		if (links.length > QUESTION_LINKS_MAX) return fail(`Up to ${QUESTION_LINKS_MAX} links.`);
		draft.links = links;
	}

	if (raw.rung !== undefined && raw.rung !== null) {
		const rung = int(raw.rung, QUESTION_RUNG_MIN, QUESTION_RUNG_MAX);
		if (rung === undefined) return fail(`rung must be an integer from ${QUESTION_RUNG_MIN} to ${QUESTION_RUNG_MAX}.`);
		draft.rung = rung;
	}
	if (raw.difficulty !== undefined && raw.difficulty !== null) {
		const difficulty = member(QUESTION_DIFFICULTIES, raw.difficulty);
		if (!difficulty) return fail(`difficulty must be one of ${QUESTION_DIFFICULTIES.join(", ")}.`);
		draft.difficulty = difficulty;
	}
	const source = parseSource(raw.source);
	if (!source.ok) return source;
	if (source.value) draft.source = source.value;
	if (isObject(raw.verified) && typeof raw.verified.at === "string" && Number.isFinite(Date.parse(raw.verified.at))) {
		const note = text(raw.verified.note, QUESTION_NOTE_MAX);
		draft.verified = { at: raw.verified.at, ...(note ? { note } : {}) };
	}
	const note = text(raw.note, QUESTION_NOTE_MAX);
	if (note) draft.note = note;
	// Wave 3: optional metadata, ignored when malformed (never a refusal).
	const posingKind = member(QUESTION_POSING_KINDS, raw.posingKind);
	if (posingKind) draft.posingKind = posingKind;
	const wildKind = member(QUESTION_WILD_KINDS, raw.wildKind);
	if (wildKind) draft.wildKind = wildKind;
	if (isQuestionId(raw.variantOf)) draft.variantOf = raw.variantOf;
	return { ok: true, value: draft };
}

/** A stored question (the draft plus its bookkeeping), or null. */
export function parseQuestionRecord(raw: unknown): QuestionRecord | null {
	if (!isObject(raw) || !isQuestionId(raw.id) || typeof raw.createdAt !== "string" || typeof raw.updatedAt !== "string") return null;
	const draft = parseQuestionDraft(raw);
	if (!draft.ok) return null;
	const ankiCardId = typeof raw.ankiCardId === "string" && raw.ankiCardId.trim() ? raw.ankiCardId.trim() : undefined;
	return { ...draft.value, id: raw.id, createdAt: raw.createdAt, updatedAt: raw.updatedAt, ...(ankiCardId ? { ankiCardId } : {}) };
}

export function parseTopicName(raw: unknown): Parsed<string> {
	const name = text(raw, QUESTION_TOPIC_NAME_MAX)?.replace(/\s+/g, " ");
	return name ? { ok: true, value: name } : fail(`A topic name is required (up to ${QUESTION_TOPIC_NAME_MAX} characters).`);
}

export function parseNotebookName(raw: unknown): Parsed<string> {
	const name = text(raw, QUESTION_NOTEBOOK_NAME_MAX)?.replace(/\s+/g, " ");
	return name ? { ok: true, value: name } : fail(`A notebook name is required (up to ${QUESTION_NOTEBOOK_NAME_MAX} characters).`);
}

function parseAnswer(raw: unknown): Parsed<QuestionAnswer> {
	if (!isObject(raw)) return fail("answer must be an object.");
	switch (raw.kind) {
		case "mcq":
			return isQuestionId(raw.optionId) ? { ok: true, value: { kind: "mcq", optionId: raw.optionId } } : fail("Pick an option.");
		case "tf":
			return typeof raw.value === "boolean" ? { ok: true, value: { kind: "tf", value: raw.value } } : fail("Answer true or false.");
		case "open": {
			const value = typeof raw.text === "string" ? raw.text.replace(/\r\n?/g, "\n") : "";
			if (value.length > QUESTION_ANSWER_TEXT_MAX) return fail("The answer is too long.");
			return { ok: true, value: { kind: "open", text: value.trim() } };
		}
		case "error_hunt": {
			// The line count is the question's: grading checks the index against it.
			const pick = parseErrorHuntPick(raw.pick, ERROR_HUNT_LINES_MAX);
			if (!pick) return fail("Pick the first broken line, or declare the solution solid.");
			const answer: Extract<QuestionAnswer, { kind: "error_hunt" }> = { kind: "error_hunt", pick };
			for (const field of ["counterexample", "repair"] as const) {
				const value = typeof raw[field] === "string" ? (raw[field] as string).replace(/\r\n?/g, "\n").trim() : "";
				if (value.length > QUESTION_ANSWER_TEXT_MAX) return fail("The answer is too long.");
				if (value) answer[field] = value;
			}
			return { ok: true, value: answer };
		}
		case "dontKnow":
			return { ok: true, value: { kind: "dontKnow" } };
		default:
			return fail("Unknown answer kind.");
	}
}

/** Validate an answer as the runner sends it. */
export function parseQuestionAnswerInput(raw: unknown): Parsed<QuestionAnswerInput> {
	if (!isObject(raw)) return fail("Expected an answer object.");
	if (!isQuestionId(raw.questionId)) return fail("Not a question id.");
	const answer = parseAnswer(raw.answer);
	if (!answer.ok) return answer;
	const input: QuestionAnswerInput = {
		questionId: raw.questionId,
		answer: answer.value,
		hintsRevealed: int(raw.hintsRevealed, 0, QUESTION_HINTS_MAX) ?? 0,
		glossaryReveals: int(raw.glossaryReveals, 0, 10_000) ?? 0,
		...(raw.topicRevealed === true ? { topicRevealed: true } : {}),
		elapsedMs: int(raw.elapsedMs, 0, 7 * 24 * 3_600_000) ?? 0,
	};
	const confidence = member(CONFIDENCE_BANDS, raw.confidence);
	if (confidence && answer.value.kind !== "dontKnow") input.confidence = confidence;
	if (raw.selfGrade !== undefined && raw.selfGrade !== null) {
		const grade = parseSelfGrade(raw.selfGrade);
		if (!grade.ok) return grade;
		input.selfGrade = grade.value;
	}
	if (Array.isArray(raw.eliminated)) {
		const eliminated = [...new Set(raw.eliminated.filter(isQuestionId))].slice(0, QUESTION_OPTIONS_MAX);
		if (eliminated.length > 0) input.eliminated = eliminated;
	}
	return { ok: true, value: input };
}

export function parseSelfGrade(raw: unknown): Parsed<QuestionSelfGrade> {
	if (!isObject(raw)) return fail("selfGrade must be an object.");
	const outcome = member(QUESTION_OUTCOMES, raw.outcome);
	if (!outcome) return fail(`selfGrade.outcome must be one of ${QUESTION_OUTCOMES.join(", ")}.`);
	const grade: QuestionSelfGrade = { outcome };
	const missClass = member(MISS_CLASSES, raw.missClass);
	if (missClass && outcome !== "correct") grade.missClass = missClass;
	return { ok: true, value: grade };
}

/** A stored attempt line, or null for anything malformed. */
export function parseQuestionAttempt(raw: unknown): QuestionAttempt | null {
	if (!isObject(raw) || !isQuestionId(raw.id) || !isQuestionId(raw.questionId) || !isQuestionId(raw.runId)) return null;
	const mode = member(QUESTION_RUN_MODES, raw.mode);
	const outcome = member(QUESTION_OUTCOMES, raw.outcome);
	if (!mode || !outcome || typeof raw.at !== "string" || !Number.isFinite(Date.parse(raw.at))) return null;
	const answer = parseAnswer(raw.answer);
	if (!answer.ok) return null;
	const attempt: QuestionAttempt = {
		id: raw.id,
		questionId: raw.questionId,
		runId: raw.runId,
		mode,
		at: raw.at,
		mixedContext: raw.mixedContext === true,
		answer: answer.value,
		outcome,
		gradedBy: raw.gradedBy === "ai" ? "ai" : raw.gradedBy === "self" ? "self" : "auto",
		hintsRevealed: int(raw.hintsRevealed, 0, QUESTION_HINTS_MAX) ?? 0,
		hintsTotal: int(raw.hintsTotal, 0, QUESTION_HINTS_MAX) ?? 0,
		glossaryReveals: int(raw.glossaryReveals, 0, 10_000) ?? 0,
		...(raw.topicRevealed === true ? { topicRevealed: true } : {}),
		elapsedMs: int(raw.elapsedMs, 0, 7 * 24 * 3_600_000) ?? 0,
	};
	const confidence = member(CONFIDENCE_BANDS, raw.confidence);
	if (confidence) attempt.confidence = confidence;
	if (Array.isArray(raw.eliminated)) {
		const eliminated = raw.eliminated.filter(isQuestionId);
		if (eliminated.length > 0) attempt.eliminated = eliminated;
	}
	const missClass = member(MISS_CLASSES, raw.missClass);
	if (missClass) attempt.missClass = missClass;
	if (Array.isArray(raw.attachments)) {
		const attachments = raw.attachments.filter((item): item is string => typeof item === "string" && item.trim().length > 0).slice(0, 8);
		if (attachments.length > 0) attempt.attachments = attachments;
	}
	if (isObject(raw.aiFeedback) && typeof raw.aiFeedback.summary === "string" && raw.aiFeedback.summary.trim() && typeof raw.aiFeedback.gradedAt === "string") {
		const fb: QuestionAiFeedback = {
			summary: raw.aiFeedback.summary.trim().slice(0, QUESTION_TEXT_MAX),
			gradedAt: raw.aiFeedback.gradedAt,
		};
		if (typeof raw.aiFeedback.firstBreak === "string" && raw.aiFeedback.firstBreak.trim()) fb.firstBreak = raw.aiFeedback.firstBreak.trim().slice(0, QUESTION_TEXT_MAX);
		if (typeof raw.aiFeedback.hint === "string" && raw.aiFeedback.hint.trim()) fb.hint = raw.aiFeedback.hint.trim().slice(0, QUESTION_TEXT_MAX);
		if (typeof raw.aiFeedback.model === "string" && raw.aiFeedback.model.trim()) fb.model = raw.aiFeedback.model.trim();
		attempt.aiFeedback = fb;
	}
	if (typeof raw.masteryEventId === "string" && raw.masteryEventId) attempt.masteryEventId = raw.masteryEventId;
	if (typeof raw.regradedAt === "string" && Number.isFinite(Date.parse(raw.regradedAt))) attempt.regradedAt = raw.regradedAt;
	const autopsy = outcome !== "correct" ? parseMasteryAutopsy(raw.autopsy) : undefined;
	if (autopsy) attempt.autopsy = autopsy;
	const errorHunt = answer.value.kind === "error_hunt" ? parseErrorHuntResult(raw.errorHunt) : undefined;
	if (errorHunt) attempt.errorHunt = errorHunt;
	return attempt;
}

function parseErrorHuntResult(raw: unknown): QuestionErrorHuntResult | undefined {
	if (!isObject(raw) || typeof raw.isSolid !== "boolean" || typeof raw.located !== "boolean") return undefined;
	const firstBreak = text(raw.firstBreak, 20);
	const bugSlug = text(raw.bugSlug, 60);
	return {
		isSolid: raw.isSolid,
		located: raw.located,
		...(typeof raw.categoryCorrect === "boolean" ? { categoryCorrect: raw.categoryCorrect } : {}),
		...(raw.falsePositive === true ? { falsePositive: true } : {}),
		...(raw.falseNegative === true ? { falseNegative: true } : {}),
		...(firstBreak ? { firstBreak } : {}),
		...(bugSlug ? { bugSlug } : {}),
	};
}
