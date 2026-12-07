"use client";
/**
 * Capstones Rung 6+ panel (fork, Wave 3 — Pillar 3.2,
 * docs/wave3-synthesis-and-transfer.md): passive eligibility over completed
 * Atlases or bridged Atlas pairs, token preflight before proposing two
 * options, Markdown + image submission editor, falsifiable 4-criterion rubric
 * evaluation, and optional Wave 2 Oral Defense (Viva Voce) soft hook.
 */
import { useMemo, useRef, useState } from "react";
import { AwardIcon, CheckCircle2Icon, ClockIcon, ImagePlusIcon, MicIcon, SparklesIcon, Trash2Icon, TriangleAlertIcon } from "lucide-react";
import {
	CAPSTONE_ATTACHMENTS_MAX,
	CAPSTONE_KIND_LABEL,
	type CapstoneEligibility,
	type CapstoneProject,
	type CapstoneRubricCriterion,
	type ProtegeTarget,
} from "@/src/core";
import { attachmentUrl } from "@/components/attachments/composer-images";
import { uploadImageFile } from "@/components/attachments/use-composer-images";
import { HostMarkdown } from "@/components/host-markdown";
import { announceStudyBoundary } from "@/components/neuro-pacing/boundary";
import { ProtegeStudioDialog } from "@/components/protege/protege-studio-dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
	capstoneEvaluatePreflightApi,
	capstoneProposePreflightApi,
	evaluateCapstoneApi,
	patchCapstoneApi,
	proposeCapstonesApi,
} from "./api";

const STATUS_LABEL: Record<CapstoneProject["status"], string> = {
	proposed: "Proposed",
	in_progress: "In progress",
	submitted: "Submitted",
	passed: "Passed",
	needs_revision: "Needs revision",
};

const SCORE_LABEL: Record<0 | 1 | 2 | 3, string> = {
	0: "0 · Absent",
	1: "1 · Insufficient",
	2: "2 · Solid",
	3: "3 · Exemplary",
};

const DEFENSE_LABEL = {
	passed: "Oral defense passed",
	needs_revision: "Oral defense needs revision",
	pending: "Oral defense in progress",
} as const;

function buildRubricContext(capstone: CapstoneProject): string {
	const lines = [
		`Capstone: ${capstone.title}`,
		`Brief:\n${capstone.brief}`,
		`Rubric criteria:\n${capstone.rubric.map((c) => `- ${c.title}: ${c.falsifiableCheck}`).join("\n")}`,
	];
	if (capstone.submission?.markdown) {
		lines.push(`Learner submission excerpt:\n${capstone.submission.markdown.slice(0, 2500)}`);
	}
	if (capstone.evaluation?.summary) {
		lines.push(`Written evaluation summary: ${capstone.evaluation.summary}`);
	}
	return lines.join("\n\n");
}

function RubricTable({ criteria }: { criteria: readonly CapstoneRubricCriterion[] }) {
	return (
		<div className="space-y-1.5 rounded-lg border border-border bg-muted/20 p-3">
			<p className="text-xs font-medium">Falsifiable rubric</p>
			<ul className="space-y-2">
				{criteria.map((criterion) => (
					<li key={criterion.id} className="space-y-0.5 text-xs">
						<div className="flex flex-wrap items-center justify-between gap-2">
							<span className="font-medium" data-lh-i18n="off">
								{criterion.title}
							</span>
							<span className="flex items-center gap-2 text-[11px] text-muted-foreground tabular-nums">
								<span>Weight {criterion.weight}</span>
								{criterion.score !== undefined && (
									<span
										className={cn(
											"rounded border px-1.5 py-px font-medium",
											criterion.score >= 2
												? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
												: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400",
										)}
									>
										{SCORE_LABEL[criterion.score]}
									</span>
								)}
							</span>
						</div>
						<p className="text-muted-foreground" data-lh-i18n="off">
							{criterion.falsifiableCheck}
						</p>
						{criterion.evidence && (
							<p className="rounded bg-background/70 px-2 py-1 text-[11px]" data-lh-i18n="off">
								{criterion.evidence}
							</p>
						)}
					</li>
				))}
			</ul>
		</div>
	);
}

function CapstoneCard({
	capstone,
	oralDefenseAvailable,
	onChanged,
	onOpenDefense,
}: {
	capstone: CapstoneProject;
	oralDefenseAvailable: boolean;
	onChanged(): void;
	onOpenDefense(capstone: CapstoneProject): void;
}) {
	const [markdown, setMarkdown] = useState(capstone.submission?.markdown ?? "");
	const [attachments, setAttachments] = useState<string[]>(capstone.submission?.attachments ?? []);
	const [evalPreflight, setEvalPreflight] = useState<number | null>(null);
	const [busy, setBusy] = useState<string | null>(null);
	const [uploading, setUploading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const fileInputRef = useRef<HTMLInputElement>(null);

	const run = async (label: string, op: () => Promise<unknown>, after?: () => void) => {
		setBusy(label);
		setError(null);
		try {
			await op();
			after?.();
			onChanged();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Something went wrong.");
		} finally {
			setBusy(null);
		}
	};

	const handleFiles = async (files: FileList | null) => {
		if (!files || files.length === 0) return;
		const room = Math.max(0, CAPSTONE_ATTACHMENTS_MAX - attachments.length);
		const picked = Array.from(files).filter((file) => file.type.startsWith("image/")).slice(0, room);
		if (picked.length === 0) return;
		setUploading(true);
		setError(null);
		try {
			const uploaded: string[] = [];
			for (const file of picked) uploaded.push(await uploadImageFile(file));
			setAttachments((current) => [...current, ...uploaded].slice(0, CAPSTONE_ATTACHMENTS_MAX));
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not attach image.");
		} finally {
			setUploading(false);
			if (fileInputRef.current) fileInputRef.current.value = "";
		}
	};

	const canEdit = capstone.status === "in_progress" || capstone.status === "needs_revision";
	const defenseAvailable = capstone.oralDefense?.available ?? oralDefenseAvailable;
	const defenseVerdict = capstone.oralDefense?.verdict;
	const rubricToShow = capstone.evaluation?.criteria?.length ? capstone.evaluation.criteria : capstone.rubric;

	return (
		<article className="space-y-3 rounded-xl border border-border bg-card p-4 text-sm" data-testid="capstone-card">
			<header className="space-y-1">
				<div className="flex flex-wrap items-center gap-2">
					<AwardIcon aria-hidden className="size-4 text-primary" />
					<h3 className="min-w-0 flex-1 font-medium" data-lh-i18n="off">
						{capstone.title}
					</h3>
					<span className="rounded border border-border px-1.5 py-px text-[10px] uppercase tracking-wide text-muted-foreground">
						{CAPSTONE_KIND_LABEL[capstone.kind]}
					</span>
					<span
						className={cn(
							"rounded border px-1.5 py-px text-[10px] uppercase tracking-wide",
							capstone.status === "passed"
								? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
								: capstone.status === "needs_revision"
									? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400"
									: "border-border text-muted-foreground",
						)}
					>
						{STATUS_LABEL[capstone.status]}
					</span>
				</div>
				<div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
					<span data-lh-i18n="off">{capstone.sourceCourses.map((course) => course.title).join(" + ")}</span>
					<span className="inline-flex items-center gap-1 tabular-nums">
						<ClockIcon aria-hidden className="size-3" /> {capstone.estimatedMinutes} min
					</span>
					{defenseVerdict && (
						<span className="inline-flex items-center gap-1 text-foreground">
							<MicIcon aria-hidden className="size-3 text-primary" /> {DEFENSE_LABEL[defenseVerdict]}
						</span>
					)}
				</div>
			</header>

			<div className="text-sm" data-lh-i18n="off">
				<HostMarkdown text={capstone.brief} />
			</div>

			{capstone.deliverableChecklist.length > 0 && (
				<div className="space-y-1">
					<p className="text-xs font-medium text-muted-foreground">Deliverables</p>
					<ul className="list-disc space-y-0.5 pl-5 text-xs">
						{capstone.deliverableChecklist.map((item, index) => (
							<li key={index} data-lh-i18n="off">
								{item}
							</li>
						))}
					</ul>
				</div>
			)}

			<RubricTable criteria={rubricToShow} />

			{capstone.evaluation && (
				<div
					className={cn(
						"space-y-2 rounded-lg border p-3 text-xs",
						capstone.evaluation.overallPass
							? "border-emerald-500/40 bg-emerald-500/5"
							: "border-amber-500/40 bg-amber-500/5",
					)}
					data-testid="capstone-evaluation"
				>
					<div className="flex flex-wrap items-center justify-between gap-2">
						<span className="inline-flex items-center gap-1.5 font-medium">
							{capstone.evaluation.overallPass ? (
								<CheckCircle2Icon aria-hidden className="size-4 text-emerald-600" />
							) : (
								<TriangleAlertIcon aria-hidden className="size-4 text-amber-600" />
							)}
							{capstone.evaluation.overallPass ? "Rubric passed" : "Revision needed"}
						</span>
						<span className="font-medium tabular-nums">{capstone.evaluation.weightedScore}/100</span>
					</div>
					<p className="whitespace-pre-wrap" data-lh-i18n="off">
						{capstone.evaluation.summary}
					</p>
					{capstone.evaluation.fatalFlaws.length > 0 && (
						<div className="space-y-1">
							<p className="font-medium text-destructive">Fatal flaws</p>
							<ul className="list-disc space-y-0.5 pl-5">
								{capstone.evaluation.fatalFlaws.map((flaw, index) => (
									<li key={index} data-lh-i18n="off">
										{flaw}
									</li>
								))}
							</ul>
						</div>
					)}
				</div>
			)}

			{capstone.status === "proposed" && (
				<div className="flex flex-wrap items-center gap-2">
					<Button
						size="sm"
						disabled={busy !== null}
						onClick={() => void run("start", () => patchCapstoneApi(capstone.id, { action: "start" }))}
						data-testid="capstone-start"
					>
						{busy === "start" ? "Starting…" : "Start capstone"}
					</Button>
				</div>
			)}

			{canEdit && (
				<div className="space-y-2 border-t border-border pt-3">
					<label className="block space-y-1">
						<span className="text-xs font-medium">Your submission (Markdown)</span>
						<Textarea
							value={markdown}
							onChange={(event) => setMarkdown(event.target.value)}
							placeholder="Write your audit, derivation, model, simulation notes or technical brief…"
							rows={8}
							data-testid="capstone-markdown"
						/>
					</label>

					<input
						ref={fileInputRef}
						type="file"
						accept="image/*"
						multiple
						className="hidden"
						onChange={(event) => void handleFiles(event.target.files)}
					/>

					{attachments.length > 0 && (
						<div className="flex flex-wrap gap-2">
							{attachments.map((name) => (
								<div key={name} className="group relative overflow-hidden rounded-md border border-border bg-muted/30">
									{/* eslint-disable-next-line @next/next/no-img-element */}
									<img src={attachmentUrl(name)} alt={name} className="size-16 object-cover" />
									<button
										type="button"
										aria-label="Remove attachment"
										onClick={() => setAttachments((current) => current.filter((item) => item !== name))}
										className="absolute right-0.5 top-0.5 rounded bg-background/85 p-0.5 text-muted-foreground hover:text-destructive"
									>
										<Trash2Icon className="size-3" />
									</button>
								</div>
							))}
						</div>
					)}

					<div className="flex flex-wrap items-center gap-2">
						<Button
							size="sm"
							variant="outline"
							disabled={busy !== null || uploading || attachments.length >= CAPSTONE_ATTACHMENTS_MAX}
							onClick={() => fileInputRef.current?.click()}
						>
							<ImagePlusIcon aria-hidden className="size-3.5" />
							{uploading ? "Uploading…" : "Attach image"}
						</Button>
						<Button
							size="sm"
							variant="outline"
							disabled={busy !== null || (!markdown.trim() && attachments.length === 0)}
							onClick={() => void run("draft", () => patchCapstoneApi(capstone.id, { action: "draft", markdown, attachments }))}
							data-testid="capstone-save-draft"
						>
							{busy === "draft" ? "Saving…" : "Save draft"}
						</Button>
						<Button
							size="sm"
							disabled={busy !== null || (!markdown.trim() && attachments.length === 0)}
							onClick={() =>
								void run(
									"submit",
									() => patchCapstoneApi(capstone.id, { action: "submit", markdown, attachments }),
									() => setEvalPreflight(null),
								)
							}
							data-testid="capstone-submit"
						>
							{busy === "submit" ? "Submitting…" : "Submit deliverable"}
						</Button>
					</div>
				</div>
			)}

			{!canEdit && capstone.submission && (capstone.submission.markdown || (capstone.submission.attachments?.length ?? 0) > 0) && (
				<details className="border-t border-border pt-3 text-xs">
					<summary className="cursor-pointer font-medium text-muted-foreground hover:text-foreground">Submitted deliverable</summary>
					{capstone.submission.markdown && (
						<pre
							data-lh-i18n="off"
							className="mt-2 whitespace-pre-wrap rounded-md border border-border bg-muted/20 p-2.5 font-sans text-xs text-foreground"
						>
							{capstone.submission.markdown}
						</pre>
					)}
					{(capstone.submission.attachments?.length ?? 0) > 0 && (
						<div className="mt-2 flex flex-wrap gap-1.5">
							{(capstone.submission.attachments ?? []).map((attId) => (
								<span key={attId} data-lh-i18n="off" className="rounded-md border border-border bg-muted/40 px-2 py-0.5 text-[11px]">
									{attId}
								</span>
							))}
						</div>
					)}
				</details>
			)}

			{capstone.status === "submitted" && (
				<div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
					{evalPreflight === null ? (
						<Button
							size="sm"
							variant="outline"
							disabled={busy !== null}
							onClick={() =>
								void run("eval-preflight", async () => {
									const res = await capstoneEvaluatePreflightApi(capstone.id);
									setEvalPreflight(res.inputTokensEst);
								})
							}
							data-testid="capstone-eval-preflight"
						>
							<SparklesIcon aria-hidden className="size-3.5" />
							{busy === "eval-preflight" ? "Estimating…" : "Estimate rubric evaluation"}
						</Button>
					) : (
						<>
							<span className="text-xs">
								About <strong className="tabular-nums">{evalPreflight.toLocaleString()}</strong> input tokens.
							</span>
							<Button
								size="sm"
								disabled={busy !== null}
								onClick={() =>
									void run(
										"evaluate",
										() => evaluateCapstoneApi(capstone.id),
										() => {
											setEvalPreflight(null);
											announceStudyBoundary("capstone");
										},
									)
								}
								data-testid="capstone-evaluate"
							>
								{busy === "evaluate" ? "Evaluating…" : "Evaluate against rubric"}
							</Button>
							<Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => setEvalPreflight(null)}>
								Cancel
							</Button>
						</>
					)}
				</div>
			)}

			{defenseAvailable && (capstone.status === "passed" || capstone.status === "submitted" || capstone.status === "needs_revision") && (
				<div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
					<Button
						size="sm"
						variant="outline"
						disabled={busy !== null}
						onClick={() => onOpenDefense(capstone)}
						data-testid="capstone-oral-defense"
					>
						<MicIcon aria-hidden className="size-3.5 text-primary" />
						{defenseVerdict ? "Re-run Oral Defense (Viva Voce)" : "Defend orally (Viva Voce)"}
					</Button>
					<span className="text-xs text-muted-foreground">Optional 3-minute spoken defense against a skeptical examiner.</span>
				</div>
			)}

			{error && (
				<p role="alert" className="text-xs text-destructive">
					{error}
				</p>
			)}
		</article>
	);
}

export function CapstonePanel({
	eligible,
	capstones,
	oralDefenseAvailable,
	initialChatId = null,
	onChanged,
}: {
	eligible: readonly CapstoneEligibility[];
	capstones: readonly CapstoneProject[];
	oralDefenseAvailable: boolean;
	initialChatId?: string | null;
	onChanged(): void;
}) {
	const defaultIdx = useMemo(() => {
		if (!initialChatId) return 0;
		const match = eligible.findIndex((entry) => entry.courses.some((course) => course.chatId === initialChatId));
		return match >= 0 ? match : 0;
	}, [eligible, initialChatId]);

	const [selectedIdx, setSelectedIdx] = useState(defaultIdx);
	const [preflightTokens, setPreflightTokens] = useState<number | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [defenseCapstone, setDefenseCapstone] = useState<CapstoneProject | null>(null);

	const activeEntry = eligible[selectedIdx] ?? eligible[0] ?? null;
	const activeChatIds = activeEntry ? activeEntry.courses.map((course) => course.chatId) : [];

	const handleProposeStep = async () => {
		if (!activeEntry || activeChatIds.length === 0) return;
		setBusy(true);
		setError(null);
		try {
			if (preflightTokens === null) {
				const res = await capstoneProposePreflightApi(activeChatIds);
				setPreflightTokens(res.inputTokensEst);
				return;
			}
			await proposeCapstonesApi(activeChatIds);
			setPreflightTokens(null);
			onChanged();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not propose capstones.");
		} finally {
			setBusy(false);
		}
	};

	const defenseTarget: ProtegeTarget | null = useMemo(() => {
		if (!defenseCapstone) return null;
		return {
			kind: "capstone",
			capstoneId: defenseCapstone.id,
			chatId: defenseCapstone.sourceCourses[0]?.chatId,
			title: defenseCapstone.title,
			rubricContext: buildRubricContext(defenseCapstone),
			entityKeys: defenseCapstone.targetEntityKeys,
		};
	}, [defenseCapstone]);

	return (
		<div className="space-y-5" data-testid="capstone-panel">
			<section className="space-y-3 rounded-xl border border-border bg-card p-4">
				<div className="space-y-1">
					<h2 className="text-sm font-semibold">Rung 6+ Capstones</h2>
					<p className="text-xs text-muted-foreground">
						Authentic 45–90 minute micro-projects (paper audits, trade-off models, extensions, simulations, or technical briefs) graded against a falsifiable 4-criterion rubric.
					</p>
				</div>

				{eligible.length === 0 ? (
					<p className="text-xs text-muted-foreground">
						Finish at least 80% of an Atlas&apos;s spine plans — or accept a cross-course bridge between two Atlases — to unlock a Rung 6+ capstone proposal.
					</p>
				) : (
					<div className="space-y-2.5">
						<div className="flex flex-wrap items-center gap-2">
							<label className="flex items-center gap-2 text-xs text-muted-foreground">
								Course scope
								<select
									value={Math.min(selectedIdx, Math.max(0, eligible.length - 1))}
									onChange={(event) => {
										setSelectedIdx(Number(event.target.value));
										setPreflightTokens(null);
									}}
									className="rounded-md border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
									data-testid="capstone-scope-select"
								>
									{eligible.map((entry, index) => (
										<option key={entry.courses.map((c) => c.chatId).join("|")} value={index}>
											{entry.courses.map((c) => c.title).join(" + ")}{" "}
											{entry.reason === "bridged_atlases"
												? "(bridged Atlases)"
												: entry.progress !== undefined
													? `(${Math.round(entry.progress * 100)}% spine)`
													: ""}
										</option>
									))}
								</select>
							</label>
							{preflightTokens !== null && (
								<span className="text-xs">
									About <strong className="tabular-nums">{preflightTokens.toLocaleString()}</strong> input tokens.
								</span>
							)}
							<Button size="sm" disabled={busy} onClick={() => void handleProposeStep()} data-testid="capstone-propose">
								<SparklesIcon aria-hidden className="size-3.5" />
								{preflightTokens === null ? "Estimate capstone proposal" : busy ? "Proposing…" : "Propose 2 options"}
							</Button>
							{preflightTokens !== null && (
								<Button size="sm" variant="ghost" disabled={busy} onClick={() => setPreflightTokens(null)}>
									Cancel
								</Button>
							)}
						</div>
					</div>
				)}

				{error && (
					<p role="alert" className="text-xs text-destructive">
						{error}
					</p>
				)}
			</section>

			{capstones.length === 0 ? (
				<p className="text-xs text-muted-foreground">No capstones proposed yet.</p>
			) : (
				<div className="space-y-3">
					{capstones.map((capstone) => (
						<CapstoneCard
							key={capstone.id}
							capstone={capstone}
							oralDefenseAvailable={oralDefenseAvailable}
							onChanged={onChanged}
							onOpenDefense={setDefenseCapstone}
						/>
					))}
				</div>
			)}

			{defenseTarget && (
				<ProtegeStudioDialog
					open={defenseCapstone !== null}
					target={defenseTarget}
					initialMode="viva-voce"
					onClose={() => setDefenseCapstone(null)}
					onCompleted={() => {
						setDefenseCapstone(null);
						onChanged();
					}}
				/>
			)}
		</div>
	);
}
