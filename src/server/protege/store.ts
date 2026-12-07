/**
 * Disk persistence & ecosystem wiring for Protégé / Viva Voce sessions
 * (fork, Wave 2 — Pillar 2.2).
 *
 * Stored atomically under `<data>/protege/sessions/<id>.json` so main chat
 * transcripts stay clean while sessions survive restarts and can be launched
 * from Teaching, Atlas, Knowledge Graph, or Wave 3 Capstones.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../../config.ts";
import { recordAtlasHandover } from "../../core/atlas.ts";
import { emit } from "../../core/events.ts";
import { resolveGlossary } from "../../core/glossary/resolve.ts";
import type { LhMarkerMessage } from "../../core/native-messages.ts";
import {
	PROTEGE_SIGNAL_CUSTOM_TYPE,
	VIVA_VOCE_DURATION_SEC,
	buildProtegeSignal,
	chatIdOfProtegeTarget,
	deliveredProtegeSessionIds,
	isProtegeId,
	newProtegeId,
	parseProtegeSessionRecord,
	protegeMasteryEventDraft,
	type ProtegeMode,
	type ProtegeRubric,
	type ProtegeSessionRecord,
	type ProtegeTarget,
	type ProtegeTurn,
	type TabooTerm,
} from "../../core/protege/contract.ts";
import { selectTabooTerms } from "../../core/protege/taboo.ts";
import { readGlossaryStore } from "../glossary/store.ts";
import { readMasterySettings, recordMasteryEvents } from "../mastery/store.ts";
import { stores } from "../stores.ts";

function protegeSessionsDir(dataDir: string = PATHS.data): string {
	return path.join(dataDir, "protege", "sessions");
}

function sessionPath(id: string, dataDir: string = PATHS.data): string {
	return path.join(protegeSessionsDir(dataDir), `${id}.json`);
}

function writeJsonAtomic(filePath: string, data: unknown): void {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf-8");
	fs.renameSync(tmp, filePath);
}

export function readProtegeSession(id: string, dataDir: string = PATHS.data): ProtegeSessionRecord | null {
	if (!isProtegeId(id)) return null;
	const file = sessionPath(id, dataDir);
	if (!fs.existsSync(file)) return null;
	try {
		return parseProtegeSessionRecord(JSON.parse(fs.readFileSync(file, "utf-8")));
	} catch {
		return null;
	}
}

export function saveProtegeSession(session: ProtegeSessionRecord, dataDir: string = PATHS.data): ProtegeSessionRecord {
	writeJsonAtomic(sessionPath(session.id, dataDir), session);
	return session;
}

export function deleteProtegeSession(id: string, dataDir: string = PATHS.data): boolean {
	if (!isProtegeId(id)) return false;
	const file = sessionPath(id, dataDir);
	if (!fs.existsSync(file)) return false;
	fs.unlinkSync(file);
	return true;
}

/** List all Protégé / Viva Voce sessions (optionally filtered by chatId), newest first. */
export function listProtegeSessions(opts: { chatId?: string; limit?: number; dataDir?: string } = {}): ProtegeSessionRecord[] {
	const dir = protegeSessionsDir(opts.dataDir);
	if (!fs.existsSync(dir)) return [];
	const out: ProtegeSessionRecord[] = [];
	for (const name of fs.readdirSync(dir)) {
		if (!name.endsWith(".json")) continue;
		const id = name.slice(0, -5);
		const rec = readProtegeSession(id, opts.dataDir);
		if (!rec) continue;
		if (opts.chatId && chatIdOfProtegeTarget(rec.target) !== opts.chatId) continue;
		out.push(rec);
	}
	out.sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0));
	return opts.limit ? out.slice(0, opts.limit) : out;
}

/** Resolve 3–5 Taboo terms for a target using the session's Living Glossary. */
export function resolveTabooTermsForTarget(target: ProtegeTarget, suggestedTerms?: readonly string[]): TabooTerm[] {
	const chatId = chatIdOfProtegeTarget(target);
	let glossaryEntries: ReturnType<typeof resolveGlossary> = [];
	try {
		const store = readGlossaryStore();
		const muted = chatId ? (store.muted[chatId] ?? []) : [];
		const lookups = chatId ? (store.lookups[chatId] ?? []) : [];
		const graphNodes = stores.graphStore.readNodes().map((n) => ({ id: n.id, name: n.name }));
		glossaryEntries = resolveGlossary({ entries: store.entries, chatId, muted, lookups, nodes: graphNodes });
	} catch {
		glossaryEntries = [];
	}
	return selectTabooTerms({ target, glossary: glossaryEntries, suggestedTerms });
}

export function createProtegeSession(input: {
	mode: ProtegeMode;
	target: ProtegeTarget;
	tabooEnabled?: boolean;
	tabooTerms?: TabooTerm[];
	suggestedTaboo?: readonly string[];
	durationTargetSec?: number;
	initialBug?: string;
	dataDir?: string;
}): ProtegeSessionRecord {
	const now = new Date().toISOString();
	const tabooTerms = input.tabooTerms ?? resolveTabooTermsForTarget(input.target, input.suggestedTaboo);
	const session: ProtegeSessionRecord = {
		id: newProtegeId("prot"),
		mode: input.mode,
		target: input.target,
		tabooEnabled: input.tabooEnabled ?? true,
		tabooTerms,
		...(input.mode === "viva-voce" ? { durationTargetSec: input.durationTargetSec ?? VIVA_VOCE_DURATION_SEC } : {}),
		...(input.initialBug ? { initialBug: input.initialBug } : {}),
		turns: [],
		status: "active",
		createdAt: now,
		updatedAt: now,
	};
	return saveProtegeSession(session, input.dataDir);
}

export function appendProtegeTurn(id: string, turn: Omit<ProtegeTurn, "id" | "at"> & { id?: string; at?: string }, dataDir?: string): ProtegeSessionRecord | null {
	const session = readProtegeSession(id, dataDir);
	if (!session) return null;
	const now = turn.at ?? new Date().toISOString();
	const entry: ProtegeTurn = {
		...turn,
		id: turn.id ?? newProtegeId("pt"),
		at: now,
	};
	const updated: ProtegeSessionRecord = {
		...session,
		turns: [...session.turns, entry],
		updatedAt: now,
	};
	return saveProtegeSession(updated, dataDir);
}

/** Complete a Protégé / Viva Voce session with its rubric and record Rung 5–6 mastery evidence. */
export function completeProtegeSession(
	id: string,
	rubric: ProtegeRubric,
	opts: { dataDir?: string; recordMastery?: boolean } = {},
): ProtegeSessionRecord | null {
	const session = readProtegeSession(id, opts.dataDir);
	if (!session) return null;
	const now = new Date().toISOString();
	const completed: ProtegeSessionRecord = {
		...session,
		status: "completed",
		rubric,
		completedAt: now,
		updatedAt: now,
	};

	if (opts.recordMastery !== false) {
		try {
			if (readMasterySettings().enabled) {
				const draft = protegeMasteryEventDraft(completed);
				if (draft) {
					const [saved] = recordMasteryEvents([draft]);
					if (saved) completed.masteryEventId = saved.id;
				}
			}
		} catch (err) {
			console.error(`[protege ${id}] could not record mastery evidence:`, err);
		}
	}

	return saveProtegeSession(completed, opts.dataDir);
}

/** Merge a completed session's solid points & exposed gaps into the Atlas PlanHandover (A6). */
export function applyProtegeToAtlasHandover(
	id: string,
	opts: { planId?: string; nextStatus?: "consolidated" | "paused"; dataDir?: string } = {},
): { ok: true; session: ProtegeSessionRecord } | { ok: false; error: string; status: number } {
	const session = readProtegeSession(id, opts.dataDir);
	if (!session) return { ok: false, error: "Protégé session not found.", status: 404 };
	if (session.status !== "completed" || !session.rubric) {
		return { ok: false, error: "Finish the defense and generate the rubric before applying to handover.", status: 409 };
	}
	const chatId = chatIdOfProtegeTarget(session.target);
	if (!chatId) return { ok: false, error: "This defense is not linked to a course session with an Atlas.", status: 400 };
	const chat = stores.chatStore.getChat(chatId);
	if (!chat?.atlas) return { ok: false, error: "Course session has no multi-plan Atlas.", status: 400 };

	const targetPlanId =
		opts.planId
		?? (session.target.kind === "atlas-plan" ? session.target.planId : session.target.kind === "plan-node" ? session.target.planId : undefined)
		?? chat.atlas.activePlanId;
	const plan = chat.atlas.plans.find((p) => p.id === targetPlanId);
	if (!plan) return { ok: false, error: `Atlas plan "${targetPlanId}" not found.`, status: 404 };

	const existing = plan.handover;
	const mergedSolid = [...new Set([...(existing?.solid ?? []), ...session.rubric.solidPoints])];
	const mergedGaps = [...new Set([...(existing?.fragileGaps ?? []), ...session.rubric.exposedGaps])];
	const clicks = existing?.clicks ?? [];
	const impactOnNext = existing?.impactOnNext ?? session.rubric.summary;

	const nextAtlas = recordAtlasHandover(
		chat.atlas,
		targetPlanId,
		{ solid: mergedSolid, fragileGaps: mergedGaps, clicks, impactOnNext },
		opts.nextStatus,
	);
	stores.chatStore.saveAtlas?.(chatId, nextAtlas);
	emit("record-changed", { chatId });

	const updated = saveProtegeSession({ ...session, handoverApplied: true, updatedAt: new Date().toISOString() }, opts.dataDir);
	return { ok: true, session: updated };
}

/** Cache-safe quiet signal updates admitted via `contextUpdates` before the next tutor turn. */
export function protegeSignalUpdates(
	chatId: string,
	history: ReadonlyArray<{ role?: string; customType?: string; details?: unknown }>,
	dataDir?: string,
): LhMarkerMessage[] {
	try {
		const sessions = listProtegeSessions({ chatId, limit: 10, dataDir });
		if (sessions.length === 0) return [];
		const signal = buildProtegeSignal(sessions, deliveredProtegeSessionIds(history));
		if (!signal) return [];
		const now = Date.now();
		return [{
			id: `prs_${now.toString(36)}_${crypto.randomUUID().slice(0, 8)}`,
			role: "custom",
			customType: PROTEGE_SIGNAL_CUSTOM_TYPE,
			content: signal.text,
			display: false,
			details: signal.details,
			timestamp: now,
		}];
	} catch (err) {
		console.error(`[protege ${chatId}] could not build quiet signal:`, err);
		return [];
	}
}
