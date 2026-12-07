/**
 * The capstone's oral defense, a soft hook (fork, Wave 3 — Pillar 3.2,
 * docs/wave3-synthesis-and-transfer.md). Capstones close on their written
 * rubric alone; when a defense provider is registered, each capstone also
 * shows its oral defense (Viva Voce) and the hub offers to start one.
 *
 * The registry starts empty (`null`). Wave 2's Protégé / Viva Voce
 * already accepts a capstone target, so the cross-course service registers
 * `protegeCapstoneDefenseProvider` (below), which reads Wave 2's sessions
 * through its public store and touches none of its files.
 */
import type { CapstoneOralDefenseHook } from "../../core/cross-course/contract.ts";
import type { ProtegeSessionRecord } from "../../core/protege/contract.ts";
import { listProtegeSessions } from "../protege/store.ts";

export type CapstoneDefenseState = Omit<CapstoneOralDefenseHook, "available">;

export interface CapstoneOralDefenseProvider {
	/** Each capstone's defense state, by capstone id (absent: none yet). */
	defenses(): ReadonlyMap<string, CapstoneDefenseState>;
}

let provider: CapstoneOralDefenseProvider | null = null;

/** Register (or, with null, remove) the oral defense provider. */
export function registerCapstoneOralDefenseProvider(next: CapstoneOralDefenseProvider | null): void {
	provider = next;
}

export function capstoneOralDefenseProvider(): CapstoneOralDefenseProvider | null {
	return provider;
}

/** The hook for every capstone id given (unavailable without a provider). */
export function capstoneOralDefenses(ids: readonly string[], current: CapstoneOralDefenseProvider | null = provider): Map<string, CapstoneOralDefenseHook> {
	const out = new Map<string, CapstoneOralDefenseHook>();
	let states: ReadonlyMap<string, CapstoneDefenseState> = new Map();
	if (current) {
		try {
			states = current.defenses();
		} catch (err) {
			console.error("[synthesis] the oral defense provider failed:", err);
		}
	}
	for (const id of ids) out.set(id, current ? { available: true, ...(states.get(id) ?? {}) } : { available: false });
	return out;
}

/** A capstone's defense state from its newest Protégé / Viva Voce session:
 *  a completed rubric that passed → passed; partial or needs-repair →
 *  needs_revision; a session still running → pending. */
export function capstoneDefenseFromSessions(sessions: readonly ProtegeSessionRecord[]): Map<string, CapstoneDefenseState> {
	const out = new Map<string, CapstoneDefenseState>();
	// Newest first: the first session seen for a capstone wins.
	for (const session of sessions) {
		if (session.target.kind !== "capstone" || out.has(session.target.capstoneId)) continue;
		if (session.status === "abandoned") continue;
		const verdict = session.status === "completed" && session.rubric ? (session.rubric.verdict === "passed" ? "passed" : "needs_revision") : "pending";
		out.set(session.target.capstoneId, { defenseSessionId: session.id, verdict });
	}
	return out;
}

/** Wave 2's Protégé / Viva Voce as the defense provider. */
export function protegeCapstoneDefenseProvider(dataDir?: string): CapstoneOralDefenseProvider {
	return { defenses: () => capstoneDefenseFromSessions(listProtegeSessions(dataDir ? { dataDir } : {})) };
}
