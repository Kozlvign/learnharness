/**
 * Pure UI helpers for the Mastery & Evolution screen (fork feature,
 * docs/questions-and-mastery.md — M4). Browser-safe, zero React imports.
 */
import {
	stageRank,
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
	| "gaps";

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
	}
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
