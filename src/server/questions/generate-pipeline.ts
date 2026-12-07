/**
 * Commit & Check AI question generation pipeline (fork feature,
 * docs/questions-and-mastery.md — M3).
 *
 * Three context sources:
 *  - free prompt (study request + optional exam board/style);
 *  - Atlas / course plan nodes (titles, plan goal, symbols, open gaps);
 *  - Knowledge Graph propositions (statements + direct reasoning chains,
 *    preserving joint premises).
 */

import { generateQuestionsCommitCheck } from "../../agent/subagents/question-worker.ts";
import type { PiEngine } from "../../agent/models.ts";
import { chainsForSelection, formatChainLine } from "../../core/chains.ts";
import { graphEntityKey, MASTERY_STAGES, parseEntityKey, planEntityKey, type MasteryStage } from "../../core/mastery/contract.ts";
import { emptyMasteryState } from "../../core/mastery/engine.ts";
import { deriveGateSpec } from "../../core/questions/challenge.ts";
import {
	newQuestionBankId,
	QUESTION_DIFFICULTIES,
	QUESTION_KINDS,
	QUESTION_LINKS_MAX,
	QUESTION_RUNG_MAX,
	QUESTION_RUNG_MIN,
	questionEntityKeys,
	type BankQuestionKind,
	type QuestionDifficulty,
	type QuestionGateSpec,
	type QuestionWildKind,
} from "../../core/questions/contract.ts";
import { isWildEligibleStage, isWildProblemKind } from "../../core/wild-mode/contract.ts";
import { masterySnapshot } from "../mastery/store.ts";
import {
	estimateFullRequestTokens,
	QUESTION_GENERATE_BATCH_MAX,
	QUESTION_GENERATE_COUNT_MAX,
	toQuestionJobView,
	type QuestionGenerateParams,
	type QuestionGenerateSource,
	type QuestionJob,
	type QuestionJobChunk,
	type QuestionJobView,
	type QuestionPreflightGenerate,
} from "../../core/questions/jobs.ts";
import {
	TRIAGE_SPRINT_BANK_MIN,
	TRIAGE_SPRINT_DEFAULT_SIZE,
	TRIAGE_SPRINT_MAX_SIZE,
	TRIAGE_SUBTYPES,
	triageQuestionsInScope,
	type TriageSubtype,
} from "../../core/questions/triage.ts";
import { stores } from "../stores.ts";
import { createQuestionsBatch, createRun, DEFAULT_QUESTION_BANK_DEPS, QuestionBankError, type QuestionBankDeps } from "./bank.ts";
import { questionBankRefusalMessage, resolveQuestionBankEngine } from "./engine.ts";
import { jobControllers } from "./extract-pipeline.ts";
import { mutateQuestionJobs, readBank, readQuestionJobs } from "./store.ts";

export interface GenerationSourcesCatalog {
	courses: Array<{
		chatId: string;
		title: string;
		plans: Array<{
			planId: string;
			title: string;
			nodes: Array<{ id: string; title: string; entityKey: string; stage?: MasteryStage }>;
		}>;
	}>;
	propositions: Array<{ id: string; name: string; statement: string; entityKey: string; stage?: MasteryStage }>;
}

/** Courses/plans/nodes and graph propositions available as generation sources. */
export function listGenerationSources(): GenerationSourcesCatalog {
	const stageByKey = new Map<string, MasteryStage>();
	try {
		for (const [key, state] of masterySnapshot().states) {
			stageByKey.set(key, state.stage);
		}
	} catch {
		/* keep sources usable if mastery snapshot is unavailable */
	}

	const courses: GenerationSourcesCatalog["courses"] = [];
	for (const meta of stores.chatStore.listChats()) {
		const record = stores.chatStore.getChat(meta.id);
		if (!record || record.kind === "practice") continue;
		const plans: GenerationSourcesCatalog["courses"][number]["plans"] = [];
		if (record.atlas && record.atlas.plans.length > 0) {
			for (const plan of record.atlas.plans) {
				if (!plan.tree || plan.tree.nodes.length === 0) continue;
				plans.push({
					planId: plan.id,
					title: plan.title,
					nodes: plan.tree.nodes.map((node) => {
						const entityKey = planEntityKey(record.id, node.id);
						const stage = stageByKey.get(entityKey);
						return { id: node.id, title: node.title, entityKey, ...(stage ? { stage } : {}) };
					}),
				});
			}
		} else if (record.tree && record.tree.nodes.length > 0) {
			plans.push({
				planId: "main",
				title: record.title || "Main plan",
				nodes: record.tree.nodes.map((node) => {
					const entityKey = planEntityKey(record.id, node.id);
					const stage = stageByKey.get(entityKey);
					return { id: node.id, title: node.title, entityKey, ...(stage ? { stage } : {}) };
				}),
			});
		}
		if (plans.length > 0) {
			courses.push({ chatId: record.id, title: record.title || "Untitled course", plans });
		}
	}

	const propositions = stores.graphStore
		.readNodes()
		.map((node) => {
			const entityKey = graphEntityKey(node.id);
			const stage = stageByKey.get(entityKey);
			return {
				id: node.id,
				name: node.name,
				statement: node.statement,
				entityKey,
				...(stage ? { stage } : {}),
			};
		})
		.sort((a, b) => a.name.localeCompare(b.name));

	return { courses, propositions };
}

function parseGenerateInput(raw: unknown): QuestionGenerateParams {
	const r = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
	const rawSource = r.source && typeof r.source === "object" && !Array.isArray(r.source) ? (r.source as Record<string, unknown>) : null;
	if (!rawSource || typeof rawSource.mode !== "string") throw new QuestionBankError("Choose a generation source (prompt, atlas or graph).", 400);

	let source: QuestionGenerateSource;
	if (rawSource.mode === "prompt") {
		const prompt = typeof rawSource.prompt === "string" ? rawSource.prompt.trim() : "";
		if (!prompt || prompt.length > 6_000) throw new QuestionBankError("Describe what to generate (up to 6,000 characters).", 400);
		const style = typeof rawSource.style === "string" && rawSource.style.trim() ? rawSource.style.trim().slice(0, 120) : undefined;
		source = { mode: "prompt", prompt, ...(style ? { style } : {}) };
	} else if (rawSource.mode === "atlas") {
		const chatId = typeof rawSource.chatId === "string" ? rawSource.chatId.trim() : "";
		if (!chatId) throw new QuestionBankError("Select a course.", 400);
		const planId = typeof rawSource.planId === "string" && rawSource.planId.trim() ? rawSource.planId.trim() : undefined;
		const nodeIds = Array.isArray(rawSource.nodeIds)
			? [...new Set(rawSource.nodeIds.filter((n): n is string => typeof n === "string" && n.trim().length > 0))].slice(0, 20)
			: [];
		if (nodeIds.length === 0) throw new QuestionBankError("Select at least one plan node.", 400);
		const focus = typeof rawSource.focus === "string" && rawSource.focus.trim() ? rawSource.focus.trim().slice(0, 500) : undefined;
		source = { mode: "atlas", chatId, ...(planId ? { planId } : {}), nodeIds, ...(focus ? { focus } : {}) };
	} else if (rawSource.mode === "graph") {
		const propositionIds = Array.isArray(rawSource.propositionIds)
			? [...new Set(rawSource.propositionIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0))].slice(0, 25)
			: [];
		if (propositionIds.length === 0) throw new QuestionBankError("Select at least one knowledge-graph proposition.", 400);
		const focus = typeof rawSource.focus === "string" && rawSource.focus.trim() ? rawSource.focus.trim().slice(0, 500) : undefined;
		source = { mode: "graph", propositionIds, ...(focus ? { focus } : {}) };
	} else {
		throw new QuestionBankError("Unknown generation source mode.", 400);
	}

	const rawCount = typeof r.count === "number" && Number.isInteger(r.count) ? r.count : 5;
	const count = Math.max(1, Math.min(QUESTION_GENERATE_COUNT_MAX, rawCount));

	const rawKinds = Array.isArray(r.kinds)
		? [...new Set(r.kinds.filter((k): k is BankQuestionKind => typeof k === "string" && (QUESTION_KINDS as readonly string[]).includes(k)))]
		: [];
	const kinds: BankQuestionKind[] = rawKinds.length > 0 ? rawKinds : ["mcq"];

	const rungMinRaw = typeof r.rungMin === "number" && Number.isInteger(r.rungMin) ? r.rungMin : 2;
	const rungMaxRaw = typeof r.rungMax === "number" && Number.isInteger(r.rungMax) ? r.rungMax : 4;
	const rungMin = Math.max(QUESTION_RUNG_MIN, Math.min(QUESTION_RUNG_MAX, Math.min(rungMinRaw, rungMaxRaw)));
	const rungMax = Math.max(QUESTION_RUNG_MIN, Math.min(QUESTION_RUNG_MAX, Math.max(rungMinRaw, rungMaxRaw)));

	const difficulty = typeof r.difficulty === "string" && (QUESTION_DIFFICULTIES as readonly string[]).includes(r.difficulty)
		? (r.difficulty as QuestionDifficulty)
		: undefined;
	const topicId = typeof r.topicId === "string" && r.topicId.trim() ? r.topicId.trim() : undefined;
	const notebookId = typeof r.notebookId === "string" && r.notebookId.trim() ? r.notebookId.trim() : undefined;
	const explicitLinks = Array.isArray(r.links)
		? [...new Set(r.links.filter((l): l is string => typeof l === "string" && parseEntityKey(l) !== null))].slice(0, QUESTION_LINKS_MAX)
		: [];
	const tags = Array.isArray(r.tags)
		? [...new Set(r.tags.filter((t): t is string => typeof t === "string" && t.trim().length > 0).map((t) => t.trim().slice(0, 40)))].slice(0, 8)
		: [];
	const executionDrill = r.executionDrill === true;
	const fluencyDrill = r.fluencyDrill === true;
	const triageSprint = r.triageSprint === true;
	const reconsolidationTwin = r.reconsolidationTwin === true;
	const discriminationVaccine = r.discriminationVaccine === true;
	let wildMode: { enabled: true; subtype?: QuestionWildKind } | undefined;
	if (r.wildMode && typeof r.wildMode === "object" && !Array.isArray(r.wildMode)) {
		const wm = r.wildMode as Record<string, unknown>;
		if (wm.enabled === true) {
			const subtype = isWildProblemKind(wm.subtype) ? wm.subtype : undefined;
			wildMode = subtype ? { enabled: true, subtype } : { enabled: true };
		}
	}

	if (topicId && !readBank().topics.some((t) => t.id === topicId)) throw new QuestionBankError("Selected topic does not exist.", 400);
	if (notebookId && !readBank().notebooks.some((n) => n.id === notebookId)) throw new QuestionBankError("Selected notebook does not exist.", 400);

	return {
		source,
		count,
		kinds,
		rungMin,
		rungMax,
		...(difficulty ? { difficulty } : {}),
		...(topicId ? { topicId } : {}),
		links: explicitLinks,
		...(notebookId ? { notebookId } : {}),
		tags,
		...(executionDrill ? { executionDrill: true } : {}),
		...(fluencyDrill ? { fluencyDrill: true } : {}),
		...(triageSprint ? { triageSprint: true } : {}),
		...(reconsolidationTwin ? { reconsolidationTwin: true } : {}),
		...(discriminationVaccine ? { discriminationVaccine: true } : {}),
		...(wildMode ? { wildMode } : {}),
	};
}

interface BuiltGenerationContext {
	title: string;
	contextBody: string;
	derivedLinks: string[];
	contextItems: number;
	style?: string;
}

const EXECUTION_DRILL_GUIDANCE = [
	"",
	"EXECUTION PRECISION MICRO-DRILL MODE:",
	"- The learner already understands the concept but is making mechanical execution slips (signs, grouping, exponents, conjugate expansion, decimal shifts).",
	"- Every item MUST be ultra-short (1–2 atomic steps max, solvable in 30–60 seconds) and isolate ONE specific mechanical trap.",
	"- Avoid long word problems, multi-part nested expressions, or heavy reading load.",
	"- In commentary, show explicit block separation and a 5-second sign/magnitude sanity check.",
].join("\n");

const FLUENCY_DRILL_GUIDANCE = [
	"",
	"FLUENCY (AUTOMATICITY) MICRO-DRILL MODE:",
	"- The learner answers this fundamental correctly but slowly; the goal is speed with accuracy (automaticity), not new understanding.",
	"- Every item MUST be atomic (rung 1–2): one quick recognition or manipulation, answerable in 10–25 seconds.",
	"- Zero long text: no word problems, no multi-step derivations, no reading load; short stems and short options.",
	"- In commentary, show the fastest correct route in one line.",
].join("\n");

const TRIAGE_SPRINT_GUIDANCE = [
	"",
	"STRUCTURAL TRIAGE SPRINT MODE (perceptual learning):",
	"- Every item is mcq with `triage`: the learner recognizes the problem's structure in 10–15 seconds WITHOUT solving it. No number crunching, no long derivation.",
	"- Realistic stems from the material's own domain (math, code, clinical cases, law, physics, business…), short enough to read in a few seconds.",
	"- Balance the subtypes across the batch:",
	"  · first_move: which principle governs, which constraint binds, or which first move works — including \"a premise is violated\" or \"the data are insufficient\" as the right option when true.",
	"  · surface_trap: near-twin dressings that call for opposite principles, or different dressings that share one structure (an isomorphism); the learner must see past the surface.",
	"  · dead_end: whether a stated opening move leads to a solution or stalls in a dead end, and why.",
	"- Set `decisionAxis` (principle, constraint, first_step, viability, isomorphism) when it is clear.",
	"- Distractors are the tempting structural misreadings: each keeps its `explanation` and a diagnostic `missClass`, mostly cue, discrimination or structural.",
	"- In commentary, name the structural feature that decides the item in one or two lines.",
].join("\n");

const RECONSOLIDATION_TWIN_GUIDANCE = [
	"",
	"RECONSOLIDATION TWIN MODE (after a confident miss):",
	"- The learner answered a question wrongly while sure of it. Write structural twins of that question: the same deep structure and the same deciding rule, on a new surface (another context, other values, other wording).",
	"- Never reuse or paraphrase the original stem; a twin must stand on its own.",
	"- Make the wrong rule the learner assumed tempting: one option (or the obvious first move) follows it, with an explanation of why it fails and missClass \"structural\".",
	"- In commentary, state the correct rule in one line and contrast it with the wrong one.",
].join("\n");

const DISCRIMINATION_VACCINE_GUIDANCE = [
	"",
	"DISCRIMINATION VACCINE MODE (a confusable pair):",
	"- The learner confuses two ideas. Every item is a minimal pair: a near-twin surface where one deciding feature points to the named idea and not to the other.",
	"- One distractor is the answer the confused idea would give, with its explanation and missClass \"discrimination\".",
	"- Short stems (30–60 seconds each), no long derivations.",
	"- In commentary, name the one feature that tells the two ideas apart.",
].join("\n");

function wildModeGuidance(subtype?: QuestionWildKind): string {
	return [
		"",
		"WILD MODE (ill-structured real-world framing for proficient+ concepts):",
		"- Every item MUST set `wildKind` (one of: `distractors`, `missing_premise`, `rival_tradeoffs`).",
		...(subtype ? [`- Use subtype \`${subtype}\` for every item in this batch.`] : ["- Vary subtypes across the batch unless only 1 item is requested."]),
		"- `distractors`: embed 2–3 plausible, domain-authentic irrelevant givens or metrics that must be ignored; commentary explicitly notes which givens were red herrings.",
		"- `missing_premise`: omit one crucial hypothesis, boundary condition, or datum so the problem cannot be solved cleanly as stated. NEVER silently assume the missing condition in the answer key: the correct answer (and commentary/steps) MUST explicitly demand identifying the missing premise first, then show how the solution depends on it.",
		"- `rival_tradeoffs`: present a scenario where two valid approaches compete on distinct constraints (e.g., latency vs consistency, bias vs variance, rigor vs tractability); the correct answer justifies the choice under the stated constraint and notes when the rival approach wins.",
	].join("\n");
}

/** The title prefix of a drill preset, if any. */
function drillTitlePrefix(params: QuestionGenerateParams): string | null {
	if (params.executionDrill) return "Execution drill";
	if (params.fluencyDrill) return "Fluency drill";
	if (params.triageSprint) return "Triage sprint";
	if (params.reconsolidationTwin) return "Reconsolidation twin";
	if (params.discriminationVaccine) return "Discrimination vaccine";
	if (params.wildMode?.enabled) return "Wild Mode";
	return null;
}

function assertWildModeGate(derivedLinks: readonly string[]): void {
	if (derivedLinks.length === 0) return;
	const snap = masterySnapshot();
	const hasProficient = derivedLinks.some((key) => isWildEligibleStage(snap.states.get(key)?.stage));
	if (!hasProficient) {
		throw new QuestionBankError(
			"Wild Mode unlocks once at least one target concept reaches Proficient.",
			400,
		);
	}
}

/** Resolve the full grounding context for prompt / Atlas / Graph generation. */
function buildGenerationContext(params: QuestionGenerateParams): BuiltGenerationContext {
	const baseSuffix = params.executionDrill
		? EXECUTION_DRILL_GUIDANCE
		: params.fluencyDrill
			? FLUENCY_DRILL_GUIDANCE
			: params.triageSprint
				? TRIAGE_SPRINT_GUIDANCE
				: params.reconsolidationTwin
					? RECONSOLIDATION_TWIN_GUIDANCE
					: params.discriminationVaccine
						? DISCRIMINATION_VACCINE_GUIDANCE
						: "";
	const suffix = params.wildMode?.enabled ? `${baseSuffix}${wildModeGuidance(params.wildMode.subtype)}` : baseSuffix;
	const drillPrefix = drillTitlePrefix(params);
	const src = params.source;
	if (src.mode === "prompt") {
		const shortTitle = src.prompt.replace(/\s+/g, " ").slice(0, 72);
		return {
			title: drillPrefix ? `${drillPrefix}: ${shortTitle}` : shortTitle,
			contextBody: `${src.prompt}${suffix}`,
			derivedLinks: params.links,
			contextItems: 1,
			style: src.style,
		};
	}

	if (src.mode === "atlas") {
		const record = stores.chatStore.getChat(src.chatId);
		if (!record) throw new QuestionBankError("Course session not found.", 404);
		const plan = record.atlas?.plans.find((p) => (src.planId ? p.id === src.planId : p.id === record.atlas?.activePlanId))
			?? record.atlas?.plans.find((p) => p.tree?.nodes.some((n) => src.nodeIds.includes(n.id)));
		const tree = plan?.tree ?? record.tree;
		if (!tree) throw new QuestionBankError("Selected course has no crystallized plan nodes yet.", 400);

		const selectedNodes = tree.nodes.filter((n) => src.nodeIds.includes(n.id));
		if (selectedNodes.length === 0) throw new QuestionBankError("None of the selected plan nodes exist in this course.", 400);

		const lines: string[] = [
			`Course: ${record.title || "Untitled course"}`,
			...(plan ? [`Plan: ${plan.title} (${plan.kind}, depth=${plan.depth})`, `Plan goal: ${plan.goal}`] : []),
			"",
			"Selected plan nodes:",
			...selectedNodes.map((n) => `- [${n.id}] ${n.title}`),
		];
		const edges = tree.edges.filter((e) => src.nodeIds.includes(e.from) || src.nodeIds.includes(e.to));
		if (edges.length > 0) {
			lines.push("", "Dependencies:", ...edges.map((e) => `- ${e.from} --> ${e.to}`));
		}
		if (record.atlas?.symbols && record.atlas.symbols.length > 0) {
			lines.push("", "Agreed course symbols (keep consistent):", ...record.atlas.symbols.map((s) => `- ${s.symbol} = ${s.meaning}`));
		}
		if (src.focus) lines.push("", `Additional focus: ${src.focus}`);

		const derivedLinks = [
			...new Set([
				...params.links,
				...selectedNodes.map((n) => planEntityKey(record.id, n.id)).filter((k) => parseEntityKey(k) !== null),
			]),
		].slice(0, QUESTION_LINKS_MAX);

		return {
			title: drillPrefix
				? `${drillPrefix}: ${selectedNodes[0]?.title ?? plan?.title ?? record.title}`
				: plan
					? `${record.title}: ${plan.title}`
					: record.title || "Course questions",
			contextBody: `${lines.join("\n")}${suffix}`,
			derivedLinks,
			contextItems: selectedNodes.length,
		};
	}

	// Knowledge Graph propositions + immediate reasoning chains (preserving joint premises).
	const allNodes = stores.graphStore.readNodes();
	const byId = new Map(allNodes.map((n) => [n.id, n]));
	const picked = src.propositionIds.map((id) => byId.get(id)).filter((n): n is NonNullable<typeof n> => Boolean(n));
	if (picked.length === 0) throw new QuestionBankError("None of the selected propositions exist in the graph.", 400);

	const allChains = stores.graphStore.readChains();
	const directChains = chainsForSelection(picked, allChains);
	const lines: string[] = [
		"Selected propositions:",
		...picked.map((n) => `- [${n.id}] **${n.name}**: ${n.statement}`),
	];
	if (directChains.length > 0) {
		const nameMap = Object.fromEntries(allNodes.map((n) => [n.id, n]));
		lines.push(
			"",
			"Reasoning chains involving these propositions (preserve all joint premises):",
			...directChains.slice(0, 30).map((c) => `- ${formatChainLine(c, nameMap)}`),
		);
	}
	if (src.focus) lines.push("", `Additional focus: ${src.focus}`);

	const derivedLinks = [
		...new Set([
			...params.links,
			...picked.map((n) => graphEntityKey(n.id)).filter((k) => parseEntityKey(k) !== null),
		]),
	].slice(0, QUESTION_LINKS_MAX);

	return {
		title: drillPrefix
			? `${drillPrefix}: ${picked[0]!.name}`
			: picked.length === 1
				? picked[0]!.name
				: `${picked[0]!.name} + ${picked.length - 1} more`,
		contextBody: `${lines.join("\n")}${suffix}`,
		derivedLinks,
		contextItems: picked.length,
	};
}

function splitBatchCounts(total: number): number[] {
	const out: number[] = [];
	let left = total;
	while (left > 0) {
		const take = Math.min(QUESTION_GENERATE_BATCH_MAX, left);
		out.push(take);
		left -= take;
	}
	return out;
}

export function preflightGenerate(raw: unknown): QuestionPreflightGenerate {
	const params = parseGenerateInput(raw);
	const ctx = buildGenerationContext(params);
	if (params.wildMode?.enabled) assertWildModeGate(ctx.derivedLinks);
	const batches = splitBatchCounts(params.count);
	const perBatchTokens = estimateFullRequestTokens(ctx.contextBody, 1_100);
	return {
		title: ctx.title,
		batchCount: batches.length,
		questionCount: params.count,
		contextItems: ctx.contextItems,
		fullInputTokensEst: perBatchTokens * batches.length,
	};
}

export interface GenerateRunnerDeps {
	resolveEngine?: () => Promise<{ engine: PiEngine } | { error: string }>;
	generateBatch?: typeof generateQuestionsCommitCheck;
	bankDeps?: QuestionBankDeps;
	wait?: boolean;
}

async function defaultResolveEngine(): Promise<{ engine: PiEngine } | { error: string }> {
	const choice = await resolveQuestionBankEngine();
	if ("refusal" in choice) return { error: questionBankRefusalMessage(choice.refusal) };
	return { engine: choice.engine };
}

async function executeGenerateBatches(jobId: string, engine: PiEngine, deps: GenerateRunnerDeps): Promise<void> {
	const controller = new AbortController();
	jobControllers().set(jobId, controller);
	const generator = deps.generateBatch ?? generateQuestionsCommitCheck;
	const bankDeps = deps.bankDeps ?? DEFAULT_QUESTION_BANK_DEPS;

	try {
		const initial = readQuestionJobs().find((j) => j.id === jobId);
		if (!initial || !initial.generate) return;
		const params = initial.generate;
		const ctx = buildGenerationContext(params);

		const pendingIndices = initial.chunks
			.filter((c) => c.status === "pending" || c.status === "failed" || c.status === "cancelled")
			.map((c) => c.index);

		// Run batches sequentially so each later batch sees the stems created by
		// earlier batches (zero duplicate variants across a 15-question job!).
		for (const batchIdx of pendingIndices) {
			if (controller.signal.aborted) break;
			const snap = readQuestionJobs().find((j) => j.id === jobId);
			const chunk = snap?.chunks.find((c) => c.index === batchIdx);
			if (!chunk) continue;

			mutateQuestionJobs((jobs) => {
				const j = jobs.find((item) => item.id === jobId);
				const c = j?.chunks.find((item) => item.index === batchIdx);
				if (j && c) {
					c.status = "running";
					delete c.error;
					j.updatedAt = new Date().toISOString();
				}
			});

			try {
				const existingStems = readBank().questions.map((q) => q.stem);
				const drafts = await generator({
					input: {
						count: chunk.batchCount ?? QUESTION_GENERATE_BATCH_MAX,
						kinds: params.kinds,
						rungMin: params.rungMin,
						rungMax: params.rungMax,
						difficulty: params.difficulty,
						title: ctx.title,
						contextBody: ctx.contextBody,
						style: ctx.style,
						topicId: params.topicId,
						links: ctx.derivedLinks,
						tags: params.tags,
						existingStems,
						...(params.triageSprint ? { triageSprint: true } : {}),
						...(params.wildMode?.enabled ? { wildMode: params.wildMode } : {}),
					},
					engine,
					signal: controller.signal,
				});

				if (controller.signal.aborted) {
					mutateQuestionJobs((jobs) => {
						const j = jobs.find((item) => item.id === jobId);
						const c = j?.chunks.find((item) => item.index === batchIdx);
						if (j && c) { c.status = "cancelled"; j.updatedAt = new Date().toISOString(); }
					});
					break;
				}

				const created = createQuestionsBatch(drafts, bankDeps, { notebookId: params.notebookId });
				mutateQuestionJobs((jobs) => {
					const j = jobs.find((item) => item.id === jobId);
					const c = j?.chunks.find((item) => item.index === batchIdx);
					if (j && c) {
						c.status = "done";
						c.questionIds = created.map((q) => q.id);
						j.totalCreated = j.chunks.reduce((sum, item) => sum + item.questionIds.length, 0);
						j.updatedAt = new Date().toISOString();
					}
				});
			} catch (err) {
				const aborted = controller.signal.aborted || (err instanceof Error && err.name === "AbortError");
				const message = err instanceof Error ? err.message : "Generation batch failed.";
				mutateQuestionJobs((jobs) => {
					const j = jobs.find((item) => item.id === jobId);
					const c = j?.chunks.find((item) => item.index === batchIdx);
					if (j && c) {
						c.status = aborted ? "cancelled" : "failed";
						if (!aborted) c.error = message;
						j.updatedAt = new Date().toISOString();
					}
				});
			}
		}

		const now = new Date().toISOString();
		mutateQuestionJobs((jobs) => {
			const j = jobs.find((item) => item.id === jobId);
			if (!j) return;
			const hasFailed = j.chunks.some((c) => c.status === "failed");
			const hasCancelled = j.chunks.some((c) => c.status === "cancelled");
			const hasDone = j.chunks.some((c) => c.status === "done");
			j.totalCreated = j.chunks.reduce((sum, item) => sum + item.questionIds.length, 0);
			if (controller.signal.aborted || (hasCancelled && !hasFailed)) {
				j.status = "cancelled";
			} else if (hasFailed && hasDone) {
				j.status = "partial";
				j.error = "Some batches failed. You can retry the failed batches.";
			} else if (hasFailed) {
				j.status = "failed";
				j.error = j.chunks.find((c) => c.error)?.error ?? "Generation failed.";
			} else {
				j.status = "done";
				delete j.error;
			}
			j.updatedAt = now;
			j.finishedAt = now;
		});
	} finally {
		jobControllers().delete(jobId);
	}
}

export async function startGenerateJob(raw: unknown, deps: GenerateRunnerDeps = {}): Promise<QuestionJobView> {
	const params = parseGenerateInput(raw);
	const ctx = buildGenerationContext(params);
	if (params.wildMode?.enabled) assertWildModeGate(ctx.derivedLinks);

	const resolved = await (deps.resolveEngine ?? defaultResolveEngine)();
	if ("error" in resolved) throw new QuestionBankError(resolved.error, 409);

	const batchCounts = splitBatchCounts(params.count);
	const perBatchEst = estimateFullRequestTokens(ctx.contextBody, 1_100);
	const now = new Date().toISOString();
	const chunks: QuestionJobChunk[] = batchCounts.map((batchCount, index) => ({
		index,
		label: batchCounts.length === 1 ? `${batchCount} questions` : `Batch ${index + 1}/${batchCounts.length} (${batchCount})`,
		status: "pending",
		questionIds: [],
		inputTokensEst: perBatchEst,
		batchCount,
	}));

	const job: QuestionJob = {
		id: newQuestionBankId("job"),
		kind: "generate",
		title: `Generate: ${ctx.title}`,
		status: "running",
		...(params.topicId ? { topicId: params.topicId } : {}),
		links: ctx.derivedLinks,
		...(params.notebookId ? { notebookId: params.notebookId } : {}),
		generate: { ...params, links: ctx.derivedLinks },
		chunks,
		totalCreated: 0,
		createdAt: now,
		updatedAt: now,
	};

	mutateQuestionJobs((jobs) => {
		jobs.push(job);
	});

	const runPromise = executeGenerateBatches(job.id, resolved.engine, deps);
	if (deps.wait) {
		await runPromise;
		return toQuestionJobView(readQuestionJobs().find((j) => j.id === job.id) ?? job);
	}
	void runPromise.catch((err) => console.error(`[questions/generate ${job.id}] unexpected failure:`, err));
	return toQuestionJobView(job);
}

export async function retryGenerateJob(jobId: string, deps: GenerateRunnerDeps = {}): Promise<QuestionJobView> {
	if (jobControllers().has(jobId)) throw new QuestionBankError("This job is already running.", 409);
	const existing = readQuestionJobs().find((j) => j.id === jobId);
	if (!existing || existing.kind !== "generate") throw new QuestionBankError("Generation job not found.", 404);
	if (!existing.chunks.some((c) => c.status === "failed" || c.status === "cancelled" || c.status === "pending")) {
		throw new QuestionBankError("No failed or cancelled batches to retry.", 400);
	}

	const resolved = await (deps.resolveEngine ?? defaultResolveEngine)();
	if ("error" in resolved) throw new QuestionBankError(resolved.error, 409);

	const now = new Date().toISOString();
	const updated = mutateQuestionJobs((jobs) => {
		const j = jobs.find((item) => item.id === jobId)!;
		j.status = "running";
		delete j.error;
		delete j.finishedAt;
		j.updatedAt = now;
		for (const c of j.chunks) {
			if (c.status === "failed" || c.status === "cancelled") {
				c.status = "pending";
				delete c.error;
			}
		}
		return j;
	});

	const runPromise = executeGenerateBatches(jobId, resolved.engine, deps);
	if (deps.wait) {
		await runPromise;
		return toQuestionJobView(readQuestionJobs().find((j) => j.id === jobId) ?? updated);
	}
	void runPromise.catch((err) => console.error(`[questions/generate ${jobId}] retry failure:`, err));
	return toQuestionJobView(updated);
}

export type ExecutionDrillResult =
	| { kind: "run"; runId: string; count: number; title: string }
	| { kind: "job"; job: QuestionJobView };

/**
 * Hybrid 5-item execution precision micro-drill:
 *  - When `!forceGenerate` and the bank already has ≥ 3 non-archived questions
 *    linked to `entityKey`, starts an immediate 3–5 item drill run (zero AI calls).
 *  - Otherwise starts a focused 5-item `executionDrill` Commit & Check job.
 */
export async function startExecutionDrill(raw: unknown, deps: GenerateRunnerDeps = {}): Promise<ExecutionDrillResult> {
	const r = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
	const entityKey = typeof r.entityKey === "string" ? r.entityKey.trim() : "";
	const parsedKey = parseEntityKey(entityKey);
	if (!parsedKey) throw new QuestionBankError("A valid mastery entityKey is required.", 400);

	const title = typeof r.title === "string" && r.title.trim() ? r.title.trim().slice(0, 120) : entityKey;
	const gaps = Array.isArray(r.gaps)
		? [...new Set(r.gaps.filter((g): g is string => typeof g === "string" && g.trim().length > 0).map((g) => g.trim().slice(0, 40)))].slice(0, 5)
		: [];
	const forceGenerate = r.forceGenerate === true;
	const bankDeps = deps.bankDeps ?? DEFAULT_QUESTION_BANK_DEPS;

	if (!forceGenerate) {
		const bank = readBank();
		const gapSet = new Set(gaps.map((g) => g.toLowerCase()));
		const matching = bank.questions
			.filter((q) => !q.archived && q.links.includes(entityKey))
			.map((q) => {
				const tagSet = new Set(q.tags.map((t) => t.toLowerCase()));
				let score = 0;
				if (tagSet.has("execution-drill")) score += 4;
				if (tagSet.has("session-mistake")) score += 3;
				for (const g of gapSet) if (tagSet.has(g)) score += 2;
				if ((q.rung ?? 3) <= 3) score += 1;
				return { q, score };
			})
			.sort((a, b) => b.score - a.score || b.q.updatedAt.localeCompare(a.q.updatedAt));

		if (matching.length >= 3) {
			const pickedIds = matching.slice(0, 5).map((item) => item.q.id);
			const drillTitle = `Micro-drill · ${title}`;
			const { run } = createRun(
				{
					mode: "drill",
					title: drillTitle,
					questionIds: pickedIds,
					mixedContext: false,
				},
				bankDeps,
			);
			if (run) {
				return { kind: "run", runId: run.id, count: run.questionIds.length, title: run.title };
			}
		}
	}

	const focusParts = [
		`5-minute execution-precision micro-drill for "${title}".`,
		gaps.length > 0 ? `Isolate these exact mechanical traps: ${gaps.join(", ")}.` : "Isolate mechanical execution slips (signs, grouping, exponents, algebraic steps).",
		"Keep every item short (1–2 atomic steps, 30–60s each).",
	];

	const job = await startGenerateJob(
		{
			source: generationSourceForEntity(entityKey, focusParts.join(" ")),
			count: 5,
			kinds: ["mcq", "open"],
			rungMin: 2,
			rungMax: 3,
			links: [entityKey],
			tags: ["execution-drill", ...gaps].slice(0, 8),
			executionDrill: true,
		},
		deps,
	);
	return { kind: "job", job };
}

/**
 * The generation source for one mastery entity: its plan node (when the
 * course still has it), its graph proposition, or a prompt made of `focus`
 * (bank topics, or a node no longer in its course).
 */
export function generationSourceForEntity(entityKey: string, focus: string): QuestionGenerateSource {
	const parsedKey = parseEntityKey(entityKey);
	if (parsedKey?.kind === "plan") {
		const chat = stores.chatStore.getChat(parsedKey.chatId);
		const plan = chat?.atlas?.plans.find((p) => p.tree?.nodes.some((n) => n.id === parsedKey.nodeId));
		const hasTreeNode = Boolean(plan || chat?.tree?.nodes.some((n) => n.id === parsedKey.nodeId));
		if (chat && hasTreeNode) {
			return {
				mode: "atlas",
				chatId: parsedKey.chatId,
				...(plan ? { planId: plan.id } : {}),
				nodeIds: [parsedKey.nodeId],
				focus,
			};
		}
		return { mode: "prompt", prompt: focus };
	}
	if (parsedKey?.kind === "graph") {
		return { mode: "graph", propositionIds: [parsedKey.propositionId], focus };
	}
	return { mode: "prompt", prompt: focus };
}

// ─── fluency micro-drill ────────────────────────────────────────────────────

export type FluencyDrillResult = ExecutionDrillResult;

/** Items a fluency drill takes. */
export const FLUENCY_DRILL_SIZE = 5;
/** Matching bank items needed to drill at once (no model call). */
export const FLUENCY_DRILL_BANK_MIN = 3;

/**
 * Hybrid 5-item fluency (automaticity) micro-drill for a fundamental the
 * learner answers correctly but slowly:
 *  - When `!forceGenerate` and the bank already has ≥ 3 live questions about
 *    `entityKey` that are quick (rung ≤ 2, or tagged `fluency-drill`), starts
 *    a drill of up to 5 of them at once (zero AI calls);
 *  - otherwise starts a 5-item Commit & Check job of atomic rung 1–2
 *    multiple-choice items (`fluencyDrill`, tagged `fluency-drill`).
 */
export async function startFluencyDrill(raw: unknown, deps: GenerateRunnerDeps = {}): Promise<FluencyDrillResult> {
	const r = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
	const entityKey = typeof r.entityKey === "string" ? r.entityKey.trim() : "";
	if (!parseEntityKey(entityKey)) throw new QuestionBankError("A valid mastery entityKey is required.", 400);
	const title = typeof r.title === "string" && r.title.trim() ? r.title.trim().slice(0, 120) : entityKey;
	const forceGenerate = r.forceGenerate === true;
	const bankDeps = deps.bankDeps ?? DEFAULT_QUESTION_BANK_DEPS;

	if (!forceGenerate) {
		const quick = readBank()
			.questions.filter((q) => {
				if (q.archived || !questionEntityKeys(q).includes(entityKey)) return false;
				const tagged = q.tags.some((tag) => tag.toLowerCase() === "fluency-drill");
				return tagged || (typeof q.rung === "number" && q.rung <= 2);
			})
			.map((q) => {
				let score = 0;
				if (q.tags.some((tag) => tag.toLowerCase() === "fluency-drill")) score += 4;
				if (q.kind === "tf" || q.kind === "mcq") score += 2;
				return { q, score };
			})
			.sort((a, b) => b.score - a.score || b.q.updatedAt.localeCompare(a.q.updatedAt) || a.q.id.localeCompare(b.q.id));
		if (quick.length >= FLUENCY_DRILL_BANK_MIN) {
			const { run } = createRun(
				{
					mode: "drill",
					title: `Fluency drill · ${title}`,
					questionIds: quick.slice(0, FLUENCY_DRILL_SIZE).map((item) => item.q.id),
					mixedContext: false,
				},
				bankDeps,
			);
			if (run) return { kind: "run", runId: run.id, count: run.questionIds.length, title: run.title };
		}
	}

	const focus = [
		`Fluency (automaticity) micro-drill for "${title}".`,
		"The learner already answers this correctly but slowly: drill fast, accurate recognition and manipulation of the core idea.",
		"Atomic items only (rung 1–2), each answerable in 10–25 seconds, with no long text.",
	].join(" ");
	const job = await startGenerateJob(
		{
			source: generationSourceForEntity(entityKey, focus),
			count: FLUENCY_DRILL_SIZE,
			kinds: ["mcq"],
			rungMin: 1,
			rungMax: 2,
			links: [entityKey],
			tags: ["fluency-drill"],
			fluencyDrill: true,
		},
		deps,
	);
	return { kind: "job", job };
}

// ─── structural triage sprint ───────────────────────────────────────────────

export type TriageSprintResult = ExecutionDrillResult;

function stringList(value: unknown, max = 50): string[] {
	return Array.isArray(value)
		? [...new Set(value.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim()))].slice(0, max)
		: [];
}

/** The generation source of a sprint's scope, or null when it names none. */
function triageGenerationSource(
	scope: { entityKeys: string[]; topicIds: string[]; chatId?: string },
	focus: string,
): { source: QuestionGenerateSource; links: string[]; topicId?: string } | null {
	const entityKey = scope.entityKeys[0];
	if (entityKey) {
		const parsed = parseEntityKey(entityKey);
		if (parsed?.kind === "topic") return { source: { mode: "prompt", prompt: focus }, links: [], topicId: parsed.topicId };
		return { source: generationSourceForEntity(entityKey, focus), links: [entityKey] };
	}
	const topicId = scope.topicIds[0];
	if (topicId) return { source: { mode: "prompt", prompt: focus }, links: [], topicId };
	if (scope.chatId) {
		const record = stores.chatStore.getChat(scope.chatId);
		const plan = record?.atlas?.plans.find((candidate) => candidate.id === record.atlas?.activePlanId) ?? record?.atlas?.plans.find((candidate) => candidate.tree?.nodes.length);
		const nodes = (plan?.tree ?? record?.tree)?.nodes ?? [];
		if (record && nodes.length > 0) {
			return {
				source: { mode: "atlas", chatId: record.id, ...(plan ? { planId: plan.id } : {}), nodeIds: nodes.slice(0, 20).map((node) => node.id), focus },
				links: [],
			};
		}
	}
	return null;
}

/**
 * A structural triage sprint (questions/triage.ts) over `{ entityKeys?,
 * topicIds?, chatId?, subtypes?, size?, forceGenerate?, title? }`:
 *  - When `!forceGenerate` and the bank already has ≥ 6 live triage items
 *    in scope, starts a `triage` run of up to `size` (15) of them at once,
 *    interleaving concepts and subtypes (zero AI calls);
 *  - otherwise starts a Commit & Check job of `size` triage items
 *    (`triageSprint`, tagged `triage`) about the scope's first entity, topic
 *    or course. A scope is needed to generate.
 */
export async function startTriageSprint(raw: unknown, deps: GenerateRunnerDeps = {}): Promise<TriageSprintResult> {
	const r = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
	const entityKeys = stringList(r.entityKeys).filter((key) => parseEntityKey(key) !== null);
	const topicIds = stringList(r.topicIds);
	const chatId = typeof r.chatId === "string" && r.chatId.trim() ? r.chatId.trim() : undefined;
	const subtypes = stringList(r.subtypes).filter((subtype): subtype is TriageSubtype => (TRIAGE_SUBTYPES as readonly string[]).includes(subtype));
	const size =
		typeof r.size === "number" && Number.isInteger(r.size) ? Math.max(1, Math.min(TRIAGE_SPRINT_MAX_SIZE, r.size)) : TRIAGE_SPRINT_DEFAULT_SIZE;
	const title = typeof r.title === "string" && r.title.trim() ? r.title.trim().slice(0, 120) : undefined;
	const bankDeps = deps.bankDeps ?? DEFAULT_QUESTION_BANK_DEPS;
	const bank = readBank();

	if (r.forceGenerate !== true) {
		const inScope = triageQuestionsInScope({ questions: bank.questions, entityKeys, topicIds, chatIds: chatId ? [chatId] : [], subtypes });
		if (inScope.length >= TRIAGE_SPRINT_BANK_MIN) {
			const { run } = createRun(
				{
					mode: "triage",
					entityKeys,
					topicIds,
					...(chatId ? { chatIds: [chatId] } : {}),
					subtypes,
					size,
					...(title ? { title: `Triage sprint · ${title}` } : {}),
				},
				bankDeps,
			);
			if (run) return { kind: "run", runId: run.id, count: run.questionIds.length, title: run.title };
		}
	}

	const topicName = (topicId: string) => bank.topics.find((topic) => topic.id === topicId)?.name;
	const subject = title ?? (topicIds[0] ? topicName(topicIds[0]) : undefined) ?? entityKeys[0] ?? "the selected material";
	const focus = [
		`Structural triage sprint for "${subject}".`,
		"Items that train recognizing the problem's structure fast (which principle, which trap, which dead end), never solving it.",
		subtypes.length > 0 ? `Subtypes: ${subtypes.join(", ")}.` : "Balance first_move, surface_trap and dead_end items.",
	].join(" ");
	const target = triageGenerationSource({ entityKeys, topicIds, ...(chatId ? { chatId } : {}) }, focus);
	if (!target) throw new QuestionBankError("Not enough triage items yet (6 are needed). Choose a topic, a linked idea or a course to generate them.", 400);
	if (target.topicId && !bank.topics.some((topic) => topic.id === target.topicId)) throw new QuestionBankError("Selected topic does not exist.", 400);
	const job = await startGenerateJob(
		{
			source: target.source,
			count: Math.min(QUESTION_GENERATE_COUNT_MAX, size),
			kinds: ["mcq"],
			rungMin: 2,
			rungMax: 3,
			...(target.topicId ? { topicId: target.topicId } : {}),
			links: target.links,
			tags: ["triage"],
			triageSprint: true,
		},
		deps,
	);
	return { kind: "job", job };
}

// ─── gate-targeted generation ───────────────────────────────────────────────

/** Items gate-targeted generation writes by default. */
export const GATE_GENERATE_DEFAULT_COUNT = 3;
export const GATE_GENERATE_MAX_COUNT = 10;

const GATE_CODES: ReadonlySet<string> = new Set([
	"valid-evidence",
	"evidence-points",
	"distinct-items",
	"transfer-proof",
	"plan-challenge",
	"clean-recent",
	"close-gaps",
	"mixed-spaced-count",
	"mixed-spaced-strong",
	"mixed-spaced-spacing",
	"wait-spacing",
]);

function rungOf(value: unknown): number | undefined {
	return typeof value === "number" && Number.isInteger(value) && value >= QUESTION_RUNG_MIN && value <= QUESTION_RUNG_MAX ? value : undefined;
}

function kindsOf(value: unknown): BankQuestionKind[] {
	return Array.isArray(value)
		? [...new Set(value.filter((k): k is BankQuestionKind => typeof k === "string" && (QUESTION_KINDS as readonly string[]).includes(k)))]
		: [];
}

/** A gate spec sent by the browser, validated; null when absent or malformed. */
export function parseQuestionGateSpec(raw: unknown): QuestionGateSpec | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const r = raw as Record<string, unknown>;
	const nextStage =
		r.nextStage === null ? null : typeof r.nextStage === "string" && (MASTERY_STAGES as readonly string[]).includes(r.nextStage) ? (r.nextStage as MasteryStage) : undefined;
	if (nextStage === undefined) return null;
	const missingCodes = Array.isArray(r.missingCodes)
		? [...new Set(r.missingCodes.filter((code): code is QuestionGateSpec["missingCodes"][number] => typeof code === "string" && GATE_CODES.has(code)))]
		: [];
	const minRung = rungOf(r.minRung);
	const openMinRung = rungOf(r.openMinRung);
	const maxRung = rungOf(r.maxRung);
	const excludeKinds = kindsOf(r.excludeKinds);
	const excludeQuestionIds = Array.isArray(r.excludeQuestionIds)
		? r.excludeQuestionIds.filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 200).slice(0, 200)
		: [];
	return {
		nextStage,
		missingCodes,
		...(minRung !== undefined ? { minRung } : {}),
		...(openMinRung !== undefined ? { openMinRung } : {}),
		...(maxRung !== undefined ? { maxRung } : {}),
		preferredKinds: kindsOf(r.preferredKinds),
		...(excludeKinds.length > 0 ? { excludeKinds } : {}),
		...(excludeQuestionIds.length > 0 ? { excludeQuestionIds } : {}),
	};
}

const GATE_FOCUS: Partial<Record<QuestionGateSpec["missingCodes"][number], string>> = {
	"valid-evidence": "short open or multiple-choice checks of the core idea (not true/false)",
	"evidence-points": "new items that need the idea itself, not recall of a phrase",
	"distinct-items": "items distinct from what was already answered",
	"transfer-proof": "transfer: apply the idea in a new situation (rung 3+), not recall",
	"plan-challenge": "a challenge-level problem (rung 4+) or an open answer with explicit reasoning",
	"mixed-spaced-count": "fresh items distinct from what was already credited",
	"mixed-spaced-strong": "out-of-context application or production (rung 3+), not true/false",
	"mixed-spaced-spacing": "a strong open or rung 4+ application item",
};

/** The generation request that writes items able to close `spec`'s gate. */
export function gateGenerationOf(spec: QuestionGateSpec): { kinds: BankQuestionKind[]; rungMin: number; rungMax: number; focus: string } {
	const excluded = new Set(spec.excludeKinds ?? []);
	const preferred = spec.preferredKinds.filter((kind) => !excluded.has(kind));
	const kinds: BankQuestionKind[] = preferred.length > 0 ? preferred : (["open", "mcq"] as BankQuestionKind[]).filter((kind) => !excluded.has(kind));
	// The stricter floor, so every generated item matches the gate whatever its format.
	const rungMin = spec.minRung ?? QUESTION_RUNG_MIN;
	const rungMax = Math.max(rungMin, Math.min(QUESTION_RUNG_MAX, spec.maxRung ?? rungMin + 1));
	const needs = spec.missingCodes.map((code) => GATE_FOCUS[code]).filter((text): text is string => Boolean(text));
	const goal = spec.nextStage ? `the gate toward ${spec.nextStage}` : "the spaced reaffirmation that keeps a mastered idea stable";
	const focus = [
		`Write items that let the learner pass ${goal}.`,
		needs.length > 0 ? `Needed: ${[...new Set(needs)].join("; ")}.` : "Needed: application of the idea (rung 3+), not true/false.",
		"Do not reveal in the stem which idea applies.",
	].join(" ");
	return { kinds: kinds.length > 0 ? kinds : ["mcq"], rungMin, rungMax, focus };
}

/**
 * One-click generation of items that can close an entity's pending gate
 * (the questions a challenge reported missing): `{ entityKey, title?,
 * gateSpec?, count? }`. Without a spec, it is derived from the ledger. A
 * Commit & Check job of 3 items (tagged `gate-target`), grounded in the
 * entity's plan node, proposition, or a prompt.
 */
export async function startGateGenerate(raw: unknown, deps: GenerateRunnerDeps = {}): Promise<QuestionJobView> {
	const r = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
	const entityKey = typeof r.entityKey === "string" ? r.entityKey.trim() : "";
	if (!parseEntityKey(entityKey)) throw new QuestionBankError("A valid mastery entityKey is required.", 400);
	const title = typeof r.title === "string" && r.title.trim() ? r.title.trim().slice(0, 120) : entityKey;
	const count =
		typeof r.count === "number" && Number.isInteger(r.count) ? Math.max(1, Math.min(GATE_GENERATE_MAX_COUNT, r.count)) : GATE_GENERATE_DEFAULT_COUNT;
	let spec = parseQuestionGateSpec(r.gateSpec);
	if (!spec) {
		const bankDeps = deps.bankDeps ?? DEFAULT_QUESTION_BANK_DEPS;
		const view = bankDeps.masteryView({ sync: true });
		spec = deriveGateSpec(view.states.get(entityKey) ?? emptyMasteryState(entityKey), bankDeps.now(), bankDeps.dayKeyOf());
	}
	const plan = gateGenerationOf(spec);
	return startGenerateJob(
		{
			source: generationSourceForEntity(entityKey, `${plan.focus} Topic: "${title}".`),
			count,
			kinds: plan.kinds,
			rungMin: plan.rungMin,
			rungMax: plan.rungMax,
			links: [entityKey],
			tags: ["gate-target"],
		},
		deps,
	);
}
