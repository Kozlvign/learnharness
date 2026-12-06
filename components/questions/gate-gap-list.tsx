"use client";
/**
 * Topics a mastery challenge or a prerequisite check could not serve well
 * (fork feature, docs/questions-and-mastery.md): one row per topic with
 * what its next mastery gate needs, and a 1-click "Generate gate items"
 * that writes questions able to close that gate.
 */
import { useState } from "react";
import { Loader2Icon, SparklesIcon } from "lucide-react";
import type { QuestionGap } from "@/src/core";
import { gateSpecSummary, STAGE_LABEL } from "@/components/mastery/helpers";
import { Button } from "@/components/ui/button";
import { startGateGenerateApi } from "./api";

export const GATE_GAP_REASON_LABEL: Record<QuestionGap["reason"], string> = {
	"no-questions": "No questions yet",
	"no-unseen-questions": "Only repeats left",
	"no-gate-matching-questions": "No question fits its next gate",
};

/** One gap per topic, in the order reported. */
export function gapsByEntity(gaps: readonly QuestionGap[]): QuestionGap[] {
	const seen = new Set<string>();
	return gaps.filter((gap) => {
		if (seen.has(gap.entityKey)) return false;
		seen.add(gap.entityKey);
		return true;
	});
}

export function GateGapList({ gaps, titleOf }: { gaps: readonly QuestionGap[]; titleOf(entityKey: string): string }) {
	const [busyKey, setBusyKey] = useState<string | null>(null);
	const [status, setStatus] = useState<Record<string, { text: string; ok: boolean }>>({});
	const rows = gapsByEntity(gaps);
	if (rows.length === 0) return null;

	const generate = async (gap: QuestionGap) => {
		setBusyKey(gap.entityKey);
		try {
			await startGateGenerateApi({
				entityKey: gap.entityKey,
				title: titleOf(gap.entityKey),
				...(gap.gateSpec ? { gateSpec: gap.gateSpec } : {}),
			});
			setStatus((current) => ({ ...current, [gap.entityKey]: { text: "Generating questions in the bank…", ok: true } }));
		} catch (err) {
			const text = err instanceof Error ? err.message : "Could not generate questions.";
			setStatus((current) => ({ ...current, [gap.entityKey]: { text, ok: false } }));
		} finally {
			setBusyKey(null);
		}
	};

	return (
		<ul data-testid="gate-gap-list" className="flex flex-col gap-1.5">
			{rows.map((gap) => (
				<li
					key={gap.entityKey}
					data-testid="gate-gap"
					data-reason={gap.reason}
					className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-dashed border-border px-3 py-2 text-xs"
				>
					<div className="flex min-w-0 flex-1 flex-col gap-0.5">
						<span className="flex flex-wrap items-baseline gap-x-1.5">
							<span data-lh-i18n="off" className="font-medium text-foreground">{titleOf(gap.entityKey)}</span>
							<span className="text-muted-foreground">{GATE_GAP_REASON_LABEL[gap.reason]}</span>
						</span>
						{gap.gateSpec && (
							<span className="text-muted-foreground">
								{gap.gateSpec.nextStage ? `Toward ${STAGE_LABEL[gap.gateSpec.nextStage]}` : "Keep it mastered"} · needs {gateSpecSummary(gap.gateSpec)}
							</span>
						)}
						{status[gap.entityKey] && (
							<span role="status" className={status[gap.entityKey]!.ok ? "text-muted-foreground" : "text-destructive"}>
								{status[gap.entityKey]!.text}
							</span>
						)}
					</div>
					<Button
						size="xs"
						variant="outline"
						disabled={busyKey !== null || status[gap.entityKey]?.ok === true}
						data-testid="generate-gate-items"
						onClick={() => void generate(gap)}
					>
						{busyKey === gap.entityKey ? <Loader2Icon aria-hidden className="size-3 animate-spin" /> : <SparklesIcon aria-hidden className="size-3" />}
						Generate gate items
					</Button>
				</li>
			))}
		</ul>
	);
}
