/**
 * The question bank API (fork feature, docs/questions-and-mastery.md):
 *
 *   GET    /api/questions                       the bank: topics, notebooks,
 *                                               smart notebooks, tags, runs
 *   POST   /api/questions                       create a question
 *   POST   /api/questions/query                 { filter, sort, offset, limit }
 *   GET    /api/questions/item/<id>             a question with its answers
 *   PATCH  /api/questions/item/<id>             change it (fields replace)
 *   DELETE /api/questions/item/<id>
 *   POST   /api/questions/topics                { name, parentId? }
 *   PATCH  /api/questions/topics/<id>           { name?, parentId? }
 *   DELETE /api/questions/topics/<id>           subtopics and questions move up
 *   POST   /api/questions/notebooks             { name, questionIds? } or
 *                                               { name, filter, sort? }: what
 *                                               matches now
 *   PATCH  /api/questions/notebooks/<id>        { name?, questionIds?, add?, remove? }
 *   DELETE /api/questions/notebooks/<id>
 *   POST   /api/questions/runs                  start a run (bank.ts createRun)
 *   GET    /api/questions/runs/<id>             the run, its answers, its report
 *   POST   /api/questions/runs/<id>/answer      answer one question
 *   POST   /api/questions/runs/<id>/finish      finish (an exam is graded now)
 *   POST   /api/questions/runs/<id>/grade       { questionId, selfGrade }: an open
 *                                               exam answer, after the exam
 *   PATCH  /api/questions/attempts/<id>         { selfGrade } | { missClass } | { autopsy }
 *   POST   /api/questions/reconsolidation-run   { taskIds? }: a twin per due task
 *   POST   /api/questions/reconsolidation-twin  { taskId }: a 2-twin job
 *   POST   /api/questions/discrimination-vaccine { pairId } | { entityA, entityB }
 *   GET    /api/questions/settings
 *   PATCH  /api/questions/settings             { requireConfidence? }
 *   GET    /api/questions/links?q=[&topics=1]   plan nodes and propositions to link
 *                                               (and bank topics, when asked)
 *
 * Writes need the same-origin rule and the `x-learnharness-questions`
 * header. Errors carry `{ error }`.
 */

import { isQuestionId, QUESTIONS_HEADER } from "../../core/questions/contract.ts";
import { ankiSettings } from "../anki/store.ts";
import { subscriptionRequestOrigin } from "../web-subscription-http.ts";
import {
	answerInRun,
	bankOverview,
	createNotebook,
	createQuestion,
	createRun,
	createTopic,
	DEFAULT_QUESTION_BANK_DEPS,
	deleteNotebook,
	deleteQuestion,
	deleteTopic,
	finishRun,
	gradeOpenAnswer,
	queryQuestions,
	questionDetail,
	QuestionBankError,
	regradeAttempt,
	runView,
	searchLinkTargets,
	updateNotebook,
	updateQuestion,
	updateTopic,
	type QuestionBankDeps,
} from "./bank.ts";
import { questionAnkiStatus, sendQuestionToAnki } from "./anki.ts";
import { capturedCallsForChat, captureQuestionFromSession } from "./capture.ts";
import {
	aiGradeOpenAnswer,
	askQuestionSideChat,
	buildPracticeEscalation,
	deleteQuestionSideChat,
	getQuestionSideChat,
} from "./escalate.ts";
import {
	cancelQuestionJob,
	dismissQuestionJob,
	listQuestionJobs,
	preflightExtract,
	prepareLocalSource,
	prepareSourceUpload,
	retryExtractJob,
	startExtractJob,
} from "./extract-pipeline.ts";
import {
	listGenerationSources,
	preflightGenerate,
	retryGenerateJob,
	startExecutionDrill,
	startFluencyDrill,
	startGateGenerate,
	startGenerateJob,
	startTriageSprint,
} from "./generate-pipeline.ts";
import { readQuestionBankSettings, readQuestionJobs, saveQuestionBankSettings } from "./store.ts";
import { knownBugSlugs, reconsolidationQueue, startDiscriminationVaccine, startReconsolidationRun, startReconsolidationTwin } from "./reconsolidation.ts";

/** The queue for the bank's banner; never fails the bank's read. */
function queueOf(deps: QuestionBankDeps): ReturnType<typeof reconsolidationQueue> {
	try {
		return reconsolidationQueue(deps);
	} catch (err) {
		console.error("[questions] could not read the reconsolidation queue:", err);
		return { tasks: [], due: 0, missingTwins: 0 };
	}
}

const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
/** A question with its solution, steps and commentary fits well inside. */
const MAX_JSON = 512 * 1024;

function sameOrigin(request: Request): boolean {
	const origin = subscriptionRequestOrigin(request);
	if (!origin || request.headers.get("sec-fetch-site") === "cross-site") return false;
	const supplied = request.headers.get("origin");
	return request.method === "GET" ? !supplied || supplied === origin : supplied === origin && request.headers.get(QUESTIONS_HEADER) === "1";
}

function json(body: unknown, status = 200): Response {
	return Response.json(body, { status, headers: HEADERS });
}

function error(message: string, status: number): Response {
	return json({ error: message }, status);
}

function forbidden(): Response {
	return error("The question bank requires a same-origin LearnHarness request.", 403);
}

async function readBody(request: Request): Promise<Record<string, unknown> | Response> {
	const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
	if (Number(request.headers.get("content-length")) > MAX_JSON) return error("Request too large.", 413);
	const text = await request.text().catch(() => null);
	if (text === null) return error("Expected JSON.", 400);
	if (text.trim() === "") return {};
	if (type !== "application/json") return error("Expected JSON.", 415);
	if (Buffer.byteLength(text, "utf8") > MAX_JSON) return error("Request too large.", 413);
	try {
		const value = JSON.parse(text) as unknown;
		return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : error("Expected a JSON object.", 400);
	} catch {
		return error("Expected JSON.", 400);
	}
}

/** Run an operation, mapping the bank's refusals to their status. */
function attempt(operation: () => unknown, status = 200): Response {
	try {
		return json(operation(), status);
	} catch (err) {
		if (err instanceof QuestionBankError) return error(err.message, err.status);
		console.error("[questions] request failed:", err);
		return error("The question bank could not complete the request.", 500);
	}
}

async function attemptAsync(operation: () => Promise<unknown>, status = 200): Promise<Response> {
	try {
		const value = await operation();
		return value instanceof Response ? value : json(value, status);
	} catch (err) {
		if (err instanceof QuestionBankError) return error(err.message, err.status);
		console.error("[questions] request failed:", err);
		return error("The question bank could not complete the request.", 500);
	}
}

function methodNotAllowed(): Response {
	return error("Method not allowed.", 405);
}

export function createQuestionsHttp(overrides: Partial<QuestionBankDeps> = {}) {
	const deps: QuestionBankDeps = { ...DEFAULT_QUESTION_BANK_DEPS, ...overrides };

	/** Same-origin, a valid id, then the body for writes. */
	const guard = async (request: Request, id?: string): Promise<Record<string, unknown> | Response> => {
		if (!sameOrigin(request)) return forbidden();
		if (id !== undefined && !isQuestionId(id)) return error("Not found.", 404);
		if (request.method === "GET" || request.method === "DELETE") return {};
		return readBody(request);
	};

	return {
		/** GET (the bank) / POST (create a question) /api/questions. */
		async rootResponse(request: Request): Promise<Response> {
			const body = await guard(request);
			if (body instanceof Response) return body;
			if (request.method === "GET") return attempt(() => ({ ...bankOverview(deps), reconsolidation: queueOf(deps), ankiEnabled: ankiSettings().enabled }));
			if (request.method === "POST") return attempt(() => ({ question: createQuestion(body, deps) }), 201);
			return methodNotAllowed();
		},

		/** POST /api/questions/query. */
		async queryResponse(request: Request): Promise<Response> {
			const body = await guard(request);
			if (body instanceof Response) return body;
			return attempt(() => queryQuestions(body, deps));
		},

		/** GET / PATCH / DELETE /api/questions/item/<id>. */
		async itemResponse(request: Request, id: string): Promise<Response> {
			const body = await guard(request, id);
			if (body instanceof Response) return body;
			if (request.method === "GET") {
				return attempt(() => {
					const detail = questionDetail(id, deps);
					const ankiStatus = questionAnkiStatus(detail.question);
					return { ...detail, ...(ankiStatus ? { ankiStatus } : {}) };
				});
			}
			if (request.method === "PATCH") return attempt(() => ({ question: updateQuestion(id, body, deps) }));
			if (request.method === "DELETE") return attempt(() => (deleteQuestion(id), { ok: true }));
			return methodNotAllowed();
		},

		/** POST /api/questions/topics. */
		async topicsResponse(request: Request): Promise<Response> {
			const body = await guard(request);
			if (body instanceof Response) return body;
			return attempt(() => ({ topic: createTopic(body, deps) }), 201);
		},

		/** PATCH / DELETE /api/questions/topics/<id>. */
		async topicResponse(request: Request, id: string): Promise<Response> {
			const body = await guard(request, id);
			if (body instanceof Response) return body;
			if (request.method === "PATCH") return attempt(() => ({ topic: updateTopic(id, body, deps) }));
			if (request.method === "DELETE") return attempt(() => (deleteTopic(id, deps), { ok: true }));
			return methodNotAllowed();
		},

		/** POST /api/questions/notebooks. */
		async notebooksResponse(request: Request): Promise<Response> {
			const body = await guard(request);
			if (body instanceof Response) return body;
			return attempt(() => ({ notebook: createNotebook(body, deps) }), 201);
		},

		/** PATCH / DELETE /api/questions/notebooks/<id>. */
		async notebookResponse(request: Request, id: string): Promise<Response> {
			const body = await guard(request, id);
			if (body instanceof Response) return body;
			if (request.method === "PATCH") return attempt(() => ({ notebook: updateNotebook(id, body, deps) }));
			if (request.method === "DELETE") return attempt(() => (deleteNotebook(id), { ok: true }));
			return methodNotAllowed();
		},

		/** POST /api/questions/runs. */
		async runsResponse(request: Request): Promise<Response> {
			const body = await guard(request);
			if (body instanceof Response) return body;
			return attempt(() => createRun(body, deps));
		},

		/** GET /api/questions/runs/<id>. */
		async runResponse(request: Request, id: string): Promise<Response> {
			const body = await guard(request, id);
			if (body instanceof Response) return body;
			return attempt(() => ({ ...runView(id, deps), bugSlugs: knownBugSlugs(deps) }));
		},

		/** POST /api/questions/runs/<id>/answer. */
		async answerResponse(request: Request, id: string): Promise<Response> {
			const body = await guard(request, id);
			if (body instanceof Response) return body;
			return attempt(() => answerInRun(id, body, deps));
		},

		/** POST /api/questions/runs/<id>/finish. */
		async finishResponse(request: Request, id: string): Promise<Response> {
			const body = await guard(request, id);
			if (body instanceof Response) return body;
			return attempt(() => finishRun(id, deps));
		},

		/** POST /api/questions/runs/<id>/grade. */
		async gradeResponse(request: Request, id: string): Promise<Response> {
			const body = await guard(request, id);
			if (body instanceof Response) return body;
			return attempt(() => gradeOpenAnswer(id, body, deps));
		},

		/** PATCH /api/questions/attempts/<id>. */
		async attemptResponse(request: Request, id: string): Promise<Response> {
			const body = await guard(request, id);
			if (body instanceof Response) return body;
			return attempt(() => regradeAttempt(id, body, deps));
		},

		/** GET / PATCH /api/questions/settings. */
		async settingsResponse(request: Request): Promise<Response> {
			const body = await guard(request);
			if (body instanceof Response) return body;
			if (request.method === "GET") return json({ settings: readQuestionBankSettings() });
			if (body.requireConfidence !== undefined && typeof body.requireConfidence !== "boolean") return error("requireConfidence must be a boolean.", 400);
			if (body.autoCaptureMistakes !== undefined && typeof body.autoCaptureMistakes !== "boolean") return error("autoCaptureMistakes must be a boolean.", 400);
			const current = readQuestionBankSettings();
			const merged: Record<string, unknown> = { ...current, ...body };
			if (body.model === null) delete merged.model;
			if (body.thinkingLevel === null) delete merged.thinkingLevel;
			return attempt(() => ({ settings: saveQuestionBankSettings(merged) }));
		},

		/** GET /api/questions/links?q=. */
		async linksResponse(request: Request): Promise<Response> {
			const body = await guard(request);
			if (body instanceof Response) return body;
			const params = new URL(request.url).searchParams;
			const q = (params.get("q") ?? "").slice(0, 200);
			return attempt(() => ({ options: searchLinkTargets(q, deps, 30, { topics: params.get("topics") === "1" }) }));
		},

		/** POST /api/questions/sources (multipart file upload → converted source). */
		async sourcesResponse(request: Request): Promise<Response> {
			if (!sameOrigin(request)) return forbidden();
			if (request.method !== "POST") return methodNotAllowed();
			return attemptAsync(async () => ({ source: await prepareSourceUpload(request, request.signal) }), 201);
		},

		/** POST /api/questions/extract/local-source (convert/reuse a local PDF referenced by a chat). */
		async localSourceResponse(request: Request): Promise<Response> {
			const body = await guard(request);
			if (body instanceof Response) return body;
			const filePath = typeof body.filePath === "string" ? body.filePath : "";
			return attemptAsync(async () => ({ source: await prepareLocalSource(filePath, request.signal) }), 201);
		},

		/** POST /api/questions/extract/preflight. */
		async extractPreflightResponse(request: Request): Promise<Response> {
			const body = await guard(request);
			if (body instanceof Response) return body;
			return attempt(() => ({ preflight: preflightExtract(body) }));
		},

		/** POST /api/questions/extract. */
		async extractResponse(request: Request): Promise<Response> {
			const body = await guard(request);
			if (body instanceof Response) return body;
			return attemptAsync(async () => ({ job: await startExtractJob(body, { bankDeps: deps }) }), 202);
		},

		/** GET /api/questions/generate/sources. */
		async generateSourcesResponse(request: Request): Promise<Response> {
			const body = await guard(request);
			if (body instanceof Response) return body;
			return attempt(() => listGenerationSources());
		},

		/** POST /api/questions/generate/preflight. */
		async generatePreflightResponse(request: Request): Promise<Response> {
			const body = await guard(request);
			if (body instanceof Response) return body;
			return attempt(() => ({ preflight: preflightGenerate(body) }));
		},

		/** POST /api/questions/generate. */
		async generateResponse(request: Request): Promise<Response> {
			const body = await guard(request);
			if (body instanceof Response) return body;
			return attemptAsync(async () => ({ job: await startGenerateJob(body, { bankDeps: deps }) }), 202);
		},

		/** POST /api/questions/execution-drill (hybrid: instant drill run or 5-item execution-drill job). */
		async executionDrillResponse(request: Request): Promise<Response> {
			const body = await guard(request);
			if (body instanceof Response) return body;
			return attemptAsync(async () => {
				const result = await startExecutionDrill(body, { bankDeps: deps });
				return json(result, result.kind === "run" ? 201 : 202);
			});
		},

		/** POST /api/questions/fluency-drill (hybrid: instant drill run or 5-item fluency-drill job). */
		async fluencyDrillResponse(request: Request): Promise<Response> {
			const body = await guard(request);
			if (body instanceof Response) return body;
			return attemptAsync(async () => {
				const result = await startFluencyDrill(body, { bankDeps: deps });
				return json(result, result.kind === "run" ? 201 : 202);
			});
		},

		/** POST /api/questions/triage-sprint (hybrid: instant triage run or a Commit & Check job of triage items). */
		async triageSprintResponse(request: Request): Promise<Response> {
			const body = await guard(request);
			if (body instanceof Response) return body;
			return attemptAsync(async () => {
				const result = await startTriageSprint(body, { bankDeps: deps });
				return json(result, result.kind === "run" ? 201 : 202);
			});
		},

		/** POST /api/questions/reconsolidation-run (a twin per due task; the tasks with none come back). */
		async reconsolidationRunResponse(request: Request): Promise<Response> {
			const body = await guard(request);
			if (body instanceof Response) return body;
			return attemptAsync(async () => {
				const result = startReconsolidationRun(body, deps);
				return json(result, result.run ? 201 : 200);
			});
		},

		/** POST /api/questions/reconsolidation-twin (2 structural twins, on the learner's click). */
		async reconsolidationTwinResponse(request: Request): Promise<Response> {
			const body = await guard(request);
			if (body instanceof Response) return body;
			return attemptAsync(async () => ({ job: await startReconsolidationTwin(body, { bankDeps: deps }) }), 202);
		},

		/** POST /api/questions/discrimination-vaccine (hybrid: instant run or contrastive jobs). */
		async discriminationVaccineResponse(request: Request): Promise<Response> {
			const body = await guard(request);
			if (body instanceof Response) return body;
			return attemptAsync(async () => {
				const result = await startDiscriminationVaccine(body, { bankDeps: deps });
				return json(result, result.kind === "run" ? 201 : 202);
			});
		},

		/** POST /api/questions/gate-generate (items that can close an entity's pending gate). */
		async gateGenerateResponse(request: Request): Promise<Response> {
			const body = await guard(request);
			if (body instanceof Response) return body;
			return attemptAsync(async () => ({ job: await startGateGenerate(body, { bankDeps: deps }) }), 202);
		},

		/** GET /api/questions/jobs. */
		async jobsResponse(request: Request): Promise<Response> {
			const body = await guard(request);
			if (body instanceof Response) return body;
			return attempt(() => ({ jobs: listQuestionJobs() }));
		},

		/** DELETE /api/questions/jobs/<id>. */
		async jobResponse(request: Request, id: string): Promise<Response> {
			const body = await guard(request, id);
			if (body instanceof Response) return body;
			if (request.method === "DELETE") return attempt(() => (dismissQuestionJob(id), { ok: true }));
			return methodNotAllowed();
		},

		/** POST /api/questions/jobs/<id>/cancel. */
		async jobCancelResponse(request: Request, id: string): Promise<Response> {
			const body = await guard(request, id);
			if (body instanceof Response) return body;
			return attempt(() => ({ job: cancelQuestionJob(id) }));
		},

		/** POST /api/questions/jobs/<id>/retry. */
		async jobRetryResponse(request: Request, id: string): Promise<Response> {
			const body = await guard(request, id);
			if (body instanceof Response) return body;
			const target = readQuestionJobs().find((j) => j.id === id);
			if (!target) return error("No such job.", 404);
			return attemptAsync(
				async () => ({
					job: target.kind === "extract"
						? await retryExtractJob(id, { bankDeps: deps })
						: await retryGenerateJob(id, { bankDeps: deps }),
				}),
				202,
			);
		},

		/** GET / POST /api/questions/capture. */
		async captureResponse(request: Request): Promise<Response> {
			const body = await guard(request);
			if (body instanceof Response) return body;
			if (request.method === "GET") {
				const chatId = new URL(request.url).searchParams.get("chatId") ?? "";
				if (!chatId) return error("chatId is required.", 400);
				return attempt(() => ({ captured: capturedCallsForChat(chatId) }));
			}
			if (request.method === "POST") {
				const chatId = typeof body.chatId === "string" ? body.chatId.trim() : "";
				const callId = typeof body.callId === "string" ? body.callId.trim() : "";
				const topicId = typeof body.topicId === "string" && body.topicId.trim() ? body.topicId.trim() : undefined;
				const notebookId = typeof body.notebookId === "string" && body.notebookId.trim() ? body.notebookId.trim() : undefined;
				if (!chatId || !callId) return error("chatId and callId are required.", 400);
				return attempt(() => captureQuestionFromSession({ chatId, callId, topicId, notebookId }, deps), 201);
			}
			return methodNotAllowed();
		},

		/** POST /api/questions/runs/<id>/ai-grade. */
		async aiGradeResponse(request: Request, id: string): Promise<Response> {
			const body = await guard(request, id);
			if (body instanceof Response) return body;
			return attemptAsync(() => aiGradeOpenAnswer(id, body, { bankDeps: deps }));
		},

		/** GET / POST / DELETE /api/questions/item/<id>/side-chat. */
		async itemSideChatResponse(request: Request, id: string): Promise<Response> {
			const body = await guard(request, id);
			if (body instanceof Response) return body;
			if (request.method === "GET") return attempt(() => ({ thread: getQuestionSideChat(id) }));
			if (request.method === "DELETE") return attempt(() => (deleteQuestionSideChat(id), { ok: true }));
			if (request.method === "POST") return attemptAsync(() => askQuestionSideChat(id, body, request.signal));
			return methodNotAllowed();
		},

		/** POST /api/questions/item/<id>/anki. */
		async itemAnkiResponse(request: Request, id: string): Promise<Response> {
			const body = await guard(request, id);
			if (body instanceof Response) return body;
			const missedOptionId = typeof body.missedOptionId === "string" ? body.missedOptionId : undefined;
			const outcome = await sendQuestionToAnki(id, { missedOptionId });
			return outcome.ok ? json(outcome) : error(outcome.error, outcome.status);
		},

		/** POST /api/questions/item/<id>/practice. */
		async itemPracticeResponse(request: Request, id: string): Promise<Response> {
			const body = await guard(request, id);
			if (body instanceof Response) return body;
			return attempt(() => buildPracticeEscalation(id));
		},
	};
}

const http = createQuestionsHttp();
export const questionsRootResponse = http.rootResponse;
export const questionsQueryResponse = http.queryResponse;
export const questionsItemResponse = http.itemResponse;
export const questionsTopicsResponse = http.topicsResponse;
export const questionsTopicResponse = http.topicResponse;
export const questionsNotebooksResponse = http.notebooksResponse;
export const questionsNotebookResponse = http.notebookResponse;
export const questionsRunsResponse = http.runsResponse;
export const questionsRunResponse = http.runResponse;
export const questionsAnswerResponse = http.answerResponse;
export const questionsFinishResponse = http.finishResponse;
export const questionsGradeResponse = http.gradeResponse;
export const questionsAttemptResponse = http.attemptResponse;
export const questionsSettingsResponse = http.settingsResponse;
export const questionsLinksResponse = http.linksResponse;
export const questionsSourcesResponse = http.sourcesResponse;
export const questionsLocalSourceResponse = http.localSourceResponse;
export const questionsExtractPreflightResponse = http.extractPreflightResponse;
export const questionsExtractResponse = http.extractResponse;
export const questionsGenerateSourcesResponse = http.generateSourcesResponse;
export const questionsGeneratePreflightResponse = http.generatePreflightResponse;
export const questionsGenerateResponse = http.generateResponse;
export const questionsExecutionDrillResponse = http.executionDrillResponse;
export const questionsFluencyDrillResponse = http.fluencyDrillResponse;
export const questionsTriageSprintResponse = http.triageSprintResponse;
export const questionsReconsolidationRunResponse = http.reconsolidationRunResponse;
export const questionsReconsolidationTwinResponse = http.reconsolidationTwinResponse;
export const questionsDiscriminationVaccineResponse = http.discriminationVaccineResponse;
export const questionsGateGenerateResponse = http.gateGenerateResponse;
export const questionsJobsResponse = http.jobsResponse;
export const questionsJobResponse = http.jobResponse;
export const questionsJobCancelResponse = http.jobCancelResponse;
export const questionsJobRetryResponse = http.jobRetryResponse;
export const questionsCaptureResponse = http.captureResponse;
export const questionsAiGradeResponse = http.aiGradeResponse;
export const questionsItemSideChatResponse = http.itemSideChatResponse;
export const questionsItemAnkiResponse = http.itemAnkiResponse;
export const questionsItemPracticeResponse = http.itemPracticeResponse;
