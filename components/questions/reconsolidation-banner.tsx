"use client";
/**
 * Fork: the reconsolidation banner over the bank (mastery/bugs.ts,
 * docs/questions-and-mastery.md, "Confident misses"). Shown while checks
 * are due: one button starts a check from the bank (an unseen twin per
 * task, confidence required); a task the bank has no twin for offers
 * "Generate twin", which is the only way a model writes one.
 */
import { useState } from "react";
import { Loader2Icon, RotateCcwIcon, WandSparklesIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { startReconsolidationRunApi, startReconsolidationTwinApi, type ReconsolidationQueueView } from "./api";

export function ReconsolidationBanner({
	queue,
	onRun,
	onNotice,
	onError,
	onChanged,
}: {
	queue: ReconsolidationQueueView;
	onRun(runId: string): void;
	onNotice(message: string): void;
	onError(message: string): void;
	onChanged(): void;
}) {
	const [busy, setBusy] = useState<string | null>(null);
	const due = queue.tasks.filter((task) => task.status !== "scheduled");
	if (due.length === 0) return null;
	const withoutTwin = due.filter((task) => !task.hasTwin);

	const start = async () => {
		setBusy("run");
		try {
			const result = await startReconsolidationRunApi({ taskIds: due.map((task) => task.id) });
			if (result.run) {
				onRun(result.run.id);
				return;
			}
			onNotice("No unseen twin in the bank yet: generate one below.");
		} catch (err) {
			onError(err instanceof Error ? err.message : "Could not start the reconsolidation check.");
		} finally {
			setBusy(null);
		}
	};

	const twin = async (taskId: string) => {
		setBusy(taskId);
		try {
			await startReconsolidationTwinApi(taskId);
			onNotice("Writing two twins. Start the reconsolidation again when the job is done.");
			onChanged();
		} catch (err) {
			onError(err instanceof Error ? err.message : "Could not generate the twins.");
		} finally {
			setBusy(null);
		}
	};

	return (
		<section data-testid="reconsolidation-banner" className="flex flex-col gap-2 border-b border-border bg-[color:var(--lh-warning)]/5 px-5 py-3">
			<div className="flex flex-wrap items-center gap-x-3 gap-y-2">
				<RotateCcwIcon aria-hidden className="size-4 text-[color:var(--lh-warning)]" />
				<div className="flex min-w-0 flex-1 flex-col">
					<p className="text-sm font-medium">{due.length === 1 ? "1 reconsolidation check due" : `${due.length} reconsolidation checks due`}</p>
					<p className="text-xs text-muted-foreground">
						A confident miss comes back as an unseen twin 15 minutes to 6 hours later, then again 1 to 3 days later, until the right rule holds.
					</p>
				</div>
				{withoutTwin.length < due.length && (
					<Button size="sm" data-testid="start-reconsolidation" disabled={busy !== null} onClick={() => void start()}>
						{busy === "run" && <Loader2Icon aria-hidden className="size-4 animate-spin" />}
						Start reconsolidation
					</Button>
				)}
			</div>
			{withoutTwin.length > 0 && (
				<ul className="flex flex-col gap-1.5" data-testid="reconsolidation-missing">
					{withoutTwin.map((task) => (
						<li key={task.id} className="flex flex-wrap items-center gap-2 text-xs">
							<span className="text-muted-foreground">No unseen twin for</span>
							<span data-lh-i18n="off" className="font-medium">
								{task.title}
							</span>
							{task.bugSlug && (
								<span data-lh-i18n="off" className="rounded-full border border-border px-2 py-0.5 font-mono">
									{task.bugSlug}
								</span>
							)}
							<Button size="xs" variant="outline" className="ml-auto" disabled={busy !== null} data-testid="generate-twin" onClick={() => void twin(task.id)}>
								{busy === task.id ? <Loader2Icon aria-hidden className="size-3.5 animate-spin" /> : <WandSparklesIcon aria-hidden className="size-3.5" />}
								Generate twin
							</Button>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}
