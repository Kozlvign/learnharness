/**
 * The mastery ledger, server storage (fork feature,
 * docs/questions-and-mastery.md):
 *
 *   <data>/mastery/events.jsonl   append-only evidence, one event per line
 *   <data>/mastery/entities.json  entity snapshots (titles kept after a
 *                                 session or proposition is deleted),
 *                                 each session's plan edges (and which
 *                                 of them are Atlas `requires` edges,
 *                                 for their FIRe weight), and the
 *                                 links between plan nodes, propositions
 *                                 and bank topics (bridge.ts)
 *   <data>/mastery/sync.json      what was folded: each session file's
 *                                 signature, the flashcards file's, the
 *                                 reset cutoff, dates
 *   <data>/mastery/snapshot.json  the last replay and the FSRS calibration
 *                                 (a cache; rebuilt freely)
 *   <data>/mastery/settings.json  on/off and exam deadlines (settings.ts)
 *
 * The ledger is independent of the sessions: deleting a session keeps its
 * evidence. Syncing folds only the session files whose signature changed,
 * so the first read backfills every old session and later reads are cheap.
 * Every change is synchronous (no interleaving in the process) and
 * announced as `mastery-changed`.
 */

import crypto from "node:crypto";
import { appendFileSync, closeSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync } from "node:fs";
import { mkdir, writeFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { LEDGER_FILES, PATHS } from "../../../config.ts";
import type { ChatRecord } from "../../core/contracts/chat.ts";
import type { GraphChain, GraphNode } from "../../core/contracts/graph.ts";
import { getGraph } from "../../core/graph.ts";
import { graphMasteryEntity, masteryFoldOfChat, type MasteryEntityDraft } from "../../core/mastery/backfill.ts";
import {
	buildMasteryBridgeIndex,
	equivalentKeysOf,
	MASTERY_BRIDGE_ORIGINS,
	planGraphBridgesOfChat,
	provenanceIndex,
	topicBridgesOfQuestions,
	type MasteryBridge,
	type MasteryBridgeIndex,
	type MasteryBridgeOrigin,
} from "../../core/mastery/bridge.ts";
import {
	MASTERY_ENTITIES_VERSION,
	MASTERY_SNAPSHOT_VERSION,
	MASTERY_SYNC_VERSION,
	parseEntityKey,
	parseMasteryEvent,
	planEntityKey,
	type MasteryEntity,
	type MasteryEvent,
	type MasteryEventDraft,
	type MasteryRetest,
	type MasteryStage,
} from "../../core/mastery/contract.ts";
import { buildMasteryDag, graphDagEdges, type MasteryDag, type MasteryDagEdge } from "../../core/mastery/dag.ts";
import { fireEdgeWeight } from "../../core/mastery/fire.ts";
import { extendMasteryReplay, replayMastery, type MasteryReplay } from "../../core/mastery/engine.ts";
import { DEFAULT_DAY_START_HOUR, defaultDayKeyOf } from "../../core/mastery/freshness.ts";
import { calibrateFsrsParams, FSRS_CALIBRATION_MIN_RETESTS, type FsrsCalibration } from "../../core/mastery/fsrs.ts";
import { buildMasteryOverview, masteryEntityView, type MasteryEntityView, type MasteryLedgerView } from "../../core/mastery/views.ts";
import { masteryContextNote } from "../../core/mastery/context.ts";
import { derivePlanStatusesLh } from "../../core/contracts/plan.ts";
import { workedExampleScaffoldFor, type WorkedExamplePrescription } from "../../core/worked-example-fading.ts";
import { writeFileAtomicSync } from "../../store/atomic-write.ts";
import { stores } from "../stores.ts";
import { readGlossaryStore } from "../glossary/store.ts";
import { earnsImplicitCredit, flashcardMasteryEvents, implicitCreditRequests, readFlashcardsData, sendImplicitCredit, type ImplicitCreditRequest } from "./flashcards-bridge.ts";
import { questionsDir, readBank, readMasteryVaccinations } from "../questions/store.ts";
import { buildBugLibraryView, type BugLibraryView } from "../../core/mastery/bugs.ts";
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
		return `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}:${stat.ino}`;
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
	/** The question bank's topics and links, for the topic links
	 *  (bridge.ts); absent, topics are not linked. */
	questionLinks?(): { signature: string; questions: ReadonlyArray<{ topicId?: string; links: readonly string[] }> };
	/** The flashcard reviews as evidence (flashcards-bridge.ts); absent,
	 *  flashcards are not read. */
	flashcards?(): { signature: string; events: MasteryEventDraft[] };
	/** Where new successes ask the Flashcards plugin for implicit credit
	 *  (flashcards-bridge.ts); absent, no credit is sent. */
	creditFlashcards?(requests: ImplicitCreditRequest[]): void;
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
	questionLinks() {
		return { signature: signatureOf(path.join(questionsDir(), "store.json")), questions: readBank().questions };
	},
	flashcards() {
		const data = readFlashcardsData();
		return { signature: data.signature, events: flashcardMasteryEvents(data) };
	},
	// Tests never reach a plugin host.
	...(process.env.NODE_ENV === "test" ? {} : { creditFlashcards: sendImplicitCredit }),
};

// ─── events ─────────────────────────────────────────────────────────────────

interface EventsCache {
	file: string;
	signature: string;
	/** Effective events: one per dedupe key, the last line wins. */
	byKey: Map<string, MasteryEvent>;
	/** Events this process appended under new dedupe keys, in order: the
	 *  incremental replay applies the ones a cached replay has not seen. */
	appended: MasteryEvent[];
	/** Bumped when an append replaced a stored event (a regrade): the
	 *  replay before it no longer holds, so the next one is in full. */
	epoch: number;
}

interface SnapshotCache {
	signature: string;
	view: MasteryLedgerView;
	/** What the incremental path needs to extend this replay. */
	replay: MasteryReplay;
	/** The prerequisite edges and the study day the replay used: while
	 *  both hold, new events can extend it. */
	baseSignature: string;
	events: EventsCache;
	epoch: number;
	appendedCount: number;
}

const EVENTS_CACHE = Symbol.for("lh.mastery.events");
const SNAPSHOT_CACHE = Symbol.for("lh.mastery.snapshot");
const FILES_CACHE = Symbol.for("lh.mastery.files");
const CALIBRATION_CACHE = Symbol.for("lh.mastery.calibration");
const globalState = globalThis as typeof globalThis & {
	[EVENTS_CACHE]?: EventsCache;
	[SNAPSHOT_CACHE]?: SnapshotCache;
	[FILES_CACHE]?: Map<string, { signature: string; value: unknown }>;
	[CALIBRATION_CACHE]?: { retests: number; calibration: FsrsCalibration };
};

/** A JSON file's parsed content, cached by its signature: the entities and
 *  sync files are read on every turn, written far more rarely. The value
 *  is shared: callers that change it take a copy first. */
function readJsonCached(target: string): unknown {
	const signature = signatureOf(target);
	const cache = (globalState[FILES_CACHE] ??= new Map());
	const cached = cache.get(target);
	if (cached && cached.signature === signature) return cached.value;
	const value = signature === "absent" ? undefined : readJson(target);
	if (signatureOf(target) === signature) cache.set(target, { signature, value });
	else cache.delete(target);
	return value;
}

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
	const fresh: EventsCache = { file: target, signature, byKey, appended: [], epoch: 0 };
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
	const before = signatureOf(target);
	appendFileSync(target, lead + events.map((event) => `${JSON.stringify(event)}\n`).join(""), "utf8");
	if (before !== cache.signature) {
		// Someone else wrote the ledger since it was read: read it again.
		delete globalState[EVENTS_CACHE];
		return;
	}
	for (const event of events) {
		if (cache.byKey.has(event.dedupeKey)) {
			// A regrade: Map order keeps the old slot, and the replay changes
			// before the end. The next replay is in full.
			cache.epoch += 1;
			cache.byKey.set(event.dedupeKey, event);
		} else {
			cache.byKey.set(event.dedupeKey, event);
			cache.appended.push(event);
		}
	}
	cache.signature = signatureOf(target);
}

/**
 * Record evidence that does not come from a session fold (the question
 * bank). A draft whose dedupe key is already in the ledger replaces it (a
 * regrade). Returns the stored events.
 */
export function recordMasteryEvents(
	drafts: readonly MasteryEventDraft[],
	options: { announce?: boolean; sources?: MasterySources } = {},
): MasteryEvent[] {
	const recordedAt = new Date().toISOString();
	const events: MasteryEvent[] = [];
	for (const draft of drafts) {
		const event = parseMasteryEvent({ ...draft, id: newEventId(), recordedAt });
		if (event) events.push(event);
	}
	appendEvents(events);
	if (events.length > 0 && options.announce !== false) announceMastery(masteryScopeOf(events.flatMap((event) => event.entityKeys)));
	creditFlashcardsFor(events, options.sources ?? DEFAULT_MASTERY_SOURCES);
	return events;
}

/** Ask the Flashcards plugin to credit the cards behind new successes
 *  (flashcards-bridge.ts), a moment later, off the caller's path. */
function creditFlashcardsFor(events: readonly MasteryEvent[], sources: MasterySources): void {
	const send = sources.creditFlashcards;
	if (!send) return;
	const earning = events.filter(earnsImplicitCredit);
	if (earning.length === 0) return;
	setImmediate(() => {
		try {
			send(implicitCreditRequests(earning, masterySnapshot(sources)));
		} catch (err) {
			console.error("[mastery] could not credit the flashcards:", err);
		}
	});
}

/** The `mastery-changed` scope of a change to these entities: the sessions
 *  whose plan nodes it touches and the kinds it touches, the linked
 *  entities' included (evidence reaches them too, bridge.ts). */
export function masteryScopeOf(keys: Iterable<string>): { chatIds: string[]; kinds: MasteryEntity["kind"][] } {
	const chatIds = new Set<string>();
	const kinds = new Set<MasteryEntity["kind"]>();
	const index = bridgeIndex();
	const add = (key: string) => {
		const parsed = parseEntityKey(key);
		if (!parsed) return;
		kinds.add(parsed.kind);
		if (parsed.kind === "plan") chatIds.add(parsed.chatId);
	};
	for (const key of keys) {
		add(key);
		for (const linked of equivalentKeysOf(index, key)) add(linked);
	}
	return { chatIds: [...chatIds].sort(), kinds: [...kinds].sort() };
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

/** A stored `plan ↔ graph` link: plan key, graph key, origin, weight. */
type StoredPlanLink = [string, string, MasteryBridgeOrigin, number];
/** A stored `topic ↔ plan/graph` link: topic key, other key, weight. */
type StoredTopicLink = [string, string, number];

interface StoredBridges {
	/** Per teaching session, the fingerprint of the graph's provenance in it
	 *  when its links were found, and the links. Kept after deletion, like
	 *  the edges; a link is used while both its entities have snapshots. */
	plan: Record<string, { fingerprint: string; links: StoredPlanLink[] }>;
	/** The bank's links, and the bank file's signature when found. */
	topic: { signature: string; links: StoredTopicLink[] } | null;
}

interface EntitiesFile {
	version: number;
	entities: Record<string, MasteryEntity>;
	/** Each teaching session's prerequisite edges, kept after deletion. */
	planEdges: Record<string, Array<[string, string]>>;
	/** The ones among them that map an Atlas `requires` macro edge (the
	 *  rest are plan-tree edges). Absent on files written before kinds. */
	planRequiresEdges?: Record<string, Array<[string, string]>>;
	/** Absent until the first sync that finds them (then every session
	 *  with provenance is linked once). */
	bridges?: StoredBridges;
}

function isOrigin(value: unknown): value is MasteryBridgeOrigin {
	return typeof value === "string" && (MASTERY_BRIDGE_ORIGINS as readonly string[]).includes(value);
}

function readStoredBridges(raw: unknown): StoredBridges | undefined {
	if (!isObject(raw)) return undefined;
	const plan: StoredBridges["plan"] = {};
	if (isObject(raw.plan)) {
		for (const [chatId, value] of Object.entries(raw.plan)) {
			if (!isObject(value) || typeof value.fingerprint !== "string" || !Array.isArray(value.links)) continue;
			plan[chatId] = {
				fingerprint: value.fingerprint,
				links: value.links.filter(
					(link): link is StoredPlanLink =>
						Array.isArray(link) && link.length === 4 && typeof link[0] === "string" && typeof link[1] === "string" && isOrigin(link[2]) && typeof link[3] === "number",
				),
			};
		}
	}
	let topic: StoredBridges["topic"] = null;
	if (isObject(raw.topic) && typeof raw.topic.signature === "string" && Array.isArray(raw.topic.links)) {
		topic = {
			signature: raw.topic.signature,
			links: raw.topic.links.filter(
				(link): link is StoredTopicLink =>
					Array.isArray(link) && link.length === 3 && typeof link[0] === "string" && typeof link[1] === "string" && typeof link[2] === "number",
			),
		};
	}
	return { plan, topic };
}

/** The stored links whose two entities both have snapshots. */
function bridgesOf(entitiesFile: EntitiesFile): MasteryBridge[] {
	const stored = entitiesFile.bridges;
	if (!stored) return [];
	const out: MasteryBridge[] = [];
	const known = (key: string) => Boolean(entitiesFile.entities[key]);
	for (const entry of Object.values(stored.plan)) {
		for (const [a, b, origin, weight] of entry.links) if (known(a) && known(b)) out.push({ a, b, origin, weight });
	}
	for (const [a, b, weight] of stored.topic?.links ?? []) if (known(a) && known(b)) out.push({ a, b, origin: "question-link", weight });
	return out;
}

const BRIDGE_CACHE = Symbol.for("lh.mastery.bridges");

/** The link index of the entities file as it is now, cached by its
 *  signature. */
function bridgeIndex(): MasteryBridgeIndex {
	const signature = signatureOf(file.entities());
	const holder = globalThis as typeof globalThis & { [BRIDGE_CACHE]?: { signature: string; index: MasteryBridgeIndex } };
	const cached = holder[BRIDGE_CACHE];
	if (cached && cached.signature === signature) return cached.index;
	const index = buildMasteryBridgeIndex(bridgesOf(readEntitiesFile()));
	holder[BRIDGE_CACHE] = { signature, index };
	return index;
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
	/** The flashcards file's signature when its reviews were last folded. */
	flashcardsSignature: string | null;
}

function readEntitiesFile(): EntitiesFile {
	const raw = readJsonCached(file.entities());
	const entities: Record<string, MasteryEntity> = {};
	const planEdges: Record<string, Array<[string, string]>> = {};
	const planRequiresEdges: Record<string, Array<[string, string]>> = {};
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
				planEdges[chatId] = value.filter(isEdgePair);
			}
		}
		if (isObject(raw.planRequiresEdges)) {
			for (const [chatId, value] of Object.entries(raw.planRequiresEdges)) {
				if (!Array.isArray(value)) continue;
				const pairs = value.filter(isEdgePair);
				if (pairs.length > 0) planRequiresEdges[chatId] = pairs;
			}
		}
	}
	const bridges = isObject(raw) ? readStoredBridges(raw.bridges) : undefined;
	return {
		version: MASTERY_ENTITIES_VERSION,
		entities,
		planEdges,
		...(Object.keys(planRequiresEdges).length > 0 ? { planRequiresEdges } : {}),
		...(bridges ? { bridges } : {}),
	};
}

function isEdgePair(edge: unknown): edge is [string, string] {
	return Array.isArray(edge) && edge.length === 2 && typeof edge[0] === "string" && typeof edge[1] === "string";
}

/** Every stored prerequisite edge with its kind (fire.ts weights): plan
 *  edges are plan-tree edges unless stored as Atlas `requires` ones. */
function storedPlanEdges(entitiesFile: EntitiesFile): MasteryDagEdge[] {
	const edges: MasteryDagEdge[] = [];
	for (const [chatId, list] of Object.entries(entitiesFile.planEdges)) {
		const requires = new Set((entitiesFile.planRequiresEdges?.[chatId] ?? []).map(([from, to]) => `${from}\u0000${to}`));
		for (const [from, to] of list) edges.push({ from, to, kind: requires.has(`${from}\u0000${to}`) ? "atlas-requires" : "plan-tree" });
	}
	return edges;
}

/** The replay's DAG hooks (FIRe weights, knockout dependents). */
function dagReplayOptions(dag: MasteryDag) {
	return {
		prerequisitesOf: (key: string) => dag.prerequisites.get(key) ?? [],
		edgeWeightOf: (from: string, to: string) => fireEdgeWeight(dag, from, to),
		dependentsOf: (key: string) => dag.dependents.get(key) ?? [],
	};
}

function readSyncFile(): SyncFile {
	const raw = readJsonCached(file.sync());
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
		flashcardsSignature: text(r.flashcardsSignature),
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
	// Set by every change below: the file is written only when it changed
	// (no whole-file comparison). `touched` scopes the announcement.
	let entitiesDirty = false;
	const touched = new Set<string>();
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
	// The first fold backfills old work: it asks the flashcards for nothing.
	const backfilled = sync.backfilledAt !== null;
	const ingest = (draft: MasteryEventDraft) => {
		if (sync.ingestSince && draft.at < sync.ingestSince) return;
		const prior = existing.get(draft.dedupeKey);
		// Stored evidence is final, except an ungraded answer graded later.
		if (prior && !(prior.outcome === "ungraded" && draft.outcome !== "ungraded")) return;
		const event = parseMasteryEvent({ ...draft, id: newEventId(), recordedAt: now });
		if (!event) return;
		if (prior) replaced += 1;
		existing.set(event.dedupeKey, event);
		for (const key of event.entityKeys) referenced.add(key);
		fresh.push(event);
	};

	const upsert = (draft: MasteryEntityDraft, firstSeenAt: string) => {
		const prior = entities[draft.key];
		const next: MasteryEntity = {
			...draft,
			firstSeenAt: prior?.firstSeenAt ?? (firstSeenAt < now ? firstSeenAt : now),
			updatedAt: prior?.updatedAt ?? now,
		};
		if (prior && JSON.stringify({ ...prior, updatedAt: next.updatedAt }) === JSON.stringify(next)) return;
		entities[draft.key] = { ...next, updatedAt: now };
		entitiesDirty = true;
		touched.add(draft.key);
	};
	const retire = (key: string, entity: MasteryEntity, missing: NonNullable<MasteryEntity["missing"]>) => {
		if (!referenced.has(key)) {
			delete entities[key];
			entitiesDirty = true;
			touched.add(key);
		} else if (entity.missing !== missing) {
			entities[key] = { ...entity, missing, updatedAt: now };
			entitiesDirty = true;
			touched.add(key);
		}
	};

	// Links between universes (bridge.ts). The provenance index is read
	// only when a teaching session is folded or the graph changed.
	const firstLinking = !entitiesFile.bridges;
	const bridges: StoredBridges = entitiesFile.bridges ?? { plan: {}, topic: null };
	let provenance: ReturnType<typeof provenanceIndex<GraphNode>> | null = null;
	const provenanceOf = () => (provenance ??= provenanceIndex(graphOf().nodes));
	const linked = new Set<string>();
	let bridgesDirty = firstLinking;
	const linkSession = (record: ChatRecord) => {
		const entry = provenanceOf().get(record.id);
		const prior = bridges.plan[record.id];
		const links: StoredPlanLink[] = entry
			? planGraphBridgesOfChat(record, entry.nodes).map((link): StoredPlanLink => [link.a, link.b, link.origin, link.weight])
			: [];
		linked.add(record.id);
		if (links.length === 0) {
			if (!prior) return;
			delete bridges.plan[record.id];
		} else {
			const fingerprint = entry!.fingerprint;
			if (prior && prior.fingerprint === fingerprint && JSON.stringify(prior.links) === JSON.stringify(links)) return;
			bridges.plan[record.id] = { fingerprint, links };
		}
		bridgesDirty = true;
		for (const [a, b] of prior?.links ?? []) touched.add(a).add(b);
		for (const [a, b] of links) touched.add(a).add(b);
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
		for (const draft of fold.events) ingest(draft);
		const createdAt = typeof record.createdAt === "string" && record.createdAt ? record.createdAt : now;
		if (record.kind === "practice") {
			const nodes = new Map(graphOf().nodes.map((node) => [node.id, node]));
			for (const draft of fold.entities) upsert(draft, nodes.get(draft.propositionId ?? "")?.createdAt ?? createdAt);
			continue;
		}
		const current = new Set(fold.entities.map((draft) => draft.key));
		for (const draft of fold.entities) upsert(draft, createdAt);
		try {
			linkSession(record);
		} catch (err) {
			console.error(`[mastery ${record.id}] could not link the session's propositions:`, err);
		}
		const edges = fold.edges.map((edge: MasteryDagEdge): [string, string] => [edge.from, edge.to]);
		const requires = fold.edges.filter((edge) => edge.kind === "atlas-requires").map((edge): [string, string] => [edge.from, edge.to]);
		if (
			JSON.stringify(edges) !== JSON.stringify(entitiesFile.planEdges[record.id] ?? []) ||
			JSON.stringify(requires) !== JSON.stringify(entitiesFile.planRequiresEdges?.[record.id] ?? [])
		) {
			entitiesDirty = true;
			for (const draft of fold.entities) touched.add(draft.key);
		}
		if (edges.length > 0) entitiesFile.planEdges[record.id] = edges;
		else delete entitiesFile.planEdges[record.id];
		if (requires.length > 0) (entitiesFile.planRequiresEdges ??= {})[record.id] = requires;
		else if (entitiesFile.planRequiresEdges) {
			delete entitiesFile.planRequiresEdges[record.id];
			if (Object.keys(entitiesFile.planRequiresEdges).length === 0) delete entitiesFile.planRequiresEdges;
		}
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
				entitiesDirty = true;
				touched.add(key);
			}
		}
	}

	// Flashcard reviews (flashcards-bridge.ts), when the plugin's file changed.
	try {
		const cards = sources.flashcards?.();
		if (cards && (options.force || cards.signature !== sync.flashcardsSignature)) {
			const before = fresh.length;
			for (const draft of cards.events) ingest(draft);
			// A reviewed proposition needs a snapshot to be shown.
			const keys = new Set(fresh.slice(before).flatMap((event) => event.entityKeys));
			if (keys.size > 0) {
				const nodes = new Map(graphOf().nodes.map((node) => [node.id, node]));
				for (const key of keys) {
					if (entities[key]) continue;
					const parsed = parseEntityKey(key);
					const node = parsed?.kind === "graph" ? nodes.get(parsed.propositionId) : undefined;
					if (node) upsert(graphMasteryEntity(node), node.createdAt);
				}
			}
			sync.flashcardsSignature = cards.signature;
		}
	} catch (err) {
		console.error("[mastery] could not read the flashcard reviews:", err);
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
			if (JSON.stringify(next) !== JSON.stringify(entity)) {
				entities[key] = { ...next, updatedAt: now };
				entitiesDirty = true;
				touched.add(key);
			}
		}
	}
	// Sessions whose propositions changed without the session changing (an
	// extraction, a graph edit), and on the first linking every session.
	if (graphSignature !== sync.graphSignature || firstLinking) {
		const index = provenanceOf();
		for (const [chatId, entry] of index) {
			if (linked.has(chatId) || !live.has(chatId)) continue;
			if (!firstLinking && bridges.plan[chatId]?.fingerprint === entry.fingerprint) continue;
			let record: ChatRecord | null = null;
			try {
				record = sources.getChat(chatId);
			} catch (err) {
				console.error(`[mastery ${chatId}] could not read the session to link it:`, err);
				continue;
			}
			if (record && record.kind !== "practice") linkSession(record);
		}
		for (const chatId of Object.keys(bridges.plan)) {
			if (!index.has(chatId) && live.has(chatId) && !linked.has(chatId)) {
				for (const [a, b] of bridges.plan[chatId]!.links) touched.add(a).add(b);
				delete bridges.plan[chatId];
				bridgesDirty = true;
			}
		}
	}
	// The bank's topics.
	try {
		const bank = sources.questionLinks?.();
		if (bank && bank.signature !== bridges.topic?.signature) {
			const links = topicBridgesOfQuestions(bank.questions).map((link): StoredTopicLink => [link.a, link.b, link.weight]);
			const prior = bridges.topic?.links ?? [];
			if (JSON.stringify(prior) !== JSON.stringify(links)) {
				for (const [a, b] of [...prior, ...links]) touched.add(a).add(b);
			}
			bridges.topic = { signature: bank.signature, links };
			bridgesDirty = true;
		}
	} catch (err) {
		console.error("[mastery] could not read the question bank's links:", err);
	}
	if (bridgesDirty) {
		entitiesFile.bridges = bridges;
		entitiesDirty = true;
		// A linked proposition needs a snapshot to be shown and linked.
		const nodes = new Map(graphOf().nodes.map((node) => [node.id, node]));
		const graphKeys = new Set<string>();
		for (const entry of Object.values(bridges.plan)) for (const [, b] of entry.links) graphKeys.add(b);
		for (const [, b] of bridges.topic?.links ?? []) if (b.startsWith("graph:")) graphKeys.add(b);
		for (const key of graphKeys) {
			if (entities[key]) continue;
			const parsed = parseEntityKey(key);
			const node = parsed?.kind === "graph" ? nodes.get(parsed.propositionId) : undefined;
			if (node) upsert(graphMasteryEntity(node), node.createdAt);
		}
	}
	sync.graphSignature = graphSignature;

	appendEvents(fresh);
	const entitiesChanged = entitiesDirty;
	if (entitiesChanged) writeJson(file.entities(), entitiesFile);
	sync.lastSyncAt = now;
	sync.backfilledAt ??= now;
	writeJson(file.sync(), sync);
	const changed = fresh.length > 0 || entitiesChanged;
	if (changed && options.announce !== false) announceMastery(masteryScopeOf([...touched, ...fresh.flatMap((event) => event.entityKeys)]));
	if (backfilled) creditFlashcardsFor(fresh, sources);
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
	let chains: GraphChain[] = [];
	try {
		chains = sources.readGraph().chains;
	} catch (err) {
		console.error("[mastery] could not read the graph's chains:", err);
	}
	const edges: MasteryDagEdge[] = [...storedPlanEdges(entitiesFile), ...graphDagEdges(chains)];
	const bridgeList = bridgesOf(entitiesFile);
	// The replay depends on the events, the prerequisite edges, the links
	// and the study day only: a new proposition or a renamed node leaves it
	// valid.
	const baseSignature = `${dayStartHour}|${edges.map((edge) => `${edge.from}>${edge.to}${edge.kind ? `:${edge.kind}` : ""}`).join("\n")}|${bridgeList.map((link) => `${link.a}=${link.b}`).join("\n")}`;

	// The incremental path (docs/performance.md): only new events arrived,
	// all of them after the replay's last one. Same result as a full
	// replay, in O(new events).
	if (cached && cached.baseSignature === baseSignature && cached.events === cache && cached.epoch === cache.epoch && cache.appended.length >= cached.appendedCount) {
		const fresh = cache.appended.slice(cached.appendedCount);
		const index = cached.view.bridges;
		const replay = extendMasteryReplay(cached.replay, fresh, {
			dayKeyOf: cached.view.dayKeyOf,
			...dagReplayOptions(cached.view.dag),
			...(index && index.equivalents.size > 0 ? { equivalentsOf: (key: string) => equivalentKeysOf(index, key) } : {}),
		});
		if (replay) {
			const view: MasteryLedgerView = {
				...cached.view,
				events: fresh.length > 0 ? [...cached.view.events, ...fresh] : cached.view.events,
				entities: entitiesFile.entities,
				states: replay.states,
				transitions: replay.transitions,
				retests: replay.retests,
				calibration: calibrationFor(replay.retests),
			};
			globalState[SNAPSHOT_CACHE] = { signature, view, replay, baseSignature, events: cache, epoch: cache.epoch, appendedCount: cache.appended.length };
			if (fresh.length > 0) scheduleSnapshotFlush();
			return view;
		}
	}

	const events = [...cache.byKey.values()];
	const bridges = buildMasteryBridgeIndex(bridgeList);
	const dag = buildMasteryDag(edges, bridges);
	const dayKeyOf = defaultDayKeyOf(dayStartHour);
	const replay = replayMastery(events, {
		dayKeyOf,
		...dagReplayOptions(dag),
		...(bridges.equivalents.size > 0 ? { equivalentsOf: (key: string) => equivalentKeysOf(bridges, key) } : {}),
	});
	const view: MasteryLedgerView = {
		events,
		entities: entitiesFile.entities,
		states: replay.states,
		transitions: replay.transitions,
		retests: replay.retests,
		dag,
		bridges,
		dayKeyOf,
		calibration: calibrationFor(replay.retests),
	};
	globalState[SNAPSHOT_CACHE] = { signature, view, replay, baseSignature, events: cache, epoch: cache.epoch, appendedCount: cache.appended.length };
	scheduleSnapshotFlush();
	return view;
}

// ─── the snapshot file: a cache, written off the request path ───────────────

/** Replays this close together share one write of snapshot.json. */
export const SNAPSHOT_FLUSH_DELAY_MS = 5000;

const FLUSH_STATE = Symbol.for("lh.mastery.snapshot-flush");
const flushState = globalThis as typeof globalThis & {
	[FLUSH_STATE]?: { timer: ReturnType<typeof setTimeout> | null; running: Promise<void> | null };
};

function snapshotFlush() {
	return (flushState[FLUSH_STATE] ??= { timer: null, running: null });
}

/** snapshot.json is rebuilt freely and nothing reads it on the request
 *  path: a replay schedules one asynchronous write a moment later. */
function scheduleSnapshotFlush(): void {
	const state = snapshotFlush();
	if (state.timer) clearTimeout(state.timer);
	state.timer = setTimeout(() => {
		state.timer = null;
		void flushMasterySnapshot();
	}, SNAPSHOT_FLUSH_DELAY_MS);
	state.timer.unref?.();
}

/** Write the latest replay to snapshot.json now (shutdown, tests). Never
 *  throws: the file is only a cache. */
export async function flushMasterySnapshot(): Promise<void> {
	const state = snapshotFlush();
	if (state.timer) {
		clearTimeout(state.timer);
		state.timer = null;
	}
	if (state.running) await state.running.catch(() => undefined);
	const cached = globalState[SNAPSHOT_CACHE];
	if (!cached) return;
	const target = file.snapshot();
	const body = `${JSON.stringify({
		version: MASTERY_SNAPSHOT_VERSION,
		computedAt: new Date().toISOString(),
		eventCount: cached.view.events.length,
		states: [...cached.view.states.values()],
		transitions: cached.view.transitions,
		retests: cached.view.retests,
		calibration: cached.view.calibration,
	})}\n`;
	const temp = `${target}.tmp-${crypto.randomUUID()}`;
	const run = (async () => {
		try {
			await mkdir(path.dirname(target), { recursive: true });
			await writeFile(temp, body, "utf8");
			await rename(temp, target);
		} catch (err) {
			await rm(temp, { force: true }).catch(() => undefined);
			console.error("[mastery] could not save the snapshot:", err);
		}
	})();
	state.running = run;
	await run;
	if (state.running === run) state.running = null;
}

// ─── reset ──────────────────────────────────────────────────────────────────

/**
 * Clear the ledger. `rebuild` re-imports every live session right away (the
 * history of deleted sessions is lost); otherwise evidence from before now
 * is never imported again and only new work is recorded.
 */
export function resetMastery(options: { rebuild?: boolean } = {}, sources: MasterySources = DEFAULT_MASTERY_SOURCES): MasterySyncResult {
	const now = new Date().toISOString();
	cancelSnapshotFlush();
	for (const target of [file.events(), file.entities(), file.snapshot()]) rmSync(target, { force: true });
	delete globalState[EVENTS_CACHE];
	delete globalState[SNAPSHOT_CACHE];
	delete globalState[FILES_CACHE];
	delete globalState[CALIBRATION_CACHE];
	const sync: SyncFile = {
		version: MASTERY_SYNC_VERSION,
		chats: {},
		ingestSince: options.rebuild ? null : now,
		backfilledAt: null,
		lastSyncAt: null,
		graphSignature: null,
		flashcardsSignature: null,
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

/** Build the compaction-proof `<learner_mastery>` digest for a turn: a
 *  teaching session's plan nodes, a practice session's propositions, each
 *  with the entities linked to them (bridge.ts), or the prober's global
 *  digest (`probe`). Returns undefined when mastery tracking is off or
 *  when there are no actionable items. */
export function readMasteryContextNote(
	record: Pick<ChatRecord, "id" | "kind" | "messages"> & Partial<Pick<ChatRecord, "tree">>,
	sources: MasterySources = DEFAULT_MASTERY_SOURCES,
	mode: "teach" | "practice" | "probe" = record.kind === "practice" ? "practice" : "teach",
): string | undefined {
	try {
		if (!readMasterySettings().enabled) return undefined;
		const nowMs = Date.now();
		const ledger = masterySnapshot(sources);
		const propositionIds = mode === "practice" ? pickedPropositionIdsOf(record.messages) : undefined;
		let keys: Set<string> | undefined;
		if (mode !== "probe") {
			const own = new Set<string>();
			const picked = propositionIds ? new Set(propositionIds) : null;
			const add = (key: string, entity: Pick<MasteryEntity, "kind" | "chatId" | "propositionId">) => {
				if (mode === "teach" ? entity.kind === "plan" && entity.chatId === record.id : entity.kind === "graph" && (!picked || picked.has(entity.propositionId ?? ""))) own.add(key);
			};
			for (const [key, entity] of Object.entries(ledger.entities)) add(key, entity);
			if (mode === "practice") for (const key of ledger.states.keys()) if (!ledger.entities[key] && key.startsWith("graph:")) add(key, { kind: "graph", propositionId: key.slice(6) });
			keys = new Set(own);
			const index = ledger.bridges;
			if (index) for (const key of own) for (const linked of equivalentKeysOf(index, key)) keys.add(linked);
		}
		const overview = buildMasteryOverview(ledger, nowMs, keys ? { keys } : {});
		const activeNodeId = mode === "teach" ? currentPlanNodeOf(record) : null;
		let bugLibrary: BugLibraryView | undefined;
		try {
			bugLibrary = buildBugLibraryView(ledger.events, nowMs, { vaccinations: readMasteryVaccinations() });
		} catch (err) {
			console.error("[mastery] could not build the bug library for the digest:", err);
		}
		return masteryContextNote(overview, {
			mode,
			chatId: record.id,
			propositionIds,
			nowMs,
			...(activeNodeId ? { activeNodeId } : {}),
			...(mode !== "probe" ? { frequentGlossaryLookups: frequentGlossaryLookupsOf(record.id) } : {}),
			...(keys ? { keys } : {}),
			...(bugLibrary ? { bugLibrary } : {}),
			titleOf: (key) => ledger.entities[key]?.title,
		});
	} catch {
		return undefined;
	}
}

/** Each proposition's mastery view, for the map tools' tags (bridge.ts
 *  credits propositions from lessons and the bank). Empty when mastery
 *  tracking is off. */
export function readPropositionMastery(sources: MasterySources = DEFAULT_MASTERY_SOURCES): Map<string, MasteryEntityView> {
	const out = new Map<string, MasteryEntityView>();
	try {
		if (!readMasterySettings().enabled) return out;
		const nowMs = Date.now();
		const ledger = masterySnapshot(sources);
		for (const view of buildMasteryOverview(ledger, nowMs, { kind: "graph" }).entities) {
			if (view.propositionId) out.set(view.propositionId, view);
		}
	} catch (err) {
		console.error("[mastery] could not read the propositions' mastery:", err);
	}
	return out;
}

/** A teaching session's plan nodes' mastery views, by node id (the
 *  pedagogical supervisor, docs/rigor.md). Empty when mastery tracking is
 *  off. */
export function readPlanNodeMastery(chatId: string, sources: MasterySources = DEFAULT_MASTERY_SOURCES): Map<string, MasteryEntityView> {
	const out = new Map<string, MasteryEntityView>();
	try {
		if (!readMasterySettings().enabled) return out;
		const nowMs = Date.now();
		const ledger = masterySnapshot(sources);
		for (const entity of Object.values(ledger.entities)) {
			if (entity.kind !== "plan" || entity.chatId !== chatId || !entity.nodeId) continue;
			out.set(
				entity.nodeId,
				masteryEntityView(entity, ledger.states.get(entity.key), nowMs, ledger.dayKeyOf, {
					calibration: ledger.calibration,
					dag: ledger.dag,
				}),
			);
		}
	} catch (err) {
		console.error("[mastery] could not read the plan nodes' mastery:", err);
	}
	return out;
}

/** The node the session's latest tagged check is about (the plan's
 *  cursor); null without a plan or before any. */
function currentPlanNodeOf(record: Partial<Pick<ChatRecord, "tree" | "messages">>): string | null {
	try {
		return record.tree && record.messages ? derivePlanStatusesLh(record.tree, record.messages).current : null;
	} catch {
		return null;
	}
}

/** The worked-example scaffold the learner's mastery prescribes for a plan
 *  node (docs/worked-examples.md, "Fading and subgoals"): `nodeId`, else
 *  the session's current node. Null when mastery tracking is off or there
 *  is no node. */
export function readWorkedExampleScaffold(
	record: Pick<ChatRecord, "id"> & Partial<Pick<ChatRecord, "tree" | "messages">>,
	nodeId: string | undefined,
	sources: MasterySources = DEFAULT_MASTERY_SOURCES,
): WorkedExamplePrescription | null {
	try {
		if (!readMasterySettings().enabled) return null;
		const node = nodeId?.trim() || currentPlanNodeOf(record);
		if (!node) return null;
		const nowMs = Date.now();
		const ledger = masterySnapshot(sources);
		const key = planEntityKey(record.id, node);
		const entity = ledger.entities[key];
		if (!entity) return null;
		const view = masteryEntityView(entity, ledger.states.get(key), nowMs, ledger.dayKeyOf, { calibration: ledger.calibration, dag: ledger.dag });
		return { nodeId: node, scaffold: workedExampleScaffoldFor(view) };
	} catch (err) {
		console.error("[mastery] could not read the worked-example scaffold:", err);
		return null;
	}
}

/** A plan node's mastery stage, or undefined when the ledger is off or
 *  knows nothing of it (fork, Wave 2 — the error hunt's EH1 gate). */
export function readPlanNodeStage(
	record: Pick<ChatRecord, "id">,
	nodeId: string,
	sources: MasterySources = DEFAULT_MASTERY_SOURCES,
): MasteryStage | undefined {
	try {
		if (!readMasterySettings().enabled) return undefined;
		return masterySnapshot(sources).states.get(planEntityKey(record.id, nodeId))?.stage;
	} catch (err) {
		console.error("[mastery] could not read the node's stage:", err);
		return undefined;
	}
}

/** Forget the in-memory caches, as a fresh process would (tests). */
export function clearMasteryCacheForTests(): void {
	cancelSnapshotFlush();
	delete globalState[EVENTS_CACHE];
	delete globalState[SNAPSHOT_CACHE];
	delete globalState[FILES_CACHE];
	delete globalState[CALIBRATION_CACHE];
	delete (globalThis as Record<symbol, unknown>)[BRIDGE_CACHE];
}

function cancelSnapshotFlush(): void {
	const state = snapshotFlush();
	if (state.timer) clearTimeout(state.timer);
	state.timer = null;
}

/** Remove everything (tests). */
export function clearMasteryForTests(): void {
	rmSync(masteryDir(), { recursive: true, force: true });
	clearMasteryCacheForTests();
}
