/**
 * The mastery ledger, server storage (fork feature,
 * docs/questions-and-mastery.md):
 *
 *   <data>/mastery/events.jsonl   append-only evidence, one event per line
 *   <data>/mastery/entities.json  entity snapshots (titles kept after a
 *                                 session or proposition is deleted) and
 *                                 each session's plan edges
 *   <data>/mastery/sync.json      what was folded: each session file's
 *                                 signature, the reset cutoff, dates
 *   <data>/mastery/snapshot.json  the last replay and the FSRS calibration
 *                                 (a cache; rebuilt freely)
 *   <data>/mastery/settings.json  on/off (settings.ts)
 *
 * The ledger is independent of the sessions: deleting a session keeps its
 * evidence. Syncing folds only the session files whose signature changed,
 * so the first read backfills every old session and later reads are cheap.
 * Every change is synchronous (no interleaving in the process) and
 * announced as `mastery-changed`.
 */

import crypto from "node:crypto";
import { appendFileSync, closeSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { LEDGER_FILES, PATHS } from "../../../config.ts";
import type { ChatRecord } from "../../core/contracts/chat.ts";
import type { GraphChain, GraphNode } from "../../core/contracts/graph.ts";
import { getGraph } from "../../core/graph.ts";
import { graphMasteryEntity, masteryFoldOfChat, type MasteryEntityDraft } from "../../core/mastery/backfill.ts";
import {
	MASTERY_ENTITIES_VERSION,
	MASTERY_SNAPSHOT_VERSION,
	MASTERY_SYNC_VERSION,
	parseEntityKey,
	parseMasteryEvent,
	type MasteryEntity,
	type MasteryEvent,
	type MasteryEventDraft,
	type MasteryRetest,
} from "../../core/mastery/contract.ts";
import { buildMasteryDag, graphDagEdges, type MasteryDagEdge } from "../../core/mastery/dag.ts";
import { replayMastery } from "../../core/mastery/engine.ts";
import { DEFAULT_DAY_START_HOUR, defaultDayKeyOf } from "../../core/mastery/freshness.ts";
import { calibrateFsrsParams, FSRS_CALIBRATION_MIN_RETESTS, type FsrsCalibration } from "../../core/mastery/fsrs.ts";
import { buildMasteryOverview, type MasteryLedgerView } from "../../core/mastery/views.ts";
import { masteryContextNote } from "../../core/mastery/context.ts";
import { writeFileAtomicSync } from "../../store/atomic-write.ts";
import { stores } from "../stores.ts";
import { readGlossaryStore } from "../glossary/store.ts";
import { readStudyTimeSettings } from "../study-time/store.ts";
import { announceMastery, masteryDir, readMasterySettings } from "./settings.ts";

export { announceMastery, masteryDir, readMasterySettings, saveMasterySettings } from "./settings.ts";

const file = {
	events: () => path.join(masteryDir(), "events.jsonl"),
	entities: () => path.join(masteryDir(), "entities.json"),
	sync: () => path.join(masteryDir(), "sync.json"),
	snapshot: () => path.join(masteryDir(), "snapshot.json"),
};

function readJson(target: string): unknown {
	try {
		return JSON.parse(readFileSync(target, "utf8")) as unknown;
	} catch {
		return undefined;
	}
}

function writeJson(target: string, value: unknown, pretty = true): void {
	mkdirSync(path.dirname(target), { recursive: true });
	writeFileAtomicSync(target, `${pretty ? JSON.stringify(value, null, "\t") : JSON.stringify(value)}\n`, { allowInPlaceFallback: true });
}

function signatureOf(target: string): string {
	try {
		const stat = statSync(target);
		return `${stat.mtimeMs}:${stat.size}`;
	} catch {
		return "absent";
	}
}

function isObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

// ─── the sources a sync reads ───────────────────────────────────────────────

export interface MasteryChatFile {
	id: string;
	/** Changes whenever the session file changes. */
	signature: string;
}

export interface MasterySources {
	listChatFiles(): MasteryChatFile[];
	getChat(id: string): ChatRecord | null;
	readGraph(): { nodes: GraphNode[]; chains: GraphChain[] };
	graphSignature(): string;
	/** The study day's rollover hour (study time's setting). */
	dayStartHour(): number;
}

export const DEFAULT_MASTERY_SOURCES: MasterySources = {
	listChatFiles() {
		let names: string[];
		try {
			names = readdirSync(PATHS.chats);
		} catch {
			return [];
		}
		return names
			.filter((name) => name.endsWith(".json"))
			.map((name) => ({ id: name.slice(0, -5), signature: signatureOf(path.join(PATHS.chats, name)) }))
			.filter((entry) => entry.signature !== "absent");
	},
	getChat: (id) => stores.chatStore.getChat(id),
	readGraph: () => getGraph(stores.graphStore),
	graphSignature: () => `${signatureOf(LEDGER_FILES.nodes)}|${signatureOf(LEDGER_FILES.chains)}`,
	dayStartHour() {
		try {
			return readStudyTimeSettings().dayStartHour;
		} catch {
			return DEFAULT_DAY_START_HOUR;
		}
	},
};

// ─── events ─────────────────────────────────────────────────────────────────

interface EventsCache {
	file: string;
	signature: string;
	/** Effective events: one per dedupe key, the last line wins. */
	byKey: Map<string, MasteryEvent>;
}

const EVENTS_CACHE = Symbol.for("lh.mastery.events");
const SNAPSHOT_CACHE = Symbol.for("lh.mastery.snapshot");
const CALIBRATION_CACHE = Symbol.for("lh.mastery.calibration");
const globalState = globalThis as typeof globalThis & {
	[EVENTS_CACHE]?: EventsCache;
	[SNAPSHOT_CACHE]?: { signature: string; view: MasteryLedgerView };
	[CALIBRATION_CACHE]?: { retests: number; calibration: FsrsCalibration };
};

/** The FSRS curve is refitted once this many re-tests were added (or removed). */
export const FSRS_RECALIBRATE_EVERY_RETESTS = 5;

/** The learner's FSRS calibration, refitted when the re-tests grew by 5 or
 *  more, shrank, or just reached the minimum a fit needs. */
function calibrationFor(retests: readonly MasteryRetest[]): FsrsCalibration {
	const cached = globalState[CALIBRATION_CACHE];
	if (
		cached &&
		retests.length >= cached.retests &&
		retests.length - cached.retests < FSRS_RECALIBRATE_EVERY_RETESTS &&
		!(cached.retests < FSRS_CALIBRATION_MIN_RETESTS && retests.length >= FSRS_CALIBRATION_MIN_RETESTS)
	) {
		return cached.calibration;
	}
	const calibration = calibrateFsrsParams(retests, { at: new Date().toISOString() });
	globalState[CALIBRATION_CACHE] = { retests: retests.length, calibration };
	return calibration;
}

const LEGACY_VERDICT_SUFFIX = ":verdict";

/** A teach check graded by a later verdict was once stored under its own
 *  key (`teach:<chat>:<call>:verdict`), beside the check's ungraded answer,
 *  so both counted. They are one answer: read the verdict under the
 *  answer's key, the key the fold writes now. */
function canonicalDedupeKey(key: string): string {
	return key.startsWith("teach:") && key.endsWith(LEGACY_VERDICT_SUFFIX) ? key.slice(0, -LEGACY_VERDICT_SUFFIX.length) : key;
}

function eventsCache(): EventsCache {
	const target = file.events();
	const signature = signatureOf(target);
	const cached = globalState[EVENTS_CACHE];
	if (cached && cached.file === target && cached.signature === signature) return cached;
	const byKey = new Map<string, MasteryEvent>();
	if (signature !== "absent") {
		let text = "";
		try {
			text = readFileSync(target, "utf8");
		} catch {
			text = "";
		}
		for (const line of text.split("\n")) {
			if (!line.trim()) continue;
			let raw: unknown;
			try {
				raw = JSON.parse(line);
			} catch {
				continue; // a torn line: skipped
			}
			const event = parseMasteryEvent(raw);
			if (!event) continue;
			const key = canonicalDedupeKey(event.dedupeKey);
			if (key === event.dedupeKey) {
				byKey.set(key, event);
				continue;
			}
			// A legacy verdict line: it replaces the same answer's ungraded line.
			const prior = byKey.get(key);
			if (!prior || prior.outcome === "ungraded") byKey.set(key, { ...event, dedupeKey: key });
		}
	}
	const fresh: EventsCache = { file: target, signature, byKey };
	globalState[EVENTS_CACHE] = fresh;
	return fresh;
}

/** The effective events (a later line with the same dedupe key replaces an
 *  earlier one), in ledger order. */
export function readMasteryEvents(): MasteryEvent[] {
	return [...eventsCache().byKey.values()];
}

function newEventId(): string {
	return `me_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
}

/** Whether the file ends mid-line (a write cut off by a crash). */
function endsMidLine(target: string): boolean {
	let fd: number | null = null;
	try {
		const size = statSync(target).size;
		if (size === 0) return false;
		fd = openSync(target, "r");
		const last = Buffer.alloc(1);
		readSync(fd, last, 0, 1, size - 1);
		return last[0] !== 0x0a;
	} catch {
		return false;
	} finally {
		if (fd !== null) closeSync(fd);
	}
}

function appendEvents(events: readonly MasteryEvent[]): void {
	if (events.length === 0) return;
	const target = file.events();
	const cache = eventsCache();
	mkdirSync(path.dirname(target), { recursive: true });
	// A torn last line stays torn (and skipped); the new events start on a
	// line of their own.
	const lead = endsMidLine(target) ? "\n" : "";
	appendFileSync(target, lead + events.map((event) => `${JSON.stringify(event)}\n`).join(""), "utf8");
	for (const event of events) cache.byKey.set(event.dedupeKey, event);
	cache.signature = signatureOf(target);
}

/**
 * Record evidence that does not come from a session fold (the question
 * bank). A draft whose dedupe key is already in the ledger replaces it (a
 * regrade). Returns the stored events.
 */
export function recordMasteryEvents(drafts: readonly MasteryEventDraft[], options: { announce?: boolean } = {}): MasteryEvent[] {
	const recordedAt = new Date().toISOString();
	const events: MasteryEvent[] = [];
	for (const draft of drafts) {
		const event = parseMasteryEvent({ ...draft, id: newEventId(), recordedAt });
		if (event) events.push(event);
	}
	appendEvents(events);
	if (events.length > 0 && options.announce !== false) announceMastery();
	return events;
}

/**
 * Add the answer time to events already in the ledger that were recorded
 * without one (bank answers from before the fluency axis). Each event is
 * appended again under the same id, dedupe key and recorded time, so the
 * later line wins and links to the event (an attempt's `masteryEventId`)
 * hold. Events that already carry a time are left alone. Returns how many
 * were amended.
 */
export function amendMasteryEventsElapsedMs(
	amendments: ReadonlyArray<{ dedupeKey: string; elapsedMs: number }>,
	options: { announce?: boolean } = {},
): number {
	const cache = eventsCache();
	const events: MasteryEvent[] = [];
	for (const amendment of amendments) {
		const current = cache.byKey.get(amendment.dedupeKey);
		if (!current || current.elapsedMs !== undefined) continue;
		const event = parseMasteryEvent({ ...current, elapsedMs: amendment.elapsedMs });
		if (event?.elapsedMs !== undefined) events.push(event);
	}
	appendEvents(events);
	if (events.length > 0 && options.announce !== false) announceMastery();
	return events.length;
}

// ─── entities and sync bookkeeping ──────────────────────────────────────────

interface EntitiesFile {
	version: number;
	entities: Record<string, MasteryEntity>;
	/** Each teaching session's prerequisite edges, kept after deletion. */
	planEdges: Record<string, Array<[string, string]>>;
}

interface SyncFile {
	version: number;
	/** Session id → the signature of the file last folded. */
	chats: Record<string, string>;
	/** Evidence before this instant is not imported (set by a reset). */
	ingestSince: string | null;
	/** The first full fold. */
	backfilledAt: string | null;
	lastSyncAt: string | null;
	/** The graph ledgers' signature at the last refresh of propositions. */
	graphSignature: string | null;
}

function readEntitiesFile(): EntitiesFile {
	const raw = readJson(file.entities());
	const entities: Record<string, MasteryEntity> = {};
	const planEdges: Record<string, Array<[string, string]>> = {};
	if (isObject(raw)) {
		if (isObject(raw.entities)) {
			for (const [key, value] of Object.entries(raw.entities)) {
				if (isObject(value) && parseEntityKey(key) && value.key === key && typeof value.title === "string") {
					entities[key] = value as unknown as MasteryEntity;
				}
			}
		}
		if (isObject(raw.planEdges)) {
			for (const [chatId, value] of Object.entries(raw.planEdges)) {
				if (!Array.isArray(value)) continue;
				planEdges[chatId] = value.filter(
					(edge): edge is [string, string] => Array.isArray(edge) && edge.length === 2 && typeof edge[0] === "string" && typeof edge[1] === "string",
				);
			}
		}
	}
	return { version: MASTERY_ENTITIES_VERSION, entities, planEdges };
}

function readSyncFile(): SyncFile {
	const raw = readJson(file.sync());
	const r = isObject(raw) ? raw : {};
	const chats: Record<string, string> = {};
	if (isObject(r.chats)) for (const [id, sig] of Object.entries(r.chats)) if (typeof sig === "string") chats[id] = sig;
	const text = (value: unknown) => (typeof value === "string" && value ? value : null);
	return {
		version: MASTERY_SYNC_VERSION,
		chats,
		ingestSince: text(r.ingestSince),
		backfilledAt: text(r.backfilledAt),
		lastSyncAt: text(r.lastSyncAt),
		graphSignature: text(r.graphSignature),
	};
}

export interface MasterySyncInfo {
	ingestSince: string | null;
	backfilledAt: string | null;
	lastSyncAt: string | null;
}

export function readMasterySyncInfo(): MasterySyncInfo {
	const sync = readSyncFile();
	return { ingestSince: sync.ingestSince, backfilledAt: sync.backfilledAt, lastSyncAt: sync.lastSyncAt };
}

export interface MasterySyncResult {
	/** New events stored. */
	added: number;
	/** Stored events replaced (an ungraded answer graded later). */
	replaced: number;
	/** Session files folded. */
	folded: number;
	changed: boolean;
}

const NOTHING: MasterySyncResult = { added: 0, replaced: 0, folded: 0, changed: false };

/**
 * Fold the session files that changed since the last sync (all of them
 * with `force`) into the ledger, and keep the entity snapshots current.
 * Off in Settings, only a `manual` sync runs.
 */
export function syncMastery(
	options: { force?: boolean; manual?: boolean; announce?: boolean } = {},
	sources: MasterySources = DEFAULT_MASTERY_SOURCES,
): MasterySyncResult {
	if (!options.manual && !readMasterySettings().enabled) return NOTHING;
	const now = new Date().toISOString();
	const sync = readSyncFile();
	const entitiesFile = readEntitiesFile();
	const entities = entitiesFile.entities;
	const before = JSON.stringify(entitiesFile);
	const files = sources.listChatFiles();
	const live = new Set(files.map((entry) => entry.id));
	const pending = files.filter((entry) => options.force || sync.chats[entry.id] !== entry.signature);

	let graph: { nodes: GraphNode[]; chains: GraphChain[] } | null = null;
	const graphOf = () => {
		if (graph) return graph;
		try {
			graph = sources.readGraph();
		} catch (err) {
			console.error("[mastery] could not read the graph:", err);
			graph = { nodes: [], chains: [] };
		}
		return graph;
	};

	const existing = new Map(eventsCache().byKey);
	const referenced = new Set<string>();
	for (const event of existing.values()) for (const key of event.entityKeys) referenced.add(key);
	const fresh: MasteryEvent[] = [];
	let replaced = 0;

	const upsert = (draft: MasteryEntityDraft, firstSeenAt: string) => {
		const prior = entities[draft.key];
		const next: MasteryEntity = {
			...draft,
			firstSeenAt: prior?.firstSeenAt ?? (firstSeenAt < now ? firstSeenAt : now),
			updatedAt: prior?.updatedAt ?? now,
		};
		if (prior && JSON.stringify({ ...prior, updatedAt: next.updatedAt }) === JSON.stringify(next)) return;
		entities[draft.key] = { ...next, updatedAt: now };
	};
	const retire = (key: string, entity: MasteryEntity, missing: NonNullable<MasteryEntity["missing"]>) => {
		if (!referenced.has(key)) delete entities[key];
		else if (entity.missing !== missing) entities[key] = { ...entity, missing, updatedAt: now };
	};

	let folded = 0;
	for (const entry of pending) {
		let record: ChatRecord | null;
		try {
			record = sources.getChat(entry.id);
		} catch (err) {
			// Not marked as folded: the next sync tries again.
			console.error(`[mastery ${entry.id}] could not read the session:`, err);
			continue;
		}
		sync.chats[entry.id] = entry.signature;
		if (!record) continue;
		folded += 1;
		const fold = masteryFoldOfChat(record, record.kind === "practice" ? graphOf().nodes : []);
		for (const draft of fold.events) {
			if (sync.ingestSince && draft.at < sync.ingestSince) continue;
			const prior = existing.get(draft.dedupeKey);
			// Stored evidence is final, except an ungraded answer graded later.
			if (prior && !(prior.outcome === "ungraded" && draft.outcome !== "ungraded")) continue;
			const event = parseMasteryEvent({ ...draft, id: newEventId(), recordedAt: now });
			if (!event) continue;
			if (prior) replaced += 1;
			existing.set(event.dedupeKey, event);
			for (const key of event.entityKeys) referenced.add(key);
			fresh.push(event);
		}
		const createdAt = typeof record.createdAt === "string" && record.createdAt ? record.createdAt : now;
		if (record.kind === "practice") {
			const nodes = new Map(graphOf().nodes.map((node) => [node.id, node]));
			for (const draft of fold.entities) upsert(draft, nodes.get(draft.propositionId ?? "")?.createdAt ?? createdAt);
			continue;
		}
		const current = new Set(fold.entities.map((draft) => draft.key));
		for (const draft of fold.entities) upsert(draft, createdAt);
		if (fold.edges.length > 0) entitiesFile.planEdges[record.id] = fold.edges.map((edge: MasteryDagEdge) => [edge.from, edge.to]);
		else delete entitiesFile.planEdges[record.id];
		// Nodes that left the plan keep their history; untouched ones go.
		for (const [key, entity] of Object.entries(entities)) {
			if (entity.kind === "plan" && entity.chatId === record.id && !current.has(key)) retire(key, entity, "node-removed");
		}
		// Evidence about a node with no snapshot (removed from the plan before
		// the ledger first saw it): a minimal one.
		for (const draft of fold.events) {
			for (const key of draft.entityKeys) {
				const parsed = parseEntityKey(key);
				if (entities[key] || parsed?.kind !== "plan" || !referenced.has(key)) continue;
				entities[key] = {
					key,
					kind: "plan",
					title: parsed.nodeId,
					chatId: record.id,
					chatTitle: record.title,
					nodeId: parsed.nodeId,
					firstSeenAt: draft.at,
					updatedAt: now,
					missing: "node-removed",
				};
			}
		}
	}

	// Deleted sessions: their history stays, their untouched nodes go.
	for (const chatId of Object.keys(sync.chats)) {
		if (live.has(chatId)) continue;
		delete sync.chats[chatId];
		for (const [key, entity] of Object.entries(entities)) if (entity.chatId === chatId) retire(key, entity, "chat-deleted");
	}

	// Propositions: refresh their snapshots when the graph changed.
	const graphSignature = sources.graphSignature();
	if (graphSignature !== sync.graphSignature && Object.values(entities).some((entity) => entity.kind === "graph")) {
		const nodes = new Map(graphOf().nodes.map((node) => [node.id, node]));
		for (const [key, entity] of Object.entries(entities)) {
			if (entity.kind !== "graph") continue;
			const node = nodes.get(entity.propositionId ?? "");
			if (!node) {
				retire(key, entity, "proposition-deleted");
				continue;
			}
			const next: MasteryEntity = { ...graphMasteryEntity(node), firstSeenAt: entity.firstSeenAt, updatedAt: entity.updatedAt };
			if (JSON.stringify(next) !== JSON.stringify(entity)) entities[key] = { ...next, updatedAt: now };
		}
	}
	sync.graphSignature = graphSignature;

	appendEvents(fresh);
	const entitiesChanged = JSON.stringify(entitiesFile) !== before;
	if (entitiesChanged) writeJson(file.entities(), entitiesFile);
	sync.lastSyncAt = now;
	sync.backfilledAt ??= now;
	writeJson(file.sync(), sync);
	const changed = fresh.length > 0 || entitiesChanged;
	if (changed && options.announce !== false) announceMastery();
	return { added: fresh.length - replaced, replaced, folded, changed };
}

/**
 * Keep entity snapshots that do not come from a session fold (the bank's
 * topics) current. A snapshot is written only when it changed; `retire`
 * marks keys whose source is gone (kept while evidence names them).
 */
export function upsertMasteryEntities(
	drafts: readonly MasteryEntityDraft[],
	options: { retire?: readonly string[]; missing?: NonNullable<MasteryEntity["missing"]>; announce?: boolean } = {},
): boolean {
	const now = new Date().toISOString();
	const entitiesFile = readEntitiesFile();
	const before = JSON.stringify(entitiesFile);
	for (const draft of drafts) {
		if (!parseEntityKey(draft.key)) continue;
		const prior = entitiesFile.entities[draft.key];
		const next: MasteryEntity = { ...draft, firstSeenAt: prior?.firstSeenAt ?? now, updatedAt: prior?.updatedAt ?? now };
		if (prior && JSON.stringify(prior) === JSON.stringify(next)) continue;
		entitiesFile.entities[draft.key] = { ...next, updatedAt: now };
	}
	if (options.retire && options.retire.length > 0) {
		const referenced = new Set(readMasteryEvents().flatMap((event) => event.entityKeys));
		for (const key of options.retire) {
			const entity = entitiesFile.entities[key];
			if (!entity) continue;
			if (!referenced.has(key)) delete entitiesFile.entities[key];
			else if (entity.missing !== (options.missing ?? "topic-deleted")) entitiesFile.entities[key] = { ...entity, missing: options.missing ?? "topic-deleted", updatedAt: now };
		}
	}
	if (JSON.stringify(entitiesFile) === before) return false;
	writeJson(file.entities(), entitiesFile);
	if (options.announce !== false) announceMastery();
	return true;
}

// ─── the replay ─────────────────────────────────────────────────────────────

/** The replayed ledger, cached until the events, the entities, the graph or
 *  the study day's rollover hour change. */
export function masterySnapshot(sources: MasterySources = DEFAULT_MASTERY_SOURCES): MasteryLedgerView {
	const cache = eventsCache();
	const dayStartHour = sources.dayStartHour();
	const signature = `${cache.signature}|${signatureOf(file.entities())}|${sources.graphSignature()}|${dayStartHour}`;
	const cached = globalState[SNAPSHOT_CACHE];
	if (cached && cached.signature === signature) return cached.view;

	const entitiesFile = readEntitiesFile();
	const events = [...cache.byKey.values()];
	let chains: GraphChain[] = [];
	try {
		chains = sources.readGraph().chains;
	} catch (err) {
		console.error("[mastery] could not read the graph's chains:", err);
	}
	const dag = buildMasteryDag([
		...Object.values(entitiesFile.planEdges).flatMap((list) => list.map(([from, to]) => ({ from, to }))),
		...graphDagEdges(chains),
	]);
	const dayKeyOf = defaultDayKeyOf(dayStartHour);
	const replay = replayMastery(events, {
		dayKeyOf,
		prerequisitesOf: (key) => dag.prerequisites.get(key) ?? [],
	});
	const view: MasteryLedgerView = {
		events,
		entities: entitiesFile.entities,
		states: replay.states,
		transitions: replay.transitions,
		retests: replay.retests,
		dag,
		dayKeyOf,
		calibration: calibrationFor(replay.retests),
	};
	globalState[SNAPSHOT_CACHE] = { signature, view };
	try {
		writeJson(
			file.snapshot(),
			{
				version: MASTERY_SNAPSHOT_VERSION,
				computedAt: new Date().toISOString(),
				eventCount: events.length,
				states: [...replay.states.values()],
				transitions: replay.transitions,
				retests: replay.retests,
				calibration: view.calibration,
			},
			false,
		);
	} catch (err) {
		console.error("[mastery] could not save the snapshot:", err);
	}
	return view;
}

// ─── reset ──────────────────────────────────────────────────────────────────

/**
 * Clear the ledger. `rebuild` re-imports every live session right away (the
 * history of deleted sessions is lost); otherwise evidence from before now
 * is never imported again and only new work is recorded.
 */
export function resetMastery(options: { rebuild?: boolean } = {}, sources: MasterySources = DEFAULT_MASTERY_SOURCES): MasterySyncResult {
	const now = new Date().toISOString();
	for (const target of [file.events(), file.entities(), file.snapshot()]) rmSync(target, { force: true });
	delete globalState[EVENTS_CACHE];
	delete globalState[SNAPSHOT_CACHE];
	delete globalState[CALIBRATION_CACHE];
	const sync: SyncFile = {
		version: MASTERY_SYNC_VERSION,
		chats: {},
		ingestSince: options.rebuild ? null : now,
		backfilledAt: null,
		lastSyncAt: null,
		graphSignature: null,
	};
	writeJson(file.sync(), sync);
	const result = syncMastery({ manual: true, force: true, announce: false }, sources);
	announceMastery();
	return result;
}

function pickedPropositionIdsOf(messages: ChatRecord["messages"]): string[] | undefined {
	const ids: string[] = [];
	for (const m of messages) {
		if (m.role !== "custom" || m.customType !== "graph-context") continue;
		const details = m.details as { propositions?: Array<{ id?: unknown }> } | undefined;
		if (!Array.isArray(details?.propositions)) continue;
		for (const prop of details.propositions) {
			if (typeof prop?.id === "string" && prop.id) ids.push(prop.id);
		}
	}
	return ids.length > 0 ? [...new Set(ids)] : undefined;
}

function frequentGlossaryLookupsOf(chatId: string): Array<{ term: string; count: number }> {
	try {
		const lookups = readGlossaryStore().lookups[chatId] ?? [];
		if (lookups.length === 0) return [];
		const counts = new Map<string, { term: string; count: number }>();
		for (const item of lookups) {
			const term = typeof item.term === "string" ? item.term.trim() : "";
			if (!term) continue;
			const key = term.toLocaleLowerCase();
			const existing = counts.get(key);
			if (existing) existing.count += 1;
			else counts.set(key, { term, count: 1 });
		}
		return [...counts.values()]
			.filter((entry) => entry.count >= 3)
			.sort((a, b) => b.count - a.count || a.term.localeCompare(b.term))
			.slice(0, 5);
	} catch {
		return [];
	}
}

/** Build the compaction-proof `<learner_mastery>` digest for a Teaching or
 *  Practice chat turn. Returns undefined when mastery tracking is off or
 *  when there are no actionable items for this session. */
export function readMasteryContextNote(
	record: Pick<ChatRecord, "id" | "kind" | "messages">,
	sources: MasterySources = DEFAULT_MASTERY_SOURCES,
): string | undefined {
	try {
		if (!readMasterySettings().enabled) return undefined;
		const nowMs = Date.now();
		const ledger = masterySnapshot(sources);
		const mode = record.kind === "practice" ? "practice" : "teach";
		const overview = buildMasteryOverview(ledger, nowMs, mode === "teach" ? { kind: "plan", chatId: record.id } : { kind: "graph" });
		const propositionIds = mode === "practice" ? pickedPropositionIdsOf(record.messages) : undefined;
		const frequentGlossaryLookups = frequentGlossaryLookupsOf(record.id);
		return masteryContextNote(overview, {
			mode,
			chatId: record.id,
			propositionIds,
			nowMs,
			frequentGlossaryLookups,
		});
	} catch {
		return undefined;
	}
}

/** Forget the in-memory caches, as a fresh process would (tests). */
export function clearMasteryCacheForTests(): void {
	delete globalState[EVENTS_CACHE];
	delete globalState[SNAPSHOT_CACHE];
	delete globalState[CALIBRATION_CACHE];
}

/** Remove everything (tests). */
export function clearMasteryForTests(): void {
	rmSync(masteryDir(), { recursive: true, force: true });
	clearMasteryCacheForTests();
}
