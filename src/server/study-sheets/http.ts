/**
 * The study sheets API (fork feature, docs/study-sheets.md):
 *
 *   GET  /api/study-sheets                     every proposition's status + the queue
 *   POST /api/study-sheets/generate-missing    queue every node without a ready sheet
 *   GET  /api/study-sheets/<id>                one node's sheet, notes and materials
 *   POST /api/study-sheets/<id>/generate       { force?, instruction? }: queue it first
 *   PUT  /api/study-sheets/<id>/note           { text }: the learner's notes
 *   GET  /api/study-sheets/settings            the model override
 *   PUT  /api/study-sheets/settings            { model?, thinkingLevel? }
 *
 * Writes need the same-origin rule and the `x-learnharness-study-sheets`
 * header the other fork controls use. Errors carry `{ error }`.
 */
import { projectView } from "../../core/view.ts";
import { getGraph } from "../../core/graph.ts";
import { sessionMaterials, type SessionMaterial } from "../../core/session-materials.ts";
import {
	isStudySheetNodeId,
	parseStudySheetSettings,
	STUDY_SHEET_HEADER,
	STUDY_SHEET_INSTRUCTION_MAX,
	STUDY_SHEET_NOTE_MAX,
	type StudySheetMaterial,
	type StudySheetView,
} from "../../core/study-sheets/contract.ts";
import type { ChatRecord } from "../../core/contracts/chat.ts";
import type { GraphNode } from "../../core/contracts/graph.ts";
import { stores } from "../stores.ts";
import { masterySnapshot } from "../mastery/store.ts";
import { readAttempts, readBank } from "../questions/store.ts";
import { subscriptionRequestOrigin } from "../web-subscription-http.ts";
import {
	buildStudySheetPersonalInsights,
	computeStudySheetUpdateAvailable,
	countWorkedExamplesForNode,
	liveProvenanceChats,
} from "./insights.ts";
import { missingStudySheetIds, studySheetQueue, studySheetsOverview, studySheetStatus, type StudySheetQueue } from "./queue.ts";
import { readStudySheet, readStudySheetNote, readStudySheetSettings, saveStudySheetNote, saveStudySheetSettings } from "./store.ts";

const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const MAX_JSON = STUDY_SHEET_NOTE_MAX * 4 + 1024;

function sameOrigin(request: Request): boolean {
	const origin = subscriptionRequestOrigin(request);
	if (!origin || request.headers.get("sec-fetch-site") === "cross-site") return false;
	const supplied = request.headers.get("origin");
	return request.method === "GET" ? !supplied || supplied === origin : supplied === origin && request.headers.get(STUDY_SHEET_HEADER) === "1";
}

function json(body: unknown, status = 200): Response {
	return Response.json(body, { status, headers: HEADERS });
}

function error(message: string, status: number): Response {
	return json({ error: message }, status);
}

function forbidden(): Response {
	return error("Study sheet controls require a same-origin LearnHarness request.", 403);
}

/** A JSON body of at most `limit` bytes, or the error response. */
async function readJson(request: Request, limit = MAX_JSON): Promise<unknown> {
	if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") return error("Expected JSON.", 415);
	if (Number(request.headers.get("content-length")) > limit) return error("Request too large.", 413);
	const text = await request.text().catch(() => null);
	if (text === null) return error("Expected JSON.", 400);
	if (Buffer.byteLength(text, "utf8") > limit) return error("Request too large.", 413);
	if (text.trim() === "") return {};
	try {
		return JSON.parse(text) as unknown;
	} catch {
		return error("Expected JSON.", 400);
	}
}

function isObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export interface StudySheetsHttpDeps {
	queue: () => StudySheetQueue;
	nodeExists: (nodeId: string) => boolean;
	getNode?: (nodeId: string) => GraphNode | null;
	getChat: (chatId: string) => ChatRecord | null;
}

const DEFAULT_DEPS: StudySheetsHttpDeps = {
	queue: studySheetQueue,
	nodeExists: (nodeId) => getGraph(stores.graphStore).nodes.some((node) => node.id === nodeId),
	getNode: (nodeId) => getGraph(stores.graphStore).nodes.find((node) => node.id === nodeId) ?? null,
	getChat: (chatId) => stores.chatStore.getChat(chatId),
};

/** The sheet's materials, resolved from its refs against the sessions. */
export function resolveStudySheetMaterials(nodeId: string, getChat: (chatId: string) => ChatRecord | null): StudySheetMaterial[] {
	const refs = readStudySheet(nodeId)?.content?.materialRefs ?? [];
	const lists = new Map<string, SessionMaterial[]>();
	return refs.flatMap((ref) => {
		let items = lists.get(ref.chatId);
		if (!items) {
			const record = getChat(ref.chatId);
			items = record ? sessionMaterials(projectView(record.messages), { plan: false }) : [];
			lists.set(ref.chatId, items);
		}
		const item = items.find((candidate) => candidate.id === ref.materialId);
		return item ? [{ chatId: ref.chatId, ...(ref.note ? { note: ref.note } : {}), item }] : [];
	});
}

export function createStudySheetsHttp(overrides: Partial<StudySheetsHttpDeps> = {}) {
	const deps: StudySheetsHttpDeps = { ...DEFAULT_DEPS, ...overrides };

	function view(nodeId: string): StudySheetView {
		const sheet = readStudySheet(nodeId);
		let personalInsights: StudySheetView["personalInsights"];
		let updateAvailable: StudySheetView["updateAvailable"];
		try {
			const node = deps.getNode ? deps.getNode(nodeId) : null;
			if (node) {
				personalInsights = buildStudySheetPersonalInsights(node, sheet, {
					ledger: masterySnapshot(),
					attempts: readAttempts(),
					questions: readBank().questions,
					getChat: deps.getChat,
				});
				const provCount = liveProvenanceChats(node, deps.getChat).length;
				const exCount = countWorkedExamplesForNode(node, deps.getChat);
				updateAvailable = computeStudySheetUpdateAvailable(sheet, node, personalInsights, provCount, exCount);
			}
		} catch {
			// Best-effort live insights: never break sheet reads.
		}
		return {
			nodeId,
			status: studySheetStatus(nodeId, deps.queue()),
			sheet,
			note: readStudySheetNote(nodeId),
			materials: resolveStudySheetMaterials(nodeId, deps.getChat),
			...(personalInsights ? { personalInsights } : {}),
			...(updateAvailable !== undefined ? { updateAvailable } : {}),
		};
	}

	return {
		/** GET /api/study-sheets. */
		async overviewResponse(request: Request): Promise<Response> {
			if (!sameOrigin(request)) return forbidden();
			return json(studySheetsOverview(deps.queue()));
		},

		/** POST /api/study-sheets/generate-missing. */
		async generateMissingResponse(request: Request): Promise<Response> {
			if (!sameOrigin(request)) return forbidden();
			const queue = deps.queue();
			queue.enqueue(missingStudySheetIds(queue));
			return json(studySheetsOverview(queue));
		},

		/** GET /api/study-sheets/<id>. */
		async sheetResponse(request: Request, nodeId: string): Promise<Response> {
			if (!sameOrigin(request)) return forbidden();
			if (!isStudySheetNodeId(nodeId) || !deps.nodeExists(nodeId)) return error("No such node.", 404);
			return json(view(nodeId));
		},

		/** POST /api/study-sheets/<id>/generate. */
		async generateResponse(request: Request, nodeId: string): Promise<Response> {
			if (!sameOrigin(request)) return forbidden();
			if (!isStudySheetNodeId(nodeId) || !deps.nodeExists(nodeId)) return error("No such node.", 404);
			const body = await readJson(request);
			if (body instanceof Response) return body;
			if (!isObject(body)) return error("Expected a JSON object.", 400);
			if (body.force !== undefined && typeof body.force !== "boolean") return error("force must be true or false.", 400);
			if (body.instruction !== undefined && typeof body.instruction !== "string") return error("instruction must be text.", 400);
			const instruction = typeof body.instruction === "string" ? body.instruction.trim().slice(0, STUDY_SHEET_INSTRUCTION_MAX) : "";
			deps.queue().enqueue([nodeId], { priority: true, force: body.force === true, ...(instruction ? { instruction } : {}) });
			return json(view(nodeId));
		},

		/** PUT /api/study-sheets/<id>/note. */
		async noteResponse(request: Request, nodeId: string): Promise<Response> {
			if (!sameOrigin(request)) return forbidden();
			if (!isStudySheetNodeId(nodeId) || !deps.nodeExists(nodeId)) return error("No such node.", 404);
			const body = await readJson(request);
			if (body instanceof Response) return body;
			if (!isObject(body) || typeof body.text !== "string") return error("Expected { text }.", 400);
			if (body.text.length > STUDY_SHEET_NOTE_MAX) return error("The note is too long.", 413);
			return json({ note: saveStudySheetNote(nodeId, body.text) });
		},

		/** GET / PUT /api/study-sheets/settings. */
		async settingsResponse(request: Request): Promise<Response> {
			if (!sameOrigin(request)) return forbidden();
			if (request.method === "GET") return json({ settings: readStudySheetSettings() });
			const body = await readJson(request, 4096);
			if (body instanceof Response) return body;
			if (!isObject(body)) return error("Expected a JSON object.", 400);
			if (body.model !== undefined && body.model !== null && !isObject(body.model)) return error("model must be { provider, id } or null.", 400);
			if (body.autoRefreshOnReencounter !== undefined && typeof body.autoRefreshOnReencounter !== "boolean") {
				return error("autoRefreshOnReencounter must be true or false.", 400);
			}
			const settings = parseStudySheetSettings(body);
			return json({ settings: saveStudySheetSettings(settings) });
		},
	};
}

const http = createStudySheetsHttp();
export const studySheetsOverviewResponse = http.overviewResponse;
export const studySheetsGenerateMissingResponse = http.generateMissingResponse;
export const studySheetResponse = http.sheetResponse;
export const studySheetGenerateResponse = http.generateResponse;
export const studySheetNoteResponse = http.noteResponse;
export const studySheetsSettingsResponse = http.settingsResponse;
