/**
 * Problem posing, server side (fork, Wave 3 — Pillar 3.3,
 * docs/wave3-synthesis-and-transfer.md):
 *
 *  - targets and history (zero tokens);
 *  - challenges: free (the learner's own creation against the refuter),
 *    generated (a model writes the constraints, after a preflight), or the
 *    tutor's (written in its `problem_posing_challenge` call);
 *  - submit: the refuter's attempt (after a preflight), the verdict on the
 *    challenge, and the ledger's evidence (`source: "problem_posing"`,
 *    Rung 6, open);
 *  - save: what survived becomes a bank question (`origin: "authored"`),
 *    once.
 */
import type { PiEngine } from "../../agent/models.ts";
import {
	generatePosingChallenge,
	posingGenerateTokens,
	posingRefuteTokens,
	refutePosingCreation,
	type PosingRefutationOutput,
	type PosingTargetContext,
} from "../../agent/subagents/problem-posing-worker.ts";
import type { ChatRecord } from "../../core/contracts/chat.ts";
import type { GraphChain, GraphNode } from "../../core/contracts/graph.ts";
import type { PlanTree } from "../../core/contracts/plan.ts";
import { emit } from "../../core/events.ts";
import { graphEntityKey, parseEntityKey, planEntityKey, stageRank, topicEntityKey, type MasteryEntity, type MasteryEntityState, type MasteryEvent, type MasteryEventDraft } from "../../core/mastery/contract.ts";
import {
	POSING_ATTEMPTS_MAX,
	POSING_BANK_TAG,
	POSING_DEFAULT_TASK,
	POSING_KINDS,
	POSING_RUNG,
	isPosingChallengeId,
	isPosingKind,
	newPosingChallengeId,
	parsePosingLinks,
	parsePosingSpec,
	parsePosingSubmission,
	posingChallengeSummary,
	posingText,
	survivingPosingAttempt,
	type PosingAttempt,
	type PosingChallengeRecord,
	type PosingChallengeSpec,
	type PosingChallengeSummary,
	type PosingKind,
	type PosingRefutationVerdict,
	type PosingSubmission,
	type PosingTargetOption,
} from "../../core/problem-posing/contract.ts";
import { parseQuestionDraft, type BankQuestionDraft, type QuestionRecord } from "../../core/questions/contract.ts";
import { getGraph } from "../../core/graph.ts";
import { masterySnapshot, readMasterySettings, recordMasteryEvents } from "../mastery/store.ts";
import { createQuestion, DEFAULT_QUESTION_BANK_DEPS } from "../questions/bank.ts";
import { readBank } from "../questions/store.ts";
import { stores } from "../stores.ts";
import { resolveWave3Engine } from "../wave3/engine.ts";
import { Wave3Error } from "../wave3/http-kit.ts";
import { wave3StepRecorder } from "../wave3/usage.ts";
import { listPosingChallenges, readPosingChallenge, savePosingChallenge } from "./store.ts";

/** Rows in the history, newest first. */
const HISTORY_MAX = 60;
/** Targets the lab's picker offers. */
const TARGETS_MAX = 400;
/** A topic's sample questions in a generation prompt. */
const TOPIC_SAMPLES = 3;

export interface ProblemPosingDeps {
	now(): number;
	random(): number;
	engine(): Promise<PiEngine>;
	generate: typeof generatePosingChallenge;
	refute: typeof refutePosingCreation;
	mastery(): { entities: Readonly<Record<string, MasteryEntity>>; states: ReadonlyMap<string, Pick<MasteryEntityState, "stage">> };
	masteryEnabled(): boolean;
	recordEvents(drafts: readonly MasteryEventDraft[]): MasteryEvent[];
	graph(): { nodes: readonly GraphNode[]; chains: readonly GraphChain[] };
	getChat(id: string): ChatRecord | null;
	bank(): { topics: ReadonlyArray<{ id: string; name: string }>; questions: ReadonlyArray<Pick<QuestionRecord, "id" | "topicId" | "stem" | "archived">> };
	createQuestion(draft: BankQuestionDraft): QuestionRecord;
	dataDir?: string;
}

export const DEFAULT_PROBLEM_POSING_DEPS: ProblemPosingDeps = {
	now: () => Date.now(),
	random: () => Math.random(),
	engine: resolveWave3Engine,
	generate: generatePosingChallenge,
	refute: refutePosingCreation,
	mastery: () => masterySnapshot(),
	masteryEnabled: () => readMasterySettings().enabled,
	recordEvents: (drafts) => recordMasteryEvents(drafts),
	graph: () => {
		const graph = getGraph(stores.graphStore);
		return { nodes: graph.nodes, chains: graph.chains };
	},
	getChat: (id) => stores.chatStore.getChat(id),
	bank: () => readBank(),
	createQuestion: (draft) => createQuestion(draft, DEFAULT_QUESTION_BANK_DEPS),
};

// ─── targets ────────────────────────────────────────────────────────────────

function whereOf(entity: MasteryEntity): string {
	if (entity.kind === "graph") return "Graph";
	if (entity.kind === "topic") return "Question bank";
	return entity.courseTitle ?? entity.chatTitle ?? "Session";
}

/** Plan nodes, propositions and bank topics with a live source, the most
 *  advanced first (problem posing pays off from proficient on). */
export function listPosingTargets(deps: ProblemPosingDeps = DEFAULT_PROBLEM_POSING_DEPS): PosingTargetOption[] {
	const { entities, states } = deps.mastery();
	const options: PosingTargetOption[] = [];
	for (const entity of Object.values(entities)) {
		if (entity.missing) continue;
		const stage = states.get(entity.key)?.stage;
		options.push({ entityKey: entity.key, kind: entity.kind, title: entity.title, where: whereOf(entity), ...(stage ? { stage } : {}) });
	}
	const rank = (option: PosingTargetOption) => (option.stage ? stageRank(option.stage as MasteryEntityState["stage"]) : -1);
	return options.sort((a, b) => rank(b) - rank(a) || a.title.localeCompare(b.title)).slice(0, TARGETS_MAX);
}

export interface PosingOverview {
	challenges: PosingChallengeSummary[];
	targets: PosingTargetOption[];
}

export function posingOverview(deps: ProblemPosingDeps = DEFAULT_PROBLEM_POSING_DEPS): PosingOverview {
	return { challenges: listPosingChallenges(deps.dataDir).slice(0, HISTORY_MAX).map(posingChallengeSummary), targets: listPosingTargets(deps) };
}

function planTreesOf(record: ChatRecord): PlanTree[] {
	if (record.atlas && record.atlas.plans.length > 0) return record.atlas.plans.flatMap((plan) => (plan.tree ? [plan.tree] : []));
	return record.tree ? [record.tree] : [];
}

/** What a target is about, for a generation prompt and a free challenge. */
export function posingTargetContext(entityKey: string, deps: ProblemPosingDeps = DEFAULT_PROBLEM_POSING_DEPS): PosingTargetContext {
	const parsed = parseEntityKey(entityKey);
	if (!parsed) throw new Wave3Error("Not a plan node, proposition or topic key.", 400);
	if (parsed.kind === "graph") {
		const graph = deps.graph();
		const node = graph.nodes.find((candidate) => candidate.id === parsed.propositionId);
		if (!node) throw new Wave3Error("That proposition no longer exists.", 404);
		const nameOf = new Map(graph.nodes.map((candidate) => [candidate.id, candidate.name]));
		const related: string[] = [];
		for (const chain of graph.chains) {
			if (chain.conclusion === node.id) related.push(`Follows from: ${chain.premises.map((id) => nameOf.get(id) ?? id).join(" ∧ ")}`);
			else if (chain.premises.includes(node.id)) related.push(`Leads to: ${nameOf.get(chain.conclusion) ?? chain.conclusion}`);
			if (related.length >= 6) break;
		}
		return { title: node.name, detail: node.statement ?? "", related };
	}
	if (parsed.kind === "topic") {
		const bank = deps.bank();
		const topic = bank.topics.find((candidate) => candidate.id === parsed.topicId);
		if (!topic) throw new Wave3Error("That topic no longer exists.", 404);
		const samples = bank.questions.filter((question) => question.topicId === topic.id && !question.archived).slice(0, TOPIC_SAMPLES);
		return { title: topic.name, detail: samples.length > 0 ? "A topic of the question bank." : "", related: samples.map((question) => `A question in it: ${question.stem.replace(/\s+/g, " ").slice(0, 300)}`) };
	}
	const record = deps.getChat(parsed.chatId);
	const tree = record ? planTreesOf(record).find((candidate) => candidate.nodes.some((node) => node.id === parsed.nodeId)) : undefined;
	const node = tree?.nodes.find((candidate) => candidate.id === parsed.nodeId);
	if (!tree || !node) throw new Wave3Error("That plan node no longer exists.", 404);
	const titleOf = new Map(tree.nodes.map((candidate) => [candidate.id, candidate.title]));
	const related = [
		...tree.edges.filter((edge) => edge.to === node.id).map((edge) => `Needs: ${titleOf.get(edge.from) ?? edge.from}`),
		...tree.edges.filter((edge) => edge.from === node.id).map((edge) => `Unlocks: ${titleOf.get(edge.to) ?? edge.to}`),
	].slice(0, 6);
	return { title: node.title, detail: node.summary ?? "", related };
}

/** The target's links and topic, as a challenge carries them. */
function targetRefs(entityKey: string): { links: string[]; topicId?: string } {
	const parsed = parseEntityKey(entityKey);
	if (parsed?.kind === "topic") return { links: [], topicId: parsed.topicId };
	return { links: parsePosingLinks([entityKey]) };
}

// ─── challenges ─────────────────────────────────────────────────────────────

function challengeOrThrow(id: string, deps: ProblemPosingDeps): PosingChallengeRecord {
	if (!isPosingChallengeId(id)) throw new Wave3Error("No such challenge.", 404);
	const record = readPosingChallenge(id, deps.dataDir);
	if (!record) throw new Wave3Error("No such challenge.", 404);
	return record;
}

export function readPosingChallengeOrThrow(id: string, deps: ProblemPosingDeps = DEFAULT_PROBLEM_POSING_DEPS): { challenge: PosingChallengeRecord } {
	return { challenge: challengeOrThrow(id, deps) };
}

function kindOf(raw: unknown): PosingKind {
	if (!isPosingKind(raw)) throw new Wave3Error(`kind must be one of ${POSING_KINDS.join(", ")}.`, 400);
	return raw;
}

function targetOf(raw: unknown): string {
	if (typeof raw !== "string" || !parseEntityKey(raw)) throw new Wave3Error("Pick a plan node, a proposition or a bank topic.", 400);
	return raw;
}

function persistNew(record: Omit<PosingChallengeRecord, "id" | "version" | "attempts" | "createdAt" | "updatedAt">, deps: ProblemPosingDeps): PosingChallengeRecord {
	const at = new Date(deps.now()).toISOString();
	const saved = savePosingChallenge({ id: newPosingChallengeId(deps.random), version: 1, ...record, attempts: [], createdAt: at, updatedAt: at }, deps.dataDir);
	emit("synthesis-changed", { scope: "posing" });
	return saved;
}

/** Free mode: the learner brings their own creation to the refuter (zero
 *  tokens to open). */
export function createFreePosingChallenge(raw: Record<string, unknown>, deps: ProblemPosingDeps = DEFAULT_PROBLEM_POSING_DEPS): { challenge: PosingChallengeRecord } {
	const kind = kindOf(raw.kind);
	const target = targetOf(raw.target);
	const context = posingTargetContext(target, deps);
	const spec: PosingChallengeSpec = { kind, title: context.title, context: context.detail, task: POSING_DEFAULT_TASK[kind], constraints: [] };
	return { challenge: persistNew({ origin: "lab", mode: "free", spec, ...targetRefs(target) }, deps) };
}

export function posingGeneratePreflight(raw: Record<string, unknown>, deps: ProblemPosingDeps = DEFAULT_PROBLEM_POSING_DEPS): { inputTokensEst: number } {
	const kind = kindOf(raw.kind);
	return { inputTokensEst: posingGenerateTokens(kind, posingTargetContext(targetOf(raw.target), deps)) };
}

/** Generated mode: a model writes the challenge's constraints. */
export async function generatePosingChallengeFor(raw: Record<string, unknown>, deps: ProblemPosingDeps = DEFAULT_PROBLEM_POSING_DEPS): Promise<{ challenge: PosingChallengeRecord }> {
	const kind = kindOf(raw.kind);
	const target = targetOf(raw.target);
	const context = posingTargetContext(target, deps);
	const engine = await deps.engine();
	const spec = await deps.generate({ engine, kind, target: context, onStep: wave3StepRecorder("posing-generate", deps.dataDir) });
	return { challenge: persistNew({ origin: "lab", mode: "generated", spec, ...targetRefs(target) }, deps) };
}

/** The tutor's challenge (its tool call wrote it): no model call. */
export function createTutorPosingChallenge(
	input: { chatId: string; toolCallId?: string; spec: unknown; nodeId?: string; propositionIds?: readonly string[] },
	deps: ProblemPosingDeps = DEFAULT_PROBLEM_POSING_DEPS,
): PosingChallengeRecord {
	const spec = parsePosingSpec(input.spec);
	if (!spec.ok) throw new Wave3Error(spec.error, 400);
	const keys: string[] = [];
	const nodeId = input.nodeId?.trim();
	if (nodeId) {
		const record = deps.getChat(input.chatId);
		if (record && planTreesOf(record).some((tree) => tree.nodes.some((node) => node.id === nodeId))) keys.push(planEntityKey(input.chatId, nodeId));
	}
	if (input.propositionIds && input.propositionIds.length > 0) {
		const known = new Set(deps.graph().nodes.map((node) => node.id));
		for (const id of input.propositionIds) if (known.has(id)) keys.push(graphEntityKey(id));
	}
	return persistNew({ origin: "chat", mode: "tutor", spec: spec.value, links: parsePosingLinks(keys), chat: { chatId: input.chatId, ...(input.toolCallId ? { toolCallId: input.toolCallId } : {}) } }, deps);
}

// ─── submit: the refutation ─────────────────────────────────────────────────

function submissionOf(raw: Record<string, unknown>): PosingSubmission {
	const parsed = parsePosingSubmission(raw.submission ?? raw);
	if (!parsed.ok) throw new Wave3Error(parsed.error, 400);
	return parsed.value;
}

function assertOpen(record: PosingChallengeRecord): void {
	if (record.attempts.length >= POSING_ATTEMPTS_MAX) throw new Wave3Error(`This challenge reached its ${POSING_ATTEMPTS_MAX} attempts. Open a new one to keep going.`, 409);
}

export function posingRefutePreflight(id: string, raw: Record<string, unknown>, deps: ProblemPosingDeps = DEFAULT_PROBLEM_POSING_DEPS): { inputTokensEst: number } {
	const record = challengeOrThrow(id, deps);
	assertOpen(record);
	return { inputTokensEst: posingRefuteTokens(record.spec, submissionOf(raw)) };
}

/** The fallback bank question: the challenge as the stem, the creation as
 *  the reference answer. */
function fallbackBankDraft(record: PosingChallengeRecord, submission: PosingSubmission): unknown {
	return {
		kind: "open",
		stem: [record.spec.title, record.spec.context, record.spec.task].filter(Boolean).join("\n\n"),
		answer: submission.creation,
		commentary: submission.justification,
	};
}

/** A bank draft as the refuter wrote it, with the authored metadata on top;
 *  the fallback when the refuter's draft is malformed. */
export function authoredBankDraft(record: PosingChallengeRecord, submission: PosingSubmission, proposed: unknown): BankQuestionDraft {
	const meta = {
		origin: "authored",
		posingKind: record.spec.kind,
		rung: POSING_RUNG,
		links: record.links,
		tags: [POSING_BANK_TAG, record.spec.kind],
		...(record.topicId ? { topicId: record.topicId } : {}),
	};
	for (const candidate of [proposed, fallbackBankDraft(record, submission)]) {
		if (!candidate || typeof candidate !== "object") continue;
		const parsed = parseQuestionDraft({ ...(candidate as Record<string, unknown>), ...meta });
		if (parsed.ok) return parsed.value;
	}
	throw new Wave3Error("The creation could not be turned into a bank question.", 500);
}

export function posingVerdictOf(record: PosingChallengeRecord, submission: PosingSubmission, output: PosingRefutationOutput & { model?: string }, at: string): PosingRefutationVerdict {
	const textOf = new Map(record.spec.constraints.map((constraint) => [constraint.id, constraint.text]));
	const survived = output.verdict === "survived";
	const nudge = posingText(output.refinementNudge, 1200);
	return {
		survived,
		verdict: output.verdict,
		refutationAttempt: posingText(output.refutationAttempt, 4000),
		constraintResults: output.constraintResults.map((result) => ({
			constraint: textOf.get(result.constraintId) ?? (result.constraintId === "format" ? "The format's requirement" : result.constraintId),
			met: result.met,
			note: posingText(result.note, 600),
		})),
		...(!survived && nudge ? { refinementNudge: nudge } : {}),
		...(survived ? { suggestedBankDraft: authoredBankDraft(record, submission, output.bankDraft) } : {}),
		evaluatedAt: at,
		...(output.model ? { model: output.model } : {}),
	};
}

/** The attempt's evidence: one event on the challenge's entities. */
export function posingMasteryDraft(record: PosingChallengeRecord, attempt: PosingAttempt): MasteryEventDraft | null {
	const entityKeys = [...record.links, ...(record.topicId ? [topicEntityKey(record.topicId)] : [])];
	if (entityKeys.length === 0) return null;
	return {
		dedupeKey: `problem_posing:${record.id}:${attempt.id}`,
		at: attempt.at,
		source: "problem_posing",
		entityKeys,
		outcome: attempt.verdict.verdict === "survived" ? "correct" : attempt.verdict.verdict === "partial" ? "partial" : "incorrect",
		// The target is named: the learner did not have to recognize it.
		mixedContext: false,
		rung: POSING_RUNG,
		format: "open",
		reasoning: true,
		ref: { posingId: record.id, ...(record.chat ? { chatId: record.chat.chatId } : {}) },
		label: `Posing (${record.spec.kind}): ${record.spec.title}`.slice(0, 200),
	};
}

function recordEvidence(record: PosingChallengeRecord, attempt: PosingAttempt, deps: ProblemPosingDeps): string[] {
	try {
		if (!deps.masteryEnabled()) return [];
		const draft = posingMasteryDraft(record, attempt);
		return draft ? deps.recordEvents([draft]).map((event) => event.id) : [];
	} catch (err) {
		console.error(`[problem-posing ${record.id}] could not record mastery evidence:`, err);
		return [];
	}
}

export async function submitPosingCreation(id: string, raw: Record<string, unknown>, deps: ProblemPosingDeps = DEFAULT_PROBLEM_POSING_DEPS): Promise<{ challenge: PosingChallengeRecord }> {
	const record = challengeOrThrow(id, deps);
	assertOpen(record);
	const submission = submissionOf(raw);
	const engine = await deps.engine();
	const output = await deps.refute({ engine, spec: record.spec, submission, onStep: wave3StepRecorder("posing-refute", deps.dataDir) });
	// Re-read: a concurrent save or attempt must not be lost.
	const current = challengeOrThrow(id, deps);
	const at = new Date(deps.now()).toISOString();
	const attempt: PosingAttempt = { id: `a${current.attempts.length + 1}`, at, submission, verdict: posingVerdictOf(current, submission, output, at) };
	const eventIds = recordEvidence(current, attempt, deps);
	if (eventIds.length > 0) attempt.masteryEventIds = eventIds;
	const next = savePosingChallenge({ ...current, attempts: [...current.attempts, attempt], updatedAt: at }, deps.dataDir);
	emit("synthesis-changed", { scope: "posing" });
	return { challenge: next };
}

// ─── save to the bank ───────────────────────────────────────────────────────

/** The surviving creation as a bank question, once (zero tokens). */
export function savePosingToBank(id: string, deps: ProblemPosingDeps = DEFAULT_PROBLEM_POSING_DEPS): { questionId: string; created: boolean; challenge: PosingChallengeRecord } {
	const record = challengeOrThrow(id, deps);
	const bank = deps.bank();
	if (record.savedQuestionId && bank.questions.some((question) => question.id === record.savedQuestionId)) {
		return { questionId: record.savedQuestionId, created: false, challenge: record };
	}
	const survivor = survivingPosingAttempt(record);
	const draft = survivor?.verdict.suggestedBankDraft;
	if (!survivor || !draft) throw new Wave3Error("Only a creation that survived the refuter can be saved.", 409);
	const topicAlive = !draft.topicId || bank.topics.some((topic) => topic.id === draft.topicId);
	const { topicId: _topicId, ...withoutTopic } = draft;
	const question = deps.createQuestion(topicAlive ? draft : withoutTopic);
	const next = savePosingChallenge({ ...record, savedQuestionId: question.id, updatedAt: new Date(deps.now()).toISOString() }, deps.dataDir);
	emit("synthesis-changed", { scope: "posing" });
	return { questionId: question.id, created: true, challenge: next };
}
