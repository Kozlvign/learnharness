/**
 * Neuro-pacing, server side (fork, Wave 3 — Pillar 3.4b,
 * docs/wave3-synthesis-and-transfer.md): the live status (fatigue,
 * wakeful-rest eligibility, tonight's replay), the nightly package, the
 * rest and replay events, and the tutor's `<neuro_pacing_state>`. Zero
 * tokens, computed on read.
 */
import type { ChatRecord } from "../../core/contracts/chat.ts";
import type { GraphChain, GraphNode } from "../../core/contracts/graph.ts";
import type { PlanTree } from "../../core/contracts/plan.ts";
import { parseEntityKey, planEntityKey } from "../../core/mastery/contract.ts";
import type { MasteryLedgerView } from "../../core/mastery/views.ts";
import {
	parseNeuroPacingEventInput,
	type NeuroPacingEvent,
	type NeuroPacingStatus,
	type NightlyReplayPackage,
} from "../../core/neuro-pacing/contract.ts";
import { computeFatigueSnapshot, neuroPacingStateNote } from "../../core/neuro-pacing/fatigue.ts";
import { buildNightlyReplay } from "../../core/neuro-pacing/nightly-replay.ts";
import { addCivilDays, studyDayKey, studyDayStartMs } from "../../core/study-time/calendar.ts";
import { getGraph } from "../../core/graph.ts";
import { masterySnapshot } from "../mastery/store.ts";
import { stores } from "../stores.ts";
import { readActiveStudyTimer, readStudyTimeSettings } from "../study-time/store.ts";
import { Wave3Error } from "../wave3/http-kit.ts";
import { appendNeuroPacingEvent, readNeuroPacingEvents, readNeuroPacingSettings, saveNeuroPacingSettings } from "./store.ts";

/** The ledger tail the fatigue read looks at. */
const FATIGUE_EVENTS_TAIL = 500;

export interface NeuroPacingDeps {
	now(): number;
	/** The open study-time sitting, in ms (null when idle). */
	sittingElapsedMs(nowMs: number): Promise<number | null>;
	dayStartHour(): number;
	ledger(): Pick<MasteryLedgerView, "events" | "transitions" | "entities">;
	graph(): { nodes: readonly GraphNode[]; chains: readonly GraphChain[] };
	listChats(): Array<{ id: string }>;
	getChat(id: string): ChatRecord | null;
	dataDir?: string;
}

export const DEFAULT_NEURO_PACING_DEPS: NeuroPacingDeps = {
	now: () => Date.now(),
	sittingElapsedMs: async (nowMs) => {
		const timer = await readActiveStudyTimer(nowMs);
		if (timer.status === "idle") return null;
		const live = timer.status === "running" && timer.startedAt ? Math.max(0, nowMs - Date.parse(timer.startedAt)) : 0;
		return timer.sittingAccumulatedMs + live;
	},
	dayStartHour: () => readStudyTimeSettings().dayStartHour,
	ledger: () => masterySnapshot(),
	graph: () => {
		const graph = getGraph(stores.graphStore);
		return { nodes: graph.nodes, chains: graph.chains };
	},
	listChats: () => stores.chatStore.listChats(),
	getChat: (id) => stores.chatStore.getChat(id),
};

interface StudyDay {
	dayKey: string;
	startMs: number;
	endMs: number;
}

function studyDayOf(nowMs: number, dayStartHour: number): StudyDay {
	const dayKey = studyDayKey(nowMs, dayStartHour);
	return { dayKey, startMs: studyDayStartMs(dayKey, dayStartHour), endMs: studyDayStartMs(addCivilDays(dayKey, 1), dayStartHour) };
}

function lastRestAt(events: readonly NeuroPacingEvent[]): string | null {
	for (let i = events.length - 1; i >= 0; i--) {
		const event = events[i]!;
		if (event.kind === "rest_completed" || event.kind === "rest_skipped") return event.at;
	}
	return null;
}

/** The plan trees of a session: the Atlas plans, else its single plan. */
function planTreesOf(record: ChatRecord): Array<{ tree: PlanTree; handover?: { clicks: string[]; updatedAt: string } }> {
	if (record.atlas && record.atlas.plans.length > 0) {
		return record.atlas.plans.flatMap((plan) => (plan.tree ? [{ tree: plan.tree, ...(plan.handover ? { handover: plan.handover } : {}) }] : []));
	}
	return record.tree ? [{ tree: record.tree }] : [];
}

function planDependentsOf(deps: NeuroPacingDeps): (key: string) => string[] {
	return (key) => {
		const parsed = parseEntityKey(key);
		if (parsed?.kind !== "plan") return [];
		const record = deps.getChat(parsed.chatId);
		if (!record) return [];
		for (const { tree } of planTreesOf(record)) {
			if (!tree.nodes.some((node) => node.id === parsed.nodeId)) continue;
			const titles = new Map(tree.nodes.map((node) => [node.id, node.title]));
			return tree.edges.filter((edge) => edge.from === parsed.nodeId).map((edge) => titles.get(edge.to)).filter((title): title is string => Boolean(title));
		}
		return [];
	};
}

/** The plan nodes whose plan recorded handover "clicks" this study day. */
function clickedPlanKeys(deps: NeuroPacingDeps, day: StudyDay): Set<string> {
	const keys = new Set<string>();
	for (const meta of deps.listChats()) {
		const record = deps.getChat(meta.id);
		if (!record?.atlas) continue;
		for (const { tree, handover } of planTreesOf(record)) {
			if (!handover || handover.clicks.length === 0) continue;
			const at = Date.parse(handover.updatedAt);
			if (!(at >= day.startMs && at < day.endMs)) continue;
			for (const node of tree.nodes) keys.add(planEntityKey(record.id, node.id));
		}
	}
	return keys;
}

/** The entity keys the previous replay flagged "review tomorrow". */
function flaggedBefore(events: readonly NeuroPacingEvent[], dayKey: string): string[] {
	for (let i = events.length - 1; i >= 0; i--) {
		const event = events[i]!;
		if (event.kind !== "nightly_completed" || !event.dayKey || event.dayKey >= dayKey) continue;
		return Object.entries(event.marks ?? {})
			.filter(([, mark]) => mark === "review")
			.map(([key]) => key);
	}
	return [];
}

function completedOn(events: readonly NeuroPacingEvent[], dayKey: string): boolean {
	return events.some((event) => event.kind === "nightly_completed" && event.dayKey === dayKey);
}

export function nightlyReplayPackage(deps: NeuroPacingDeps = DEFAULT_NEURO_PACING_DEPS): NightlyReplayPackage {
	const nowMs = deps.now();
	const day = studyDayOf(nowMs, deps.dayStartHour());
	const events = readNeuroPacingEvents(deps.dataDir);
	const ledger = deps.ledger();
	const graph = deps.graph();
	const items = buildNightlyReplay({
		dayStartMs: day.startMs,
		dayEndMs: day.endMs,
		propositions: graph.nodes,
		chains: graph.chains,
		transitions: ledger.transitions,
		entities: ledger.entities,
		planDependents: planDependentsOf(deps),
		clickedPlanKeys: clickedPlanKeys(deps, day),
		flagged: flaggedBefore(events, day.dayKey),
	});
	return { dayKey: day.dayKey, items, completedToday: completedOn(events, day.dayKey) };
}

async function fatigueOf(deps: NeuroPacingDeps, nowMs: number) {
	const ledger = deps.ledger();
	return computeFatigueSnapshot({
		nowMs,
		sittingElapsedMs: await deps.sittingElapsedMs(nowMs),
		events: ledger.events.slice(-FATIGUE_EVENTS_TAIL),
	});
}

export async function neuroPacingStatus(deps: NeuroPacingDeps = DEFAULT_NEURO_PACING_DEPS): Promise<NeuroPacingStatus> {
	const nowMs = deps.now();
	const settings = readNeuroPacingSettings(deps.dataDir);
	const events = readNeuroPacingEvents(deps.dataDir);
	const restAt = lastRestAt(events);
	const cooled = !restAt || nowMs - Date.parse(restAt) >= settings.wakefulRestCooldownMinutes * 60_000;
	const nightly = settings.nightlyReplayEnabled ? nightlyReplayPackage(deps) : null;
	return {
		settings,
		fatigue: settings.fatigueDetectorEnabled ? await fatigueOf(deps, nowMs) : null,
		nightlyAvailableCount: nightly?.items.length ?? 0,
		nightlyCompletedToday: nightly?.completedToday ?? false,
		wakefulRestEligible: settings.wakefulRestEnabled && cooled,
		lastRestAt: restAt,
		serverNow: new Date(nowMs).toISOString(),
	};
}

export function updateNeuroPacingSettings(raw: Record<string, unknown>, deps: NeuroPacingDeps = DEFAULT_NEURO_PACING_DEPS) {
	return { settings: saveNeuroPacingSettings(raw, deps.dataDir) };
}

export function recordNeuroPacingEvent(raw: Record<string, unknown>, deps: NeuroPacingDeps = DEFAULT_NEURO_PACING_DEPS): { event: NeuroPacingEvent } {
	const input = parseNeuroPacingEventInput(raw);
	if (!input) throw new Wave3Error("Expected a rest or a nightly replay event.", 400);
	const nowMs = deps.now();
	const event = input.kind === "nightly_completed" && !input.dayKey ? { ...input, dayKey: studyDayOf(nowMs, deps.dayStartHour()).dayKey } : input;
	return { event: appendNeuroPacingEvent(event, new Date(nowMs).toISOString(), deps.dataDir) };
}

/** The tutor's `<neuro_pacing_state>` for this turn (NP1), or undefined. */
export async function neuroPacingTutorNote(deps: NeuroPacingDeps = DEFAULT_NEURO_PACING_DEPS): Promise<string | undefined> {
	try {
		if (!readNeuroPacingSettings(deps.dataDir).fatigueDetectorEnabled) return undefined;
		return neuroPacingStateNote(await fatigueOf(deps, deps.now()));
	} catch (err) {
		console.error("[neuro-pacing] could not read the fatigue state:", err);
		return undefined;
	}
}
