/**
 * Protégé effect ("Skeptical Learner with Causal Bugs") + Timed Oral Defense
 * (3-minute Viva Voce) + Automatic Taboo Mode (fork, Wave 2 — Pillar 2.2).
 *
 * Designed as a standalone, reusable module persisted under `<data>/protege/`,
 * launchable from a session's top bar, an Atlas plan close, a tutor invitation
 * (`protege_invite`), or a Wave 3 Capstone Rung 6+ close (`kind: "capstone"`).
 *
 * Browser-safe and pure; no Node imports.
 */
import { MISS_CLASSES, type MissClass } from "../evidence.ts";
import { clipMasteryLabel, parseEntityKey, type MasteryEventDraft } from "../mastery/contract.ts";

/** Writes carry this header (same-origin guard, matching other fork controls). */
export const PROTEGE_HEADER = "x-learnharness-protege";
export const PROTEGE_INVITE_TOOL = "protege_invite";
export const PROTEGE_SIGNAL_CUSTOM_TYPE = "protege-signal";

export const PROTEGE_MODES = ["skeptical-learner", "viva-voce"] as const;
export type ProtegeMode = (typeof PROTEGE_MODES)[number];

export const PROTEGE_PHASES = ["free-explanation", "causal-probe", "cross-exam"] as const;
export type ProtegePhase = (typeof PROTEGE_PHASES)[number];

export const PROTEGE_STATUSES = ["active", "completed", "abandoned"] as const;
export type ProtegeStatus = (typeof PROTEGE_STATUSES)[number];

export const PROTEGE_VERDICTS = ["passed", "partial", "needs-repair"] as const;
export type ProtegeVerdict = (typeof PROTEGE_VERDICTS)[number];

/** Default Viva Voce target duration: 3 minutes (60s free explanation + 120s cross-exam). */
export const VIVA_VOCE_DURATION_SEC = 180;
export const VIVA_VOCE_FREE_EXPLANATION_SEC = 60;
export const PROTEGE_TABOO_MIN = 3;
export const PROTEGE_TABOO_MAX = 5;
export const PROTEGE_MAX_TURNS = 24;

export type ProtegeTarget =
	| {
		kind: "plan-node";
		chatId: string;
		planId?: string;
		nodeId: string;
		title: string;
		summary?: string;
		entityKeys: string[];
	}
	| {
		kind: "atlas-plan";
		chatId: string;
		planId: string;
		title: string;
		goal: string;
		entityKeys: string[];
	}
	| {
		kind: "graph-proposition";
		propositionId: string;
		title: string;
		statement: string;
		entityKeys: string[];
	}
	/** Soft hook for Wave 3 (Capstones Rung 6+). */
	| {
		kind: "capstone";
		capstoneId: string;
		chatId?: string;
		title: string;
		rubricContext: string;
		entityKeys: string[];
		customTabooTerms?: string[];
	};

export interface TabooTerm {
	id: string;
	/** Canonical display term (e.g. "derivada", "homeostase"). */
	term: string;
	/** Aliases pulled from the Living Glossary or inflections. */
	aliases: string[];
	source: "glossary" | "concept-title" | "custom";
}

export interface TabooViolation {
	termId: string;
	term: string;
	count: number;
}

export interface ProtegeTurn {
	id: string;
	role: "learner" | "agent";
	phase: ProtegePhase;
	text: string;
	tabooViolations?: TabooViolation[];
	inputChannel?: "voice" | "text";
	/** For skeptical-learner turns: short label of the concrete case tested literally. */
	appliedCase?: string;
	at: string;
}

export type RubricScore = 1 | 2 | 3 | 4;

export interface ProtegeRubric {
	verdict: ProtegeVerdict;
	/** Effective mastery rung credited (5 or 6 on pass; 4 on partial). */
	creditedRung: 4 | 5 | 6;
	scores: {
		causalClarity: RubricScore;
		hypothesisArmor: RubricScore;
		originalExample: RubricScore;
		jargonIndependence: RubricScore;
	};
	/** Gaps or missing hypotheses exposed (compatible with Atlas handover fragileGaps). */
	exposedGaps: string[];
	/** Solidly defended ideas (compatible with Atlas handover solid). */
	solidPoints: string[];
	/** Concise 2–3 sentence summary shown to the learner and in the chat signal. */
	summary: string;
	missClass?: MissClass;
}

export interface ProtegeSessionRecord {
	id: string;
	mode: ProtegeMode;
	target: ProtegeTarget;
	tabooEnabled: boolean;
	tabooTerms: TabooTerm[];
	durationTargetSec?: number;
	/** Initial realistic causal misconception seeded for skeptical-learner mode. */
	initialBug?: string;
	turns: ProtegeTurn[];
	status: ProtegeStatus;
	rubric?: ProtegeRubric;
	handoverApplied?: boolean;
	masteryEventId?: string;
	createdAt: string;
	updatedAt: string;
	completedAt?: string;
}

export interface ProtegeInviteInput {
	mode: ProtegeMode;
	title: string;
	nodeId?: string;
	planId?: string;
	reason: string;
	suggestedTaboo?: string[];
}

// ─── ids & helpers ───────────────────────────────────────────────────────────

const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

export function isProtegeId(value: unknown): value is string {
	return typeof value === "string" && ID_RE.test(value);
}

export function newProtegeId(prefix: "prot" | "pt" = "prot", random: () => number = Math.random): string {
	let tail = "";
	for (let i = 0; i < 6; i++) tail += Math.floor(random() * 36).toString(36);
	return `${prefix}_${Date.now().toString(36)}${tail}`;
}

export function chatIdOfProtegeTarget(target: ProtegeTarget): string | undefined {
	if (target.kind === "plan-node" || target.kind === "atlas-plan") return target.chatId;
	if (target.kind === "capstone") return target.chatId;
	return undefined;
}

// ─── defensive parsers ───────────────────────────────────────────────────────

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const cleanText = (v: unknown, max = 8_000): string | undefined => {
	if (typeof v !== "string") return undefined;
	const trimmed = v.replace(/\r\n?/g, "\n").trim();
	return trimmed && trimmed.length <= max ? trimmed : undefined;
};
const member = <T extends string>(values: readonly T[], v: unknown): T | undefined =>
	typeof v === "string" && (values as readonly string[]).includes(v) ? (v as T) : undefined;

function parseEntityKeys(raw: unknown): string[] {
	if (!Array.isArray(raw)) return [];
	return [...new Set(raw.filter((k): k is string => typeof k === "string" && parseEntityKey(k) !== null))].slice(0, 20);
}

export function parseProtegeTarget(raw: unknown): ProtegeTarget | null {
	if (!isObj(raw)) return null;
	const title = cleanText(raw.title, 240);
	if (!title) return null;
	const entityKeys = parseEntityKeys(raw.entityKeys);
	switch (raw.kind) {
		case "plan-node": {
			const chatId = cleanText(raw.chatId, 128);
			const nodeId = cleanText(raw.nodeId, 160);
			if (!chatId || !nodeId) return null;
			const planId = cleanText(raw.planId, 160);
			const summary = cleanText(raw.summary, 2_000);
			return {
				kind: "plan-node",
				chatId,
				nodeId,
				title,
				entityKeys,
				...(planId ? { planId } : {}),
				...(summary ? { summary } : {}),
			};
		}
		case "atlas-plan": {
			const chatId = cleanText(raw.chatId, 128);
			const planId = cleanText(raw.planId, 160);
			const goal = cleanText(raw.goal, 2_000) ?? title;
			if (!chatId || !planId) return null;
			return { kind: "atlas-plan", chatId, planId, title, goal, entityKeys };
		}
		case "graph-proposition": {
			const propositionId = cleanText(raw.propositionId, 160);
			const statement = cleanText(raw.statement, 4_000) ?? title;
			if (!propositionId) return null;
			return { kind: "graph-proposition", propositionId, title, statement, entityKeys };
		}
		case "capstone": {
			const capstoneId = cleanText(raw.capstoneId, 160);
			const rubricContext = cleanText(raw.rubricContext, 4_000) ?? title;
			if (!capstoneId) return null;
			const chatId = cleanText(raw.chatId, 128);
			const customTabooTerms = Array.isArray(raw.customTabooTerms)
				? raw.customTabooTerms.map((t) => cleanText(t, 120)).filter((t): t is string => Boolean(t)).slice(0, 8)
				: undefined;
			return {
				kind: "capstone",
				capstoneId,
				title,
				rubricContext,
				entityKeys,
				...(chatId ? { chatId } : {}),
				...(customTabooTerms && customTabooTerms.length > 0 ? { customTabooTerms } : {}),
			};
		}
		default:
			return null;
	}
}

function parseScore(raw: unknown): RubricScore | null {
	return raw === 1 || raw === 2 || raw === 3 || raw === 4 ? raw : null;
}

export function parseProtegeRubric(raw: unknown): ProtegeRubric | null {
	if (!isObj(raw)) return null;
	const verdict = member(PROTEGE_VERDICTS, raw.verdict);
	const summary = cleanText(raw.summary, 2_000);
	const scoresObj = isObj(raw.scores) ? raw.scores : null;
	if (!verdict || !summary || !scoresObj) return null;
	const causalClarity = parseScore(scoresObj.causalClarity);
	const hypothesisArmor = parseScore(scoresObj.hypothesisArmor);
	const originalExample = parseScore(scoresObj.originalExample);
	const jargonIndependence = parseScore(scoresObj.jargonIndependence);
	if (!causalClarity || !hypothesisArmor || !originalExample || !jargonIndependence) return null;

	const rawRung = raw.creditedRung;
	const creditedRung: 4 | 5 | 6 = rawRung === 6 || rawRung === 5 || rawRung === 4
		? rawRung
		: verdict === "passed"
			? (causalClarity >= 4 && hypothesisArmor >= 4 ? 6 : 5)
			: 4;

	const list = (v: unknown) =>
		Array.isArray(v) ? v.map((item) => cleanText(item, 300)).filter((item): item is string => Boolean(item)).slice(0, 12) : [];

	const missClass = verdict !== "passed" ? member(MISS_CLASSES, raw.missClass) : undefined;
	return {
		verdict,
		creditedRung,
		scores: { causalClarity, hypothesisArmor, originalExample, jargonIndependence },
		exposedGaps: list(raw.exposedGaps),
		solidPoints: list(raw.solidPoints),
		summary,
		...(missClass ? { missClass } : {}),
	};
}

export function parseTabooTerm(raw: unknown): TabooTerm | null {
	if (!isObj(raw)) return null;
	const id = cleanText(raw.id, 120);
	const term = cleanText(raw.term, 120);
	if (!id || !term) return null;
	const aliases = Array.isArray(raw.aliases)
		? [...new Set(raw.aliases.map((a) => cleanText(a, 120)).filter((a): a is string => Boolean(a)))].slice(0, 12)
		: [];
	const source = raw.source === "glossary" || raw.source === "concept-title" || raw.source === "custom" ? raw.source : "custom";
	return { id, term, aliases, source };
}

export function parseProtegeTurn(raw: unknown): ProtegeTurn | null {
	if (!isObj(raw)) return null;
	const id = cleanText(raw.id, 120);
	const role = raw.role === "learner" || raw.role === "agent" ? raw.role : null;
	const phase = member(PROTEGE_PHASES, raw.phase);
	const text = cleanText(raw.text, 16_000);
	const at = cleanText(raw.at, 64);
	if (!id || !role || !phase || !text || !at) return null;
	const tabooViolations = Array.isArray(raw.tabooViolations)
		? raw.tabooViolations
			.filter(isObj)
			.map((v) => ({
				termId: cleanText(v.termId, 120) ?? "",
				term: cleanText(v.term, 120) ?? "",
				count: typeof v.count === "number" && Number.isInteger(v.count) && v.count > 0 ? v.count : 1,
			}))
			.filter((v) => v.termId && v.term)
		: undefined;
	const inputChannel = raw.inputChannel === "voice" || raw.inputChannel === "text" ? raw.inputChannel : undefined;
	const appliedCase = cleanText(raw.appliedCase, 300);
	return {
		id,
		role,
		phase,
		text,
		at,
		...(tabooViolations && tabooViolations.length > 0 ? { tabooViolations } : {}),
		...(inputChannel ? { inputChannel } : {}),
		...(appliedCase ? { appliedCase } : {}),
	};
}

export function parseProtegeSessionRecord(raw: unknown): ProtegeSessionRecord | null {
	if (!isObj(raw) || !isProtegeId(raw.id)) return null;
	const mode = member(PROTEGE_MODES, raw.mode);
	const target = parseProtegeTarget(raw.target);
	const status = member(PROTEGE_STATUSES, raw.status);
	const createdAt = cleanText(raw.createdAt, 64);
	const updatedAt = cleanText(raw.updatedAt, 64);
	if (!mode || !target || !status || !createdAt || !updatedAt) return null;
	const tabooTerms = Array.isArray(raw.tabooTerms)
		? raw.tabooTerms.map(parseTabooTerm).filter((t): t is TabooTerm => t !== null)
		: [];
	const turns = Array.isArray(raw.turns)
		? raw.turns.map(parseProtegeTurn).filter((t): t is ProtegeTurn => t !== null)
		: [];
	const rubric = raw.rubric ? parseProtegeRubric(raw.rubric) ?? undefined : undefined;
	const durationTargetSec =
		typeof raw.durationTargetSec === "number" && Number.isInteger(raw.durationTargetSec) && raw.durationTargetSec >= 30 && raw.durationTargetSec <= 900
			? raw.durationTargetSec
			: undefined;
	const initialBug = cleanText(raw.initialBug, 600);
	const completedAt = cleanText(raw.completedAt, 64);
	const masteryEventId = cleanText(raw.masteryEventId, 120);
	return {
		id: raw.id,
		mode,
		target,
		tabooEnabled: raw.tabooEnabled === true,
		tabooTerms,
		turns,
		status,
		createdAt,
		updatedAt,
		...(durationTargetSec !== undefined ? { durationTargetSec } : {}),
		...(initialBug ? { initialBug } : {}),
		...(rubric ? { rubric } : {}),
		...(raw.handoverApplied === true ? { handoverApplied: true } : {}),
		...(masteryEventId ? { masteryEventId } : {}),
		...(completedAt ? { completedAt } : {}),
	};
}

// ─── Mastery Ledger evidence & quiet tutor signal ────────────────────────────

/** Turn a completed Protégé / Viva Voce session into strong Rung 5–6 mastery evidence. */
export function protegeMasteryEventDraft(session: ProtegeSessionRecord): MasteryEventDraft | null {
	if (session.status !== "completed" || !session.rubric) return null;
	const entityKeys = session.target.entityKeys.filter((k) => parseEntityKey(k) !== null);
	if (entityKeys.length === 0) return null;
	const { rubric } = session;
	const outcome = rubric.verdict === "passed" ? "correct" : rubric.verdict === "partial" ? "partial" : "incorrect";
	const at = session.completedAt ?? session.updatedAt;
	const chatId = chatIdOfProtegeTarget(session.target);
	const label = clipMasteryLabel(`${session.mode === "viva-voce" ? "Viva Voce" : "Protégé"}: ${session.target.title}`);
	return {
		dedupeKey: `protege:${session.id}`,
		at,
		source: "teach",
		entityKeys,
		outcome,
		mixedContext: session.mode === "viva-voce" || session.target.kind === "atlas-plan" || session.target.kind === "capstone",
		format: "open",
		reasoning: true,
		rung: rubric.creditedRung,
		intent: session.mode === "viva-voce" ? "exam" : "challenge",
		activityTag: session.mode === "viva-voce" ? "viva_voce" : "protege",
		...(outcome !== "correct" && rubric.missClass ? { missClass: rubric.missClass } : {}),
		...(chatId ? { ref: { chatId } } : {}),
		...(label ? { label } : {}),
	};
}

export interface ProtegeSignalDetails {
	sessionIds: string[];
	entries: Array<{
		sessionId: string;
		mode: ProtegeMode;
		title: string;
		verdict: ProtegeVerdict;
		creditedRung: 4 | 5 | 6;
		tabooViolations: number;
		solidPoints: string[];
		exposedGaps: string[];
		handoverApplied: boolean;
	}>;
}

/** Session ids already delivered to the tutor in prior `protege-signal` markers. */
export function deliveredProtegeSessionIds(
	history: ReadonlyArray<{ role?: string; customType?: string; details?: unknown }>,
): Set<string> {
	const delivered = new Set<string>();
	for (const message of history) {
		if (message.role !== "custom" || message.customType !== PROTEGE_SIGNAL_CUSTOM_TYPE) continue;
		const ids = (message.details as Partial<ProtegeSignalDetails> | undefined)?.sessionIds;
		if (Array.isArray(ids)) for (const id of ids) if (typeof id === "string") delivered.add(id);
	}
	return delivered;
}

/** Count total Taboo term violations across all learner turns in a session. */
export function countSessionTabooViolations(session: Pick<ProtegeSessionRecord, "turns">): number {
	let total = 0;
	for (const turn of session.turns) {
		if (turn.role !== "learner") continue;
		for (const v of turn.tabooViolations ?? []) total += v.count;
	}
	return total;
}

/** Build a compact, cache-safe quiet signal for completed Protégé / Viva Voce sessions. */
export function buildProtegeSignal(
	sessions: readonly ProtegeSessionRecord[],
	deliveredIds: ReadonlySet<string>,
): { text: string; details: ProtegeSignalDetails } | null {
	const fresh = sessions.filter((s) => s.status === "completed" && s.rubric && !deliveredIds.has(s.id));
	if (fresh.length === 0) return null;

	const entries: ProtegeSignalDetails["entries"] = fresh.map((s) => ({
		sessionId: s.id,
		mode: s.mode,
		title: s.target.title,
		verdict: s.rubric!.verdict,
		creditedRung: s.rubric!.creditedRung,
		tabooViolations: countSessionTabooViolations(s),
		solidPoints: s.rubric!.solidPoints.slice(0, 4),
		exposedGaps: s.rubric!.exposedGaps.slice(0, 4),
		handoverApplied: s.handoverApplied === true,
	}));

	const lines = entries.map((e) => {
		const modeLabel = e.mode === "viva-voce" ? "3-min Oral Defense (Viva Voce)" : "Protégé (Skeptical Learner)";
		const parts = [`- ${modeLabel} on "${e.title}": ${e.verdict} (Rung ${e.creditedRung})`];
		if (e.tabooViolations > 0) parts.push(`taboo terms used: ${e.tabooViolations}`);
		if (e.solidPoints.length > 0) parts.push(`solid: ${e.solidPoints.join("; ")}`);
		if (e.exposedGaps.length > 0) parts.push(`exposed gaps: ${e.exposedGaps.join("; ")}`);
		return parts.join(" · ");
	});

	return {
		text: [
			"<learner_protege_signal>",
			"Quiet summary of completed Protégé / Oral Defense sessions since your last turn (use to repair exposed gaps or advance past solidly defended ideas; do not mention this tag):",
			...lines.slice(-4),
			"</learner_protege_signal>",
		].join("\n"),
		details: {
			sessionIds: fresh.map((s) => s.id),
			entries,
		},
	};
}
