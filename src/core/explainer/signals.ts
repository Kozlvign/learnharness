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
	| "demo_discovery"
	// Fork (docs/worked-examples.md, "Fading and subgoals"): a faded step of a
	// worked example completed (`ok`: on their own, or partly / a wrong
	// choice), revealed without an attempt, or every step opened at once.
	| "worked_example_step_completed"
	| "worked_example_step_revealed"
	| "worked_example_all_revealed"
	// Fork, Wave 2 (docs/deep-rigor.md): a minimal-pair variation set finished.
	| "variation_completed";

/** The worked-example kinds (their `sourceId` is the call id, their label
 *  `<title> · step N`). */
export const WORKED_EXAMPLE_EVENT_KINDS: readonly ExplainerEventKind[] = [
	"worked_example_step_completed",
	"worked_example_step_revealed",
	"worked_example_all_revealed",
];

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

/** One worked example's faded steps in a digest (the audit reads it). */
export interface WorkedExampleSignalSummary {
	sourceId: string;
	title?: string;
	/** Faded steps completed on their own. */
	completed: number;
	/** Completed partly, or with a wrong choice. */
	partial: number;
	/** Revealed without an attempt. */
	revealed: number;
	/** Every step opened at once. */
	allRevealed?: boolean;
}

export interface ExplainerSignalDigest {
	text: string;
	details: {
		eventIds: string[];
		workedExamples?: WorkedExampleSignalSummary[];
	};
}

/** `<title> · step N (direct reveal)` → `<title>`. */
function workedExampleTitleOf(label: string | undefined): string | undefined {
	const title = label?.replace(/\s·\sstep\s\d+.*$/u, "").trim();
	return title || undefined;
}

/** The worked-example events, by example, in first-seen order. */
export function summarizeWorkedExampleEvents(events: readonly ExplainerInteractionEvent[]): WorkedExampleSignalSummary[] {
	const byExample = new Map<string, WorkedExampleSignalSummary>();
	for (const event of events) {
		if (!WORKED_EXAMPLE_EVENT_KINDS.includes(event.kind)) continue;
		let summary = byExample.get(event.sourceId);
		if (!summary) {
			summary = { sourceId: event.sourceId, completed: 0, partial: 0, revealed: 0 };
			byExample.set(event.sourceId, summary);
		}
		const title = workedExampleTitleOf(event.label);
		if (title && !summary.title) summary.title = title;
		if (event.kind === "worked_example_step_completed") {
			if (event.ok === true) summary.completed += 1;
			else summary.partial += 1;
		} else if (event.kind === "worked_example_step_revealed") {
			summary.revealed += 1;
		} else {
			summary.allRevealed = true;
		}
	}
	return [...byExample.values()];
}

function workedExampleLine(summary: WorkedExampleSignalSummary): string {
	const parts: string[] = [];
	if (summary.completed > 0) parts.push(`completed ${summary.completed} faded step${summary.completed === 1 ? "" : "s"} on their own`);
	if (summary.partial > 0) parts.push(`${summary.partial} only partly or with a wrong choice`);
	if (summary.revealed > 0) parts.push(`revealed ${summary.revealed} faded step${summary.revealed === 1 ? "" : "s"} without attempting`);
	if (summary.allRevealed) parts.push("opened every step at once");
	const name = summary.title ? ` "${summary.title}"` : "";
	return `- Worked example${name}: ${parts.join("; ")}.`;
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
		} else if (e.kind === "variation_completed" && e.label) {
			// Fork, Wave 2: the conceptual boundaries the learner mispredicted.
			lines.push(`- Minimal-pair variation set finished: ${e.label}.${e.ok === false ? " (Repair the boundary the missed variants expose.)" : ""}`);
		}
	}

	// 5. Worked examples' faded steps (docs/worked-examples.md).
	const workedExamples = summarizeWorkedExampleEvents(fresh);
	for (const summary of workedExamples.slice(-3)) lines.push(workedExampleLine(summary));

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
		details: { eventIds: fresh.map((e) => e.id), ...(workedExamples.length > 0 ? { workedExamples } : {}) },
	};
}
