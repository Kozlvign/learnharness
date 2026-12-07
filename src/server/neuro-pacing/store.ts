/**
 * Neuro-pacing on disk (fork, Wave 3 — Pillar 3.4b):
 * `<data>/neuro-pacing/settings.json` (beside study time's own) and
 * `<data>/neuro-pacing/events.jsonl` (rests taken or skipped, nightly
 * replays done). Neither is study time nor mastery evidence.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../../config.ts";
import { emit } from "../../core/events.ts";
import {
	NEURO_PACING_EVENT_KINDS,
	parseNeuroPacingSettings,
	type NeuroPacingEvent,
	type NeuroPacingSettings,
} from "../../core/neuro-pacing/contract.ts";
import { writeFileAtomicSync } from "../../store/atomic-write.ts";

/** Kept in memory; older lines stay on disk. */
const EVENTS_READ_MAX = 2000;

export function neuroPacingDir(dataDir: string = PATHS.data): string {
	return path.join(dataDir, "neuro-pacing");
}

function settingsFile(dataDir?: string): string {
	return path.join(neuroPacingDir(dataDir), "settings.json");
}

function eventsFile(dataDir?: string): string {
	return path.join(neuroPacingDir(dataDir), "events.jsonl");
}

const settingsCache = new Map<string, { mtimeMs: number; settings: NeuroPacingSettings }>();

export function readNeuroPacingSettings(dataDir?: string): NeuroPacingSettings {
	const file = settingsFile(dataDir);
	let mtimeMs = -1;
	try {
		mtimeMs = fs.statSync(file).mtimeMs;
	} catch {
		/* absent: defaults */
	}
	const cached = settingsCache.get(file);
	if (cached && cached.mtimeMs === mtimeMs) return cached.settings;
	let settings = parseNeuroPacingSettings({});
	if (mtimeMs >= 0) {
		try {
			settings = parseNeuroPacingSettings(JSON.parse(fs.readFileSync(file, "utf8")));
		} catch {
			/* unreadable: defaults */
		}
	}
	settingsCache.set(file, { mtimeMs, settings });
	return settings;
}

/** Merge a patch over the current settings (never replace-whole). */
export function saveNeuroPacingSettings(patch: Record<string, unknown>, dataDir?: string): NeuroPacingSettings {
	const next = parseNeuroPacingSettings({ ...readNeuroPacingSettings(dataDir), ...patch, version: 1 });
	const file = settingsFile(dataDir);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	writeFileAtomicSync(file, `${JSON.stringify(next, null, 2)}\n`);
	settingsCache.delete(file);
	emit("neuro-pacing-changed", {});
	return next;
}

const eventsCache = new Map<string, { signature: string; events: NeuroPacingEvent[] }>();

function parseEvent(raw: unknown): NeuroPacingEvent | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const r = raw as Record<string, unknown>;
	if (typeof r.id !== "string" || typeof r.at !== "string" || !Number.isFinite(Date.parse(r.at))) return null;
	if (!(NEURO_PACING_EVENT_KINDS as readonly string[]).includes(r.kind as string)) return null;
	return r as unknown as NeuroPacingEvent;
}

/** The newest events, oldest first. */
export function readNeuroPacingEvents(dataDir?: string): NeuroPacingEvent[] {
	const file = eventsFile(dataDir);
	let signature = "absent";
	try {
		const stat = fs.statSync(file);
		signature = `${stat.size}:${stat.mtimeMs}`;
	} catch {
		return [];
	}
	const cached = eventsCache.get(file);
	if (cached && cached.signature === signature) return cached.events;
	const events: NeuroPacingEvent[] = [];
	for (const line of fs.readFileSync(file, "utf8").split("\n")) {
		if (!line.trim()) continue;
		try {
			const event = parseEvent(JSON.parse(line));
			if (event) events.push(event);
		} catch {
			/* a torn line is skipped */
		}
	}
	const kept = events.slice(-EVENTS_READ_MAX);
	eventsCache.set(file, { signature, events: kept });
	return kept;
}

export function appendNeuroPacingEvent(input: Omit<NeuroPacingEvent, "id" | "at">, at: string, dataDir?: string): NeuroPacingEvent {
	const event: NeuroPacingEvent = { id: `np_${Date.now().toString(36)}${crypto.randomBytes(3).toString("hex")}`, at, ...input };
	const file = eventsFile(dataDir);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.appendFileSync(file, `${JSON.stringify(event)}\n`, "utf8");
	eventsCache.delete(file);
	emit("neuro-pacing-changed", {});
	return event;
}

export function clearNeuroPacingCacheForTests(): void {
	settingsCache.clear();
	eventsCache.clear();
}
