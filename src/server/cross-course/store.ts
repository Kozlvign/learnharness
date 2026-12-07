/**
 * Cross-course synthesis on disk (fork, Wave 3 — Pillar 3.2):
 * `<data>/synthesis/` holds `bridges.json` (the bridges and the scans that
 * found them), `chimeras.json`, `capstones.json` and `settings.json`
 * (beside the Wave 3 workers' `usage.jsonl`). Each collection is read
 * whole, cached by the file's signature, and written atomically.
 */
import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../../config.ts";
import {
	parseCapstoneProject,
	parseChimeraProblem,
	parseCrossCourseBridge,
	parseIsomorphismScan,
	parseSynthesisSettings,
	type CapstoneProject,
	type ChimeraProblem,
	type CrossCourseBridge,
	type IsomorphismScanRecord,
	type SynthesisSettings,
} from "../../core/cross-course/contract.ts";
import { writeFileAtomicSync } from "../../store/atomic-write.ts";

/** Scans kept (the newest). */
const SCANS_KEPT = 200;

export function synthesisDir(dataDir: string = PATHS.data): string {
	return path.join(dataDir, "synthesis");
}

function signatureOf(file: string): string {
	try {
		const stat = fs.statSync(file);
		return `${stat.size}:${stat.mtimeMs}`;
	} catch {
		return "absent";
	}
}

const caches = new Map<string, { signature: string; value: unknown }>();

function readJson<T>(file: string, parse: (raw: unknown) => T): T {
	const signature = signatureOf(file);
	const cached = caches.get(file);
	if (cached && cached.signature === signature) return cached.value as T;
	let raw: unknown = {};
	if (signature !== "absent") {
		try {
			raw = JSON.parse(fs.readFileSync(file, "utf-8"));
		} catch (err) {
			console.error(`[synthesis] could not read ${path.basename(file)}:`, err);
		}
	}
	const value = parse(raw);
	caches.set(file, { signature, value });
	return value;
}

function writeJson(file: string, value: unknown): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	writeFileAtomicSync(file, `${JSON.stringify(value, null, 2)}\n`);
	// Drop any cached parsed view; the disk envelope may differ from the parsed return shape.
	caches.delete(file);
}

function list<T>(raw: unknown, field: string, parse: (item: unknown) => T | null): T[] {
	const items = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>)[field] : undefined;
	return Array.isArray(items) ? items.map(parse).filter((item): item is T => item !== null) : [];
}

// ─── bridges and scans ──────────────────────────────────────────────────────

export interface BridgesFile {
	version: 1;
	bridges: CrossCourseBridge[];
	scans: IsomorphismScanRecord[];
}

function bridgesFile(dataDir?: string): string {
	return path.join(synthesisDir(dataDir), "bridges.json");
}

export function readBridgesFile(dataDir?: string): BridgesFile {
	return readJson(bridgesFile(dataDir), (raw) => ({ version: 1, bridges: list(raw, "bridges", parseCrossCourseBridge), scans: list(raw, "scans", parseIsomorphismScan) }));
}

export function listBridges(dataDir?: string): CrossCourseBridge[] {
	return readBridgesFile(dataDir).bridges;
}

export function readBridge(id: string, dataDir?: string): CrossCourseBridge | null {
	return listBridges(dataDir).find((bridge) => bridge.id === id) ?? null;
}

export function listScans(dataDir?: string): IsomorphismScanRecord[] {
	return readBridgesFile(dataDir).scans;
}

/** Insert or replace bridges by id, and record a scan. */
export function saveBridges(bridges: readonly CrossCourseBridge[], scan?: IsomorphismScanRecord, dataDir?: string): void {
	const current = readBridgesFile(dataDir);
	const byId = new Map(current.bridges.map((bridge) => [bridge.id, bridge]));
	for (const bridge of bridges) byId.set(bridge.id, bridge);
	const scans = scan ? [...current.scans, scan].slice(-SCANS_KEPT) : current.scans;
	writeJson(bridgesFile(dataDir), { version: 1, bridges: [...byId.values()], scans } satisfies BridgesFile);
}

// ─── chimeras ───────────────────────────────────────────────────────────────

function chimerasFile(dataDir?: string): string {
	return path.join(synthesisDir(dataDir), "chimeras.json");
}

export function listChimeras(dataDir?: string): ChimeraProblem[] {
	return readJson(chimerasFile(dataDir), (raw) => list(raw, "chimeras", parseChimeraProblem));
}

export function readChimera(id: string, dataDir?: string): ChimeraProblem | null {
	return listChimeras(dataDir).find((chimera) => chimera.id === id) ?? null;
}

export function saveChimeras(chimeras: readonly ChimeraProblem[], dataDir?: string): void {
	const byId = new Map(listChimeras(dataDir).map((chimera) => [chimera.id, chimera]));
	for (const chimera of chimeras) byId.set(chimera.id, chimera);
	writeJson(chimerasFile(dataDir), { version: 1, chimeras: [...byId.values()] });
}

// ─── capstones ──────────────────────────────────────────────────────────────

function capstonesFile(dataDir?: string): string {
	return path.join(synthesisDir(dataDir), "capstones.json");
}

export function listCapstones(dataDir?: string): CapstoneProject[] {
	return readJson(capstonesFile(dataDir), (raw) => list(raw, "capstones", parseCapstoneProject));
}

export function readCapstone(id: string, dataDir?: string): CapstoneProject | null {
	return listCapstones(dataDir).find((capstone) => capstone.id === id) ?? null;
}

export function saveCapstones(capstones: readonly CapstoneProject[], dataDir?: string): void {
	const byId = new Map(listCapstones(dataDir).map((capstone) => [capstone.id, capstone]));
	for (const capstone of capstones) byId.set(capstone.id, capstone);
	writeJson(capstonesFile(dataDir), { version: 1, capstones: [...byId.values()] });
}

// ─── settings ───────────────────────────────────────────────────────────────

function settingsFile(dataDir?: string): string {
	return path.join(synthesisDir(dataDir), "settings.json");
}

export function readSynthesisSettings(dataDir?: string): SynthesisSettings {
	return readJson(settingsFile(dataDir), parseSynthesisSettings);
}

/** Merge a patch over the current settings (never replace-whole). */
export function saveSynthesisSettings(patch: Record<string, unknown>, dataDir?: string): SynthesisSettings {
	const next = parseSynthesisSettings({ ...readSynthesisSettings(dataDir), ...patch });
	writeJson(settingsFile(dataDir), next);
	return next;
}

/** Drop the caches (tests). */
export function clearSynthesisCacheForTests(): void {
	caches.clear();
}
