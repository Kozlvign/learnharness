/**
 * The hypercorrection protocol (fork feature, docs/questions-and-mastery.md,
 * "Confident misses"): the autopsy of a confident miss, a reconsolidation
 * queue in two windows, the Personal Bug Library and the confusable pairs.
 * Pure and deterministic: everything is derived from the ledger's events
 * (their `autopsy`), never stored apart. Browser-safe.
 *
 *  - A confident miss (stated certain, graded wrong) opens a reconsolidation
 *    task on its primary entity. Window 1 opens 15 minutes after the miss
 *    (best within 6 hours, still open after): an independent right answer,
 *    with a stated confidence (unsure or certain), on another item. Window 2
 *    opens 24 hours after window 1 passed (best within 72 hours): the same
 *    on a third, distinct item, which closes the task. A new confident miss
 *    on the entity starts it over. Nothing is generated silently: a missing
 *    twin is asked for with one click.
 *  - The Personal Bug Library gathers misses by their bug slug across
 *    sessions and courses; a bug is resolved once every entity it touched
 *    closed its reconsolidation after its last occurrence.
 *  - A confusable pair is two entities a miss's autopsy confused (A↔B,
 *    canonical order); from two confusions on, it needs a discrimination
 *    vaccine until a vaccine run finishes after the last confusion.
 *
 * Triage answers and flashcard reviews never pass a window: they test
 * recognition or recall, not the corrected rule.
 */

import { parseEntityKey, type MasteryAutopsy, type MasteryEvent } from "./contract.ts";
import { assistanceOf, compareMasteryEvents, confidenceBandOfEvent, itemKeyOf } from "./engine.ts";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/** Window 1 opens this long after the confident miss… */
export const RECONSOLIDATION_WINDOW1_OPEN_MS = 15 * MINUTE_MS;
/** …and is best taken within this long of it (it stays open after). */
export const RECONSOLIDATION_WINDOW1_IDEAL_MS = 6 * HOUR_MS;
/** Window 2 opens this long after window 1 passed… */
export const RECONSOLIDATION_WINDOW2_OPEN_MS = 24 * HOUR_MS;
/** …and is best taken within this long of it. */
export const RECONSOLIDATION_WINDOW2_IDEAL_MS = 72 * HOUR_MS;
/** Confusions of one pair that call for a discrimination vaccine. */
export const CONFUSABLE_VACCINE_THRESHOLD = 2;
/** Assumed rules a bug keeps (newest first). */
export const BUG_RECENT_RULES_MAX = 3;

export interface PersonalBugEntry {
	slug: string;
	occurrences: number;
	/** Of them, stated certain. */
	overconfidentOccurrences: number;
	/** The entities it showed up on (the misses' primary entities). */
	entityKeys: string[];
	/** The rules assumed, newest first. */
	recentAssumedRules: string[];
	firstSeenAt: string;
	lastSeenAt: string;
	/** Every entity it touched closed its reconsolidation after its last
	 *  occurrence there; null while it is active. */
	resolvedAt: string | null;
}

export interface ConfusablePairEdge {
	/** `entityA|entityB`, `entityA < entityB`. */
	id: string;
	entityA: string;
	entityB: string;
	count: number;
	overconfidentCount: number;
	lastConfusedAt: string;
	/** `count ≥ 2` and no vaccine finished since the last confusion. */
	needsVaccine: boolean;
	lastVaccineAt: string | null;
}

export type ReconsolidationWindow = "window1_short" | "window2_spaced";
export type ReconsolidationStatus = "scheduled" | "ready" | "overdue";

export interface ReconsolidationTask {
	/** `rc:<the origin event's dedupe key>`: stable across an autopsy's re-record. */
	id: string;
	entityKey: string;
	originEventId: string;
	originQuestionId?: string;
	originAt: string;
	bugSlug?: string;
	assumedRule?: string;
	confusedWithKey?: string;
	stage: ReconsolidationWindow;
	/** When the current window opens… */
	opensAt: string;
	/** …and until when it is best taken. */
	idealUntilAt: string;
	status: ReconsolidationStatus;
	/** When window 1 passed (window 2 only). */
	window1PassedAt?: string;
	/** Bank questions that cannot pass it: the origin's, window 1's. */
	excludedQuestionIds: string[];
}

export interface ReconsolidationResolution {
	taskId: string;
	entityKey: string;
	bugSlug?: string;
	originAt: string;
	resolvedAt: string;
}

export interface ReconsolidationState {
	/** The open tasks, the most urgent first (overdue, ready, scheduled). */
	tasks: ReconsolidationTask[];
	/** The closed ones, oldest first. */
	resolved: ReconsolidationResolution[];
}

export interface BugLibraryView {
	bugs: PersonalBugEntry[];
	pairs: ConfusablePairEdge[];
	reconsolidation: ReconsolidationTask[];
}

/** A finished discrimination vaccine (a bank run with `vaccinePairId`). */
export interface MasteryVaccination {
	pairId: string;
	at: string;
}

/** The pair `a ↔ b` in canonical order; null for one entity or a bad key. */
export function canonicalConfusablePair(a: string, b: string): { id: string; entityA: string; entityB: string } | null {
	if (a === b || !parseEntityKey(a) || !parseEntityKey(b)) return null;
	const [entityA, entityB] = a < b ? [a, b] : [b, a];
	return { id: `${entityA}|${entityB}`, entityA, entityB };
}

/** The two entities of a pair id; null when malformed. */
export function parseConfusablePairId(id: unknown): { entityA: string; entityB: string } | null {
	if (typeof id !== "string") return null;
	const [a, b, ...rest] = id.split("|");
	if (rest.length > 0 || !a || !b) return null;
	const pair = canonicalConfusablePair(a, b);
	return pair && pair.id === id ? { entityA: pair.entityA, entityB: pair.entityB } : null;
}

/** A confident miss: graded wrong while stated certain. */
export function isConfidentMiss(event: MasteryEvent): boolean {
	return event.outcome === "incorrect" && !event.dontKnow && confidenceBandOfEvent(event) === "certain";
}

/** A success that can pass a window: independent, with a stated (non-guess)
 *  confidence, neither a triage item nor a flashcard. */
function passesWindow(event: MasteryEvent): boolean {
	if (event.outcome !== "correct" || event.source === "flashcards" || event.triageSubtype) return false;
	if (assistanceOf(event) !== "none" || event.givenAway || event.dontKnow) return false;
	const band = confidenceBandOfEvent(event);
	return band === "certain" || band === "unsure";
}

interface OpenTask {
	id: string;
	entityKey: string;
	originEventId: string;
	originQuestionId?: string;
	originAt: string;
	originMs: number;
	autopsy?: MasteryAutopsy;
	stage: ReconsolidationWindow;
	window1Ms: number | null;
	window1At: string | null;
	excludedItems: Set<string>;
	excludedQuestionIds: Set<string>;
}

function statusOf(nowMs: number, opensMs: number, idealUntilMs: number): ReconsolidationStatus {
	if (nowMs < opensMs) return "scheduled";
	return nowMs <= idealUntilMs ? "ready" : "overdue";
}

const STATUS_ORDER: Record<ReconsolidationStatus, number> = { overdue: 0, ready: 1, scheduled: 2 };

/** The reconsolidation queue and what it closed, from the ledger's events. */
export function deriveReconsolidation(events: readonly MasteryEvent[], nowMs: number): ReconsolidationState {
	const open = new Map<string, OpenTask>();
	const resolved: ReconsolidationResolution[] = [];
	// Only confident misses and possible passes matter: sort those alone.
	for (const event of events.filter((candidate) => isConfidentMiss(candidate) || passesWindow(candidate)).sort(compareMasteryEvents)) {
		const atMs = Date.parse(event.at);
		if (!Number.isFinite(atMs)) continue;
		const item = itemKeyOf(event);
		if (isConfidentMiss(event)) {
			const key = event.entityKeys[0];
			if (!key) continue;
			// A new confident miss starts the task over (the items already
			// used stay out).
			const prior = open.get(key);
			const excludedItems = new Set(prior?.excludedItems ?? []);
			const excludedQuestionIds = new Set(prior?.excludedQuestionIds ?? []);
			excludedItems.add(item);
			if (event.ref?.questionId) excludedQuestionIds.add(event.ref.questionId);
			open.set(key, {
				id: `rc:${event.dedupeKey}`,
				entityKey: key,
				originEventId: event.id,
				...(event.ref?.questionId ? { originQuestionId: event.ref.questionId } : {}),
				originAt: event.at,
				originMs: atMs,
				...(event.autopsy ? { autopsy: event.autopsy } : {}),
				stage: "window1_short",
				window1Ms: null,
				window1At: null,
				excludedItems,
				excludedQuestionIds,
			});
			continue;
		}
		if (!passesWindow(event)) continue;
		for (const key of event.entityKeys) {
			const task = open.get(key);
			if (!task || task.excludedItems.has(item)) continue;
			if (task.stage === "window1_short") {
				if (atMs < task.originMs + RECONSOLIDATION_WINDOW1_OPEN_MS) continue;
				task.stage = "window2_spaced";
				task.window1Ms = atMs;
				task.window1At = event.at;
				task.excludedItems.add(item);
				if (event.ref?.questionId) task.excludedQuestionIds.add(event.ref.questionId);
			} else if (task.window1Ms !== null && atMs >= task.window1Ms + RECONSOLIDATION_WINDOW2_OPEN_MS) {
				resolved.push({
					taskId: task.id,
					entityKey: key,
					...(task.autopsy?.bugSlug ? { bugSlug: task.autopsy.bugSlug } : {}),
					originAt: task.originAt,
					resolvedAt: event.at,
				});
				open.delete(key);
			}
		}
	}
	const tasks: ReconsolidationTask[] = [...open.values()].map((task) => {
		const window1 = task.stage === "window1_short";
		const opensMs = window1 ? task.originMs + RECONSOLIDATION_WINDOW1_OPEN_MS : task.window1Ms! + RECONSOLIDATION_WINDOW2_OPEN_MS;
		const idealUntilMs = window1 ? task.originMs + RECONSOLIDATION_WINDOW1_IDEAL_MS : task.window1Ms! + RECONSOLIDATION_WINDOW2_IDEAL_MS;
		return {
			id: task.id,
			entityKey: task.entityKey,
			originEventId: task.originEventId,
			...(task.originQuestionId ? { originQuestionId: task.originQuestionId } : {}),
			originAt: task.originAt,
			...(task.autopsy?.bugSlug ? { bugSlug: task.autopsy.bugSlug } : {}),
			...(task.autopsy?.assumedRule ? { assumedRule: task.autopsy.assumedRule } : {}),
			...(task.autopsy?.confusedWithKey ? { confusedWithKey: task.autopsy.confusedWithKey } : {}),
			stage: task.stage,
			opensAt: new Date(opensMs).toISOString(),
			idealUntilAt: new Date(idealUntilMs).toISOString(),
			status: statusOf(nowMs, opensMs, idealUntilMs),
			...(task.window1At ? { window1PassedAt: task.window1At } : {}),
			excludedQuestionIds: [...task.excludedQuestionIds],
		};
	});
	tasks.sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.opensAt.localeCompare(b.opensAt) || a.id.localeCompare(b.id));
	return { tasks, resolved };
}

/** The open reconsolidation tasks, the most urgent first. */
export function deriveReconsolidationQueue(events: readonly MasteryEvent[], nowMs: number): ReconsolidationTask[] {
	return deriveReconsolidation(events, nowMs).tasks;
}

/** The Personal Bug Library, the confusable pairs and the reconsolidation
 *  queue, from the ledger's events (and the finished vaccine runs). */
export function buildBugLibraryView(
	events: readonly MasteryEvent[],
	nowMs: number,
	options: { vaccinations?: readonly MasteryVaccination[] } = {},
): BugLibraryView {
	const { tasks, resolved } = deriveReconsolidation(events, nowMs);
	const bugs = new Map<string, PersonalBugEntry & { lastByEntity: Map<string, string> }>();
	const pairs = new Map<string, ConfusablePairEdge>();
	const autopsied = events.filter((event) => event.autopsy && (event.outcome === "incorrect" || event.outcome === "partial")).sort(compareMasteryEvents);
	for (const event of autopsied) {
		const autopsy = event.autopsy!;
		const key = event.entityKeys[0];
		if (!key) continue;
		const confident = confidenceBandOfEvent(event) === "certain";
		if (autopsy.bugSlug) {
			const entry = bugs.get(autopsy.bugSlug) ?? {
				slug: autopsy.bugSlug,
				occurrences: 0,
				overconfidentOccurrences: 0,
				entityKeys: [],
				recentAssumedRules: [],
				firstSeenAt: event.at,
				lastSeenAt: event.at,
				resolvedAt: null,
				lastByEntity: new Map<string, string>(),
			};
			entry.occurrences += 1;
			if (confident) entry.overconfidentOccurrences += 1;
			if (!entry.entityKeys.includes(key)) entry.entityKeys.push(key);
			entry.lastByEntity.set(key, event.at);
			entry.lastSeenAt = event.at;
			if (autopsy.assumedRule) {
				entry.recentAssumedRules = [autopsy.assumedRule, ...entry.recentAssumedRules.filter((rule) => rule !== autopsy.assumedRule)].slice(0, BUG_RECENT_RULES_MAX);
			}
			bugs.set(autopsy.bugSlug, entry);
		}
		if (autopsy.confusedWithKey) {
			const pair = canonicalConfusablePair(key, autopsy.confusedWithKey);
			if (pair) {
				const edge = pairs.get(pair.id) ?? { ...pair, count: 0, overconfidentCount: 0, lastConfusedAt: event.at, needsVaccine: false, lastVaccineAt: null };
				edge.count += 1;
				if (confident) edge.overconfidentCount += 1;
				edge.lastConfusedAt = event.at;
				pairs.set(pair.id, edge);
			}
		}
	}

	const openEntities = new Set(tasks.map((task) => task.entityKey));
	const lastResolution = new Map<string, string>();
	for (const resolution of resolved) {
		const prior = lastResolution.get(resolution.entityKey);
		if (!prior || prior < resolution.resolvedAt) lastResolution.set(resolution.entityKey, resolution.resolvedAt);
	}
	const library: PersonalBugEntry[] = [...bugs.values()].map(({ lastByEntity, ...entry }) => {
		let resolvedAt: string | null = null;
		for (const key of entry.entityKeys) {
			const closed = lastResolution.get(key);
			if (openEntities.has(key) || !closed || closed < lastByEntity.get(key)!) {
				resolvedAt = null;
				break;
			}
			if (!resolvedAt || resolvedAt < closed) resolvedAt = closed;
		}
		return { ...entry, resolvedAt };
	});
	library.sort(
		(a, b) =>
			Number(a.resolvedAt !== null) - Number(b.resolvedAt !== null) ||
			b.occurrences - a.occurrences ||
			b.lastSeenAt.localeCompare(a.lastSeenAt) ||
			a.slug.localeCompare(b.slug),
	);

	const vaccinatedAt = new Map<string, string>();
	for (const vaccination of options.vaccinations ?? []) {
		const prior = vaccinatedAt.get(vaccination.pairId);
		if (!prior || prior < vaccination.at) vaccinatedAt.set(vaccination.pairId, vaccination.at);
	}
	const edges = [...pairs.values()].map((edge) => {
		const lastVaccineAt = vaccinatedAt.get(edge.id) ?? null;
		return {
			...edge,
			lastVaccineAt,
			needsVaccine: edge.count >= CONFUSABLE_VACCINE_THRESHOLD && !(lastVaccineAt !== null && lastVaccineAt >= edge.lastConfusedAt),
		};
	});
	edges.sort((a, b) => Number(b.needsVaccine) - Number(a.needsVaccine) || b.count - a.count || b.lastConfusedAt.localeCompare(a.lastConfusedAt) || a.id.localeCompare(b.id));
	return { bugs: library, pairs: edges, reconsolidation: tasks };
}

/** The bugs and pairs that touch an entity (its drawer). */
export function bugLibraryForEntity(view: BugLibraryView, key: string): { bugs: PersonalBugEntry[]; pairs: ConfusablePairEdge[]; tasks: ReconsolidationTask[] } {
	return {
		bugs: view.bugs.filter((bug) => bug.entityKeys.includes(key)),
		pairs: view.pairs.filter((pair) => pair.entityA === key || pair.entityB === key),
		tasks: view.reconsolidation.filter((task) => task.entityKey === key),
	};
}

/** The other side of a pair. */
export function confusablePartnerOf(pair: Pick<ConfusablePairEdge, "entityA" | "entityB">, key: string): string {
	return pair.entityA === key ? pair.entityB : pair.entityA;
}

/** The two `<learner_mastery>` blocks (at most `limit` lines each): active
 *  bugs and confusable pairs, those touching `relevant` first (others only
 *  when recurring or due a vaccine); null when there is nothing to say. */
export function bugLibraryContextLines(
	view: Pick<BugLibraryView, "bugs" | "pairs">,
	titleOf: (key: string) => string,
	options: { relevant?: (key: string) => boolean; limit?: number } = {},
): string[] | null {
	const limit = options.limit ?? 3;
	const relevant = options.relevant ?? (() => true);
	const bugs = view.bugs
		.filter((bug) => bug.resolvedAt === null)
		.map((bug) => ({ bug, near: bug.entityKeys.some(relevant) }))
		.filter(({ bug, near }) => near || bug.occurrences >= 2)
		.sort((a, b) => Number(b.near) - Number(a.near))
		.slice(0, limit)
		.map(({ bug }) => bug);
	const pairs = view.pairs
		.map((pair) => ({ pair, near: relevant(pair.entityA) || relevant(pair.entityB) }))
		.filter(({ pair, near }) => near || pair.needsVaccine)
		.sort((a, b) => Number(b.near) - Number(a.near))
		.slice(0, limit)
		.map(({ pair }) => pair);
	if (bugs.length === 0 && pairs.length === 0) return null;
	const lines: string[] = [];
	if (bugs.length > 0) {
		lines.push("", "Recurring misconceptions (Personal Bug Library — name the bug and contrast it before it bites again):");
		for (const bug of bugs) {
			const on = bug.entityKeys.slice(0, 3).map(titleOf).join(", ");
			const confident = bug.overconfidentOccurrences > 0 ? `, ${bug.overconfidentOccurrences} confident` : "";
			const rule = bug.recentAssumedRules[0] ? ` — assumed: "${bug.recentAssumedRules[0]}"` : "";
			lines.push(`- ${bug.slug} ×${bug.occurrences}${confident} on ${on}${rule}`);
		}
	}
	if (pairs.length > 0) {
		lines.push("", "Confusable concept pairs (contrast explicitly, near-twin surfaces):");
		for (const pair of pairs) {
			const confident = pair.overconfidentCount > 0 ? `, ${pair.overconfidentCount} confident` : "";
			lines.push(`- ${titleOf(pair.entityA)} ↔ ${titleOf(pair.entityB)}: confused ${pair.count}×${confident}${pair.needsVaccine ? " (due a discrimination vaccine)" : ""}`);
		}
	}
	return lines;
}
