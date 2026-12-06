/**
 * Disk persistence for adaptive multimodal explainers (fork feature,
 * docs/multimodal-explainers.md).
 *
 * Lives beside upstream records under `<data>/explainers/`:
 *   - `recasts/<chatId>.json`: per-message in-place recasts + Anki links
 *   - `events/<chatId>.json`: recent engagement events (capped) for quiet tutor signals
 *   - `settings.json`: optional dedicated recast model override
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PATHS } from "../../../config.ts";
import {
	isRecastTargetKind,
	parseExplainer,
	type RecastTargetKind,
	type SessionExplainerState,
	type StoredRecast,
} from "../../core/explainer/contract.ts";
import type { ExplainerEventKind, ExplainerInteractionEvent } from "../../core/explainer/signals.ts";

const MAX_EVENTS_PER_CHAT = 120;
const CHAT_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export interface ExplainerSettings {
	/** Optional provider:model override for in-place recast; unset follows session model. */
	recastModel?: string;
	recastThinkingLevel?: string;
}

function dataRoot(): string {
	return process.env.LH_DATA_DIR ? path.resolve(/* turbopackIgnore: true */ process.env.LH_DATA_DIR) : PATHS.data;
}

function explainersDir(): string {
	return path.join(/* turbopackIgnore: true */ dataRoot(), "explainers");
}

function recastsFile(chatId: string): string {
	return path.join(explainersDir(), "recasts", `${chatId}.json`);
}

function eventsFile(chatId: string): string {
	return path.join(explainersDir(), "events", `${chatId}.json`);
}

function settingsFile(): string {
	return path.join(explainersDir(), "settings.json");
}

function atomicWriteJson(file: string, data: unknown): void {
	mkdirSync(path.dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(data, null, "\t")}\n`, "utf8");
	renameSync(tmp, file);
}

function readJsonSafe(file: string): unknown {
	try {
		return JSON.parse(readFileSync(file, "utf8"));
	} catch {
		return null;
	}
}

export function isValidExplainerChatId(chatId: string): boolean {
	return CHAT_ID_RE.test(chatId);
}

export function readSessionExplainerState(chatId: string): SessionExplainerState {
	if (!isValidExplainerChatId(chatId)) return { recasts: {}, ankiCards: {} };
	const raw = readJsonSafe(recastsFile(chatId));
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { recasts: {}, ankiCards: {} };
	const record = raw as Record<string, unknown>;
	const recasts: SessionExplainerState["recasts"] = {};
	if (record.recasts && typeof record.recasts === "object" && !Array.isArray(record.recasts)) {
		for (const [messageId, byKind] of Object.entries(record.recasts as Record<string, unknown>)) {
			if (!byKind || typeof byKind !== "object" || Array.isArray(byKind)) continue;
			const clean: Partial<Record<RecastTargetKind, StoredRecast>> = {};
			for (const [k, v] of Object.entries(byKind as Record<string, unknown>)) {
				if (!isRecastTargetKind(k) || !v || typeof v !== "object" || Array.isArray(v)) continue;
				const item = v as Record<string, unknown>;
				const data = parseExplainer(item.data);
				if (!data) continue;
				clean[k] = {
					targetKind: k,
					data,
					createdAt: typeof item.createdAt === "number" ? item.createdAt : 0,
					...(typeof item.model === "string" ? { model: item.model } : {}),
					...(typeof item.ankiCardId === "string" ? { ankiCardId: item.ankiCardId } : {}),
				};
			}
			if (Object.keys(clean).length > 0) recasts[messageId] = clean;
		}
	}
	const ankiCards: Record<string, string> = {};
	if (record.ankiCards && typeof record.ankiCards === "object" && !Array.isArray(record.ankiCards)) {
		for (const [k, v] of Object.entries(record.ankiCards as Record<string, unknown>)) {
			if (typeof v === "string" && v.trim()) ankiCards[k] = v;
		}
	}
	return { recasts, ankiCards };
}

export function saveSessionRecast(chatId: string, messageId: string, recast: StoredRecast): SessionExplainerState {
	const state = readSessionExplainerState(chatId);
	const current = state.recasts[messageId] ?? {};
	state.recasts[messageId] = { ...current, [recast.targetKind]: recast };
	atomicWriteJson(recastsFile(chatId), state);
	return state;
}

export function saveExplainerAnkiCard(chatId: string, key: string, cardId: string): SessionExplainerState {
	const state = readSessionExplainerState(chatId);
	state.ankiCards[key] = cardId;
	atomicWriteJson(recastsFile(chatId), state);
	return state;
}

const VALID_EVENT_KINDS = new Set<ExplainerEventKind>([
	"recast_requested",
	"anatomy_part_clicked",
	"micro_check_answered",
	"sandbox_mission_completed",
	"sandbox_mission_skipped",
	"puzzle_completed",
	"puzzle_revealed",
	"chalkboard_played",
	"demo_discovery",
	"worked_example_step_completed",
	"worked_example_step_revealed",
	"worked_example_all_revealed",
]);

export function readExplainerEvents(chatId: string): ExplainerInteractionEvent[] {
	if (!isValidExplainerChatId(chatId)) return [];
	const raw = readJsonSafe(eventsFile(chatId));
	if (!Array.isArray(raw)) return [];
	return raw.filter((item): item is ExplainerInteractionEvent => (
		Boolean(item) && typeof item === "object" && !Array.isArray(item)
		&& typeof (item as ExplainerInteractionEvent).id === "string"
		&& VALID_EVENT_KINDS.has((item as ExplainerInteractionEvent).kind)
		&& typeof (item as ExplainerInteractionEvent).sourceId === "string"
	));
}

export function appendExplainerEvent(
	chatId: string,
	input: Omit<ExplainerInteractionEvent, "id" | "at">,
): ExplainerInteractionEvent {
	const event: ExplainerInteractionEvent = {
		id: `exp_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 8)}`,
		at: Date.now(),
		...input,
		...(input.label ? { label: input.label.slice(0, 240) } : {}),
	};
	const existing = readExplainerEvents(chatId);
	const next = [...existing, event].slice(-MAX_EVENTS_PER_CHAT);
	atomicWriteJson(eventsFile(chatId), next);
	return event;
}

export function readExplainerSettings(): ExplainerSettings {
	const raw = readJsonSafe(settingsFile());
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const r = raw as Record<string, unknown>;
	return {
		...(typeof r.recastModel === "string" && r.recastModel.trim() ? { recastModel: r.recastModel.trim() } : {}),
		...(typeof r.recastThinkingLevel === "string" && r.recastThinkingLevel.trim() ? { recastThinkingLevel: r.recastThinkingLevel.trim() } : {}),
	};
}

export function saveExplainerSettings(patch: ExplainerSettings): ExplainerSettings {
	const next: ExplainerSettings = {
		...(patch.recastModel?.trim() ? { recastModel: patch.recastModel.trim() } : {}),
		...(patch.recastThinkingLevel?.trim() ? { recastThinkingLevel: patch.recastThinkingLevel.trim() } : {}),
	};
	atomicWriteJson(settingsFile(), next);
	return next;
}

export function deleteSessionExplainers(chatId: string): void {
	if (!isValidExplainerChatId(chatId)) return;
	for (const file of [recastsFile(chatId), eventsFile(chatId)]) {
		try { rmSync(file, { force: true }); } catch { /* ignore */ }
	}
}
