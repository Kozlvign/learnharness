"use client";
/**
 * Quiet background-job strip for PDF extraction and Commit & Check
 * generation (fork feature, docs/questions-and-mastery.md — M3).
 */
import { useState } from "react";
import { CheckCircle2Icon, Loader2Icon, RotateCcwIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import type { QuestionJobView } from "@/src/core";
import { Button } from "@/components/ui/button";
import { cancelQuestionJobApi, dismissQuestionJobApi, retryQuestionJobApi } from "./api";

export function QuestionJobsBar({ jobs, onChanged }: { jobs: QuestionJobView[]; onChanged(): void }) {
	const [busyId, setBusyId] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);

	if (jobs.length === 0) return null;
	// Show all running jobs + up to 3 most recent finished/partial/failed jobs.
	const running = jobs.filter((j) => j.status === "running");
	const recent = jobs.filter((j) => j.status !== "running").slice(0, 3);
	const visible = [...running, ...recent];
	if (visible.length === 0) return null;

	const run = async (jobId: string, fn: () => Promise<unknown>) => {
		setBusyId(jobId);
		setError(null);
		try {
			await fn();
			onChanged();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not update job.");
		} finally {
			setBusyId(null);
		}
	};

	return (
		<div data-testid="question-jobs-bar" className="flex flex-col gap-1.5 border-b border-border bg-muted/20 px-5 py-2">
			{visible.map((job) => {
				const doneCount = job.chunks.filter((c) => c.status === "done").length;
				const failedCount = job.chunks.filter((c) => c.status === "failed" || c.status === "cancelled").length;
				const totalChunks = job.chunks.length;
				const isRunning = job.status === "running";
				const canRetry = !isRunning && failedCount > 0;
				return (
					<div key={job.id} className="flex flex-wrap items-center gap-2 text-xs">
						{isRunning ? (
							<Loader2Icon aria-hidden className="size-3.5 shrink-0 animate-spin text-primary" />
						) : job.status === "done" ? (
							<CheckCircle2Icon aria-hidden className="size-3.5 shrink-0 text-[color:var(--lh-success)]" />
						) : (
							<TriangleAlertIcon aria-hidden className="size-3.5 shrink-0 text-[color:var(--lh-warning)]" />
						)}
						<span data-lh-i18n="off" className="font-medium text-foreground">{job.title}</span>
						<span className="tabular-nums text-muted-foreground">
							{doneCount}/{totalChunks} {job.kind === "extract" ? "chunks" : "batches"} · {job.totalCreated} {job.totalCreated === 1 ? "question" : "questions"}
						</span>
						{job.error && <span className="text-[color:var(--lh-warning)]">{job.error}</span>}
						<div className="flex-1" />
						{isRunning && (
							<Button
								size="xs"
								variant="ghost"
								disabled={busyId === job.id}
								onClick={() => void run(job.id, () => cancelQuestionJobApi(job.id))}
							>
								Cancel
							</Button>
						)}
						{canRetry && (
							<Button
								size="xs"
								variant="outline"
								disabled={busyId === job.id}
								onClick={() => void run(job.id, () => retryQuestionJobApi(job.id))}
							>
								<RotateCcwIcon aria-hidden className="size-3" /> Retry failed
							</Button>
						)}
						{!isRunning && (
							<Button
								size="icon-xs"
								variant="ghost"
								aria-label="Dismiss"
								disabled={busyId === job.id}
								onClick={() => void run(job.id, () => dismissQuestionJobApi(job.id))}
							>
								<XIcon className="size-3" />
							</Button>
						)}
					</div>
				);
			})}
			{error && <p role="alert" className="text-xs text-destructive">{error}</p>}
		</div>
	);
}
