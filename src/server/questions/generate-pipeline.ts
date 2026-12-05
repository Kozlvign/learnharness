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
import { graphEntityKey, parseEntityKey, planEntityKey } from "../../core/mastery/contract.ts";
import {
	newQuestionBankId,
	QUESTION_DIFFICULTIES,
	QUESTION_KINDS,
	QUESTION_LINKS_MAX,
	QUESTION_RUNG_MAX,
	QUESTION_RUNG_MIN,
	type BankQuestionKind,
	type QuestionDifficulty,
} from "../../core/questions/contract.ts";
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
			nodes: Array<{ id: string; title: string; entityKey: string }>;
		}>;
	}>;
	propositions: Array<{ id: string; name: string; statement: string; entityKey: string }>;
}

/** Courses/plans/nodes and graph propositions available as generation sources. */
export function listGenerationSources(): GenerationSourcesCatalog {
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
					nodes: plan.tree.nodes.map((node) => ({
						id: node.id,
						title: node.title,
						entityKey: planEntityKey(record.id, node.id),
					})),
				});
			}
		} else if (record.tree && record.tree.nodes.length > 0) {
			plans.push({
				planId: "main",
				title: record.title || "Main plan",
				nodes: record.tree.nodes.map((node) => ({
					id: node.id,
					title: node.title,
					entityKey: planEntityKey(record.id, node.id),
				})),
			});
		}
		if (plans.length > 0) {
			courses.push({ chatId: record.id, title: record.title || "Untitled course", plans });
		}
	}

	const propositions = stores.graphStore
		.readNodes()
		.map((node) => ({
			id: node.id,
			name: node.name,
			statement: node.statement,
			entityKey: graphEntityKey(node.id),
		}))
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

/** Resolve the full grounding context for prompt / Atlas / Graph generation. */
function buildGenerationContext(params: QuestionGenerateParams): BuiltGenerationContext {
	const suffix = params.executionDrill ? EXECUTION_DRILL_GUIDANCE : "";
	const src = params.source;
	if (src.mode === "prompt") {
		const shortTitle = src.prompt.replace(/\s+/g, " ").slice(0, 72);
		return {
			title: params.executionDrill ? `Execution drill: ${shortTitle}` : shortTitle,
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
			title: params.executionDrill
				? `Execution drill: ${selectedNodes[0]?.title ?? plan?.title ?? record.title}`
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
		title: params.executionDrill
			? `Execution drill: ${picked[0]!.name}`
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

	let source: QuestionGenerateSource;
	if (parsedKey.kind === "plan") {
		const chat = stores.chatStore.getChat(parsedKey.chatId);
		const plan = chat?.atlas?.plans.find((p) => p.tree?.nodes.some((n) => n.id === parsedKey.nodeId));
		const hasTreeNode = Boolean(plan || chat?.tree?.nodes.some((n) => n.id === parsedKey.nodeId));
		if (chat && hasTreeNode) {
			source = {
				mode: "atlas",
				chatId: parsedKey.chatId,
				...(plan ? { planId: plan.id } : {}),
				nodeIds: [parsedKey.nodeId],
				focus: focusParts.join(" "),
			};
		} else {
			source = {
				mode: "prompt",
				prompt: focusParts.join(" "),
			};
		}
	} else if (parsedKey.kind === "graph") {
		source = {
			mode: "graph",
			propositionIds: [parsedKey.propositionId],
			focus: focusParts.join(" "),
		};
	} else {
		source = {
			mode: "prompt",
			prompt: focusParts.join(" "),
		};
	}

	const job = await startGenerateJob(
		{
			source,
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
