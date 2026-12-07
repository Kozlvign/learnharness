/**
 * Cross-course synthesis, server side (fork, Wave 3 — Pillar 3.2,
 * docs/wave3-synthesis-and-transfer.md):
 *
 *  - overview (zero tokens): courses, the passive eligibility (course pairs
 *    ready for a scan, Atlases ready for a capstone), bridges, chimeras,
 *    capstones and the oral defense hook;
 *  - isomorphism scan (after a preflight, trimmed to the token cap) →
 *    proposed bridges; accept or dismiss them;
 *  - the inverted mapping card: links scored one-to-one, the break stated
 *    before the reveal, then checked (self-check, or a model on request);
 *    evidence `source: "synthesis"`;
 *  - chimeras from an accepted bridge: answer, reveal, self-grade, save to
 *    the bank;
 *  - capstones: two options proposed for an eligible Atlas (or two bridged
 *    ones), started, drafted, submitted and evaluated against the rubric;
 *    evidence `source: "capstone"`, Rung 6.
 */
import fs from "node:fs";
import { attachmentPath } from "../../agent/attachments.ts";
import type { PiEngine } from "../../agent/models.ts";
import {
	bridgeBreakTokens,
	capstoneEvaluateTokens,
	capstoneProposeTokens,
	chimeraTokens,
	detectCrossCourseIsomorphisms,
	evaluateCapstone,
	generateChimeras,
	gradeBridgeBreak,
	isomorphismScanTokens,
	proposeCapstones,
	type CapstoneCourseContext,
	type IsomorphismScanOutput,
} from "../../agent/subagents/cross-course-worker.ts";
import { deriveAtlasProgressLh } from "../../core/atlas.ts";
import { isAttachmentName } from "../../core/attachments.ts";
import type { ChatRecord } from "../../core/contracts/chat.ts";
import type { GraphSnapshot } from "../../core/contracts/graph.ts";
import {
	CAPSTONE_ATTACHMENTS_MAX,
	CAPSTONE_MARKDOWN_MAX,
	CAPSTONE_RUNG,
	CHIMERAS_PER_RUN_MAX,
	CHIMERA_ANSWER_MAX,
	CHIMERA_BANK_TAG,
	CHIMERA_RUNG,
	CHIMERA_SELF_GRADES,
	bridgeView,
	capstoneOutcome,
	capstoneOverallPass,
	capstoneWeightedScore,
	chimeraView,
	isSynthesisId,
	newSynthesisId,
	synthesisText,
	type BridgeBreakCheck,
	type BridgeMappingAttempt,
	type CapstoneEvaluation,
	type CapstoneOralDefenseHook,
	type CapstoneProject,
	type CapstoneRubricCriterion,
	type ChimeraProblem,
	type ChimeraSelfGrade,
	type ChimeraView,
	type CourseRef,
	type CrossCourseBridge,
	type CrossCourseBridgeView,
	type IsomorphismScanRecord,
	type StructuralMappingPair,
	type SynthesisSettings,
} from "../../core/cross-course/contract.ts";
import {
	COURSE_ELIGIBLE_MIN_FAMILIAR,
	buildCourseMaterials,
	capstoneEligibilityFor,
	eligibleCapstoneCourses,
	eligibleCrossCoursePairs,
	trimScanMaterial,
	type AtlasProgressInput,
	type CapstoneEligibility,
	type CourseMaterial,
	type EligibleCoursePair,
} from "../../core/cross-course/eligibility.ts";
import { bridgeBreakDraft, bridgePairDrafts, gradeBridgeMapping, newBridgeBOrder, parseBridgeMapping, parseCoveredBreaks } from "../../core/cross-course/mapping-grader.ts";
import { emit } from "../../core/events.ts";
import type { MasteryEntityState, MasteryEvent, MasteryEventDraft } from "../../core/mastery/contract.ts";
import { parseQuestionDraft, type BankQuestionDraft, type QuestionRecord } from "../../core/questions/contract.ts";
import { graphView } from "../graph.ts";
import { masterySnapshot, readMasterySettings, recordMasteryEvents } from "../mastery/store.ts";
import { createQuestion, DEFAULT_QUESTION_BANK_DEPS } from "../questions/bank.ts";
import { readBank } from "../questions/store.ts";
import { stores } from "../stores.ts";
import { resolveWave3Engine } from "../wave3/engine.ts";
import { Wave3Error } from "../wave3/http-kit.ts";
import { wave3StepRecorder } from "../wave3/usage.ts";
import { capstoneOralDefenseProvider, capstoneOralDefenses, protegeCapstoneDefenseProvider, registerCapstoneOralDefenseProvider, type CapstoneOralDefenseProvider } from "./oral-hook.ts";
import {
	listBridges,
	listCapstones,
	listChimeras,
	listScans,
	readBridge,
	readCapstone,
	readChimera,
	readSynthesisSettings,
	saveBridges,
	saveCapstones,
	saveChimeras,
	saveSynthesisSettings,
} from "./store.ts";

// Wave 2's Protégé / Viva Voce accepts a capstone target: it is the oral
// defense provider unless something else registered one.
if (!capstoneOralDefenseProvider()) registerCapstoneOralDefenseProvider(protegeCapstoneDefenseProvider());

/** Items per course a capstone proposal reads. */
const CAPSTONE_ITEMS_MAX = 24;
/** Scans listed in the overview. */
const SCANS_LISTED = 12;

export interface CrossCourseDeps {
	now(): number;
	random(): number;
	engine(): Promise<PiEngine>;
	scan: typeof detectCrossCourseIsomorphisms;
	gradeBreak: typeof gradeBridgeBreak;
	chimeras: typeof generateChimeras;
	propose: typeof proposeCapstones;
	evaluate: typeof evaluateCapstone;
	graph(): Pick<GraphSnapshot, "propositions" | "chains" | "sessions" | "fileSources">;
	listChats(): Array<{ id: string; title: string; kind?: string }>;
	getChat(id: string): ChatRecord | null;
	mastery(): { states: ReadonlyMap<string, Pick<MasteryEntityState, "stage">> };
	masteryEnabled(): boolean;
	recordEvents(drafts: readonly MasteryEventDraft[]): MasteryEvent[];
	bankQuestionIds(): ReadonlySet<string>;
	createQuestion(draft: BankQuestionDraft): QuestionRecord;
	attachmentExists(name: string): boolean;
	oralDefense(): CapstoneOralDefenseProvider | null;
	dataDir?: string;
}

export const DEFAULT_CROSS_COURSE_DEPS: CrossCourseDeps = {
	now: () => Date.now(),
	random: () => Math.random(),
	engine: resolveWave3Engine,
	scan: detectCrossCourseIsomorphisms,
	gradeBreak: gradeBridgeBreak,
	chimeras: generateChimeras,
	propose: proposeCapstones,
	evaluate: evaluateCapstone,
	graph: () => graphView(),
	listChats: () => stores.chatStore.listChats(),
	getChat: (id) => stores.chatStore.getChat(id),
	mastery: () => masterySnapshot(),
	masteryEnabled: () => readMasterySettings().enabled,
	recordEvents: (drafts) => recordMasteryEvents(drafts),
	bankQuestionIds: () => new Set(readBank().questions.map((question) => question.id)),
	createQuestion: (draft) => createQuestion(draft, DEFAULT_QUESTION_BANK_DEPS),
	attachmentExists: (name) => {
		try {
			return fs.existsSync(attachmentPath(name));
		} catch {
			return false;
		}
	},
	oralDefense: () => capstoneOralDefenseProvider(),
};

function iso(deps: CrossCourseDeps): string {
	return new Date(deps.now()).toISOString();
}

function recordEvidence(label: string, drafts: readonly MasteryEventDraft[], deps: CrossCourseDeps): string[] {
	try {
		if (drafts.length === 0 || !deps.masteryEnabled()) return [];
		return deps.recordEvents(drafts).map((event) => event.id);
	} catch (err) {
		console.error(`[synthesis ${label}] could not record mastery evidence:`, err);
		return [];
	}
}

// ─── context ────────────────────────────────────────────────────────────────

interface SynthesisContext {
	materials: CourseMaterial[];
	atlases: AtlasProgressInput[];
	records: Map<string, ChatRecord>;
}

function synthesisContext(deps: CrossCourseDeps): SynthesisContext {
	const graph = deps.graph();
	const { states } = deps.mastery();
	const records = new Map<string, ChatRecord>();
	for (const meta of deps.listChats()) {
		if (meta.kind === "practice") continue;
		const record = deps.getChat(meta.id);
		if (record) records.set(record.id, record);
	}
	const materials = buildCourseMaterials({
		propositions: graph.propositions,
		chains: graph.chains,
		sessions: graph.sessions,
		fileSources: graph.fileSources,
		chats: [...records.values()].map((record) => ({ id: record.id, title: record.title, ...(record.atlas ? { atlas: record.atlas } : {}), ...(record.tree ? { tree: record.tree } : {}) })),
		stageOf: (key) => states.get(key)?.stage ?? "not_started",
	});
	const atlases: AtlasProgressInput[] = [];
	for (const record of records.values()) {
		if (!record.atlas || record.atlas.plans.length === 0) continue;
		atlases.push({ chatId: record.id, title: record.atlas.title || record.title || "Untitled course", atlas: record.atlas, progress: deriveAtlasProgressLh(record.atlas, record.messages) });
	}
	return { materials, atlases, records };
}

function liveBridges(deps: CrossCourseDeps): CrossCourseBridge[] {
	return listBridges(deps.dataDir);
}

function capstoneEligibility(ctx: SynthesisContext, deps: CrossCourseDeps): CapstoneEligibility[] {
	return eligibleCapstoneCourses(ctx.atlases, liveBridges(deps));
}

function withDefenses(capstones: readonly CapstoneProject[], deps: CrossCourseDeps): CapstoneProject[] {
	const defenses = capstoneOralDefenses(
		capstones.map((capstone) => capstone.id),
		deps.oralDefense(),
	);
	return capstones.map((capstone) => ({ ...capstone, oralDefense: defenses.get(capstone.id) ?? { available: false } }));
}

function chimeraCounts(deps: CrossCourseDeps): Map<string, number> {
	const counts = new Map<string, number>();
	for (const chimera of listChimeras(deps.dataDir)) counts.set(chimera.bridgeId, (counts.get(chimera.bridgeId) ?? 0) + 1);
	return counts;
}

function newestFirst<T extends { createdAt: string }>(items: readonly T[]): T[] {
	return [...items].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

// ─── overview ───────────────────────────────────────────────────────────────

export interface SynthesisCourseSummary {
	course: CourseRef;
	familiarCount: number;
	itemCount: number;
}

export interface SynthesisOverview {
	courses: SynthesisCourseSummary[];
	eligiblePairs: EligibleCoursePair[];
	capstoneEligibility: CapstoneEligibility[];
	bridges: CrossCourseBridgeView[];
	dismissedBridges: CrossCourseBridgeView[];
	scans: IsomorphismScanRecord[];
	chimeras: ChimeraView[];
	capstones: CapstoneProject[];
	settings: SynthesisSettings;
	oralDefenseAvailable: boolean;
	/** The least familiar ideas a course needs for the passive alert. */
	minFamiliar: number;
}

export function synthesisOverview(deps: CrossCourseDeps = DEFAULT_CROSS_COURSE_DEPS): SynthesisOverview {
	const ctx = synthesisContext(deps);
	const counts = chimeraCounts(deps);
	const bridges = newestFirst(liveBridges(deps));
	return {
		courses: ctx.materials.map((material) => ({ course: material.course, familiarCount: material.familiarCount, itemCount: material.items.length })),
		eligiblePairs: eligibleCrossCoursePairs(ctx.materials, listScans(deps.dataDir)),
		capstoneEligibility: capstoneEligibility(ctx, deps),
		bridges: bridges.filter((bridge) => bridge.status !== "dismissed").map((bridge) => bridgeView(bridge, counts.get(bridge.id) ?? 0)),
		dismissedBridges: bridges.filter((bridge) => bridge.status === "dismissed").map((bridge) => bridgeView(bridge, counts.get(bridge.id) ?? 0)),
		scans: [...listScans(deps.dataDir)].reverse().slice(0, SCANS_LISTED),
		chimeras: newestFirst(listChimeras(deps.dataDir)).map(chimeraView),
		capstones: withDefenses(newestFirst(listCapstones(deps.dataDir)), deps),
		settings: readSynthesisSettings(deps.dataDir),
		oralDefenseAvailable: deps.oralDefense() !== null,
		minFamiliar: COURSE_ELIGIBLE_MIN_FAMILIAR,
	};
}

export function synthesisSettingsResponseBody(deps: CrossCourseDeps = DEFAULT_CROSS_COURSE_DEPS): SynthesisSettings {
	return readSynthesisSettings(deps.dataDir);
}

export function updateSynthesisSettings(raw: Record<string, unknown>, deps: CrossCourseDeps = DEFAULT_CROSS_COURSE_DEPS): SynthesisSettings {
	if (raw.scanTokenCap !== undefined && (typeof raw.scanTokenCap !== "number" || !Number.isFinite(raw.scanTokenCap))) throw new Wave3Error("scanTokenCap must be a number.", 400);
	const next = saveSynthesisSettings(raw.scanTokenCap === undefined ? {} : { scanTokenCap: raw.scanTokenCap }, deps.dataDir);
	emit("synthesis-changed", { scope: "bridges" });
	return next;
}

// ─── isomorphism scan ───────────────────────────────────────────────────────

function scanMaterials(raw: Record<string, unknown>, ctx: SynthesisContext): { a: CourseMaterial; b: CourseMaterial } {
	const idA = typeof raw.courseA === "string" ? raw.courseA : "";
	const idB = typeof raw.courseB === "string" ? raw.courseB : "";
	if (!idA || !idB) throw new Wave3Error("Choose two courses.", 400);
	if (idA === idB) throw new Wave3Error("Choose two different courses.", 400);
	const a = ctx.materials.find((material) => material.course.id === idA);
	const b = ctx.materials.find((material) => material.course.id === idB);
	if (!a || !b) throw new Wave3Error("Course not found.", 404);
	for (const material of [a, b]) {
		if (material.items.length < COURSE_ELIGIBLE_MIN_FAMILIAR) throw new Wave3Error(`"${material.course.title}" needs at least ${COURSE_ELIGIBLE_MIN_FAMILIAR} ideas before a scan.`, 409);
	}
	return { a, b };
}

function fittedScan(raw: Record<string, unknown>, ctx: SynthesisContext, deps: CrossCourseDeps) {
	const { a, b } = scanMaterials(raw, ctx);
	const cap = readSynthesisSettings(deps.dataDir).scanTokenCap;
	const fitted = trimScanMaterial(a, b, (left, right) => isomorphismScanTokens(left, right) <= cap);
	if (!fitted) throw new Wave3Error(`Even the smallest material of these courses exceeds the scan's cap of ${cap.toLocaleString("en-US")} tokens. Raise the cap in the hub's settings.`, 409);
	return { ...fitted, cap, inputTokensEst: isomorphismScanTokens(fitted.a, fitted.b) };
}

export interface IsomorphismPreflight {
	inputTokensEst: number;
	cap: number;
	itemsA: number;
	itemsB: number;
	/** Items and goals left out to fit the cap. */
	dropped: number;
}

export function isomorphismPreflight(raw: Record<string, unknown>, deps: CrossCourseDeps = DEFAULT_CROSS_COURSE_DEPS): IsomorphismPreflight {
	const fit = fittedScan(raw, synthesisContext(deps), deps);
	return { inputTokensEst: fit.inputTokensEst, cap: fit.cap, itemsA: fit.a.items.length, itemsB: fit.b.items.length, dropped: fit.dropped };
}

function bridgeFromScan(raw: IsomorphismScanOutput["bridges"][number], a: CourseMaterial, b: CourseMaterial, scanId: string, at: string, deps: CrossCourseDeps, model?: string): CrossCourseBridge {
	const itemOf = (handle: string, material: CourseMaterial) => material.items[Number(handle.trim().slice(1)) - 1]!;
	const pairs: StructuralMappingPair[] = raw.pairs.map((pair, index) => ({
		id: `p${index + 1}`,
		domainALabel: synthesisText(pair.aLabel, 160),
		domainAEntityKey: itemOf(pair.aItem, a).key,
		domainBLabel: synthesisText(pair.bLabel, 160),
		domainBEntityKey: itemOf(pair.bItem, b).key,
		structuralRole: synthesisText(pair.structuralRole, 200),
	}));
	return {
		id: newSynthesisId("br", deps.random, deps.now()),
		scanId,
		title: synthesisText(raw.title, 160),
		abstractPattern: synthesisText(raw.abstractPattern, 1200),
		courseA: a.course,
		courseB: b.course,
		pairs,
		knownBreaks: raw.knownBreaks.map((text) => synthesisText(text, 600)).filter(Boolean),
		bOrder: newBridgeBOrder(
			pairs.map((pair) => pair.id),
			deps.random,
		),
		status: "proposed",
		...(model ? { model } : {}),
		createdAt: at,
		updatedAt: at,
	};
}

export async function runIsomorphismScan(
	raw: Record<string, unknown>,
	deps: CrossCourseDeps = DEFAULT_CROSS_COURSE_DEPS,
	signal?: AbortSignal,
): Promise<{ scan: IsomorphismScanRecord; bridges: CrossCourseBridgeView[] }> {
	const ctx = synthesisContext(deps);
	const fit = fittedScan(raw, ctx, deps);
	const engine = await deps.engine();
	const output = await deps.scan({ engine, a: fit.a, b: fit.b, ...(signal ? { signal } : {}), onStep: wave3StepRecorder("isomorphism-scan", deps.dataDir) });
	const at = iso(deps);
	const scanId = newSynthesisId("sc", deps.random, deps.now());
	const bridges = output.bridges.map((bridge) => bridgeFromScan(bridge, fit.a, fit.b, scanId, at, deps, output.model));
	const original = (id: string) => ctx.materials.find((material) => material.course.id === id)!;
	const scan: IsomorphismScanRecord = {
		id: scanId,
		courseA: fit.a.course,
		courseB: fit.b.course,
		signatureA: original(fit.a.course.id).signature,
		signatureB: original(fit.b.course.id).signature,
		at,
		bridgeIds: bridges.map((bridge) => bridge.id),
		...(bridges.length === 0 && output.noneReason?.trim() ? { noneReason: synthesisText(output.noneReason, 1000) } : {}),
		inputTokensEst: fit.inputTokensEst,
		...(output.model ? { model: output.model } : {}),
	};
	saveBridges(bridges, scan, deps.dataDir);
	emit("synthesis-changed", { scope: "bridges" });
	return { scan, bridges: bridges.map((bridge) => bridgeView(bridge)) };
}

// ─── bridges ────────────────────────────────────────────────────────────────

function bridgeOrThrow(id: string, deps: CrossCourseDeps): CrossCourseBridge {
	if (!isSynthesisId(id, "br")) throw new Wave3Error("Bridge not found.", 404);
	const bridge = readBridge(id, deps.dataDir);
	if (!bridge) throw new Wave3Error("Bridge not found.", 404);
	return bridge;
}

function saveBridge(bridge: CrossCourseBridge, deps: CrossCourseDeps): CrossCourseBridgeView {
	saveBridges([bridge], undefined, deps.dataDir);
	emit("synthesis-changed", { scope: "bridges" });
	return bridgeView(bridge, chimeraCounts(deps).get(bridge.id) ?? 0);
}

/** Accept a proposed (or dismissed) bridge, or dismiss one not yet done. */
export function updateBridge(id: string, raw: Record<string, unknown>, deps: CrossCourseDeps = DEFAULT_CROSS_COURSE_DEPS): CrossCourseBridgeView {
	const bridge = bridgeOrThrow(id, deps);
	const at = iso(deps);
	if (raw.action === "accept") {
		if (bridge.status === "accepted" || bridge.status === "completed") return bridgeView(bridge, chimeraCounts(deps).get(bridge.id) ?? 0);
		return saveBridge({ ...bridge, status: bridge.lastMappingAttempt?.breakCheck ? "completed" : "accepted", updatedAt: at }, deps);
	}
	if (raw.action === "dismiss") {
		if (bridge.status === "dismissed") return bridgeView(bridge, chimeraCounts(deps).get(bridge.id) ?? 0);
		return saveBridge({ ...bridge, status: "dismissed", updatedAt: at }, deps);
	}
	throw new Wave3Error('action must be "accept" or "dismiss".', 400);
}

function assertMapped(bridge: CrossCourseBridge): BridgeMappingAttempt {
	const attempt = bridge.lastMappingAttempt;
	if (!attempt) throw new Wave3Error("Map the pairs and say where it breaks first.", 409);
	if (attempt.breakCheck) throw new Wave3Error("The break statement was already checked.", 409);
	return attempt;
}

function finishBreakCheck(bridge: CrossCourseBridge, attempt: BridgeMappingAttempt, check: BridgeBreakCheck, deps: CrossCourseDeps): CrossCourseBridgeView {
	const draft = bridgeBreakDraft(bridge, check);
	const [eventId] = recordEvidence(`bridge ${bridge.id}`, draft ? [draft] : [], deps);
	const breakCheck: BridgeBreakCheck = { ...check, ...(eventId ? { masteryEventId: eventId } : {}) };
	return saveBridge({ ...bridge, status: "completed", lastMappingAttempt: { ...attempt, breakCheck }, updatedAt: check.at }, deps);
}

/**
 * The inverted mapping card:
 *  - `map`: { mapping, breakStatement } → scored, the evidence recorded,
 *    the reference revealed (once);
 *  - `self-check`: { coveredBreaks } → the break statement checked by the
 *    learner against the reference;
 *  - `ai-preflight` → the token estimate of a model check;
 *  - `ai-check` → the model's check.
 */
export async function bridgeAttempt(
	id: string,
	raw: Record<string, unknown>,
	deps: CrossCourseDeps = DEFAULT_CROSS_COURSE_DEPS,
	signal?: AbortSignal,
): Promise<CrossCourseBridgeView | { inputTokensEst: number }> {
	const bridge = bridgeOrThrow(id, deps);
	if (raw.action === "map") {
		if (bridge.status === "proposed" || bridge.status === "dismissed") throw new Wave3Error("Accept the bridge before mapping it.", 409);
		if (bridge.lastMappingAttempt) throw new Wave3Error("This bridge was already mapped: its reference is revealed.", 409);
		const parsed = parseBridgeMapping(bridge, raw);
		if (!parsed.ok) throw new Wave3Error(parsed.error, 400);
		const at = iso(deps);
		const graded = gradeBridgeMapping(bridge, parsed.value.mapping);
		const base: BridgeMappingAttempt = { at, mapping: parsed.value.mapping, correctPairIds: graded.correctPairIds, score: graded.score, learnerBreakStatement: parsed.value.breakStatement };
		const eventIds = recordEvidence(`bridge ${bridge.id}`, bridgePairDrafts(bridge, base), deps);
		return saveBridge({ ...bridge, lastMappingAttempt: { ...base, ...(eventIds.length > 0 ? { masteryEventIds: eventIds } : {}) }, updatedAt: at }, deps);
	}
	if (raw.action === "self-check") {
		const attempt = assertMapped(bridge);
		const covered = parseCoveredBreaks(bridge, raw.coveredBreaks);
		if (!covered) throw new Wave3Error("coveredBreaks must list reference breaks by index.", 400);
		return finishBreakCheck(bridge, attempt, { by: "self", coveredBreaks: covered, namesBreak: covered.length > 0, at: iso(deps) }, deps);
	}
	if (raw.action === "ai-preflight") {
		const attempt = assertMapped(bridge);
		return { inputTokensEst: bridgeBreakTokens(bridge, attempt.learnerBreakStatement) };
	}
	if (raw.action === "ai-check") {
		const attempt = assertMapped(bridge);
		const engine = await deps.engine();
		const output = await deps.gradeBreak({ engine, bridge, statement: attempt.learnerBreakStatement, ...(signal ? { signal } : {}), onStep: wave3StepRecorder("bridge-break-grade", deps.dataDir) });
		const covered = [...new Set(output.coveredBreaks)].filter((index) => index >= 0 && index < bridge.knownBreaks.length).sort((a, b) => a - b);
		const feedback = synthesisText(output.feedback, 1500);
		return finishBreakCheck(
			bridge,
			attempt,
			{ by: "ai", coveredBreaks: covered, namesBreak: covered.length > 0, ...(feedback ? { feedback } : {}), ...(output.model ? { model: output.model } : {}), at: iso(deps) },
			deps,
		);
	}
	throw new Wave3Error('action must be "map", "self-check", "ai-preflight" or "ai-check".', 400);
}

// ─── chimeras ───────────────────────────────────────────────────────────────

function chimeraSource(raw: Record<string, unknown>, deps: CrossCourseDeps): { bridge: CrossCourseBridge; count: number } {
	const bridge = bridgeOrThrow(typeof raw.bridgeId === "string" ? raw.bridgeId : "", deps);
	if (bridge.status !== "accepted" && bridge.status !== "completed") throw new Wave3Error("Chimeras come from an accepted bridge.", 409);
	const count = raw.count === undefined ? 1 : Number(raw.count);
	if (!Number.isInteger(count) || count < 1 || count > CHIMERAS_PER_RUN_MAX) throw new Wave3Error(`count must be 1–${CHIMERAS_PER_RUN_MAX}.`, 400);
	return { bridge, count };
}

export function chimeraPreflight(raw: Record<string, unknown>, deps: CrossCourseDeps = DEFAULT_CROSS_COURSE_DEPS): { inputTokensEst: number } {
	const { bridge, count } = chimeraSource(raw, deps);
	return { inputTokensEst: chimeraTokens(bridge, count) };
}

export async function generateChimerasFor(raw: Record<string, unknown>, deps: CrossCourseDeps = DEFAULT_CROSS_COURSE_DEPS, signal?: AbortSignal): Promise<{ chimeras: ChimeraView[] }> {
	const { bridge, count } = chimeraSource(raw, deps);
	const engine = await deps.engine();
	const output = await deps.chimeras({ engine, bridge, count, ...(signal ? { signal } : {}), onStep: wave3StepRecorder("chimera", deps.dataDir) });
	const at = iso(deps);
	const generatorKeys = [...new Set(bridge.pairs.flatMap((pair) => (pair.domainAEntityKey ? [pair.domainAEntityKey] : [])))];
	const surfaceKeys = [...new Set(bridge.pairs.flatMap((pair) => (pair.domainBEntityKey ? [pair.domainBEntityKey] : [])))];
	const chimeras: ChimeraProblem[] = output.chimeras.map((item) => {
		const answer = synthesisText(item.answer, 1000);
		return {
			id: newSynthesisId("ch", deps.random, deps.now()),
			bridgeId: bridge.id,
			title: synthesisText(item.title, 160),
			stem: synthesisText(item.stem, 6000),
			generator: synthesisText(item.generator, 1200),
			solution: synthesisText(item.solution, 8000),
			...(answer ? { answer } : {}),
			generatorKeys,
			surfaceKeys,
			...(output.model ? { model: output.model } : {}),
			createdAt: at,
			updatedAt: at,
		};
	});
	saveChimeras(chimeras, deps.dataDir);
	emit("synthesis-changed", { scope: "bridges" });
	return { chimeras: chimeras.map(chimeraView) };
}

function chimeraOrThrow(id: string, deps: CrossCourseDeps): ChimeraProblem {
	if (!isSynthesisId(id, "ch")) throw new Wave3Error("Chimera not found.", 404);
	const chimera = readChimera(id, deps.dataDir);
	if (!chimera) throw new Wave3Error("Chimera not found.", 404);
	return chimera;
}

/** A chimera's evidence: Rung 6, open, on the generator and the surface. */
export function chimeraMasteryDraft(chimera: ChimeraProblem, grade: ChimeraSelfGrade, at: string): MasteryEventDraft | null {
	const entityKeys = [...new Set([...chimera.generatorKeys, ...chimera.surfaceKeys])];
	if (entityKeys.length === 0) return null;
	return {
		dedupeKey: `synthesis:chimera:${chimera.id}`,
		at,
		source: "synthesis",
		entityKeys,
		outcome: grade,
		mixedContext: true,
		rung: CHIMERA_RUNG,
		format: "open",
		reasoning: true,
		ref: { bridgeId: chimera.bridgeId },
		label: `Chimera: ${chimera.title}`.slice(0, 200),
	};
}

/** `answer`: { answer } → the solution revealed; `grade`: { selfGrade } →
 *  the evidence recorded (once). */
export function chimeraAttempt(id: string, raw: Record<string, unknown>, deps: CrossCourseDeps = DEFAULT_CROSS_COURSE_DEPS): ChimeraView {
	const chimera = chimeraOrThrow(id, deps);
	const at = iso(deps);
	let next: ChimeraProblem;
	if (raw.action === "answer") {
		if (chimera.attempt) throw new Wave3Error("This chimera was already answered.", 409);
		const answer = synthesisText(raw.answer, CHIMERA_ANSWER_MAX);
		if (!answer) throw new Wave3Error("Write your answer before the reveal.", 400);
		next = { ...chimera, attempt: { at, answer }, updatedAt: at };
	} else if (raw.action === "grade") {
		if (!chimera.attempt) throw new Wave3Error("Answer the chimera first.", 409);
		if (chimera.attempt.selfGrade) throw new Wave3Error("This chimera was already graded.", 409);
		const grade = raw.selfGrade;
		if (!(CHIMERA_SELF_GRADES as readonly unknown[]).includes(grade)) throw new Wave3Error("selfGrade must be correct, partial or incorrect.", 400);
		const draft = chimeraMasteryDraft(chimera, grade as ChimeraSelfGrade, at);
		const [eventId] = recordEvidence(`chimera ${chimera.id}`, draft ? [draft] : [], deps);
		next = { ...chimera, attempt: { ...chimera.attempt, selfGrade: grade as ChimeraSelfGrade, gradedAt: at, ...(eventId ? { masteryEventId: eventId } : {}) }, updatedAt: at };
	} else {
		throw new Wave3Error('action must be "answer" or "grade".', 400);
	}
	saveChimeras([next], deps.dataDir);
	emit("synthesis-changed", { scope: "bridges" });
	return chimeraView(next);
}

/** The bank question a chimera becomes (open, tagged, linked to both courses). */
export function chimeraBankDraft(chimera: ChimeraProblem): BankQuestionDraft {
	const parsed = parseQuestionDraft({
		kind: "open",
		origin: "generated",
		stem: chimera.title ? `**${chimera.title}**\n\n${chimera.stem}` : chimera.stem,
		...(chimera.answer ? { answer: chimera.answer } : {}),
		commentary: `${chimera.solution}\n\n---\n\n${chimera.generator}`,
		links: [...new Set([...chimera.generatorKeys, ...chimera.surfaceKeys])],
		tags: [CHIMERA_BANK_TAG],
		rung: CHIMERA_RUNG,
	});
	if (!parsed.ok) throw new Wave3Error("The chimera could not be turned into a bank question.", 500);
	return parsed.value;
}

export function saveChimeraToBank(id: string, deps: CrossCourseDeps = DEFAULT_CROSS_COURSE_DEPS): { questionId: string; created: boolean; chimera: ChimeraView } {
	const chimera = chimeraOrThrow(id, deps);
	if (chimera.savedQuestionId && deps.bankQuestionIds().has(chimera.savedQuestionId)) return { questionId: chimera.savedQuestionId, created: false, chimera: chimeraView(chimera) };
	const question = deps.createQuestion(chimeraBankDraft(chimera));
	const next = { ...chimera, savedQuestionId: question.id, updatedAt: iso(deps) };
	saveChimeras([next], deps.dataDir);
	emit("synthesis-changed", { scope: "bridges" });
	return { questionId: question.id, created: true, chimera: chimeraView(next) };
}

// ─── capstones ──────────────────────────────────────────────────────────────

function capstoneChatIds(raw: Record<string, unknown>): string[] {
	const ids = Array.isArray(raw.chatIds) ? raw.chatIds.filter((id): id is string => typeof id === "string" && id.length > 0) : [];
	const unique = [...new Set(ids)];
	if (unique.length < 1 || unique.length > 2 || unique.length !== ids.length) throw new Wave3Error("Choose one Atlas, or two joined by a bridge.", 400);
	return unique;
}

function capstoneTarget(raw: Record<string, unknown>, ctx: SynthesisContext, deps: CrossCourseDeps): { chatIds: string[]; eligibility: CapstoneEligibility; contexts: CapstoneCourseContext[] } {
	const chatIds = capstoneChatIds(raw);
	const eligibility = capstoneEligibilityFor(capstoneEligibility(ctx, deps), chatIds);
	if (!eligibility) {
		throw new Wave3Error(
			chatIds.length === 1 ? "This Atlas is not ready for a capstone yet: its spine plans need about 80% done." : "These Atlases are not joined by an accepted bridge.",
			409,
		);
	}
	const contexts = chatIds.map((chatId): CapstoneCourseContext => {
		const record = ctx.records.get(chatId);
		if (!record?.atlas) throw new Wave3Error("Course not found.", 404);
		const material = ctx.materials.find((entry) => entry.course.id === chatId);
		return {
			chatId,
			title: record.atlas.title || record.title || "Untitled course",
			overview: record.atlas.overview,
			plans: record.atlas.plans.map((plan) => ({
				title: plan.title,
				kind: plan.kind,
				goal: plan.goal,
				...(plan.closingCriteria ? { closingCriteria: plan.closingCriteria } : {}),
				clicks: plan.handover?.clicks ?? [],
			})),
			items: (material?.items ?? []).slice(0, CAPSTONE_ITEMS_MAX).map((item) => ({ key: item.key, name: item.name, statement: item.statement })),
		};
	});
	if (contexts.every((context) => context.items.length === 0)) throw new Wave3Error("These courses have no ideas to build a capstone on yet.", 409);
	return { chatIds, eligibility, contexts };
}

function capstoneOrThrow(id: string, deps: CrossCourseDeps): CapstoneProject {
	if (!isSynthesisId(id, "cp")) throw new Wave3Error("Capstone not found.", 404);
	const capstone = readCapstone(id, deps.dataDir);
	if (!capstone) throw new Wave3Error("Capstone not found.", 404);
	return capstone;
}

/** `propose`: { chatIds } · `evaluate`: { capstoneId } → a token estimate. */
export function capstonePreflight(raw: Record<string, unknown>, deps: CrossCourseDeps = DEFAULT_CROSS_COURSE_DEPS): { inputTokensEst: number } {
	if (raw.action === "propose") return { inputTokensEst: capstoneProposeTokens(capstoneTarget(raw, synthesisContext(deps), deps).contexts) };
	if (raw.action === "evaluate") {
		const capstone = capstoneOrThrow(typeof raw.capstoneId === "string" ? raw.capstoneId : "", deps);
		if (capstone.status !== "submitted" || !capstone.submission) throw new Wave3Error("Submit the capstone before its evaluation.", 409);
		return { inputTokensEst: capstoneEvaluateTokens(capstone, capstone.submission.markdown, capstone.submission.attachments?.length ?? 0) };
	}
	throw new Wave3Error('action must be "propose" or "evaluate".', 400);
}

export async function proposeCapstonesFor(raw: Record<string, unknown>, deps: CrossCourseDeps = DEFAULT_CROSS_COURSE_DEPS, signal?: AbortSignal): Promise<{ capstones: CapstoneProject[] }> {
	const ctx = synthesisContext(deps);
	const target = capstoneTarget(raw, ctx, deps);
	const engine = await deps.engine();
	const output = await deps.propose({ engine, courses: target.contexts, ...(signal ? { signal } : {}), onStep: wave3StepRecorder("capstone-propose", deps.dataDir) });
	const at = iso(deps);
	const proposalId = newSynthesisId("cpp", deps.random, deps.now());
	const sourceCourses = target.contexts.map((context) => {
		const spine = ctx.records.get(context.chatId)?.atlas?.plans.filter((plan) => plan.kind === "spine").map((plan) => plan.id) ?? [];
		return { chatId: context.chatId, title: context.title, ...(spine.length > 0 ? { planIds: spine } : {}) };
	});
	const capstones: CapstoneProject[] = output.options.map((option) => ({
		id: newSynthesisId("cp", deps.random, deps.now()),
		proposalId,
		title: synthesisText(option.title, 160),
		kind: option.kind,
		sourceCourses,
		...(target.eligibility.bridgeId ? { bridgeId: target.eligibility.bridgeId } : {}),
		estimatedMinutes: option.estimatedMinutes,
		brief: synthesisText(option.brief, 6000),
		deliverableChecklist: option.deliverableChecklist.map((item) => synthesisText(item, 600)).filter(Boolean),
		rubric: option.rubric.map((criterion) => ({ id: criterion.id, title: synthesisText(criterion.title, 120), falsifiableCheck: synthesisText(criterion.falsifiableCheck, 600), weight: criterion.weight })),
		targetEntityKeys: option.targetEntityKeys,
		status: "proposed",
		...(output.model ? { model: output.model } : {}),
		createdAt: at,
		updatedAt: at,
	}));
	saveCapstones(capstones, deps.dataDir);
	emit("synthesis-changed", { scope: "capstones" });
	return { capstones: withDefenses(capstones, deps) };
}

function parseAttachmentList(raw: unknown, deps: CrossCourseDeps): string[] {
	if (raw === undefined) return [];
	if (!Array.isArray(raw) || raw.length > CAPSTONE_ATTACHMENTS_MAX) throw new Wave3Error(`Attach at most ${CAPSTONE_ATTACHMENTS_MAX} images.`, 400);
	const names = [...new Set(raw)];
	for (const name of names) {
		if (!isAttachmentName(name) || !deps.attachmentExists(name)) throw new Wave3Error("An attached image was not found: upload it again.", 400);
	}
	return names as string[];
}

/**
 * The capstone's life:
 *  - `start`: a proposed option → in progress;
 *  - `draft`: { markdown, attachments } saved while in progress or under
 *    revision;
 *  - `submit`: (optionally with the draft) → submitted, ready for the
 *    evaluation.
 */
export function patchCapstone(id: string, raw: Record<string, unknown>, deps: CrossCourseDeps = DEFAULT_CROSS_COURSE_DEPS): CapstoneProject {
	const capstone = capstoneOrThrow(id, deps);
	const at = iso(deps);
	let next: CapstoneProject;
	if (raw.action === "start") {
		if (capstone.status !== "proposed") throw new Wave3Error("This capstone has already started.", 409);
		next = { ...capstone, status: "in_progress", updatedAt: at };
	} else if (raw.action === "draft" || raw.action === "submit") {
		if (capstone.status !== "in_progress" && capstone.status !== "needs_revision") throw new Wave3Error(capstone.status === "proposed" ? "Start the capstone first." : "This capstone is not open for edits.", 409);
		const hasDraft = raw.markdown !== undefined || raw.attachments !== undefined;
		if (raw.markdown !== undefined && typeof raw.markdown !== "string") throw new Wave3Error("markdown must be text.", 400);
		if (typeof raw.markdown === "string" && raw.markdown.length > CAPSTONE_MARKDOWN_MAX) throw new Wave3Error(`The submission is limited to ${CAPSTONE_MARKDOWN_MAX.toLocaleString("en-US")} characters.`, 413);
		const submission = hasDraft
			? (() => {
					const attachments = raw.attachments !== undefined ? parseAttachmentList(raw.attachments, deps) : (capstone.submission?.attachments ?? []);
					return {
						markdown: typeof raw.markdown === "string" ? synthesisText(raw.markdown, CAPSTONE_MARKDOWN_MAX) : (capstone.submission?.markdown ?? ""),
						...(attachments.length > 0 ? { attachments } : {}),
						savedAt: at,
					};
				})()
			: capstone.submission;
		if (raw.action === "submit") {
			if (!submission || (!submission.markdown.trim() && !(submission.attachments?.length ?? 0))) throw new Wave3Error("Write or attach your work before submitting.", 400);
			next = { ...capstone, status: "submitted", submission: { ...submission, submittedAt: at }, updatedAt: at };
		} else {
			next = { ...capstone, ...(submission ? { submission } : {}), updatedAt: at };
		}
	} else {
		throw new Wave3Error('action must be "start", "draft" or "submit".', 400);
	}
	saveCapstones([next], deps.dataDir);
	emit("synthesis-changed", { scope: "capstones" });
	return withDefenses([next], deps)[0]!;
}

/** The capstone's evidence: Rung 6, open, on its target entities. */
export function capstoneMasteryDraft(capstone: CapstoneProject, evaluation: CapstoneEvaluation, count: number): MasteryEventDraft | null {
	if (capstone.targetEntityKeys.length === 0) return null;
	return {
		dedupeKey: `capstone:${capstone.id}:${count}`,
		at: evaluation.evaluatedAt,
		source: "capstone",
		entityKeys: capstone.targetEntityKeys,
		outcome: capstoneOutcome(evaluation),
		mixedContext: true,
		rung: CAPSTONE_RUNG,
		format: "open",
		reasoning: true,
		ref: { capstoneId: capstone.id, ...(capstone.sourceCourses[0] ? { chatId: capstone.sourceCourses[0].chatId } : {}) },
		label: `Capstone: ${capstone.title}`.slice(0, 200),
	};
}

export async function evaluateCapstoneFor(id: string, deps: CrossCourseDeps = DEFAULT_CROSS_COURSE_DEPS, signal?: AbortSignal): Promise<CapstoneProject> {
	const capstone = capstoneOrThrow(id, deps);
	if (capstone.status !== "submitted" || !capstone.submission) throw new Wave3Error("Submit the capstone before its evaluation.", 409);
	const engine = await deps.engine();
	const output = await deps.evaluate({
		engine,
		capstone,
		markdown: capstone.submission.markdown,
		attachments: capstone.submission.attachments ?? [],
		...(signal ? { signal } : {}),
		onStep: wave3StepRecorder("capstone-evaluate", deps.dataDir),
	});
	const scored = new Map(output.criteria.map((criterion) => [criterion.id, criterion]));
	const criteria: CapstoneRubricCriterion[] = capstone.rubric.map((criterion) => {
		const result = scored.get(criterion.id);
		return { ...criterion, score: result?.score ?? 0, ...(result?.evidence ? { evidence: synthesisText(result.evidence, 1500) } : {}) };
	});
	const fatalFlaws = output.fatalFlaws.map((flaw) => synthesisText(flaw, 600)).filter(Boolean);
	const at = iso(deps);
	const count = (capstone.evaluationCount ?? 0) + 1;
	const base: CapstoneEvaluation = {
		evaluatedAt: at,
		overallPass: capstoneOverallPass(criteria, fatalFlaws),
		weightedScore: capstoneWeightedScore(criteria),
		summary: synthesisText(output.summary, 2000),
		fatalFlaws,
		criteria,
		...(output.model ? { model: output.model } : {}),
	};
	const draft = capstoneMasteryDraft(capstone, base, count);
	const [eventId] = recordEvidence(`capstone ${capstone.id}`, draft ? [draft] : [], deps);
	const next: CapstoneProject = {
		...capstone,
		status: base.overallPass ? "passed" : "needs_revision",
		evaluation: { ...base, ...(eventId ? { masteryEventId: eventId } : {}) },
		evaluationCount: count,
		updatedAt: at,
	};
	saveCapstones([next], deps.dataDir);
	emit("synthesis-changed", { scope: "capstones" });
	return withDefenses([next], deps)[0]!;
}

export function capstoneOralDefenseOf(id: string, deps: CrossCourseDeps = DEFAULT_CROSS_COURSE_DEPS): CapstoneOralDefenseHook {
	const capstone = capstoneOrThrow(id, deps);
	return capstoneOralDefenses([capstone.id], deps.oralDefense()).get(capstone.id) ?? { available: false };
}

// ─── the tutor's note ───────────────────────────────────────────────────────

/** Bridges in the note. */
const NOTE_BRIDGES_MAX = 3;

/** `<cross_course_context>`: the accepted bridges touching this session's
 *  course, only when there is one. */
export function crossCourseTutorNote(chatId: string, deps: Pick<CrossCourseDeps, "dataDir"> = DEFAULT_CROSS_COURSE_DEPS): string | undefined {
	const bridges = listBridges(deps.dataDir)
		.filter((bridge) => (bridge.status === "accepted" || bridge.status === "completed") && (bridge.courseA.id === chatId || bridge.courseB.id === chatId))
		.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
		.slice(0, NOTE_BRIDGES_MAX);
	if (bridges.length === 0) return undefined;
	const lines = bridges.map((bridge) => {
		const other = bridge.courseA.id === chatId ? bridge.courseB : bridge.courseA;
		const pairs = bridge.pairs.map((pair) => `${pair.domainALabel} ↔ ${pair.domainBLabel}`).join("; ");
		return `- "${bridge.title}" with ${other.title}: ${bridge.abstractPattern} Pairs: ${pairs}. Breaks: ${bridge.knownBreaks.join(" / ")}`;
	});
	return [
		"<cross_course_context>",
		"The learner built structural bridges between this course and others (cross-course synthesis). When the current idea is one of the paired items, you may name the parallel in one line, and always where it breaks; never teach the other course here.",
		...lines,
		"</cross_course_context>",
	].join("\n");
}
