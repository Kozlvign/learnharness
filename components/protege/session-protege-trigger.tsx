"use client";
/**
 * Discreet session top-bar trigger + event listener for the reusable
 * Protégé / 3-min Oral Defense Studio (fork, Wave 2 — Pillar 2.2).
 *
 * Keeps `components/chat.tsx` clean: mounts the top-bar chip, listens to
 * `lh:open-protege` (from `ProtegeInviteCard` and `AtlasView`), resolves the
 * target entity keys from the live plan/Atlas, and opens `<ProtegeStudioDialog />`.
 */
import { useEffect, useMemo, useState } from "react";
import { GraduationCapIcon } from "lucide-react";
import {
	activeAtlasPlan,
	planEntityKey,
	type CourseAtlas,
	type PlanTree,
	type ProtegeMode,
	type ProtegeTarget,
} from "@/src/core";
import { OPEN_PROTEGE_EVENT, type OpenProtegeEventDetail } from "@/components/artifacts/protege-invite-card";
import { Hint } from "@/components/ui/hint";
import { ProtegeStudioDialog } from "./protege-studio-dialog";

export interface SessionProtegeTriggerProps {
	chatId: string;
	chatTitle: string;
	atlas?: CourseAtlas | null;
	tree?: PlanTree | null;
	currentNodeId?: string | null;
	onCompleted?: () => void;
}

export function SessionProtegeTrigger({
	chatId,
	chatTitle,
	atlas,
	tree,
	currentNodeId,
	onCompleted,
}: SessionProtegeTriggerProps) {
	const [open, setOpen] = useState(false);
	const [launch, setLaunch] = useState<OpenProtegeEventDetail | null>(null);

	useEffect(() => {
		const handler = (event: Event) => {
			const detail = (event as CustomEvent<OpenProtegeEventDetail>).detail;
			if (!detail) return;
			setLaunch(detail);
			setOpen(true);
		};
		window.addEventListener(OPEN_PROTEGE_EVENT, handler);
		return () => window.removeEventListener(OPEN_PROTEGE_EVENT, handler);
	}, []);

	const resolvedTarget: ProtegeTarget = useMemo(() => {
		const activePlan = atlas ? activeAtlasPlan(atlas) : undefined;
		const requestedPlan = launch?.planId && atlas
			? atlas.plans.find((p) => p.id === launch.planId)
			: undefined;

		// 1. Explicit Atlas plan target (e.g. from Atlas closing or plan-level invite without a single nodeId)
		if (requestedPlan && !launch?.nodeId) {
			const nodeKeys = (requestedPlan.tree?.nodes ?? []).map((n) => planEntityKey(chatId, n.id));
			return {
				kind: "atlas-plan",
				chatId,
				planId: requestedPlan.id,
				title: launch?.title || requestedPlan.title,
				goal: requestedPlan.goal,
				entityKeys: nodeKeys,
			};
		}

		// 2. Specific or current plan node
		const effectiveTree = requestedPlan?.tree ?? activePlan?.tree ?? tree ?? undefined;
		const nodeId = launch?.nodeId ?? currentNodeId ?? effectiveTree?.nodes[0]?.id;
		const node = nodeId ? effectiveTree?.nodes.find((n) => n.id === nodeId) : undefined;
		if (node) {
			return {
				kind: "plan-node",
				chatId,
				...(requestedPlan?.id ?? activePlan?.id ? { planId: requestedPlan?.id ?? activePlan?.id } : {}),
				nodeId: node.id,
				title: launch?.title || node.title,
				...(node.summary ? { summary: node.summary } : {}),
				entityKeys: [planEntityKey(chatId, node.id)],
			};
		}

		// 3. Fallback to active Atlas plan or session title
		if (activePlan) {
			return {
				kind: "atlas-plan",
				chatId,
				planId: activePlan.id,
				title: launch?.title || activePlan.title,
				goal: activePlan.goal,
				entityKeys: (activePlan.tree?.nodes ?? []).map((n) => planEntityKey(chatId, n.id)),
			};
		}
		return {
			kind: "plan-node",
			chatId,
			nodeId: "session",
			title: launch?.title || chatTitle || "Session concept",
			entityKeys: [],
		};
	}, [atlas, tree, chatId, chatTitle, currentNodeId, launch]);

	const initialMode: ProtegeMode = launch?.mode ?? "skeptical-learner";

	return (
		<>
			<Hint label="Protégé (Skeptical Learner) or 3-min Oral Defense with Taboo Mode" side="bottom">
				<button
					type="button"
					data-testid="protege-studio-trigger"
					onClick={(e) => {
						if (e.detail > 0) e.currentTarget.blur();
						setLaunch(null);
						setOpen(true);
					}}
					className="lh-no-drag flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-border/80 px-2 py-0.5 text-xs font-medium uppercase tracking-wide text-muted-foreground transition-colors hover:border-border hover:text-foreground"
				>
					<GraduationCapIcon className="size-3.5 text-primary" aria-hidden />
					<span>Defend</span>
				</button>
			</Hint>

			{open && (
				<ProtegeStudioDialog
					open={open}
					target={resolvedTarget}
					initialMode={initialMode}
					suggestedTaboo={launch?.suggestedTaboo}
					hasAtlas={Boolean(atlas)}
					onClose={() => setOpen(false)}
					onCompleted={() => onCompleted?.()}
				/>
			)}
		</>
	);
}
