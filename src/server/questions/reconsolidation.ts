/**
 * The hypercorrection protocol's bank side (fork feature, mastery/bugs.ts,
 * docs/questions-and-mastery.md, "Confident misses"). Nothing here calls a
 * model on its own: a run is built from the bank, and a model writes
 * items only when the learner clicks "Generate twin" or asks for a vaccine
 * the bank cannot serve.
 *
 *  - The reconsolidation queue: the tasks the ledger derives, with titles
 *    and whether the bank holds a twin for each.
 *  - A reconsolidation check: one unseen twin per due task (linked to the
 *    entity, never the origin or window 1's item, not answered in the last
 *    24 hours), a drill that requires a confidence for every answer.
 *  - A twin job: two structural twins of the missed question (one for each
 *    window), with a new surface.
 *  - A discrimination vaccine for a confusable pair: up to 8 bank items
 *    alternating the two ideas (2 of each at least), else two 3-item jobs
 *    of contrastive items, one per idea.
 */

import {
	buildBugLibraryView,
	canonicalConfusablePair,
	deriveReconsolidation,
	parseConfusablePairId,
	type BugLibraryView,
	type ReconsolidationTask,
} from "../../core/mastery/bugs.ts";
import { parseEntityKey } from "../../core/mastery/contract.ts";
import type { MasteryLedgerView } from "../../core/mastery/views.ts";
import { QUESTION_KINDS, QUESTION_RUNG_MAX, QUESTION_RUNG_MIN, questionEntityKeys, type QuestionAttempt, type QuestionRecord, type QuestionRun } from "../../core/questions/contract.ts";
import type { QuestionJobView } from "../../core/questions/jobs.ts";
import { createRun, DEFAULT_QUESTION_BANK_DEPS, QuestionBankError, titleResolver, type QuestionBankDeps } from "./bank.ts";
import { generationSourceForEntity, startGenerateJob, type GenerateRunnerDeps } from "./generate-pipeline.ts";
import { readAttempts, readBank, readMasteryVaccinations } from "./store.ts";

const HOUR_MS = 3_600_000;
/** A twin answered more recently than this is not "unseen" enough. */
export const RECONSOLIDATION_TWIN_RECENT_MS = 24 * HOUR_MS;
/** Twins a twin job writes: one per window. */
export const RECONSOLIDATION_TWIN_COUNT = 2;
/** Items of each idea a vaccine run needs from the bank… */
export const VACCINE_BANK_MIN_EACH = 2;
/** …and takes at most. */
export const VACCINE_RUN_MAX_EACH = 4;
/** Items of each idea a vaccine job writes. */
export const VACCINE_JOB_COUNT_EACH = 3;
export const RECONSOLIDATION_TWIN_TAG = "reconsolidation-twin";
export const DISCRIMINATION_VACCINE_TAG = "discrimination-vaccine";

function isObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function safe<T>(fn: () => T, fallback: T): T {
	try {
		return fn();
	} catch (err) {
		console.error("[questions/reconsolidation]", err);
		return fallback;
	}
}

/** The Personal Bug Library, the confusable pairs and the queue. */
export function readBugLibrary(deps: QuestionBankDeps = DEFAULT_QUESTION_BANK_DEPS, view?: MasteryLedgerView): BugLibraryView {
	const ledger = view ?? deps.masteryView({ sync: true });
	return buildBugLibraryView(ledger.events, deps.now(), { vaccinations: readMasteryVaccinations() });
}

/** The bug slugs the learner has named, most frequent first (the autopsy's chips). */
export function knownBugSlugs(deps: QuestionBankDeps = DEFAULT_QUESTION_BANK_DEPS, limit = 12): string[] {
	if (!safe(() => deps.masteryEnabled(), false)) return [];
	return safe(() => readBugLibrary(deps, deps.masteryView()).bugs.slice(0, limit).map((bug) => bug.slug), []);
}

// ─── twins ──────────────────────────────────────────────────────────────────

function lastAnsweredAt(attempts: readonly QuestionAttempt[]): Map<string, number> {
	const last = new Map<string, number>();
	for (const attempt of attempts) {
		const at = Date.parse(attempt.at);
		if (Number.isFinite(at) && at > (last.get(attempt.questionId) ?? -Infinity)) last.set(attempt.questionId, at);
	}
	return last;
}

/** The bank items that can check a task, the best first: linked to its
 *  entity, live, not a triage item, never the origin or an item already
 *  used, not answered in the last 24 hours; unseen ones, then those tagged
 *  with the bug or linked to the confused idea. */
export function twinCandidatesOf(
	task: Pick<ReconsolidationTask, "entityKey" | "excludedQuestionIds" | "originQuestionId" | "bugSlug" | "confusedWithKey">,
	questions: readonly QuestionRecord[],
	lastAt: ReadonlyMap<string, number>,
	nowMs: number,
	taken: ReadonlySet<string> = new Set(),
): QuestionRecord[] {
	const excluded = new Set([...task.excludedQuestionIds, ...(task.originQuestionId ? [task.originQuestionId] : [])]);
	return questions
		.filter((question) => {
			if (question.archived || question.triage || excluded.has(question.id) || taken.has(question.id)) return false;
			if (!questionEntityKeys(question).includes(task.entityKey)) return false;
			const at = lastAt.get(question.id);
			return at === undefined || nowMs - at >= RECONSOLIDATION_TWIN_RECENT_MS;
		})
		.map((question) => {
			let score = 0;
			if (!lastAt.has(question.id)) score += 4;
			if (task.bugSlug && question.tags.some((tag) => tag.toLowerCase() === task.bugSlug)) score += 3;
			if (task.confusedWithKey && questionEntityKeys(question).includes(task.confusedWithKey)) score += 2;
			if (question.tags.some((tag) => tag.toLowerCase() === RECONSOLIDATION_TWIN_TAG)) score += 1;
			return { question, score, at: lastAt.get(question.id) ?? -Infinity };
		})
		.sort((a, b) => b.score - a.score || a.at - b.at || a.question.id.localeCompare(b.question.id))
		.map((item) => item.question);
}

export interface ReconsolidationTaskView extends ReconsolidationTask {
	title: string;
	confusedWithTitle?: string;
	/** The bank holds an unseen twin for it. */
	hasTwin: boolean;
}

export interface ReconsolidationQueueView {
	tasks: ReconsolidationTaskView[];
	/** Of them, ready or overdue. */
	due: number;
	/** Of the due ones, without a twin in the bank. */
	missingTwins: number;
}

/** The reconsolidation queue with titles (empty while recording is off). */
export function reconsolidationQueue(deps: QuestionBankDeps = DEFAULT_QUESTION_BANK_DEPS): ReconsolidationQueueView {
	if (!safe(() => deps.masteryEnabled(), false)) return { tasks: [], due: 0, missingTwins: 0 };
	const view = deps.masteryView();
	const nowMs = deps.now();
	const titleOf = titleResolver(deps, view);
	const { tasks } = deriveReconsolidation(view.events, nowMs);
	const questions = readBank().questions;
	const lastAt = lastAnsweredAt(readAttempts());
	const views = tasks.map((task) => ({
		...task,
		title: titleOf(task.entityKey),
		...(task.confusedWithKey ? { confusedWithTitle: titleOf(task.confusedWithKey) } : {}),
		hasTwin: twinCandidatesOf(task, questions, lastAt, nowMs).length > 0,
	}));
	const due = views.filter((task) => task.status !== "scheduled");
	return { tasks: views, due: due.length, missingTwins: due.filter((task) => !task.hasTwin).length };
}

export interface MissingTwin {
	taskId: string;
	entityKey: string;
	title: string;
	bugSlug?: string;
	assumedRule?: string;
	originQuestionId?: string;
}

export interface ReconsolidationRunResult {
	run: QuestionRun | null;
	missingTwins: MissingTwin[];
}

/**
 * A reconsolidation check over the due tasks (`{ taskIds? }` narrows them):
 * one twin per task, in a drill that needs a confidence for every answer.
 * The tasks with no twin come back as `missingTwins` (the "Generate twin"
 * button); with none at all, `run` is null.
 */
export function startReconsolidationRun(raw: unknown, deps: QuestionBankDeps = DEFAULT_QUESTION_BANK_DEPS): ReconsolidationRunResult {
	const r = isObject(raw) ? raw : {};
	if (!safe(() => deps.masteryEnabled(), false)) throw new QuestionBankError("Mastery tracking is off.", 409);
	const view = deps.masteryView({ sync: true });
	const nowMs = deps.now();
	const wanted = Array.isArray(r.taskIds) ? new Set(r.taskIds.filter((id): id is string => typeof id === "string")) : null;
	const tasks = deriveReconsolidation(view.events, nowMs).tasks.filter((task) => task.status !== "scheduled" && (!wanted || wanted.has(task.id)));
	if (tasks.length === 0) throw new QuestionBankError("No reconsolidation check is due yet.", 409);
	const titleOf = titleResolver(deps, view);
	const questions = readBank().questions;
	const lastAt = lastAnsweredAt(readAttempts());
	const taken = new Set<string>();
	const picks: Array<{ questionId: string; taskId: string }> = [];
	const missingTwins: MissingTwin[] = [];
	for (const task of tasks) {
		const [twin] = twinCandidatesOf(task, questions, lastAt, nowMs, taken);
		if (twin) {
			taken.add(twin.id);
			picks.push({ questionId: twin.id, taskId: task.id });
			continue;
		}
		missingTwins.push({
			taskId: task.id,
			entityKey: task.entityKey,
			title: titleOf(task.entityKey),
			...(task.bugSlug ? { bugSlug: task.bugSlug } : {}),
			...(task.assumedRule ? { assumedRule: task.assumedRule } : {}),
			...(task.originQuestionId ? { originQuestionId: task.originQuestionId } : {}),
		});
	}
	if (picks.length === 0) return { run: null, missingTwins };
	const { run } = createRun(
		{ mode: "drill", title: "Reconsolidation check", questionIds: picks.map((pick) => pick.questionId) },
		deps,
		{ forceConfidence: true, reconsolidationTaskIds: picks.map((pick) => pick.taskId) },
	);
	return { run, missingTwins };
}

function clip(text: string, max: number): string {
	const clean = text.replace(/\s+/g, " ").trim();
	return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

/** The generation target of one entity: its source, links and topic. */
function entityTarget(entityKey: string, focus: string): { source: ReturnType<typeof generationSourceForEntity>; links: string[]; topicId?: string } {
	const parsed = parseEntityKey(entityKey);
	if (parsed?.kind === "topic") return { source: { mode: "prompt", prompt: focus }, links: [], topicId: parsed.topicId };
	return { source: generationSourceForEntity(entityKey, focus), links: [entityKey] };
}

/**
 * Two structural twins of a task's missed question (`{ taskId }`): the
 * same deep structure and deciding rule on a new surface, one for each
 * window, tagged `reconsolidation-twin` (and the bug's slug). Started only
 * by the learner's click.
 */
export async function startReconsolidationTwin(raw: unknown, deps: GenerateRunnerDeps = {}): Promise<QuestionJobView> {
	const r = isObject(raw) ? raw : {};
	const bankDeps = deps.bankDeps ?? DEFAULT_QUESTION_BANK_DEPS;
	if (typeof r.taskId !== "string") throw new QuestionBankError("Choose a reconsolidation task.", 400);
	const view = bankDeps.masteryView({ sync: true });
	const task = deriveReconsolidation(view.events, bankDeps.now()).tasks.find((candidate) => candidate.id === r.taskId);
	if (!task) throw new QuestionBankError("No such reconsolidation task (it may be done).", 404);
	const bank = readBank();
	const origin = task.originQuestionId ? bank.questions.find((question) => question.id === task.originQuestionId) : undefined;
	const title = titleResolver(bankDeps, view)(task.entityKey);
	const focus = [
		`Two structural twins for "${title}" after a confident miss.`,
		origin ? `The missed question: "${clip(origin.stem, 200)}"` : "",
		task.assumedRule ? `The learner assumed: "${clip(task.assumedRule, 140)}"` : task.bugSlug ? `The learner's bug: ${task.bugSlug}.` : "",
	]
		.filter(Boolean)
		.join(" ");
	const target = entityTarget(task.entityKey, focus);
	const kind = origin && (QUESTION_KINDS as readonly string[]).includes(origin.kind) ? origin.kind : "mcq";
	const rung = origin?.rung !== undefined ? Math.max(QUESTION_RUNG_MIN, Math.min(QUESTION_RUNG_MAX, origin.rung)) : undefined;
	if (target.topicId && !bank.topics.some((topic) => topic.id === target.topicId)) throw new QuestionBankError("The task's topic no longer exists.", 409);
	return startGenerateJob(
		{
			source: target.source,
			count: RECONSOLIDATION_TWIN_COUNT,
			kinds: [kind],
			...(rung !== undefined ? { rungMin: rung, rungMax: rung } : {}),
			...(target.topicId ? { topicId: target.topicId } : {}),
			links: target.links,
			tags: [RECONSOLIDATION_TWIN_TAG, ...(task.bugSlug ? [task.bugSlug] : [])],
			reconsolidationTwin: true,
		},
		deps,
	);
}

// ─── discrimination vaccine ─────────────────────────────────────────────────

export type DiscriminationVaccineResult =
	| { kind: "run"; runId: string; count: number; title: string }
	| { kind: "job"; job: QuestionJobView; jobs: QuestionJobView[] };

/** The pair a request names: `{ pairId }` or `{ entityA, entityB }`. */
function pairOf(r: Record<string, unknown>): { id: string; entityA: string; entityB: string } {
	const parsed = parseConfusablePairId(r.pairId);
	const pair = parsed ? canonicalConfusablePair(parsed.entityA, parsed.entityB) : typeof r.entityA === "string" && typeof r.entityB === "string" ? canonicalConfusablePair(r.entityA, r.entityB) : null;
	if (!pair) throw new QuestionBankError("Choose two different ideas to tell apart.", 400);
	return pair;
}

/** The bank items of one idea for a vaccine, the best first. */
function vaccinePool(entityKey: string, questions: readonly QuestionRecord[], lastAt: ReadonlyMap<string, number>): QuestionRecord[] {
	return questions
		.filter((question) => !question.archived && !question.triage && questionEntityKeys(question).includes(entityKey))
		.map((question) => {
			let score = 0;
			if (question.tags.some((tag) => tag.toLowerCase() === DISCRIMINATION_VACCINE_TAG)) score += 2;
			if (!lastAt.has(question.id)) score += 1;
			return { question, score, at: lastAt.get(question.id) ?? -Infinity };
		})
		.sort((a, b) => b.score - a.score || a.at - b.at || a.question.id.localeCompare(b.question.id))
		.map((item) => item.question);
}

/**
 * A 3-minute discrimination vaccine for a confusable pair (`{ pairId } |
 * { entityA, entityB }`, `forceGenerate?`):
 *  - When `!forceGenerate` and the bank holds at least 2 items of each idea,
 *    a blind drill of up to 8 alternating the two (zero AI calls);
 *  - otherwise two Commit & Check jobs of 3 contrastive items, one per idea
 *    (`discriminationVaccine`, tagged `discrimination-vaccine`).
 * The pair counts as vaccinated once such a run is finished.
 */
export async function startDiscriminationVaccine(raw: unknown, deps: GenerateRunnerDeps = {}): Promise<DiscriminationVaccineResult> {
	const r = isObject(raw) ? raw : {};
	const pair = pairOf(r);
	const bankDeps = deps.bankDeps ?? DEFAULT_QUESTION_BANK_DEPS;
	const titleOf = titleResolver(bankDeps);
	const titleA = titleOf(pair.entityA);
	const titleB = titleOf(pair.entityB);
	const bank = readBank();

	if (r.forceGenerate !== true) {
		const lastAt = lastAnsweredAt(readAttempts());
		const poolA = vaccinePool(pair.entityA, bank.questions, lastAt);
		const pickedA = new Set(poolA.slice(0, VACCINE_RUN_MAX_EACH).map((question) => question.id));
		// An item of both ideas serves A first; B takes the others.
		const poolB = vaccinePool(pair.entityB, bank.questions, lastAt).filter((question) => !pickedA.has(question.id));
		const a = poolA.slice(0, VACCINE_RUN_MAX_EACH);
		const b = poolB.slice(0, VACCINE_RUN_MAX_EACH);
		if (a.length >= VACCINE_BANK_MIN_EACH && b.length >= VACCINE_BANK_MIN_EACH) {
			const ids: string[] = [];
			for (let i = 0; i < Math.max(a.length, b.length); i++) {
				if (a[i]) ids.push(a[i]!.id);
				if (b[i]) ids.push(b[i]!.id);
			}
			const { run } = createRun(
				{ mode: "drill", title: `Discrimination vaccine · ${titleA} vs ${titleB}`.slice(0, 120), questionIds: ids },
				bankDeps,
				{ vaccinePairId: pair.id, mixedContext: true },
			);
			if (run) return { kind: "run", runId: run.id, count: run.questionIds.length, title: run.title };
		}
	}

	const jobs: QuestionJobView[] = [];
	for (const [own, ownTitle, otherTitle] of [
		[pair.entityA, titleA, titleB],
		[pair.entityB, titleB, titleA],
	] as const) {
		const focus = [
			`Discrimination vaccine: "${ownTitle}" versus the often-confused "${otherTitle}".`,
			`Items whose answer is "${ownTitle}", each with a near-twin surface where "${otherTitle}" is the tempting wrong choice.`,
		].join(" ");
		const target = entityTarget(own, focus);
		if (target.topicId && !bank.topics.some((topic) => topic.id === target.topicId)) continue;
		jobs.push(
			await startGenerateJob(
				{
					source: target.source,
					count: VACCINE_JOB_COUNT_EACH,
					kinds: ["mcq"],
					...(target.topicId ? { topicId: target.topicId } : {}),
					links: target.links,
					tags: [DISCRIMINATION_VACCINE_TAG],
					discriminationVaccine: true,
				},
				deps,
			),
		);
	}
	if (jobs.length === 0) throw new QuestionBankError("These ideas no longer exist.", 409);
	return { kind: "job", job: jobs[0]!, jobs };
}
