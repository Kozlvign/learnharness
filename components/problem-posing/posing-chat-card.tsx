"use client";
/**
 * The tutor's problem-posing card (fork, Wave 3 — Pillar 3.3, PP1): the
 * `problem_posing_challenge` call saved a challenge; the learner writes the
 * creation here, the refuter checks it (after a token preflight), and what
 * survives is saved to /questions in one click. Never blocks the chat.
 */
import { useCallback, useEffect, useState } from "react";
import { HammerIcon } from "lucide-react";
import { POSING_KIND_LABEL, isPosingKind, type ArtifactPartProps, type PosingChallengeRecord, type PosingToolDetails } from "@/src/core";
import { useCoalescedRefresh } from "@/components/use-coalesced-refresh";
import { fetchPosingChallenge } from "./api";
import { PosingWorkbench } from "./posing-workbench";

function detailsOf(output: unknown): PosingToolDetails | null {
	if (!output || typeof output !== "object") return null;
	const raw = output as Record<string, unknown>;
	if (raw.ok === true && typeof raw.challengeId === "string" && isPosingKind(raw.kind)) {
		return { ok: true, challengeId: raw.challengeId, kind: raw.kind, title: typeof raw.title === "string" ? raw.title : "" };
	}
	if (raw.ok === false) return { ok: false, error: typeof raw.error === "string" ? raw.error : "The challenge could not be shown." };
	return null;
}

export function PosingChatCard({ part }: ArtifactPartProps) {
	const details = detailsOf(part.output);
	const input = (part.input ?? {}) as { kind?: unknown; title?: unknown };
	const challengeId = details?.ok ? details.challengeId : null;
	const [challenge, setChallenge] = useState<PosingChallengeRecord | null>(null);
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(async () => {
		if (!challengeId) return;
		try {
			setChallenge(await fetchPosingChallenge(challengeId));
			setError(null);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not load the challenge.");
		}
	}, [challengeId]);

	useEffect(() => {
		void load();
	}, [load]);
	useCoalescedRefresh(["synthesis-changed"], load);

	if (details && !details.ok) {
		return (
			<p className="my-2 text-xs text-muted-foreground" data-testid="posing-chat-card-error">
				{details.error}
			</p>
		);
	}

	const kind = challenge?.spec.kind ?? (details?.ok ? details.kind : isPosingKind(input.kind) ? input.kind : null);
	const title = challenge?.spec.title ?? (details?.ok ? details.title : typeof input.title === "string" ? input.title : "");

	return (
		<div data-testid="posing-chat-card" className="my-3 rounded-xl border border-primary/30 bg-primary/5 px-4 py-3">
			<div className="mb-2 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-primary">
				<HammerIcon aria-hidden className="size-3.5" />
				<span>Problem posing{kind ? ` · ${POSING_KIND_LABEL[kind]}` : ""}</span>
			</div>
			{title && (
				<p className="mb-2 text-sm font-medium text-foreground" data-lh-i18n="off">
					{title}
				</p>
			)}
			{challenge ? (
				<PosingWorkbench challenge={challenge} onChallenge={setChallenge} compact />
			) : error ? (
				<p role="alert" className="text-xs text-destructive">
					{error}
				</p>
			) : (
				<p className="text-xs text-muted-foreground">{challengeId ? "Loading the challenge…" : "Preparing the challenge…"}</p>
			)}
		</div>
	);
}
