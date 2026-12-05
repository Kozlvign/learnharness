/**
 * Pure Atlas pacing, per-node time budget, and ETA projection engine.
 * Browser-safe: no Node IO.
 */
import type { CourseAtlas, PlanDepth, PlanKind } from "./contracts/atlas.ts";
import type { LhMessage } from "./native-messages.ts";
import type { StudyBlockRecord } from "./study-time/contract.ts";
import { deriveAtlasProgressLh } from "./atlas.ts";
import { studyDayKey } from "./study-time/calendar.ts";

/** Suggested time budget per node (minutes) calibrated by plan depth. */
export const NODE_BUDGET_MINUTES: Record<PlanDepth, number> = {
	fast: 60,
	exploratory: 60,
	standard: 120,
	applied: 120,
	rigorous: 150,
};

const DEFAULT_SEED_NODE_COUNT: Record<PlanKind, number> = {
	spine: 7,
	bridge: 4,
	lens: 5,
	synthesis: 4,
	satellite: 6,
};

export interface AtlasNodePacing {
	nodeId: string;
	title: string;
	planId: string;
	spentMinutes: number;
	budgetMinutes: number;
	budgetRatio: number;
	overBudget: boolean;
	visited: boolean;
	current: boolean;
}

export interface AtlasPlanPacing {
	planId: string;
	title: string;
	kind: PlanKind;
	depth: PlanDepth;
	status: string;
	optional: boolean;
	crystallized: boolean;
	totalNodes: number;
	estimatedNodes: number;
	visitedNodes: number;
	spentMinutes: number;
	estimatedRemainingMinutes: number;
	overBudgetNodes: number;
	nodes: AtlasNodePacing[];
}

export interface AtlasEtaEstimate {
	dailyMinutes: number;
	remainingDays: number;
	estimatedDateIso: string;
}

export interface AtlasPacingReport {
	chatId: string;
	computedAt: string;
	totalSpentMinutes: number;
	coreRemainingMinutes: number;
	optionalRemainingMinutes: number;
	empiricalMinutesPerNode: number | null;
	avgDailyMinutes7d: number;
	avgDailyMinutes14d: number;
	activeDays7d: number;
	activeDays14d: number;
	overBudgetCount: number;
	eta7d: AtlasEtaEstimate | null;
	eta14d: AtlasEtaEstimate | null;
	plans: AtlasPlanPacing[];
}

interface NodeHit {
	ts: number;
	nodeId: string;
	planId: string;
}

/** Estimate seed node count from page ranges in `plan.sources` (falling back to plan kind). */
function estimateSeedNodes(sources: readonly string[] | undefined, kind: PlanKind): number {
	if (!sources || sources.length === 0) return DEFAULT_SEED_NODE_COUNT[kind];
	const joined = sources.join(" ");
	// Exclude gabarito/extra answer key ranges when estimating core chapters.
	const cleaned = joined.replace(/gab\.?\s*p\.\s*\d+[–-]\d+/gi, "");
	const matches = cleaned.match(/p\.\s*\d+[–-]\d+/gi) ?? [];
	let pages = 0;
	for (const m of matches) {
		const nums = m.match(/(\d+)[–-](\d+)/);
		if (nums) {
			const a = Number(nums[1]);
			const b = Number(nums[2]);
			if (Number.isFinite(a) && Number.isFinite(b) && b >= a && b - a < 120) {
				pages += b - a + 1;
			}
		}
	}
	if (pages <= 0) return DEFAULT_SEED_NODE_COUNT[kind];
	// ~6–7 core pages per node on average, clamped to [4, 10].
	return Math.max(4, Math.min(10, Math.round(pages / 6.5)));
}

/** Collect timestamped node touches from chat history to attribute legacy study blocks without `nodeId`. */
function collectNodeHits(
	atlas: CourseAtlas,
	messages: readonly LhMessage[],
	turnTimesByMsgId?: ReadonlyMap<string, number>,
): NodeHit[] {
	const nodeToPlan = new Map<string, string>();
	for (const plan of atlas.plans) {
		for (const node of plan.tree?.nodes ?? []) {
			nodeToPlan.set(node.id, plan.id);
		}
	}
	const hits: NodeHit[] = [];
	let lastTs = 0;
	for (const msg of messages) {
		const rawTs = (msg as { timestamp?: unknown; id?: string }).timestamp;
		const id = (msg as { id?: string }).id;
		const ts =
			typeof rawTs === "number" && Number.isFinite(rawTs)
				? rawTs
				: id && turnTimesByMsgId?.has(id)
					? turnTimesByMsgId.get(id)!
					: lastTs;
		if (ts > 0) lastTs = ts;
		if (msg.role !== "assistant" || !Array.isArray(msg.content)) continue;
		for (const block of msg.content) {
			if (block.type !== "toolCall") continue;
			const args = block.arguments as Record<string, unknown> | undefined;
			const nodeId = typeof args?.nodeId === "string" ? args.nodeId.trim() : "";
			if (!nodeId || !nodeToPlan.has(nodeId)) continue;
			if (ts > 0) {
				hits.push({ ts, nodeId, planId: nodeToPlan.get(nodeId)! });
			}
		}
	}
	return hits;
}

function round1(n: number): number {
	return Math.round(n * 10) / 10;
}

function buildEta(remainingMinutes: number, dailyMinutes: number, nowMs: number): AtlasEtaEstimate | null {
	if (remainingMinutes <= 0) {
		return { dailyMinutes: round1(dailyMinutes), remainingDays: 0, estimatedDateIso: new Date(nowMs).toISOString().slice(0, 10) };
	}
	if (dailyMinutes <= 0) return null;
	const remainingDays = Math.ceil(remainingMinutes / dailyMinutes);
	const target = new Date(nowMs + remainingDays * 86_400_000);
	return {
		dailyMinutes: round1(dailyMinutes),
		remainingDays,
		estimatedDateIso: target.toISOString().slice(0, 10),
	};
}

export function computeAtlasEtaForDailyMinutes(
	remainingMinutes: number,
	dailyMinutes: number,
	nowMs: number = Date.now(),
): AtlasEtaEstimate | null {
	return buildEta(remainingMinutes, dailyMinutes, nowMs);
}

export function computeAtlasPacing(input: {
	chatId: string;
	atlas: CourseAtlas;
	messages: readonly LhMessage[];
	turns?: ReadonlyArray<{ messageId?: string; at?: string }>;
	blocks: readonly StudyBlockRecord[];
	nowMs?: number;
	dayStartHour?: number;
}): AtlasPacingReport {
	const nowMs = input.nowMs ?? Date.now();
	const dayStartHour = input.dayStartHour ?? 4;
	const progressMap = deriveAtlasProgressLh(input.atlas, input.messages);

	const turnTimes = new Map<string, number>();
	for (const t of input.turns ?? []) {
		if (t.messageId && t.at) {
			const ms = Date.parse(t.at);
			if (Number.isFinite(ms)) turnTimes.set(t.messageId, ms);
		}
	}
	const hits = collectNodeHits(input.atlas, input.messages, turnTimes);

	const spentByNode = new Map<string, number>();
	const spentByPlanDirect = new Map<string, number>();
	let totalSpentMs = 0;

	const chatBlocks = input.blocks.filter((b) => b.chatId === input.chatId && b.durationMs > 0);
	for (const b of chatBlocks) {
		totalSpentMs += b.durationMs;
		if (b.nodeId) {
			spentByNode.set(b.nodeId, (spentByNode.get(b.nodeId) ?? 0) + b.durationMs);
			continue;
		}
		if (b.planId) {
			spentByPlanDirect.set(b.planId, (spentByPlanDirect.get(b.planId) ?? 0) + b.durationMs);
			continue;
		}
		// Fallback for legacy blocks without `nodeId`: intersect block interval [start-2m, end+2m] with node tool calls.
		const s = Date.parse(b.startedAt);
		const e = Date.parse(b.endedAt);
		if (!Number.isFinite(s) || !Number.isFinite(e)) continue;
		const windowHits = hits.filter((h) => h.ts >= s - 120_000 && h.ts <= e + 120_000);
		if (windowHits.length === 0) continue;
		const counts = new Map<string, number>();
		for (const h of windowHits) counts.set(h.nodeId, (counts.get(h.nodeId) ?? 0) + 1);
		for (const [nid, count] of counts) {
			spentByNode.set(nid, (spentByNode.get(nid) ?? 0) + b.durationMs * (count / windowHits.length));
		}
	}

	// Empirical minutes per completed node (visited and not the current cursor, or with >= 15 min spent).
	const completedSamples: number[] = [];
	for (const plan of input.atlas.plans) {
		const prog = progressMap.get(plan.id);
		const depthScale = NODE_BUDGET_MINUTES[plan.depth] / NODE_BUDGET_MINUTES.standard;
		for (const node of plan.tree?.nodes ?? []) {
			const isVisited = prog?.visitedNodeIds.has(node.id) ?? false;
			const isCurrent = prog?.currentNodeId === node.id;
			const mins = (spentByNode.get(node.id) ?? 0) / 60_000;
			if (isVisited && !isCurrent && mins >= 15) {
				// Normalize to standard depth so the average transfers across standard/rigorous plans.
				completedSamples.push(mins / depthScale);
			}
		}
	}
	const empiricalStandardMin =
		completedSamples.length > 0
			? completedSamples.reduce((a, b) => a + b, 0) / completedSamples.length
			: null;

	// Blend empirical rate with default budget (stronger empirical weight as sample size grows).
	const standardNodeEstimate =
		empiricalStandardMin !== null
			? (empiricalStandardMin * completedSamples.length + NODE_BUDGET_MINUTES.standard * 1.5) /
				(completedSamples.length + 1.5)
			: NODE_BUDGET_MINUTES.standard;

	let coreRemainingMinutes = 0;
	let optionalRemainingMinutes = 0;
	let overBudgetCount = 0;

	const plans: AtlasPlanPacing[] = input.atlas.plans.map((plan) => {
		const prog = progressMap.get(plan.id);
		const crystallized = Boolean(plan.tree && plan.tree.nodes.length > 0);
		const budget = NODE_BUDGET_MINUTES[plan.depth];
		const depthScale = budget / NODE_BUDGET_MINUTES.standard;
		const estPerNode = Math.max(30, standardNodeEstimate * depthScale);
		const optional = plan.status === "optional" || plan.kind === "satellite";

		const nodes: AtlasNodePacing[] = (plan.tree?.nodes ?? []).map((node) => {
			const spentMinutes = round1((spentByNode.get(node.id) ?? 0) / 60_000);
			const visited = prog?.visitedNodeIds.has(node.id) ?? false;
			const current = prog?.currentNodeId === node.id;
			const budgetRatio = budget > 0 ? Math.round((spentMinutes / budget) * 100) / 100 : 0;
			const overBudget = spentMinutes > budget;
			return {
				nodeId: node.id,
				title: node.title || node.id,
				planId: plan.id,
				spentMinutes,
				budgetMinutes: budget,
				budgetRatio,
				overBudget,
				visited,
				current,
			};
		});

		const overBudgetNodes = nodes.filter((n) => n.overBudget).length;
		overBudgetCount += overBudgetNodes;

		const planNodesSpent = nodes.reduce((sum, n) => sum + n.spentMinutes, 0);
		const directSpent = (spentByPlanDirect.get(plan.id) ?? 0) / 60_000;
		const spentMinutes = round1(planNodesSpent + directSpent);

		const totalNodes = nodes.length;
		const estimatedNodes = crystallized ? totalNodes : estimateSeedNodes(plan.sources, plan.kind);

		let estimatedRemainingMinutes = 0;
		if (plan.status === "consolidated") {
			estimatedRemainingMinutes = 0;
		} else if (crystallized) {
			for (const n of nodes) {
				if (n.visited && !n.current) continue;
				if (n.current) {
					estimatedRemainingMinutes += Math.max(15, estPerNode - n.spentMinutes);
				} else {
					estimatedRemainingMinutes += estPerNode;
				}
			}
		} else {
			estimatedRemainingMinutes = estimatedNodes * estPerNode;
		}
		estimatedRemainingMinutes = round1(estimatedRemainingMinutes);

		if (optional) optionalRemainingMinutes += estimatedRemainingMinutes;
		else coreRemainingMinutes += estimatedRemainingMinutes;

		return {
			planId: plan.id,
			title: plan.title,
			kind: plan.kind,
			depth: plan.depth,
			status: plan.status,
			optional,
			crystallized,
			totalNodes,
			estimatedNodes,
			visitedNodes: prog?.visitedNodes ?? 0,
			spentMinutes,
			estimatedRemainingMinutes,
			overBudgetNodes,
			nodes,
		};
	});

	// Daily study rate across ALL study blocks in the last 7 and 14 calendar days.
	const ms7dStart = nowMs - 7 * 86_400_000;
	const ms14dStart = nowMs - 14 * 86_400_000;
	let sum7dMs = 0;
	let sum14dMs = 0;
	const days7 = new Set<string>();
	const days14 = new Set<string>();

	for (const b of input.blocks) {
		const s = Date.parse(b.startedAt);
		if (!Number.isFinite(s) || b.durationMs <= 0) continue;
		const dk = studyDayKey(s, dayStartHour);
		if (s >= ms14dStart && s <= nowMs) {
			sum14dMs += b.durationMs;
			days14.add(dk);
		}
		if (s >= ms7dStart && s <= nowMs) {
			sum7dMs += b.durationMs;
			days7.add(dk);
		}
	}

	// Divide by actual observed span (capped at 7 / 14 days, minimum 1 day) so brand-new users get honest rates.
	const earliestMs = input.blocks.reduce((min, b) => {
		const s = Date.parse(b.startedAt);
		return Number.isFinite(s) && s < min ? s : min;
	}, nowMs);
	const observedSpanDays = Math.max(1, Math.ceil((nowMs - earliestMs) / 86_400_000));
	const denom7 = Math.min(7, observedSpanDays);
	const denom14 = Math.min(14, observedSpanDays);

	const avgDailyMinutes7d = round1(sum7dMs / 60_000 / denom7);
	const avgDailyMinutes14d = round1(sum14dMs / 60_000 / denom14);

	return {
		chatId: input.chatId,
		computedAt: new Date(nowMs).toISOString(),
		totalSpentMinutes: round1(totalSpentMs / 60_000),
		coreRemainingMinutes: round1(coreRemainingMinutes),
		optionalRemainingMinutes: round1(optionalRemainingMinutes),
		empiricalMinutesPerNode: empiricalStandardMin !== null ? round1(empiricalStandardMin) : null,
		avgDailyMinutes7d,
		avgDailyMinutes14d,
		activeDays7d: days7.size,
		activeDays14d: days14.size,
		overBudgetCount,
		eta7d: buildEta(coreRemainingMinutes, avgDailyMinutes7d, nowMs),
		eta14d: buildEta(coreRemainingMinutes, avgDailyMinutes14d, nowMs),
		plans,
	};
}
