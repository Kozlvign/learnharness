"use client";
/**
 * Inline invitation card rendered for the teacher's `protege_invite` tool
 * (fork, Wave 2 — Pillar 2.2, VV1). Dispatches `lh:open-protege` so the chat
 * shell opens `<ProtegeStudioDialog />` pre-configured for the invited mode,
 * target node/plan, and suggested Taboo terms.
 */
import { GraduationCapIcon, MicIcon } from "lucide-react";
import type { ArtifactPartProps, ProtegeMode } from "@/src/core";
import { Button } from "@/components/ui/button";

export interface OpenProtegeEventDetail {
	mode: ProtegeMode;
	title: string;
	nodeId?: string;
	planId?: string;
	suggestedTaboo?: string[];
}

export const OPEN_PROTEGE_EVENT = "lh:open-protege";

export function dispatchOpenProtege(detail: OpenProtegeEventDetail): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new CustomEvent<OpenProtegeEventDetail>(OPEN_PROTEGE_EVENT, { detail }));
}

export function ProtegeInviteCard({ part }: ArtifactPartProps) {
	const raw = (part.output ?? part.input) as Record<string, unknown> | undefined;
	if (!raw || typeof raw !== "object") return null;
	const mode: ProtegeMode = raw.mode === "viva-voce" ? "viva-voce" : "skeptical-learner";
	const title = typeof raw.title === "string" && raw.title.trim() ? raw.title.trim() : "Concept defense";
	const reason = typeof raw.reason === "string" && raw.reason.trim() ? raw.reason.trim() : "";
	const nodeId = typeof raw.nodeId === "string" && raw.nodeId.trim() ? raw.nodeId.trim() : undefined;
	const planId = typeof raw.planId === "string" && raw.planId.trim() ? raw.planId.trim() : undefined;
	const suggestedTaboo = Array.isArray(raw.suggestedTaboo)
		? raw.suggestedTaboo.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
		: undefined;

	return (
		<div
			data-testid="protege-invite-card"
			className="my-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/30 bg-primary/5 px-4 py-3"
		>
			<div className="min-w-0 flex-1">
				<div className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-primary">
					{mode === "viva-voce" ? <MicIcon className="size-3.5" /> : <GraduationCapIcon className="size-3.5" />}
					<span>{mode === "viva-voce" ? "3-min Oral Defense (Viva Voce)" : "Protégé — Skeptical Learner"}</span>
				</div>
				<p data-lh-i18n="off" className="mt-1 text-sm font-medium text-foreground">{title}</p>
				{reason && <p data-lh-i18n="off" className="mt-0.5 text-xs text-muted-foreground">{reason}</p>}
			</div>
			<Button
				size="sm"
				data-testid="protege-invite-launch"
				onClick={() => dispatchOpenProtege({ mode, title, nodeId, planId, suggestedTaboo })}
			>
				{mode === "viva-voce" ? "Start 3-min defense" : "Teach skeptical learner"}
			</Button>
		</div>
	);
}
