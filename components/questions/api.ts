"use client";
/**
 * Browser transport for the question bank API (fork feature,
 * docs/questions-and-mastery.md). Types mirror src/server/questions/bank.ts;
 * the server barrel is not importable from the browser.
 */
import {
	QUESTIONS_HEADER,
	type AntiRoteMilestone,
	type BankQuestionDraft,
	type BankQuestionKind,
	type ConfidenceBand,
	type MasteryAutopsy,
	type MasteryDirection,
	type MasteryStage,
	type MasteryTransition,
	type MissClass,
	type QuestionAnswer,
	type QuestionAttempt,
	type QuestionBankSettings,
	type QuestionCounts,
	type QuestionDifficulty,
	type QuestionFilter,
	type QuestionGateSpec,
	type QuestionGenerateSource,
	type QuestionJobView,
	type QuestionNotebook,
	type QuestionOutcome,
	type QuestionPreflightExtract,
	type QuestionPreflightGenerate,
	type QuestionRecord,
	type QuestionRun,
	type QuestionRunMode,
	type QuestionRunReport,
	type QuestionSideThread,
	type QuestionSort,
	type QuestionSourceSummary,
	type QuestionStats,
	type QuestionTopic,
	type QuestionWildKind,
	type ReconsolidationTask,
	type SmartNotebookId,
	type TriageSubtype,
} from "@/src/core";

const WRITE_HEADERS = { "Content-Type": "application/json", [QUESTIONS_HEADER]: "1" };

async function readError(res: Response, fallback: string): Promise<string> {
	try {
		const body = (await res.json()) as { error?: unknown };
		if (typeof body?.error === "string" && body.error.trim()) return body.error;
	} catch {
		/* non-JSON body */
	}
	return fallback;
}

async function get<T>(url: string, fallback: string): Promise<T> {
	const res = await fetch(url, { cache: "no-store" });
	if (!res.ok) throw new Error(await readError(res, fallback));
	return (await res.json()) as T;
}

async function write<T>(method: "POST" | "PATCH" | "DELETE", url: string, body: unknown, fallback: string): Promise<T> {
	const res = await fetch(url, { method, headers: WRITE_HEADERS, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
	if (!res.ok) throw new Error(await readError(res, fallback));
	return (await res.json()) as T;
}

const id = (value: string) => encodeURIComponent(value);

export interface QuestionListItem {
	question: QuestionRecord;
	stats: QuestionStats;
	topicPath: string[];
	linkTitles: Record<string, string>;
	roteRisk?: { milestone: AntiRoteMilestone; stabilityDays: number; correctCount: number };
}

export interface QuestionQueryResult {
	items: QuestionListItem[];
	total: number;
	counts: QuestionCounts;
	offset: number;
}

export interface QuestionBankOverview {
	settings: QuestionBankSettings;
	masteryEnabled: boolean;
	ankiEnabled?: boolean;
	totals: { questions: number; archived: number; attempts: number };
	topics: Array<QuestionTopic & { count: number }>;
	notebooks: Array<{ id: string; name: string; count: number; updatedAt: string }>;
	smart: Record<SmartNotebookId, number>;
	tags: Array<{ tag: string; count: number }>;
	runs: Array<{ id: string; mode: QuestionRunMode; title: string; total: number; answered: number; createdAt: string; finishedAt?: string }>;
	/** Checks due after confident misses (absent on older servers). */
	reconsolidation?: ReconsolidationQueueView;
}

export interface ReconsolidationTaskView extends ReconsolidationTask {
	title: string;
	confusedWithTitle?: string;
	hasTwin: boolean;
}

export interface ReconsolidationQueueView {
	tasks: ReconsolidationTaskView[];
	due: number;
	missingTwins: number;
}

export interface QuestionDetail extends QuestionListItem {
	attempts: QuestionAttempt[];
	notebooks: Array<{ id: string; name: string }>;
	ankiStatus?: "queued" | "sent" | "failed" | "removed";
}

export interface QuestionRunView {
	run: QuestionRun;
	questions: QuestionRecord[];
	attempts: Record<string, QuestionAttempt>;
	report: QuestionRunReport | null;
	topicPaths: Record<string, string[]>;
	titles: Record<string, string>;
	/** The bug slugs the learner has named, for the autopsy's chips. */
	bugSlugs?: string[];
	/** Fork, Wave 2: each error hunt's entity stage (docs/deep-rigor.md). */
	stages?: Record<string, MasteryStage>;
}

export interface QuestionAnswerTransition {
	entityKey: string;
	title: string;
	from: MasteryStage;
	to: MasteryStage;
	direction: MasteryDirection;
	reason: MasteryTransition["reason"];
	questionId?: string;
}

export interface AnswerResult {
	attempt?: QuestionAttempt;
	saved?: boolean;
	transitions: QuestionAnswerTransition[];
}

export interface MasteryLinkOption {
	key: string;
	kind: "plan" | "graph" | "topic";
	title: string;
	context?: string;
}

export interface AnswerPayload {
	questionId: string;
	answer: QuestionAnswer;
	selfGrade?: { outcome: QuestionOutcome; missClass?: MissClass };
	confidence?: ConfidenceBand;
	hintsRevealed: number;
	glossaryReveals: number;
	topicRevealed?: boolean;
	elapsedMs: number;
	eliminated?: string[];
}

export type RunRequest =
	| { mode: "drill" | "exam"; filter?: QuestionFilter; sort?: QuestionSort; questionIds?: string[]; startAt?: string; size?: number; timeLimitMinutes?: number; title?: string }
	| { mode: "challenge"; size?: number; deadlineId?: string }
	| { mode: "root_cause"; entityKey: string; size?: number }
	| { mode: "triage"; questionIds?: string[]; entityKeys?: string[]; topicIds?: string[]; chatIds?: string[]; subtypes?: TriageSubtype[]; size?: number; title?: string };

export const fetchQuestionBank = () => get<QuestionBankOverview>("/api/questions", "Could not load the question bank.");

export const queryQuestionsApi = (body: { filter: QuestionFilter; sort: QuestionSort; offset: number; limit: number }) =>
	write<QuestionQueryResult>("POST", "/api/questions/query", body, "Could not load the questions.");

export const fetchQuestionDetail = (questionId: string) => get<QuestionDetail>(`/api/questions/item/${id(questionId)}`, "Could not load the question.");

export const createQuestionApi = (draft: Partial<BankQuestionDraft> | Record<string, unknown>) =>
	write<{ question: QuestionRecord }>("POST", "/api/questions", draft, "Could not save the question.");

export const updateQuestionApi = (questionId: string, patch: Partial<BankQuestionDraft> | Record<string, unknown>) =>
	write<{ question: QuestionRecord }>("PATCH", `/api/questions/item/${id(questionId)}`, patch, "Could not save the question.");

export const deleteQuestionApi = (questionId: string) => write<{ ok: true }>("DELETE", `/api/questions/item/${id(questionId)}`, undefined, "Could not delete the question.");

export const createTopicApi = (body: { name: string; parentId?: string | null }) =>
	write<{ topic: QuestionTopic }>("POST", "/api/questions/topics", body, "Could not create the topic.");

export const updateTopicApi = (topicId: string, body: { name?: string; parentId?: string | null }) =>
	write<{ topic: QuestionTopic }>("PATCH", `/api/questions/topics/${id(topicId)}`, body, "Could not change the topic.");

export const deleteTopicApi = (topicId: string) => write<{ ok: true }>("DELETE", `/api/questions/topics/${id(topicId)}`, undefined, "Could not delete the topic.");

export const createNotebookApi = (body: { name: string; questionIds?: string[]; filter?: QuestionFilter; sort?: QuestionSort }) =>
	write<{ notebook: QuestionNotebook }>("POST", "/api/questions/notebooks", body, "Could not create the notebook.");

export const updateNotebookApi = (notebookId: string, body: { name?: string; questionIds?: string[]; add?: string[]; remove?: string[] }) =>
	write<{ notebook: QuestionNotebook }>("PATCH", `/api/questions/notebooks/${id(notebookId)}`, body, "Could not change the notebook.");

export const deleteNotebookApi = (notebookId: string) => write<{ ok: true }>("DELETE", `/api/questions/notebooks/${id(notebookId)}`, undefined, "Could not delete the notebook.");

export const createRunApi = (body: RunRequest) =>
	write<{ run: QuestionRun | null; gaps: NonNullable<QuestionRun["gaps"]> }>("POST", "/api/questions/runs", body, "Could not start the run.");

export const fetchRun = (runId: string) => get<QuestionRunView>(`/api/questions/runs/${id(runId)}`, "Could not load the run.");

export const answerApi = (runId: string, body: AnswerPayload) =>
	write<AnswerResult>("POST", `/api/questions/runs/${id(runId)}/answer`, body, "Could not save the answer.");

export const finishRunApi = (runId: string) => write<QuestionRunView>("POST", `/api/questions/runs/${id(runId)}/finish`, {}, "Could not finish the run.");

export const gradeOpenApi = (runId: string, body: { questionId: string; selfGrade: { outcome: QuestionOutcome; missClass?: MissClass } }) =>
	write<AnswerResult>("POST", `/api/questions/runs/${id(runId)}/grade`, body, "Could not save the grade.");

export type AutopsyInput = Partial<Pick<MasteryAutopsy, "assumedRule" | "bugSlug" | "confusedWithKey">>;

export const regradeApi = (
	attemptId: string,
	body: { selfGrade: { outcome: QuestionOutcome; missClass?: MissClass } } | { missClass: MissClass | null } | { autopsy: AutopsyInput | null },
) =>
	write<AnswerResult>("PATCH", `/api/questions/attempts/${id(attemptId)}`, body, "Could not change the grade.");

export const fetchQuestionSettingsApi = () =>
	get<{ settings: QuestionBankSettings }>("/api/questions/settings", "Could not load question bank settings.").then((r) => r.settings);

export const saveQuestionSettingsApi = (patch: {
	requireConfidence?: boolean;
	autoCaptureMistakes?: boolean;
	model?: { provider: string; id: string } | null;
	thinkingLevel?: QuestionBankSettings["thinkingLevel"] | null;
}) => write<{ settings: QuestionBankSettings }>("PATCH", "/api/questions/settings", patch, "Could not save the settings.");

export const searchLinksApi = (q: string, options: { topics?: boolean } = {}) =>
	get<{ options: MasteryLinkOption[] }>(`/api/questions/links?q=${encodeURIComponent(q)}${options.topics ? "&topics=1" : ""}`, "Could not search.");

// ─── M3: PDF extraction, Commit & Check generation, jobs, capture & escalation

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

export async function uploadQuestionSourceApi(file: File, signal?: AbortSignal): Promise<QuestionSourceSummary> {
	const form = new FormData();
	form.append("file", file);
	const res = await fetch("/api/questions/sources", {
		method: "POST",
		headers: { [QUESTIONS_HEADER]: "1" },
		body: form,
		signal,
	});
	if (!res.ok) throw new Error(await readError(res, "Could not convert this file."));
	const body = (await res.json()) as { source: QuestionSourceSummary };
	return body.source;
}

export interface ExtractRequestBody {
	sourceId: string;
	pageFrom?: number;
	pageTo?: number;
	chunkBudgetTokens?: number;
	generateCommentary?: boolean;
	sourceLabel?: string;
	board?: string;
	year?: number;
	topicId?: string;
	links?: string[];
	notebookId?: string;
}

export const preflightExtractApi = (body: ExtractRequestBody) =>
	write<{ preflight: QuestionPreflightExtract }>("POST", "/api/questions/extract/preflight", body, "Could not prepare extraction.");

export const startExtractJobApi = (body: ExtractRequestBody) =>
	write<{ job: QuestionJobView }>("POST", "/api/questions/extract", body, "Could not start extraction.");

export async function loadLocalQuestionSourceApi(filePath: string, signal?: AbortSignal): Promise<QuestionSourceSummary> {
	const res = await fetch("/api/questions/extract/local-source", {
		method: "POST",
		headers: WRITE_HEADERS,
		body: JSON.stringify({ filePath }),
		signal,
	});
	if (!res.ok) throw new Error(await readError(res, "Could not load the referenced local PDF."));
	const body = (await res.json()) as { source: QuestionSourceSummary };
	return body.source;
}

export const fetchGenerationSourcesApi = () =>
	get<GenerationSourcesCatalog>("/api/questions/generate/sources", "Could not load courses and propositions.");

export interface GenerateRequestBody {
	source: QuestionGenerateSource;
	count: number;
	kinds: BankQuestionKind[];
	rungMin: number;
	rungMax: number;
	difficulty?: QuestionDifficulty;
	topicId?: string;
	links?: string[];
	notebookId?: string;
	tags?: string[];
	wildMode?: { enabled: true; subtype?: QuestionWildKind };
}

export const preflightGenerateApi = (body: GenerateRequestBody) =>
	write<{ preflight: QuestionPreflightGenerate }>("POST", "/api/questions/generate/preflight", body, "Could not prepare generation.");

export const startGenerateJobApi = (body: GenerateRequestBody) =>
	write<{ job: QuestionJobView }>("POST", "/api/questions/generate", body, "Could not start generation.");

export interface MorphQuestionPreflightResponse {
	questionId: string;
	milestone: AntiRoteMilestone;
	inputTokensEst: number;
	parentStemPreview: string;
}

export interface MorphQuestionResultResponse {
	question: QuestionRecord;
	parentId: string;
	milestone: AntiRoteMilestone;
}

export const preflightMorphQuestionApi = (questionId: string, milestone?: AntiRoteMilestone) =>
	write<MorphQuestionPreflightResponse>(
		"POST",
		"/api/questions/morph",
		{ action: "preflight", questionId, ...(milestone ? { milestone } : {}) },
		"Could not estimate variant morphing.",
	);

export const morphQuestionApi = (questionId: string, milestone?: AntiRoteMilestone) =>
	write<MorphQuestionResultResponse>(
		"POST",
		"/api/questions/morph",
		{ action: "morph", questionId, ...(milestone ? { milestone } : {}) },
		"Could not morph an isomorphic variant.",
	);

export const fetchQuestionJobsApi = () =>
	get<{ jobs: QuestionJobView[] }>("/api/questions/jobs", "Could not load jobs.").then((r) => r.jobs);

export const cancelQuestionJobApi = (jobId: string) =>
	write<{ job: QuestionJobView }>("POST", `/api/questions/jobs/${id(jobId)}/cancel`, {}, "Could not cancel the job.");

export const retryQuestionJobApi = (jobId: string) =>
	write<{ job: QuestionJobView }>("POST", `/api/questions/jobs/${id(jobId)}/retry`, {}, "Could not retry the job.");

export const dismissQuestionJobApi = (jobId: string) =>
	write<{ ok: true }>("DELETE", `/api/questions/jobs/${id(jobId)}`, undefined, "Could not dismiss the job.");

export const fetchCapturedCallsApi = (chatId: string) =>
	get<{ captured: Record<string, string> }>(`/api/questions/capture?chatId=${encodeURIComponent(chatId)}`, "Could not check saved questions.").then((r) => r.captured);

export const captureSessionQuestionApi = (body: { chatId: string; callId: string; topicId?: string; notebookId?: string }) =>
	write<{ question: QuestionRecord; alreadyExisted: boolean }>("POST", "/api/questions/capture", body, "Could not save this question to the bank.");

export const aiGradeOpenApi = (
	runId: string,
	body: {
		questionId: string;
		answerText: string;
		/** Fork, Wave 2: an error hunt's pick and prose (docs/deep-rigor.md). */
		answer?: Extract<QuestionAnswer, { kind: "error_hunt" }>;
		attachments?: string[];
		confidence?: ConfidenceBand;
		hintsRevealed: number;
		glossaryReveals: number;
		topicRevealed?: boolean;
		elapsedMs: number;
	},
) => write<AnswerResult>("POST", `/api/questions/runs/${id(runId)}/ai-grade`, body, "Could not grade with AI.");

export const fetchQuestionSideChatApi = (questionId: string) =>
	get<{ thread: QuestionSideThread }>(`/api/questions/item/${id(questionId)}/side-chat`, "Could not load side conversation.").then((r) => r.thread);

export const clearQuestionSideChatApi = (questionId: string) =>
	write<{ ok: true }>("DELETE", `/api/questions/item/${id(questionId)}/side-chat`, undefined, "Could not clear side conversation.");

export type QuestionSideStreamEvent =
	| { type: "thread"; thread: QuestionSideThread }
	| { type: "text"; text: string }
	| { type: "done"; thread: QuestionSideThread }
	| { type: "error"; error: string };

export async function streamQuestionSideChatApi(
	questionId: string,
	body: { text: string; attachments?: string[]; includeAttempt?: boolean },
	onEvent: (event: QuestionSideStreamEvent) => void,
	signal?: AbortSignal,
): Promise<void> {
	const res = await fetch(`/api/questions/item/${id(questionId)}/side-chat`, {
		method: "POST",
		headers: WRITE_HEADERS,
		body: JSON.stringify(body),
		signal,
	});
	if (!res.ok) throw new Error(await readError(res, "Could not ask right now."));
	const reader = res.body?.getReader();
	if (!reader) return;
	const decoder = new TextDecoder();
	let buf = "";
	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		buf += decoder.decode(value, { stream: true });
		let nl = buf.indexOf("\n");
		while (nl >= 0) {
			const line = buf.slice(0, nl).trim();
			buf = buf.slice(nl + 1);
			if (line) {
				try {
					onEvent(JSON.parse(line) as QuestionSideStreamEvent);
				} catch {
					// ignore partial line
				}
			}
			nl = buf.indexOf("\n");
		}
	}
}

export const sendQuestionToAnkiApi = (questionId: string, body: { missedOptionId?: string } = {}) =>
	write<{ ok: true; cardId: string; status: "queued" | "sent" | "failed" | "removed" }>("POST", `/api/questions/item/${id(questionId)}/anki`, body, "Could not send to Anki.");

export interface PracticeEscalationPayload {
	title: string;
	propositions: Array<{ id: string; name: string; statement: string }>;
	openingPrompt: string;
}

export const buildPracticeEscalationApi = (questionId: string) =>
	write<PracticeEscalationPayload>("POST", `/api/questions/item/${id(questionId)}/practice`, {}, "Could not start practice session.");

export type ExecutionDrillApiResult =
	| { kind: "run"; runId: string; count: number; title: string }
	| { kind: "job"; job: QuestionJobView };

export const startExecutionDrillApi = (body: {
	entityKey: string;
	title?: string;
	gaps?: string[];
	forceGenerate?: boolean;
}) => write<ExecutionDrillApiResult>("POST", "/api/questions/execution-drill", body, "Could not start execution micro-drill.");

export type FluencyDrillApiResult = ExecutionDrillApiResult;

/** A 5-item fluency (automaticity) micro-drill: from the bank at once, or generated. */
export const startFluencyDrillApi = (body: { entityKey: string; title?: string; forceGenerate?: boolean }) =>
	write<FluencyDrillApiResult>("POST", "/api/questions/fluency-drill", body, "Could not start the fluency drill.");

export type TriageSprintApiResult = ExecutionDrillApiResult;

/** A structural triage sprint: from the bank's triage items at once (6 or
 *  more in scope), or a Commit & Check job that writes them. */
export const startTriageSprintApi = (body: {
	entityKeys?: string[];
	topicIds?: string[];
	chatId?: string;
	subtypes?: TriageSubtype[];
	size?: number;
	title?: string;
	forceGenerate?: boolean;
}) => write<TriageSprintApiResult>("POST", "/api/questions/triage-sprint", body, "Could not start the triage sprint.");

export interface MissingTwin {
	taskId: string;
	entityKey: string;
	title: string;
	bugSlug?: string;
	assumedRule?: string;
	originQuestionId?: string;
}

/** A reconsolidation check: one unseen twin per due task (confidence
 *  required). The tasks without a twin come back. */
export const startReconsolidationRunApi = (body: { taskIds?: string[] } = {}) =>
	write<{ run: QuestionRun | null; missingTwins: MissingTwin[] }>("POST", "/api/questions/reconsolidation-run", body, "Could not start the reconsolidation check.");

/** Two structural twins of a confidently missed question (a job). */
export const startReconsolidationTwinApi = (taskId: string) =>
	write<{ job: QuestionJobView }>("POST", "/api/questions/reconsolidation-twin", { taskId }, "Could not generate the twins.");

export type DiscriminationVaccineApiResult =
	| { kind: "run"; runId: string; count: number; title: string }
	| { kind: "job"; job: QuestionJobView; jobs: QuestionJobView[] };

/** A 3-minute discrimination vaccine for a confusable pair: from the bank
 *  at once, or two jobs of contrastive items. */
export const startDiscriminationVaccineApi = (body: { pairId: string; forceGenerate?: boolean }) =>
	write<DiscriminationVaccineApiResult>("POST", "/api/questions/discrimination-vaccine", body, "Could not start the discrimination vaccine.");

/** Generate items that can close an entity's pending mastery gate (3 by default). */
export const startGateGenerateApi = (body: { entityKey: string; title?: string; gateSpec?: QuestionGateSpec; count?: number }) =>
	write<{ job: QuestionJobView }>("POST", "/api/questions/gate-generate", body, "Could not generate questions for this gate.");
