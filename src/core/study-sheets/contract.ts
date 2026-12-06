/**
 * Study sheets (fork feature, docs/study-sheets.md): the shapes shared by
 * the server, the writer and the graph's study sheet panel.
 *
 * A study sheet is a node's longer explanation, written in the background
 * from the session the node came from. It is stored beside the graph, never
 * in its ledgers: `<data>/study-sheets/<nodeId>.json` holds the generated
 * part, `notes/<nodeId>.json` the learner's own notes (kept apart, so a new
 * generation never touches them), `settings.json` the optional model
 * override and `usage.jsonl` one line per generation for the graph costs.
 *
 * Pure types and parsers: no Node imports, safe in the browser.
 */
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { CallUsage } from "../contracts/chat.ts";
import type { MissClass } from "../evidence.ts";
import type { FreshnessState, MasterySource, MasteryStage } from "../mastery/contract.ts";
import type { SessionMaterial } from "../session-materials.ts";
import { parseWorkedExample, type WorkedExampleData, type WorkedExampleStep } from "../worked-example.ts";

/** Header every write request carries (with the same-origin rule), like
 *  the other fork controls. */
export const STUDY_SHEET_HEADER = "x-learnharness-study-sheets";

/** The record format this build writes and reads. */
export const STUDY_SHEET_VERSION = 1;

/** One step of a worked example: what is done, then the work and why. */
export type StudySheetStep = WorkedExampleStep;

/** The same shape as the session's worked examples (docs/worked-examples.md),
 *  with their optional `source`. */
export type StudySheetWorkedExample = WorkedExampleData;

export interface StudySheetVariation {
	title?: string;
	body: string;
}

/** A material of the source session the sheet shows (demo, figure, image
 *  or diagram), by its session-materials id. */
export interface StudySheetMaterialRef {
	chatId: string;
	materialId: string;
	/** Why it is worth looking at, in the learner's language. */
	note?: string;
}

/** The generated part. Markdown with math in $…$ / $$…$$ everywhere. */
export interface StudySheetContent {
	explanation: string;
	workedExample?: StudySheetWorkedExample;
	variation?: StudySheetVariation;
	pitfalls?: string[];
	materialRefs?: StudySheetMaterialRef[];
	/** The session said little, so part of the sheet comes from outside it. */
	outsideSessionNote?: boolean;
}

/** `<data>/study-sheets/<nodeId>.json`. */
export interface StudySheetRecord {
	version: typeof STUDY_SHEET_VERSION;
	nodeId: string;
	status: "ready" | "error";
	/** ISO. */
	generatedAt: string;
	/** "provider:id", or "" when no model ran (a refusal). */
	model: string;
	sourceChatId?: string;
	sourceMessageId?: string;
	/** Distinct live provenance session count when this sheet was written. */
	provenanceCountAtGeneration?: number;
	/** Worked example count available when this sheet was written. */
	workedExamplesCountAtGeneration?: number;
	/** Personal pitfall count available when this sheet was written. */
	pitfallsCountAtGeneration?: number;
	/** The learner's request on "Regenerate", if any. */
	instruction?: string;
	error?: string;
	content?: StudySheetContent;
}

/** `<data>/study-sheets/notes/<nodeId>.json`. */
export interface StudySheetNote {
	text: string;
	/** ISO. */
	updatedAt: string;
}

/** `<data>/study-sheets/settings.json`. Absent fields follow the session:
 *  the sheet's writer runs on the model of the session the node came from,
 *  like the extractor (Strong for nodes from imported notes). */
export interface StudySheetSettings {
	model?: { provider: string; id: string };
	thinkingLevel?: ThinkingLevel;
	/** Opt-in: automatically re-write ready study sheets in the background
	 *  when a proposition is linked to a new session. Default: false (manual
	 *  1-click refresh via the "Update available" badge). */
	autoRefreshOnReencounter?: boolean;
}

/** One line of `<data>/study-sheets/usage.jsonl`: one generation, success
 *  or failure (money was spent either way). */
export interface StudySheetRunUsage {
	/** ms; the line's identity. */
	startedAt: number;
	/** ISO. */
	at: string;
	durationMs: number;
	nodeId: string;
	nodeName: string;
	/** "provider:id". */
	model: string;
	steps: CallUsage[];
	ok: boolean;
}

/** A node's sheet as the panel and the graph chrome see it. */
export type StudySheetStatus = "ready" | "error" | "queued" | "generating" | "missing";

/** GET /api/study-sheets. */
export interface StudySheetsOverview {
	/** Every proposition of the graph. */
	statuses: Record<string, StudySheetStatus>;
	/** Propositions without a ready sheet that are neither queued nor being
	 *  generated ("Generate missing sheets"). */
	missingCount: number;
	activeNodeId: string | null;
	queuedNodeIds: string[];
}

/** A material the sheet shows, resolved on the server from its ref. */
export interface StudySheetMaterial {
	chatId: string;
	note?: string;
	item: SessionMaterial;
}

/** One real mistake/pitfall captured for this proposition (zero LLM calls). */
export interface StudySheetPersonalPitfall {
	at: string;
	source: MasterySource;
	missClass?: MissClass;
	overconfident?: boolean;
	firstBreak?: string;
	label?: string;
}

/** Another session where this proposition reappeared after its birth session. */
export interface StudySheetReappearance {
	chatId: string;
	title: string;
	href?: string;
}

/** Deterministic, zero-token personal evolution and trap summary for one node. */
export interface StudySheetPersonalInsights {
	stage: MasteryStage;
	freshness: FreshnessState | null;
	openGaps: string[];
	leechCount: number;
	missClasses: Partial<Record<MissClass, number>>;
	overconfidentMisses: number;
	personalPitfalls: StudySheetPersonalPitfall[];
	reappearances: StudySheetReappearance[];
}

/** Non-null when newer sessions, worked examples, or personal pitfalls arrived
 *  since the current ready sheet was generated. */
export interface StudySheetUpdateAvailable {
	newSessions: number;
	newExamples: number;
	newPitfalls: number;
}

/** GET /api/study-sheets/<id>. */
export interface StudySheetView {
	nodeId: string;
	status: StudySheetStatus;
	sheet: StudySheetRecord | null;
	note: StudySheetNote | null;
	materials: StudySheetMaterial[];
	personalInsights?: StudySheetPersonalInsights;
	updateAvailable?: StudySheetUpdateAvailable | null;
}

/** Longest instruction "Regenerate" accepts. */
export const STUDY_SHEET_INSTRUCTION_MAX = 500;
/** Longest note the learner can save. */
export const STUDY_SHEET_NOTE_MAX = 20_000;

/** A node id as the graph mints them ("n_" + hex), loosely: a file name. */
export function isStudySheetNodeId(value: unknown): value is string {
	return typeof value === "string" && /^n_[A-Za-z0-9]{1,64}$/.test(value);
}

const THINKING_LEVELS: readonly ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as ThinkingLevel[];

function isObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value : undefined;
}

/** The settings file, defensively: anything malformed is left out. */
export function parseStudySheetSettings(raw: unknown): StudySheetSettings {
	if (!isObject(raw)) return {};
	const out: StudySheetSettings = {};
	const model = raw.model;
	if (isObject(model) && text(model.provider) && text(model.id)) out.model = { provider: String(model.provider).trim(), id: String(model.id).trim() };
	if (typeof raw.thinkingLevel === "string" && (THINKING_LEVELS as readonly string[]).includes(raw.thinkingLevel)) out.thinkingLevel = raw.thinkingLevel as ThinkingLevel;
	if (raw.autoRefreshOnReencounter === true) out.autoRefreshOnReencounter = true;
	return out;
}

/** The generated part, defensively. Null when it has no explanation. */
export function parseStudySheetContent(raw: unknown): StudySheetContent | null {
	if (!isObject(raw) || text(raw.explanation) === undefined) return null;
	const content: StudySheetContent = { explanation: String(raw.explanation) };
	const example = parseWorkedExample(raw.workedExample);
	if (example) content.workedExample = example;
	const variation = raw.variation;
	if (isObject(variation) && text(variation.body) !== undefined) {
		content.variation = { ...(text(variation.title) ? { title: String(variation.title) } : {}), body: String(variation.body) };
	}
	if (Array.isArray(raw.pitfalls)) {
		const pitfalls = raw.pitfalls.filter((p): p is string => typeof p === "string" && p.trim() !== "");
		if (pitfalls.length > 0) content.pitfalls = pitfalls;
	}
	if (Array.isArray(raw.materialRefs)) {
		const refs = raw.materialRefs.flatMap((ref) => isObject(ref) && text(ref.chatId) && text(ref.materialId)
			? [{ chatId: String(ref.chatId), materialId: String(ref.materialId), ...(text(ref.note) ? { note: String(ref.note) } : {}) }]
			: []);
		if (refs.length > 0) content.materialRefs = refs;
	}
	if (raw.outsideSessionNote === true) content.outsideSessionNote = true;
	return content;
}

/** A stored record, defensively. Null when it is not a record of this
 *  node (or not one at all). */
export function parseStudySheetRecord(raw: unknown, nodeId: string): StudySheetRecord | null {
	if (!isObject(raw) || raw.nodeId !== nodeId) return null;
	const status = raw.status === "ready" || raw.status === "error" ? raw.status : null;
	if (!status) return null;
	const content = parseStudySheetContent(raw.content);
	if (status === "ready" && !content) return null;
	const nonNegInt = (v: unknown): number | undefined =>
		typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : undefined;
	const provenanceCountAtGeneration = nonNegInt(raw.provenanceCountAtGeneration);
	const workedExamplesCountAtGeneration = nonNegInt(raw.workedExamplesCountAtGeneration);
	const pitfallsCountAtGeneration = nonNegInt(raw.pitfallsCountAtGeneration);
	return {
		version: STUDY_SHEET_VERSION,
		nodeId,
		status,
		generatedAt: typeof raw.generatedAt === "string" ? raw.generatedAt : new Date(0).toISOString(),
		model: typeof raw.model === "string" ? raw.model : "",
		...(text(raw.sourceChatId) ? { sourceChatId: String(raw.sourceChatId) } : {}),
		...(text(raw.sourceMessageId) ? { sourceMessageId: String(raw.sourceMessageId) } : {}),
		...(provenanceCountAtGeneration !== undefined ? { provenanceCountAtGeneration } : {}),
		...(workedExamplesCountAtGeneration !== undefined ? { workedExamplesCountAtGeneration } : {}),
		...(pitfallsCountAtGeneration !== undefined ? { pitfallsCountAtGeneration } : {}),
		...(text(raw.instruction) ? { instruction: String(raw.instruction) } : {}),
		...(text(raw.error) ? { error: String(raw.error) } : {}),
		...(content ? { content } : {}),
	};
}

/** A stored note, defensively. */
export function parseStudySheetNote(raw: unknown): StudySheetNote | null {
	if (!isObject(raw) || typeof raw.text !== "string") return null;
	return { text: raw.text, updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date(0).toISOString() };
}
