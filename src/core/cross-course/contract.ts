/**
 * Cross-course synthesis (fork, Wave 3 — Pillar 3.2,
 * docs/wave3-synthesis-and-transfer.md).
 *
 * Far transfer between courses (Gentner's structure mapping, 1983; Gick &
 * Holyoak, 1983), in three activities, all on demand:
 *
 *  - bridges: an isomorphism scan over two courses' central propositions
 *    and goals proposes structural bridges (a shared generator, 3–6
 *    one-to-one pairs, and where the analogy BREAKS). The learner maps the
 *    shuffled pairs themselves (the inverted mapping card) and states where
 *    it breaks before the reference is revealed;
 *  - chimeras: a problem dressed in Course B's surface whose clean solution
 *    needs Course A's generator, never announcing Course A (a deterministic
 *    leak check guards the stem);
 *  - capstones: Rung 6+ micro-projects (45–90 min) with a falsifiable
 *    rubric, proposed when an Atlas is done (or two Atlases are bridged),
 *    evaluated criterion by criterion, with an optional oral defense
 *    (Wave 2's Viva Voce, through a soft hook).
 *
 * Courses are birth sources: a session (chat id) or an imported notes file
 * (`src_…` id). Pure types, constants and helpers; browser-safe.
 */
import { parseEntityKey } from "../mastery/contract.ts";

/** Writes carry this header (the fork controls' same-origin pattern). */
export const SYNTHESIS_HEADER = "x-learnharness-synthesis";

/** The hub's tabs (`/synthesis?tab=`). */
export const SYNTHESIS_TABS = ["bridges", "capstones", "recall"] as const;
export type SynthesisTab = (typeof SYNTHESIS_TABS)[number];

export function isSynthesisTab(value: unknown): value is SynthesisTab {
	return typeof value === "string" && (SYNTHESIS_TABS as readonly string[]).includes(value);
}

// ─── courses ────────────────────────────────────────────────────────────────

export const COURSE_KINDS = ["chat", "file"] as const;
export type CourseKind = (typeof COURSE_KINDS)[number];

export interface CourseRef {
	/** A chat id, or an imported notes file's source id (`src_…`). */
	id: string;
	title: string;
	kind: CourseKind;
}

export function courseKindOf(id: string): CourseKind {
	return id.startsWith("src_") ? "file" : "chat";
}

// ─── settings ───────────────────────────────────────────────────────────────

/** An isomorphism scan's input ceiling (tokens), the material trimmed to fit. */
export const SCAN_TOKEN_CAP_DEFAULT = 12_000;
export const SCAN_TOKEN_CAP_MIN = 2_000;
export const SCAN_TOKEN_CAP_MAX = 60_000;

export interface SynthesisSettings {
	version: 1;
	scanTokenCap: number;
}

export function parseSynthesisSettings(raw: unknown): SynthesisSettings {
	const r = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
	const cap = typeof r.scanTokenCap === "number" && Number.isFinite(r.scanTokenCap) ? Math.round(r.scanTokenCap) : SCAN_TOKEN_CAP_DEFAULT;
	return { version: 1, scanTokenCap: Math.min(SCAN_TOKEN_CAP_MAX, Math.max(SCAN_TOKEN_CAP_MIN, cap)) };
}

// ─── shared helpers ─────────────────────────────────────────────────────────

export function synthesisText(value: unknown, max: number): string {
	if (typeof value !== "string") return "";
	const clean = value.replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").trim();
	return clean.length > max ? clean.slice(0, max) : clean;
}

const ID_RE = /^[a-z]{2,3}_[a-z0-9]{6,40}$/;

export function isSynthesisId(value: unknown, prefix: "br" | "sc" | "ch" | "cp" | "cpp"): value is string {
	return typeof value === "string" && ID_RE.test(value) && value.startsWith(`${prefix}_`);
}

export function newSynthesisId(prefix: "br" | "sc" | "ch" | "cp" | "cpp", random: () => number = Math.random, now: number = Date.now()): string {
	let tail = "";
	for (let i = 0; i < 8; i++) tail += Math.floor(random() * 36).toString(36);
	return `${prefix}_${now.toString(36)}${tail}`;
}

function cleanKeys(raw: unknown): string[] {
	if (!Array.isArray(raw)) return [];
	return [...new Set(raw.filter((key): key is string => parseEntityKey(key) !== null))];
}

function isIsoish(value: unknown): value is string {
	return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function record(raw: unknown): Record<string, unknown> | null {
	return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
}

function parseCourseRef(raw: unknown): CourseRef | null {
	const r = record(raw);
	if (!r || typeof r.id !== "string" || !r.id) return null;
	return { id: r.id, title: synthesisText(r.title, 200) || "Untitled course", kind: courseKindOf(r.id) };
}

// ─── bridges ────────────────────────────────────────────────────────────────

export const BRIDGE_STATUSES = ["proposed", "accepted", "completed", "dismissed"] as const;
export type BridgeStatus = (typeof BRIDGE_STATUSES)[number];

export const BRIDGE_PAIRS_MIN = 3;
export const BRIDGE_PAIRS_MAX = 6;
export const BRIDGES_PER_SCAN_MAX = 4;
export const KNOWN_BREAKS_MAX = 4;
/** A known break shorter than this is not concrete. */
export const KNOWN_BREAK_MIN_CHARS = 20;
export const BRIDGE_TITLE_MAX = 160;
export const BRIDGE_PATTERN_MAX = 1200;
export const BRIDGE_LABEL_MAX = 160;
export const BRIDGE_ROLE_MAX = 200;
export const KNOWN_BREAK_MAX_CHARS = 600;
export const BREAK_STATEMENT_MAX = 3000;

/** Evidence rungs (docs/rigor.md E2): a pair is integration, the break is
 *  justification, a chimera and a capstone are construction. */
export const BRIDGE_PAIR_RUNG = 4;
export const BRIDGE_BREAK_RUNG = 5;
export const CHIMERA_RUNG = 6;
export const CAPSTONE_RUNG = 6;

export interface StructuralMappingPair {
	/** `p1`, `p2`, … */
	id: string;
	domainALabel: string;
	domainAEntityKey?: string;
	domainBLabel: string;
	domainBEntityKey?: string;
	/** The role both sides play in the shared structure ("conserved
	 *  invariant", "transition operator", "negative feedback"). */
	structuralRole: string;
}

/** How the learner's break statement was checked against the reference. */
export interface BridgeBreakCheck {
	by: "self" | "ai";
	/** Indexes of the reference breaks the statement names. */
	coveredBreaks: number[];
	/** It names at least one reference break. */
	namesBreak: boolean;
	feedback?: string;
	model?: string;
	at: string;
	masteryEventId?: string;
}

/** The inverted mapping card's single attempt (the reveal ends it). */
export interface BridgeMappingAttempt {
	at: string;
	/** A-side pair id → the B item handle linked (`b1`, …), null when left blank. */
	mapping: Record<string, string | null>;
	correctPairIds: string[];
	/** Correct pairs over all pairs, 0–1. */
	score: number;
	learnerBreakStatement: string;
	breakCheck?: BridgeBreakCheck;
	masteryEventIds?: string[];
}

export interface CrossCourseBridge {
	id: string;
	scanId: string;
	/** "Eigenvectors ↔ Normal modes". */
	title: string;
	/** The shared structural generator. */
	abstractPattern: string;
	courseA: CourseRef;
	courseB: CourseRef;
	pairs: StructuralMappingPair[];
	/** Where the isomorphism BREAKS (mandatory: no naive analogy). */
	knownBreaks: string[];
	/** The B column's display order (pair ids), fixed at creation. */
	bOrder: string[];
	status: BridgeStatus;
	lastMappingAttempt?: BridgeMappingAttempt;
	model?: string;
	createdAt: string;
	updatedAt: string;
}

/** One isomorphism scan of a course pair: the pair stays out of the
 *  passive alert until either course's material changes. */
export interface IsomorphismScanRecord {
	id: string;
	courseA: CourseRef;
	courseB: CourseRef;
	signatureA: string;
	signatureB: string;
	at: string;
	bridgeIds: string[];
	/** Why the scan found no honest bridge, when it found none. */
	noneReason?: string;
	inputTokensEst: number;
	model?: string;
}

/** The B handle shown for the item at a display index (0-based). */
export function bridgeBHandle(index: number): string {
	return `b${index + 1}`;
}

export function parseStructuralPair(raw: unknown): StructuralMappingPair | null {
	const r = record(raw);
	if (!r || typeof r.id !== "string" || !/^p\d{1,2}$/.test(r.id)) return null;
	const domainALabel = synthesisText(r.domainALabel, BRIDGE_LABEL_MAX);
	const domainBLabel = synthesisText(r.domainBLabel, BRIDGE_LABEL_MAX);
	const structuralRole = synthesisText(r.structuralRole, BRIDGE_ROLE_MAX);
	if (!domainALabel || !domainBLabel) return null;
	const aKey = parseEntityKey(r.domainAEntityKey) ? (r.domainAEntityKey as string) : undefined;
	const bKey = parseEntityKey(r.domainBEntityKey) ? (r.domainBEntityKey as string) : undefined;
	return { id: r.id, domainALabel, ...(aKey ? { domainAEntityKey: aKey } : {}), domainBLabel, ...(bKey ? { domainBEntityKey: bKey } : {}), structuralRole };
}

function parseBreakCheck(raw: unknown): BridgeBreakCheck | undefined {
	const r = record(raw);
	if (!r || (r.by !== "self" && r.by !== "ai") || !isIsoish(r.at)) return undefined;
	const covered = Array.isArray(r.coveredBreaks) ? r.coveredBreaks.filter((n): n is number => Number.isInteger(n) && (n as number) >= 0) : [];
	return {
		by: r.by,
		coveredBreaks: [...new Set(covered)].sort((a, b) => a - b),
		namesBreak: r.namesBreak === true,
		...(typeof r.feedback === "string" && r.feedback.trim() ? { feedback: synthesisText(r.feedback, 1500) } : {}),
		...(typeof r.model === "string" && r.model ? { model: r.model } : {}),
		at: r.at,
		...(typeof r.masteryEventId === "string" && r.masteryEventId ? { masteryEventId: r.masteryEventId } : {}),
	};
}

function parseMappingAttempt(raw: unknown): BridgeMappingAttempt | undefined {
	const r = record(raw);
	if (!r || !isIsoish(r.at)) return undefined;
	const mappingRaw = record(r.mapping) ?? {};
	const mapping: Record<string, string | null> = {};
	for (const [pairId, handle] of Object.entries(mappingRaw)) mapping[pairId] = typeof handle === "string" ? handle : null;
	const correctPairIds = Array.isArray(r.correctPairIds) ? r.correctPairIds.filter((id): id is string => typeof id === "string") : [];
	const breakCheck = parseBreakCheck(r.breakCheck);
	const eventIds = Array.isArray(r.masteryEventIds) ? r.masteryEventIds.filter((id): id is string => typeof id === "string") : [];
	return {
		at: r.at,
		mapping,
		correctPairIds,
		score: typeof r.score === "number" && Number.isFinite(r.score) ? Math.min(1, Math.max(0, r.score)) : 0,
		learnerBreakStatement: synthesisText(r.learnerBreakStatement, BREAK_STATEMENT_MAX),
		...(breakCheck ? { breakCheck } : {}),
		...(eventIds.length > 0 ? { masteryEventIds: eventIds } : {}),
	};
}

export function parseCrossCourseBridge(raw: unknown): CrossCourseBridge | null {
	const r = record(raw);
	if (!r || !isSynthesisId(r.id, "br") || typeof r.scanId !== "string") return null;
	const courseA = parseCourseRef(r.courseA);
	const courseB = parseCourseRef(r.courseB);
	const status = (BRIDGE_STATUSES as readonly string[]).includes(r.status as string) ? (r.status as BridgeStatus) : null;
	if (!courseA || !courseB || !status || !isIsoish(r.createdAt) || !isIsoish(r.updatedAt)) return null;
	const pairs = (Array.isArray(r.pairs) ? r.pairs : []).map(parseStructuralPair).filter((pair): pair is StructuralMappingPair => pair !== null);
	const pairIds = new Set(pairs.map((pair) => pair.id));
	if (pairs.length < BRIDGE_PAIRS_MIN || pairIds.size !== pairs.length) return null;
	const knownBreaks = (Array.isArray(r.knownBreaks) ? r.knownBreaks : []).map((text) => synthesisText(text, KNOWN_BREAK_MAX_CHARS)).filter(Boolean);
	if (knownBreaks.length === 0) return null;
	const bOrder = Array.isArray(r.bOrder) ? r.bOrder.filter((id): id is string => typeof id === "string" && pairIds.has(id)) : [];
	const attempt = parseMappingAttempt(r.lastMappingAttempt);
	return {
		id: r.id,
		scanId: r.scanId,
		title: synthesisText(r.title, BRIDGE_TITLE_MAX) || "Untitled bridge",
		abstractPattern: synthesisText(r.abstractPattern, BRIDGE_PATTERN_MAX),
		courseA,
		courseB,
		pairs,
		knownBreaks,
		bOrder: new Set(bOrder).size === pairs.length ? bOrder : pairs.map((pair) => pair.id),
		status,
		...(attempt ? { lastMappingAttempt: attempt } : {}),
		...(typeof r.model === "string" && r.model ? { model: r.model } : {}),
		createdAt: r.createdAt,
		updatedAt: r.updatedAt,
	};
}

export function parseIsomorphismScan(raw: unknown): IsomorphismScanRecord | null {
	const r = record(raw);
	if (!r || !isSynthesisId(r.id, "sc") || !isIsoish(r.at)) return null;
	const courseA = parseCourseRef(r.courseA);
	const courseB = parseCourseRef(r.courseB);
	if (!courseA || !courseB || typeof r.signatureA !== "string" || typeof r.signatureB !== "string") return null;
	return {
		id: r.id,
		courseA,
		courseB,
		signatureA: r.signatureA,
		signatureB: r.signatureB,
		at: r.at,
		bridgeIds: Array.isArray(r.bridgeIds) ? r.bridgeIds.filter((id): id is string => typeof id === "string") : [],
		...(typeof r.noneReason === "string" && r.noneReason.trim() ? { noneReason: synthesisText(r.noneReason, 1000) } : {}),
		inputTokensEst: typeof r.inputTokensEst === "number" && Number.isFinite(r.inputTokensEst) ? r.inputTokensEst : 0,
		...(typeof r.model === "string" && r.model ? { model: r.model } : {}),
	};
}

/** Every entity a bridge's pairs name, both sides. */
export function bridgeEntityKeys(bridge: Pick<CrossCourseBridge, "pairs">): string[] {
	return [...new Set(bridge.pairs.flatMap((pair) => [pair.domainAEntityKey, pair.domainBEntityKey].filter((key): key is string => Boolean(key))))];
}

/** A bridge's two courses, order-free. */
export function coursePairKey(a: string, b: string): string {
	return a < b ? `${a}|${b}` : `${b}|${a}`;
}

// ─── the bridge, as the client sees it ──────────────────────────────────────

export interface BridgeCardItem {
	/** A-side: the pair id; B-side: a display handle (`b1`, …). */
	id: string;
	label: string;
}

/** A bridge with its answer hidden until the card is attempted: the pairs'
 *  matches, their roles and the reference breaks come back with the reveal. */
export interface CrossCourseBridgeView {
	id: string;
	title: string;
	abstractPattern: string;
	courseA: CourseRef;
	courseB: CourseRef;
	status: BridgeStatus;
	createdAt: string;
	updatedAt: string;
	card: { aItems: BridgeCardItem[]; bItems: BridgeCardItem[] };
	attempt?: BridgeMappingAttempt;
	reveal?: { pairs: StructuralMappingPair[]; knownBreaks: string[]; bHandles: Record<string, string> };
	chimeraCount: number;
}

export function bridgeView(bridge: CrossCourseBridge, chimeraCount = 0): CrossCourseBridgeView {
	const byId = new Map(bridge.pairs.map((pair) => [pair.id, pair]));
	const bHandles: Record<string, string> = {};
	bridge.bOrder.forEach((pairId, index) => {
		bHandles[pairId] = bridgeBHandle(index);
	});
	const attempt = bridge.lastMappingAttempt;
	return {
		id: bridge.id,
		title: bridge.title,
		abstractPattern: bridge.abstractPattern,
		courseA: bridge.courseA,
		courseB: bridge.courseB,
		status: bridge.status,
		createdAt: bridge.createdAt,
		updatedAt: bridge.updatedAt,
		card: {
			aItems: bridge.pairs.map((pair) => ({ id: pair.id, label: pair.domainALabel })),
			bItems: bridge.bOrder.map((pairId, index) => ({ id: bridgeBHandle(index), label: byId.get(pairId)?.domainBLabel ?? "" })),
		},
		...(attempt ? { attempt, reveal: { pairs: bridge.pairs, knownBreaks: bridge.knownBreaks, bHandles } } : {}),
		chimeraCount,
	};
}

// ─── chimeras ───────────────────────────────────────────────────────────────

export const CHIMERAS_PER_RUN_MAX = 3;
export const CHIMERA_TITLE_MAX = 160;
export const CHIMERA_STEM_MAX = 6000;
export const CHIMERA_SOLUTION_MAX = 8000;
export const CHIMERA_GENERATOR_MAX = 1200;
export const CHIMERA_ANSWER_MAX = 6000;
/** The bank tag every saved chimera carries. */
export const CHIMERA_BANK_TAG = "chimera";

export const CHIMERA_SELF_GRADES = ["correct", "partial", "incorrect"] as const;
export type ChimeraSelfGrade = (typeof CHIMERA_SELF_GRADES)[number];

export interface ChimeraAttempt {
	at: string;
	answer: string;
	selfGrade?: ChimeraSelfGrade;
	gradedAt?: string;
	masteryEventId?: string;
}

/** A problem dressed in Course B's surface whose clean solution needs
 *  Course A's generator. The solution is committed before the stem is
 *  shown (Commit & Check) and stays hidden until the learner answers. */
export interface ChimeraProblem {
	id: string;
	bridgeId: string;
	title: string;
	/** Markdown, in Course B's vocabulary only. */
	stem: string;
	/** The Course A idea the solution rests on. */
	generator: string;
	/** The full worked solution. */
	solution: string;
	/** The final answer in a line, when there is one. */
	answer?: string;
	/** Course A's entities (the generator side). */
	generatorKeys: string[];
	/** Course B's entities (the surface side). */
	surfaceKeys: string[];
	attempt?: ChimeraAttempt;
	savedQuestionId?: string;
	model?: string;
	createdAt: string;
	updatedAt: string;
}

export interface ChimeraView {
	id: string;
	bridgeId: string;
	title: string;
	stem: string;
	attempt?: ChimeraAttempt;
	savedQuestionId?: string;
	createdAt: string;
	/** Shown only after an answer. */
	reveal?: { generator: string; solution: string; answer?: string };
}

export function chimeraView(chimera: ChimeraProblem): ChimeraView {
	return {
		id: chimera.id,
		bridgeId: chimera.bridgeId,
		title: chimera.title,
		stem: chimera.stem,
		...(chimera.attempt ? { attempt: chimera.attempt } : {}),
		...(chimera.savedQuestionId ? { savedQuestionId: chimera.savedQuestionId } : {}),
		createdAt: chimera.createdAt,
		...(chimera.attempt ? { reveal: { generator: chimera.generator, solution: chimera.solution, ...(chimera.answer ? { answer: chimera.answer } : {}) } } : {}),
	};
}

export function parseChimeraProblem(raw: unknown): ChimeraProblem | null {
	const r = record(raw);
	if (!r || !isSynthesisId(r.id, "ch") || !isSynthesisId(r.bridgeId, "br") || !isIsoish(r.createdAt) || !isIsoish(r.updatedAt)) return null;
	const stem = synthesisText(r.stem, CHIMERA_STEM_MAX);
	const solution = synthesisText(r.solution, CHIMERA_SOLUTION_MAX);
	if (!stem || !solution) return null;
	const a = record(r.attempt);
	const attempt: ChimeraAttempt | undefined =
		a && isIsoish(a.at)
			? {
					at: a.at,
					answer: synthesisText(a.answer, CHIMERA_ANSWER_MAX),
					...((CHIMERA_SELF_GRADES as readonly string[]).includes(a.selfGrade as string) ? { selfGrade: a.selfGrade as ChimeraSelfGrade } : {}),
					...(isIsoish(a.gradedAt) ? { gradedAt: a.gradedAt } : {}),
					...(typeof a.masteryEventId === "string" && a.masteryEventId ? { masteryEventId: a.masteryEventId } : {}),
				}
			: undefined;
	const answer = synthesisText(r.answer, 1000);
	return {
		id: r.id,
		bridgeId: r.bridgeId,
		title: synthesisText(r.title, CHIMERA_TITLE_MAX) || "Chimera",
		stem,
		generator: synthesisText(r.generator, CHIMERA_GENERATOR_MAX),
		solution,
		...(answer ? { answer } : {}),
		generatorKeys: cleanKeys(r.generatorKeys),
		surfaceKeys: cleanKeys(r.surfaceKeys),
		...(attempt ? { attempt } : {}),
		...(typeof r.savedQuestionId === "string" && r.savedQuestionId ? { savedQuestionId: r.savedQuestionId } : {}),
		...(typeof r.model === "string" && r.model ? { model: r.model } : {}),
		createdAt: r.createdAt,
		updatedAt: r.updatedAt,
	};
}

/** Accent- and case-insensitive text, whitespace collapsed. */
export function leakNormalize(text: string): string {
	return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
}

const WORD_CHAR_RE = /[\p{L}\p{N}]/u;

/** The terms a chimera's stem must never contain: Course A's title and
 *  its side's labels, except a label Course B shares (its own word). */
export function chimeraLeakTerms(bridge: Pick<CrossCourseBridge, "courseA" | "pairs">): string[] {
	const bLabels = new Set(bridge.pairs.map((pair) => leakNormalize(pair.domainBLabel)));
	const terms = [bridge.courseA.title, ...bridge.pairs.map((pair) => pair.domainALabel)]
		.map(leakNormalize)
		.filter((term) => term.length >= 3 && !bLabels.has(term) && term !== "untitled course");
	return [...new Set(terms)];
}

/** The leak terms a text contains as whole words or phrases. */
export function chimeraLeaks(text: string, terms: readonly string[]): string[] {
	const haystack = leakNormalize(text);
	const found: string[] = [];
	for (const term of terms) {
		let from = 0;
		while (from <= haystack.length) {
			const at = haystack.indexOf(term, from);
			if (at === -1) break;
			const before = at > 0 ? haystack[at - 1]! : " ";
			const after = at + term.length < haystack.length ? haystack[at + term.length]! : " ";
			if (!WORD_CHAR_RE.test(before) && !WORD_CHAR_RE.test(after)) {
				found.push(term);
				break;
			}
			from = at + 1;
		}
	}
	return found;
}

// ─── capstones ──────────────────────────────────────────────────────────────

export const CAPSTONE_KINDS = ["audit_paper", "model_tradeoffs", "derive_extension", "build_simulation", "technical_brief"] as const;
export type CapstoneKind = (typeof CAPSTONE_KINDS)[number];

export const CAPSTONE_KIND_LABEL: Readonly<Record<CapstoneKind, string>> = {
	audit_paper: "Audit a paper",
	model_tradeoffs: "Model the trade-offs",
	derive_extension: "Derive an extension",
	build_simulation: "Build a simulation",
	technical_brief: "Technical brief",
};

export const CAPSTONE_STATUSES = ["proposed", "in_progress", "submitted", "passed", "needs_revision"] as const;
export type CapstoneStatus = (typeof CAPSTONE_STATUSES)[number];

/** The four falsifiable dimensions every rubric covers. */
export const CAPSTONE_CRITERIA = ["rigor", "validity_limits", "transferability", "clarity"] as const;
export type CapstoneCriterionId = (typeof CAPSTONE_CRITERIA)[number];

export const CAPSTONE_CRITERION_LABEL: Readonly<Record<CapstoneCriterionId, string>> = {
	rigor: "Rigor",
	validity_limits: "Validity limits",
	transferability: "Transferability",
	clarity: "Clarity",
};

export const CAPSTONE_OPTIONS = 2;
export const CAPSTONE_MINUTES_MIN = 45;
export const CAPSTONE_MINUTES_MAX = 90;
export const CAPSTONE_TITLE_MAX = 160;
export const CAPSTONE_BRIEF_MAX = 6000;
export const CAPSTONE_CHECKLIST_MAX = 8;
export const CAPSTONE_CHECK_MAX = 600;
export const CAPSTONE_MARKDOWN_MAX = 40_000;
export const CAPSTONE_ATTACHMENTS_MAX = 8;
export const CAPSTONE_EVIDENCE_MAX = 1500;
export const CAPSTONE_SUMMARY_MAX = 2000;
export const CAPSTONE_FATAL_MAX = 6;
export const CAPSTONE_TARGETS_MAX = 12;

/** 0 absent, 1 insufficient, 2 solid, 3 exemplary. */
export type CapstoneScore = 0 | 1 | 2 | 3;

export interface CapstoneRubricCriterion {
	id: CapstoneCriterionId;
	title: string;
	/** "Passes if …; fails if …". */
	falsifiableCheck: string;
	weight: number;
	score?: CapstoneScore;
	evidence?: string;
}

/** Soft hook for Wave 2's oral defense (Viva Voce). */
export interface CapstoneOralDefenseHook {
	/** True only when a defense provider is registered. */
	available: boolean;
	defenseSessionId?: string;
	verdict?: "passed" | "needs_revision" | "pending";
}

export interface CapstoneSubmission {
	markdown: string;
	/** Attachment names (`/api/attachments`), images only. */
	attachments?: string[];
	savedAt: string;
	submittedAt?: string;
}

export interface CapstoneEvaluation {
	evaluatedAt: string;
	overallPass: boolean;
	/** 0–100. */
	weightedScore: number;
	summary: string;
	fatalFlaws: string[];
	criteria: CapstoneRubricCriterion[];
	model?: string;
	masteryEventId?: string;
}

export interface CapstoneSourceCourse {
	chatId: string;
	title: string;
	planIds?: string[];
}

export interface CapstoneProject {
	id: string;
	/** The proposal both options came from. */
	proposalId: string;
	title: string;
	kind: CapstoneKind;
	sourceCourses: CapstoneSourceCourse[];
	/** The accepted bridge joining two Atlases, for a joint capstone. */
	bridgeId?: string;
	estimatedMinutes: number;
	/** Markdown: constraints, deliverables, limits. */
	brief: string;
	deliverableChecklist: string[];
	rubric: CapstoneRubricCriterion[];
	/** The entities the evidence lands on. */
	targetEntityKeys: string[];
	status: CapstoneStatus;
	submission?: CapstoneSubmission;
	evaluation?: CapstoneEvaluation;
	/** Evaluations so far (a revision is evaluated again). */
	evaluationCount?: number;
	oralDefense?: CapstoneOralDefenseHook;
	model?: string;
	createdAt: string;
	updatedAt: string;
}

function parseCriterion(raw: unknown, withScore: boolean): CapstoneRubricCriterion | null {
	const r = record(raw);
	if (!r || !(CAPSTONE_CRITERIA as readonly string[]).includes(r.id as string)) return null;
	const weight = typeof r.weight === "number" && Number.isFinite(r.weight) && r.weight > 0 ? Math.min(10, r.weight) : 1;
	const score = withScore && [0, 1, 2, 3].includes(r.score as number) ? (r.score as CapstoneScore) : undefined;
	const evidence = withScore ? synthesisText(r.evidence, CAPSTONE_EVIDENCE_MAX) : "";
	return {
		id: r.id as CapstoneCriterionId,
		title: synthesisText(r.title, 120) || CAPSTONE_CRITERION_LABEL[r.id as CapstoneCriterionId],
		falsifiableCheck: synthesisText(r.falsifiableCheck, CAPSTONE_CHECK_MAX),
		weight,
		...(score !== undefined ? { score } : {}),
		...(evidence ? { evidence } : {}),
	};
}

export function parseCapstoneProject(raw: unknown): CapstoneProject | null {
	const r = record(raw);
	if (!r || !isSynthesisId(r.id, "cp") || !isSynthesisId(r.proposalId, "cpp") || !isIsoish(r.createdAt) || !isIsoish(r.updatedAt)) return null;
	if (!(CAPSTONE_KINDS as readonly string[]).includes(r.kind as string) || !(CAPSTONE_STATUSES as readonly string[]).includes(r.status as string)) return null;
	const rubric = (Array.isArray(r.rubric) ? r.rubric : []).map((item) => parseCriterion(item, false)).filter((item): item is CapstoneRubricCriterion => item !== null);
	if (rubric.length === 0) return null;
	const sourceCourses = (Array.isArray(r.sourceCourses) ? r.sourceCourses : []).flatMap((item): CapstoneSourceCourse[] => {
		const c = record(item);
		if (!c || typeof c.chatId !== "string" || !c.chatId) return [];
		const planIds = Array.isArray(c.planIds) ? c.planIds.filter((id): id is string => typeof id === "string") : [];
		return [{ chatId: c.chatId, title: synthesisText(c.title, 200) || "Untitled course", ...(planIds.length > 0 ? { planIds } : {}) }];
	});
	if (sourceCourses.length === 0) return null;
	const s = record(r.submission);
	const submission: CapstoneSubmission | undefined =
		s && isIsoish(s.savedAt)
			? {
					markdown: synthesisText(s.markdown, CAPSTONE_MARKDOWN_MAX),
					...(Array.isArray(s.attachments) && s.attachments.length > 0 ? { attachments: s.attachments.filter((name): name is string => typeof name === "string").slice(0, CAPSTONE_ATTACHMENTS_MAX) } : {}),
					savedAt: s.savedAt,
					...(isIsoish(s.submittedAt) ? { submittedAt: s.submittedAt } : {}),
				}
			: undefined;
	const e = record(r.evaluation);
	const evaluation: CapstoneEvaluation | undefined =
		e && isIsoish(e.evaluatedAt)
			? {
					evaluatedAt: e.evaluatedAt,
					overallPass: e.overallPass === true,
					weightedScore: typeof e.weightedScore === "number" && Number.isFinite(e.weightedScore) ? Math.min(100, Math.max(0, e.weightedScore)) : 0,
					summary: synthesisText(e.summary, CAPSTONE_SUMMARY_MAX),
					fatalFlaws: (Array.isArray(e.fatalFlaws) ? e.fatalFlaws : []).map((flaw) => synthesisText(flaw, 600)).filter(Boolean),
					criteria: (Array.isArray(e.criteria) ? e.criteria : []).map((item) => parseCriterion(item, true)).filter((item): item is CapstoneRubricCriterion => item !== null),
					...(typeof e.model === "string" && e.model ? { model: e.model } : {}),
					...(typeof e.masteryEventId === "string" && e.masteryEventId ? { masteryEventId: e.masteryEventId } : {}),
				}
			: undefined;
	const o = record(r.oralDefense);
	const oralDefense: CapstoneOralDefenseHook | undefined = o
		? {
				available: o.available === true,
				...(typeof o.defenseSessionId === "string" && o.defenseSessionId ? { defenseSessionId: o.defenseSessionId } : {}),
				...(o.verdict === "passed" || o.verdict === "needs_revision" || o.verdict === "pending" ? { verdict: o.verdict } : {}),
			}
		: undefined;
	const minutes = typeof r.estimatedMinutes === "number" && Number.isFinite(r.estimatedMinutes) ? Math.round(r.estimatedMinutes) : CAPSTONE_MINUTES_MIN;
	return {
		id: r.id,
		proposalId: r.proposalId,
		title: synthesisText(r.title, CAPSTONE_TITLE_MAX) || "Capstone",
		kind: r.kind as CapstoneKind,
		sourceCourses,
		...(isSynthesisId(r.bridgeId, "br") ? { bridgeId: r.bridgeId } : {}),
		estimatedMinutes: Math.min(CAPSTONE_MINUTES_MAX, Math.max(CAPSTONE_MINUTES_MIN, minutes)),
		brief: synthesisText(r.brief, CAPSTONE_BRIEF_MAX),
		deliverableChecklist: (Array.isArray(r.deliverableChecklist) ? r.deliverableChecklist : []).map((item) => synthesisText(item, CAPSTONE_CHECK_MAX)).filter(Boolean).slice(0, CAPSTONE_CHECKLIST_MAX),
		rubric,
		targetEntityKeys: cleanKeys(r.targetEntityKeys).slice(0, CAPSTONE_TARGETS_MAX),
		status: r.status as CapstoneStatus,
		...(submission ? { submission } : {}),
		...(evaluation ? { evaluation } : {}),
		...(typeof r.evaluationCount === "number" && Number.isInteger(r.evaluationCount) && r.evaluationCount > 0 ? { evaluationCount: r.evaluationCount } : {}),
		...(oralDefense ? { oralDefense } : {}),
		...(typeof r.model === "string" && r.model ? { model: r.model } : {}),
		createdAt: r.createdAt,
		updatedAt: r.updatedAt,
	};
}

/** Σ(weight · score/3) / Σweight, as 0–100 (one decimal). */
export function capstoneWeightedScore(criteria: readonly Pick<CapstoneRubricCriterion, "weight" | "score">[]): number {
	let total = 0;
	let weights = 0;
	for (const criterion of criteria) {
		const weight = criterion.weight > 0 ? criterion.weight : 0;
		weights += weight;
		total += weight * ((criterion.score ?? 0) / 3);
	}
	return weights > 0 ? Math.round((total / weights) * 1000) / 10 : 0;
}

/** A pass needs no fatal flaw and every criterion solid (2) or better. */
export function capstoneOverallPass(criteria: readonly Pick<CapstoneRubricCriterion, "score">[], fatalFlaws: readonly string[]): boolean {
	return fatalFlaws.length === 0 && criteria.length > 0 && criteria.every((criterion) => (criterion.score ?? 0) >= 2);
}

/** The ledger outcome of an evaluation: a pass is correct, a fatal flaw is
 *  incorrect, anything between is partial. */
export function capstoneOutcome(evaluation: Pick<CapstoneEvaluation, "overallPass" | "fatalFlaws">): "correct" | "partial" | "incorrect" {
	if (evaluation.overallPass) return "correct";
	return evaluation.fatalFlaws.length > 0 ? "incorrect" : "partial";
}
