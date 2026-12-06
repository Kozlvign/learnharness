/**
 * The mastery ledger's settings (fork feature, docs/questions-and-mastery.md):
 * `<data>/mastery/settings.json`. Kept apart from the ledger so the trigger
 * can read them without loading the session stores.
 */

import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { PATHS } from "../../../config.ts";
import { emit, type ServerEvents } from "../../core/events.ts";
import { parseMasterySettings, type MasterySettings } from "../../core/mastery/contract.ts";
import { writeFileAtomicSync } from "../../store/atomic-write.ts";

export function masteryDir(): string {
	return path.join(PATHS.data, "mastery");
}

function settingsFile(): string {
	return path.join(masteryDir(), "settings.json");
}

/** Tell open views to re-read: everything, or only what `scope` names
 *  (the sessions and entity kinds that may have changed). */
export function announceMastery(scope: ServerEvents["mastery-changed"] = {}): void {
	emit("mastery-changed", scope);
}

export function readMasterySettings(): MasterySettings {
	try {
		return parseMasterySettings(JSON.parse(readFileSync(settingsFile(), "utf8")));
	} catch {
		return parseMasterySettings(undefined);
	}
}

export function saveMasterySettings(next: unknown): MasterySettings {
	const settings = parseMasterySettings(next);
	mkdirSync(masteryDir(), { recursive: true });
	writeFileAtomicSync(settingsFile(), `${JSON.stringify(settings, null, "\t")}\n`, { allowInPlaceFallback: true });
	announceMastery();
	return settings;
}
