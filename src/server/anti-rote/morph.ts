/**
 * Question Bank Anti-Rote Morphing (fork, Wave 3 — Pillar 3.4c,
 * docs/wave3-synthesis-and-transfer.md):
 *
 * On-demand (with token preflight) isomorphic variant creation for mature
 * questions (S >= 14d or S >= 45d). Preserves the deep generator, rung, kind,
 * topic and mastery links while drastically shifting the surface dressing —
 * and at 45d also flipping direction or testing a boundary case. Writes a new
 * QuestionRecord linked via `variantOf: parent.id`; never mutates the parent.
 */

import type { PiEngine } from "../../agent/models.ts";
import { generateQuestionsCommitCheck } from "../../agent/subagents/question-worker.ts";
import {
	ANTI_ROTE_MILESTONES,
	ANTI_ROTE_TAG,
	type AntiRoteMilestone,
} from "../../core/anti-rote/detector.ts";
import {
	QUESTIONS_HEADER,
	QUESTION_TAGS_MAX,
	questionEntityKeys,
	type QuestionRecord,
} from "../../core/questions/contract.ts";
import { estimateFullRequestTokens } from "../../core/questions/jobs.ts";
import { masterySnapshot } from "../mastery/store.ts";
import { createQuestionsBatch, DEFAULT_QUESTION_BANK_DEPS, QuestionBankError, type QuestionBankDeps } from "../questions/bank.ts";
import { questionBankRefusalMessage, resolveQuestionBankEngine } from "../questions/engine.ts";
import { readBank } from "../questions/store.ts";
import { wave3Attempt, wave3Guard, wave3MethodNotAllowed } from "../wave3/http-kit.ts";

export interface MorphQuestionDeps {
	resolveEngine?: () => Promise<{ engine: PiEngine } | { error: string }>;
	generateBatch?: typeof generateQuestionsCommitCheck;
	bankDeps?: QuestionBankDeps;
	readBank?: typeof readBank;
	stabilityOf?: (keys: readonly string[]) => number;
}

export interface MorphQuestionPreflight {
	questionId: string;
	milestone: AntiRoteMilestone;
	inputTokensEst: number;
	parentStemPreview: string;
}

export interface MorphQuestionResult {
	question: QuestionRecord;
	parentId: string;
	milestone: AntiRoteMilestone;
}

function defaultStabilityOf(keys: readonly string[]): number {
	try {
		const snap = masterySnapshot();
		let max = 0;
		for (const key of keys) {
			const stability = snap.states.get(key)?.stabilityDays ?? 0;
			if (stability > max) max = stability;
		}
		return max;
	} catch {
		return 0;
	}
}

async function defaultResolveEngine(): Promise<{ engine: PiEngine } | { error: string }> {
	const choice = await resolveQuestionBankEngine();
	if ("refusal" in choice) return { error: questionBankRefusalMessage(choice.refusal) };
	return { engine: choice.engine };
}

function parseMilestone(raw: unknown, parent: QuestionRecord, deps: MorphQuestionDeps): AntiRoteMilestone {
	if (raw === 14 || raw === 45) return raw;
	const maxS = (deps.stabilityOf ?? defaultStabilityOf)(questionEntityKeys(parent));
	return maxS >= 45 ? 45 : ANTI_ROTE_MILESTONES[0];
}

function morphGuidance(parent: QuestionRecord, milestone: AntiRoteMilestone): string {
	const lines = [
		"ANTI-ROTE ISOMORPHIC VARIANT (Pillar 3.4c):",
		"- The learner has answered the parent question below repeatedly at high memory stability. They may be recognizing its surface wording/numbers rather than retrieving the deep principle.",
		"- Preserve the EXACT underlying generator/principle, difficulty rung, and question kind.",
		"- Drastically shift the surface: new domain context, fresh variable names, fresh numerical parameters, and new phrasing. Never paraphrase the parent stem.",
		...(milestone === 45
			? [
					"- 45-DAY DEEP MORPH: In addition to changing the surface, invert the question direction (e.g., solve for a constraint/parameter instead of the forward output) OR probe a boundary/edge case of the same principle.",
				]
			: []),
		"",
		"PARENT QUESTION (do NOT reuse wording, values, or setting):",
		`Kind: ${parent.kind} · Rung: ${parent.rung ?? 3}${parent.difficulty ? ` · Difficulty: ${parent.difficulty}` : ""}`,
		`Stem: ${parent.stem}`,
		...(parent.answer ? [`Reference answer: ${parent.answer}`] : []),
		...(parent.commentary ? [`Reference commentary: ${parent.commentary.slice(0, 800)}`] : []),
	];
	return lines.join("\n");
}

function requireParent(raw: unknown, deps: MorphQuestionDeps): { parent: QuestionRecord; milestone: AntiRoteMilestone; siblings: QuestionRecord[] } {
	const r = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
	const questionId = typeof r.questionId === "string" ? r.questionId.trim() : "";
	if (!questionId) throw new QuestionBankError("Specify questionId.", 400);
	const bank = (deps.readBank ?? readBank)();
	const parent = bank.questions.find((q) => q.id === questionId);
	if (!parent) throw new QuestionBankError("Question not found.", 404);
	const milestone = parseMilestone(r.milestone, parent, deps);
	const siblings = bank.questions.filter((q) => q.variantOf === parent.id);
	return { parent, milestone, siblings };
}

export function morphQuestionPreflight(raw: unknown, deps: MorphQuestionDeps = {}): MorphQuestionPreflight {
	const { parent, milestone } = requireParent(raw, deps);
	const contextBody = morphGuidance(parent, milestone);
	return {
		questionId: parent.id,
		milestone,
		inputTokensEst: estimateFullRequestTokens(contextBody, 1_100),
		parentStemPreview: parent.stem.replace(/\s+/g, " ").trim().slice(0, 140),
	};
}

export async function morphQuestion(
	raw: unknown,
	deps: MorphQuestionDeps = {},
	signal?: AbortSignal,
): Promise<MorphQuestionResult> {
	const { parent, milestone, siblings } = requireParent(raw, deps);
	const resolved = await (deps.resolveEngine ?? defaultResolveEngine)();
	if ("error" in resolved) throw new QuestionBankError(resolved.error, 409);

	const contextBody = morphGuidance(parent, milestone);
	const tags = [...new Set([...parent.tags, ANTI_ROTE_TAG, `morph-${milestone}d`])].slice(0, QUESTION_TAGS_MAX);
	const rung = parent.rung ?? 3;
	const existingStems = [parent.stem, ...siblings.map((s) => s.stem)];

	const drafts = await (deps.generateBatch ?? generateQuestionsCommitCheck)({
		input: {
			count: 1,
			kinds: [parent.kind],
			rungMin: rung,
			rungMax: rung,
			difficulty: parent.difficulty,
			title: `Anti-rote variant (${milestone}d)`,
			contextBody,
			topicId: parent.topicId,
			links: parent.links,
			tags,
			existingStems,
			variantOf: parent.id,
			...(parent.wildKind ? { wildMode: { enabled: true as const, subtype: parent.wildKind } } : {}),
		},
		engine: resolved.engine,
		signal,
	});

	const draft = drafts[0];
	if (!draft) throw new QuestionBankError("Could not generate an isomorphic variant.", 500);
	const created = createQuestionsBatch([draft], deps.bankDeps ?? DEFAULT_QUESTION_BANK_DEPS);
	const question = created[0];
	if (!question) throw new QuestionBankError("Could not save the morphed variant.", 500);
	return { question, parentId: parent.id, milestone };
}

const FORBIDDEN = "Question bank requests must come from this app.";

export async function questionMorphResponse(request: Request, deps: MorphQuestionDeps = {}): Promise<Response> {
	if (request.method !== "POST") return wave3MethodNotAllowed();
	const body = await wave3Guard(request, QUESTIONS_HEADER, FORBIDDEN, 8 * 1024);
	if (body instanceof Response) return body;
	const action = body.action === "morph" ? "morph" : "preflight";
	return wave3Attempt(
		`question morph (${action})`,
		() => (action === "morph" ? morphQuestion(body, deps, request.signal) : morphQuestionPreflight(body, deps)),
		action === "morph" ? 201 : 200,
	);
}
