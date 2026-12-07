"use client";
/**
 * Natural study boundaries (fork, Wave 3 — Pillar 3.4b): the only moments a
 * wakeful-rest invitation may appear. Surfaces announce them; the
 * neuro-pacing provider listens.
 */
import { useEffect, useRef } from "react";

export const STUDY_BOUNDARY_EVENT = "lh:study-boundary";

export type StudyBoundaryKind = "questions-run" | "practice-problem" | "soft-goal" | "recall" | "capstone";

export function announceStudyBoundary(kind: StudyBoundaryKind): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new CustomEvent(STUDY_BOUNDARY_EVENT, { detail: { kind } }));
}

/**
 * Announce a boundary when `signal` changes the given way while mounted:
 * `set` when it goes from null to a value (a run finished), `cleared` when
 * it goes from a value to null (a problem concluded). A `scope` change (a
 * different session) resets without announcing, and so does the first read.
 */
export function useStudyBoundaryOnEdge(signal: string | null, kind: StudyBoundaryKind, edge: "set" | "cleared", scope = ""): void {
	const previous = useRef<{ scope: string; signal: string | null } | null>(null);
	useEffect(() => {
		const before = previous.current;
		previous.current = { scope, signal };
		if (!before || before.scope !== scope || before.signal === signal) return;
		if (edge === "set" && before.signal === null && signal !== null) announceStudyBoundary(kind);
		if (edge === "cleared" && before.signal !== null && signal === null) announceStudyBoundary(kind);
	}, [signal, kind, edge, scope]);
}
