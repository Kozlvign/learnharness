/**
 * Pure UI helpers for the Mastery & Evolution screen (fork feature,
 * docs/questions-and-mastery.md — M4). Browser-safe, zero React imports.
 */
import {
	stageRank,
	type BankQuestionKind,
	type CentralityTier,
	type FluencyState,
	type FreshnessState,
	type MasteryBridgeOrigin,
	type MasteryDirection,
	type MasteryEntityKind,
	type MasteryEntityView,
	type MasteryGateRequirement,
	type MasterySource,
	type MasteryStage,
	type MasteryTransitionReason,
	type MissClass,
	type QuestionGateSpec,
	type RootCauseReason,
} from "@/src/core";

export const STAGE_LABEL: Record<MasteryStage, string> = {
	not_started: "Not started",
	attempted: "Fragile",
	familiar: "Familiar",
	proficient: "Proficient",
	mastered: "Mastered",
};

export const FRESHNESS_LABEL: Record<FreshnessState, string> = {
	fresh: "Fresh",
	aging: "Aging",
	due: "Recheck",
};

export const FLUENCY_LABEL: Record<FluencyState, string> = {
	automatic: "Automatic",
	developing: "Developing",
	labored: "Slow / labored",
};

export const KIND_LABEL: Record<MasteryEntityKind, string> = {
	plan: "Courses / Atlas",
	graph: "Knowledge Graph",
	topic: "Bank topics",
};

export const SOURCE_LABEL: Record<MasterySource, string> = {
	teach: "Teaching",
	practice: "Practice",
	questions: "Question bank",
	flashcards: "Flashcards",
	graph_recall: "Blank-canvas recall",
	synthesis: "Cross-course synthesis",
	problem_posing: "Problem posing",
	capstone: "Capstone",
};

export const DIRECTION_LABEL: Record<MasteryDirection, string> = {
	up: "Moved up",
	down: "Slipped back",
	recovered: "Recovered",
	reaffirmed: "Reaffirmed",
};

export const REASON_LABEL: Record<MasteryTransitionReason, string> = {
	"independent-transfer": "Independent transfer",
	correct: "Correct answer",
	assisted: "Assisted success",
	"heavy-help": "Heavy help",
	"guess-capped": "Correct (guess)",
	"spaced-mixed": "Spaced mixed mastery",
	reaffirmed: "Spaced reaffirmation",
	partial: "Partial answer",
	miss: "Missed check",
	"repeated-miss": "Repeated miss",
	"dont-know": "Didn't know",
	"careless-repeat": "Repeated careless slip",
	"overconfident-miss": "Sure and wrong",
	"conceptual-miss": "Conceptual miss",
	"heavy-help-retest": "Heavy help on retest",
	"gap-opened": "Gap opened",
	flashcard: "Flashcard recall",
	bridged: "Linked concept",
};

/** Why two entities are linked (bridge.ts). */
export const LINK_ORIGIN_LABEL: Record<MasteryBridgeOrigin, string> = {
	provenance: "Came up while this lesson node was taught",
	"question-link": "Linked by the question bank's questions",
	title: "Same name as the lesson node",
};

export const ROOT_CAUSE_REASON_LABEL: Record<RootCauseReason, string> = {
	unverified: "Not verified yet",
	fragile: "Fragile",
	"familiar-only": "Familiar only",
	due: "Overdue recheck",
	"open-gap": "Open gap",
	"slow-fundamental": "Slow fundamental",
};

export const MISS_CLASS_LABEL: Record<MissClass | "unclassified", string> = {
	cue: "Didn't recall what to use",
	discrimination: "Confused with a similar idea",
	execution: "Right idea, misapplied",
	careless: "Careless slip",
	structural: "Misconception",
	unclassified: "Unclassified",
};

export type MasteryQuickFilter =
	| "all"
	| "regressed"
	| "attempted"
	| "familiar"
	| "proficient"
	| "mastered"
	| "not_started"
	| "recheck"
	| "overconfident"
	| "gaps"
	| "fluency"
	| "prereq-alert";

export const QUICK_FILTER_LABEL: Record<MasteryQuickFilter, string> = {
	all: "All",
	regressed: "Slipped back",
	attempted: "Fragile",
	familiar: "Familiar",
	proficient: "Proficient",
	mastered: "Mastered",
	not_started: "Not started",
	recheck: "Needs recheck",
	overconfident: "Sure and wrong",
	gaps: "Open gaps",
	fluency: "Slow fundamentals",
	"prereq-alert": "Prerequisite slipped",
};

/** The DAG tier that sets how fresh an entity is kept (fire.ts). */
export const CENTRALITY_TIER_LABEL: Record<CentralityTier, string> = {
	fundamental: "Fundamental",
	intermediate: "Intermediate",
	leaf: "Leaf",
};

export function gateRequirementLabel(req: MasteryGateRequirement): string {
	switch (req.code) {
		case "valid-evidence":
			return `Verified evidence (${req.current ?? 0} / ${req.target ?? 1})`;
		case "evidence-points":
			return `Independent evidence (${req.current ?? 0} / ${req.target ?? 2.5})`;
		case "distinct-items":
			return `Distinct questions or checks (${req.current ?? 0} / ${req.target ?? 2})`;
		case "transfer-proof":
			return "Independent transfer proof (R3+, non-T/F, confident)";
		case "plan-challenge":
			return "Pass a challenge/exam, R4+ check, or 2 reasoned R3+ checks";
		case "clean-recent":
			return "Two consecutive answers without a miss";
		case "close-gaps":
			return "Close all open gaps via review or exam";
		case "wait-spacing":
			return "Wait for spacing window (24h, or 12h on a new study day)";
		case "mixed-spaced-count":
			return `Distinct spaced out-of-context checks (${req.current ?? 0} / ${req.target ?? 2})`;
		case "mixed-spaced-strong":
			return "At least one strong transfer/production check out of context";
		case "mixed-spaced-spacing":
			return "Spread across 2 study days, or ≥24h with a strong R4+/open/exam check";
	}
}

export function matchesMasteryFilter(entity: MasteryEntityView, filter: MasteryQuickFilter, query: string): boolean {
	if (query.trim()) {
		const q = query.trim().toLowerCase();
		const hay = `${entity.title} ${entity.courseTitle ?? ""} ${entity.chatTitle ?? ""} ${entity.planTitle ?? ""}`.toLowerCase();
		if (!hay.includes(q)) return false;
	}
	switch (filter) {
		case "all":
			return true;
		case "regressed":
			return Boolean(entity.regressedAt) && stageRank(entity.stage) < stageRank(entity.peakStage);
		case "attempted":
		case "familiar":
		case "proficient":
		case "mastered":
		case "not_started":
			return entity.stage === filter;
		case "recheck":
			return entity.freshness?.state === "aging" || entity.freshness?.state === "due";
		case "overconfident":
			return Boolean(entity.overconfidentMissAt);
		case "gaps":
			return entity.openGaps.length > 0;
		case "fluency":
			return entity.fluency?.state === "labored" && entity.fluency.isFundamental;
		case "prereq-alert":
			return Boolean(entity.prereqAlert);
	}
}

// ─── memory heatmap (R(t)) ──────────────────────────────────────────────────

type Rgb = readonly [number, number, number];

/** Heat stops: forgotten (rose) → due threshold (amber) → fresh (emerald). */
const HEAT_STOPS: Record<"light" | "dark", { low: Rgb; mid: Rgb; high: Rgb; none: string }> = {
	light: { low: [225, 29, 72], mid: [245, 158, 11], high: [16, 185, 129], none: "#a1a1aa" },
	dark: { low: [251, 113, 133], mid: [251, 191, 36], high: [52, 211, 153], none: "#52525b" },
};
/** R at or below this is fully rose; at 0.78 (due) amber; at or above 0.92 emerald. */
export const HEAT_R_LOW = 0.55;
export const HEAT_R_MID = 0.78;
export const HEAT_R_HIGH = 0.92;

function mix(a: Rgb, b: Rgb, t: number): Rgb {
	const k = Math.max(0, Math.min(1, t));
	return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}

function hex([r, g, b]: Rgb): string {
	return `#${[r, g, b].map((n) => Math.round(n).toString(16).padStart(2, "0")).join("")}`;
}

/** The heatmap color of a retrievability R(t) ∈ [0, 1]; neutral gray when null. */
export function retrievabilityHeatHex(r: number | null | undefined, mode: "light" | "dark" = "light"): string {
	const stops = HEAT_STOPS[mode];
	if (typeof r !== "number" || !Number.isFinite(r)) return stops.none;
	if (r <= HEAT_R_LOW) return hex(stops.low);
	if (r < HEAT_R_MID) return hex(mix(stops.low, stops.mid, (r - HEAT_R_LOW) / (HEAT_R_MID - HEAT_R_LOW)));
	if (r < HEAT_R_HIGH) return hex(mix(stops.mid, stops.high, (r - HEAT_R_MID) / (HEAT_R_HIGH - HEAT_R_MID)));
	return hex(stops.high);
}

/** R(t) as a whole percent ("84%"); "—" when unknown. */
export function formatRetrievability(r: number | null | undefined): string {
	return typeof r === "number" && Number.isFinite(r) ? `${Math.round(r * 100)}%` : "—";
}

/** The mean R(t) of the entities that have one (null when none has). */
export function meanRetrievability(entities: ReadonlyArray<Pick<MasteryEntityView, "freshness">>): number | null {
	const values = entities.map((entity) => entity.freshness?.retrievability).filter((r): r is number => typeof r === "number");
	return values.length > 0 ? values.reduce((sum, r) => sum + r, 0) / values.length : null;
}

/** A normalized time ratio ("2.3×"). */
export function formatFluencyRatio(ratio: number): string {
	return `${ratio.toFixed(1)}×`;
}

// ─── gate specs ─────────────────────────────────────────────────────────────

const GATE_KIND_LABEL: Record<BankQuestionKind, string> = { open: "open", mcq: "MCQ", tf: "T/F", error_hunt: "error hunt" };

/** What a gate needs, in a few words ("Rung 4+ (open 3+) · open/MCQ · new items"). */
export function gateSpecSummary(spec: QuestionGateSpec): string {
	const parts: string[] = [];
	if (spec.minRung !== undefined) {
		parts.push(spec.openMinRung !== undefined ? `Rung ${spec.minRung}+ (open ${spec.openMinRung}+)` : `Rung ${spec.minRung}+`);
	} else if (spec.maxRung !== undefined) {
		parts.push(`Rung 1–${spec.maxRung}`);
	}
	const excluded = new Set(spec.excludeKinds ?? []);
	const kinds = spec.preferredKinds.filter((kind) => !excluded.has(kind));
	if (kinds.length > 0) parts.push(kinds.map((kind) => GATE_KIND_LABEL[kind]).join("/"));
	else if (excluded.has("tf")) parts.push("no T/F");
	if ((spec.excludeQuestionIds?.length ?? 0) > 0) parts.push("new items");
	return parts.length > 0 ? parts.join(" · ") : "Any question";
}

export interface MasteryPlanGroup {
	id: string;
	title: string;
	subtitle?: string;
	entities: MasteryEntityView[];
}

export interface MasteryCourseSection {
	id: string;
	title: string;
	chatId?: string;
	deleted?: boolean;
	groups: MasteryPlanGroup[];
}

/** Group entities cleanly into Course → Plan strips, Graph section, or Bank Topic groups. */
export function groupMasteryEntities(entities: readonly MasteryEntityView[], kind: MasteryEntityKind): MasteryCourseSection[] {
	if (kind === "plan") {
		const byCourse = new Map<string, { title: string; chatId?: string; deleted?: boolean; plans: Map<string, { title: string; order: number; items: MasteryEntityView[] }> }>();
		for (const e of entities) {
			if (e.kind !== "plan") continue;
			const courseKey = e.chatId ?? "unknown";
			const courseTitle = e.courseTitle || e.chatTitle || "Course";
			let course = byCourse.get(courseKey);
			if (!course) {
				course = { title: courseTitle, chatId: e.chatId, deleted: e.missing === "chat-deleted", plans: new Map() };
				byCourse.set(courseKey, course);
			}
			const planKey = e.planId ?? "main";
			let plan = course.plans.get(planKey);
			if (!plan) {
				plan = { title: e.planTitle || "Main plan", order: e.planOrder ?? 0, items: [] };
				course.plans.set(planKey, plan);
			}
			plan.items.push(e);
		}
		return [...byCourse.entries()]
			.sort((a, b) => a[1].title.localeCompare(b[1].title))
			.map(([id, course]) => ({
				id,
				title: course.title,
				...(course.chatId ? { chatId: course.chatId } : {}),
				...(course.deleted ? { deleted: true } : {}),
				groups: [...course.plans.entries()]
					.sort((a, b) => a[1].order - b[1].order || a[1].title.localeCompare(b[1].title))
					.map(([planId, plan]) => ({
						id: `${id}:${planId}`,
						title: plan.title,
						entities: plan.items.slice().sort((a, b) => (a.nodeOrder ?? 9999) - (b.nodeOrder ?? 9999) || a.title.localeCompare(b.title)),
					})),
			}));
	}

	if (kind === "topic") {
		const items = entities.filter((e) => e.kind === "topic");
		if (items.length === 0) return [];
		return [
			{
				id: "bank-topics",
				title: "Question bank topics",
				groups: [
					{
						id: "bank-topics-all",
						title: "All subjects and topics",
						entities: items.slice().sort((a, b) => a.title.localeCompare(b.title)),
					},
				],
			},
		];
	}

	const items = entities.filter((e) => e.kind === "graph");
	if (items.length === 0) return [];
	return [
		{
			id: "knowledge-graph",
			title: "Knowledge Graph propositions",
			groups: [
				{
					id: "knowledge-graph-all",
					title: "Propositions",
					entities: items.slice().sort((a, b) => a.title.localeCompare(b.title)),
				},
			],
		},
	];
}

export interface ChallengeReadiness {
	regressed: number;
	fragile: number;
	readyToMaster: number;
	fading: number;
	totalActionable: number;
}

/** Count how many entities are eligible for a Mastery Challenge today. */
export function summarizeChallengeReadiness(entities: readonly MasteryEntityView[], _nowMs?: number): ChallengeReadiness {
	let regressed = 0;
	let fragile = 0;
	let readyToMaster = 0;
	let fading = 0;
	for (const e of entities) {
		if (e.missing) continue;
		if (e.regressedAt && stageRank(e.stage) < stageRank(e.peakStage)) {
			regressed += 1;
		} else if (e.stage === "attempted" || e.stage === "familiar") {
			fragile += 1;
		} else if (e.nextGate?.readyToMaster) {
			readyToMaster += 1;
		} else if (e.freshness && (e.freshness.state === "aging" || e.freshness.state === "due")) {
			fading += 1;
		}
	}
	return {
		regressed,
		fragile,
		readyToMaster,
		fading,
		totalActionable: regressed + fragile + readyToMaster + fading,
	};
}

export function formatShortDate(iso: string): string {
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return iso;
	return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function formatPercent(rate: number | null): string {
	if (rate === null) return "—";
	return `${Math.round(rate * 100)}%`;
}
