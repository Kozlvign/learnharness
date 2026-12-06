/**
 * Quiet pedagogical engagement signals for explainers and interactive demos
 * (fork feature, docs/multimodal-explainers.md).
 *
 * Follows the exact cache-safe pattern of `src/core/glossary/resolve.ts`:
 * recorded per session, compacted into a single short note delivered ONCE as a
 * hidden `explainer-signal` custom marker via `contextUpdates` before the next
 * tutor turn (without polluting the transcript or invalidating the prompt cache).
 */
import type { ExplainerKind, RecastTargetKind } from "./contract.ts";

export const EXPLAINER_SIGNAL_CUSTOM_TYPE = "explainer-signal";

export type ExplainerEventKind =
	| "recast_requested"
	| "anatomy_part_clicked"
	| "micro_check_answered"
	| "sandbox_mission_completed"
	| "sandbox_mission_skipped"
	| "puzzle_completed"
	| "puzzle_revealed"
	| "chalkboard_played"
	| "demo_discovery";

export interface ExplainerInteractionEvent {
	id: string;
	at: number;
	kind: ExplainerEventKind;
	/** Tool call id, message id, or demo message id this event belongs to. */
	sourceId: string;
	explainerKind?: ExplainerKind | RecastTargetKind;
	/** Short human-meaningful detail (part label, summary, recast format, etc.). */
	label?: string;
	/** Optional outcome boolean (e.g., micro-check correct, mission completed). */
	ok?: boolean;
	/** Optional numeric count (e.g., attempts before solving). */
	attempts?: number;
}

export interface ExplainerSignalDigest {
	text: string;
	details: {
		eventIds: string[];
	};
}

/** Collects event ids already delivered to the tutor in prior `explainer-signal` markers. */
export function deliveredExplainerEventIds(
	history: ReadonlyArray<{ role?: string; customType?: string; details?: unknown }>,
): Set<string> {
	const delivered = new Set<string>();
	for (const message of history) {
		if (message.role !== "custom" || message.customType !== EXPLAINER_SIGNAL_CUSTOM_TYPE) continue;
		const details = message.details as { eventIds?: unknown } | undefined;
		if (!Array.isArray(details?.eventIds)) continue;
		for (const id of details.eventIds) {
			if (typeof id === "string") delivered.add(id);
		}
	}
	return delivered;
}

/** Builds a compact, high-signal tutor note from undelivered learner interactions. Returns null when nothing actionable happened. */
export function buildExplainerSignal(
	events: readonly ExplainerInteractionEvent[],
	deliveredIds: ReadonlySet<string>,
): ExplainerSignalDigest | null {
	const fresh = events.filter((e) => !deliveredIds.has(e.id));
	if (fresh.length === 0) return null;

	const lines: string[] = [];

	// 1. Recasts requested (strongest signal of preferred representation / reading energy)
	const recasts = fresh.filter((e) => e.kind === "recast_requested");
	if (recasts.length > 0) {
		const targets = recasts.map((r) => r.explainerKind ?? r.label ?? "alternative").join(", ");
		lines.push(`- Recast requested in-place: ${targets}. (Consider leaning toward this representation or lighter prose.)`);
	}

	// 2. Repeated anatomy token inspections (2+ clicks on the same part signals friction/curiosity)
	const partClicks = new Map<string, number>();
	for (const e of fresh) {
		if (e.kind === "anatomy_part_clicked" && e.label) {
			partClicks.set(e.label, (partClicks.get(e.label) ?? 0) + 1);
		}
	}
	const hotParts = [...partClicks.entries()].filter(([, count]) => count >= 2);
	if (hotParts.length > 0) {
		lines.push(`- Inspected anatomy terms repeatedly: ${hotParts.map(([name, c]) => `${name} (${c}×)`).join(", ")}.`);
	}

	// 3. Micro-check outcomes
	const checks = fresh.filter((e) => e.kind === "micro_check_answered");
	for (const c of checks.slice(-3)) {
		const outcome = c.ok ? "got it right" : "missed it";
		lines.push(`- Explainer micro-check (${c.explainerKind ?? "card"}): ${outcome}${c.label ? ` — ${c.label}` : ""}.`);
	}

	// 4. Sandbox missions & puzzle outcomes
	for (const e of fresh) {
		if (e.kind === "sandbox_mission_completed") {
			lines.push(`- Mini-sandbox discovery mission completed${e.label ? `: ${e.label}` : ""}.`);
		} else if (e.kind === "sandbox_mission_skipped") {
			lines.push(`- Mini-sandbox discovery mission skipped/revealed${e.label ? `: ${e.label}` : ""}.`);
		} else if (e.kind === "puzzle_completed") {
			const tries = e.attempts && e.attempts > 1 ? ` in ${e.attempts} tries` : " on first try";
			lines.push(`- Assembly puzzle solved${tries}${e.label ? ` (${e.label})` : ""}.`);
		} else if (e.kind === "puzzle_revealed") {
			lines.push(`- Assembly puzzle revealed without solving${e.label ? ` (${e.label})` : ""}.`);
		} else if (e.kind === "chalkboard_played") {
			lines.push(`- Listened to Chalkboard Audio${e.label ? ` (${e.label})` : ""}.`);
		} else if (e.kind === "demo_discovery" && e.label) {
			lines.push(`- Interactive demo discovery reported: ${e.label}`);
		}
	}

	// If only single casual clicks occurred, don't inject noise into the tutor context
	if (lines.length === 0) return null;

	const text = [
		"<learner_explainer_signal>",
		"Quiet observation of how the learner interacted with recent explainers/demos (do not announce this tag; use it to calibrate your next move):",
		...lines.slice(0, 8),
		"</learner_explainer_signal>",
	].join("\n");

	return {
		text,
		details: { eventIds: fresh.map((e) => e.id) },
	};
}
