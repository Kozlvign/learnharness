"use client";
/**
 * The causal diff of a submitted reconstruction (fork, Wave 3 — Pillar
 * 3.1): the score, one line per reference argument in its color, the
 * optional semantic grade (with its token preflight) and what to do next.
 */
import Link from "next/link";
import { useState } from "react";
import { BookOpenIcon, GaugeIcon, LayersIcon, ListChecksIcon, RotateCcwIcon, SparklesIcon } from "lucide-react";
import { parseEntityKey, recallVerdictColor, type RecallArgumentVerdict, type RecallSessionView, type RecallSuggestion, type RecallVerdictColor } from "@/src/core";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { recallSemanticGradeApi, recallSemanticPreflightApi } from "./api";
import { recallVerdictLine } from "./canvas-model";
import { RECALL_TONE_COLOR } from "./recall-canvas";

const COLOR_ORDER: readonly RecallVerdictColor[] = ["red", "amber", "green"];
const COLOR_HEADING: Readonly<Record<RecallVerdictColor, string>> = {
	red: "Forgotten",
	amber: "Almost: direction or grouping",
	green: "Rebuilt exactly",
};

function percent(value: number | null): string {
	return value === null ? "—" : `${Math.round(value * 100)}%`;
}

function duration(ms: number | undefined): string | null {
	if (!ms) return null;
	const minutes = Math.floor(ms / 60_000);
	const seconds = Math.round((ms % 60_000) / 1000);
	return minutes > 0 ? `${minutes} min ${seconds}s` : `${seconds}s`;
}

function SuggestionRow({ suggestion }: { suggestion: RecallSuggestion }) {
	const parsed = parseEntityKey(suggestion.entityKey);
	const mastery = `/mastery?entity=${encodeURIComponent(suggestion.entityKey)}`;
	return (
		<li className="flex flex-wrap items-center gap-2 py-1.5 text-xs">
			<span className="min-w-0 flex-1 truncate" title={suggestion.label}>
				{suggestion.kind === "review-node" ? "Review" : suggestion.kind === "bank-question" ? "Practice" : "New cue for"} <strong>{suggestion.label}</strong>
			</span>
			{suggestion.kind === "review-node" && parsed?.kind === "graph" && (
				<Button size="xs" variant="outline" asChild>
					<Link href={`/?sheet=${encodeURIComponent(parsed.propositionId)}`}>
						<BookOpenIcon className="size-3.5" /> Study sheet
					</Link>
				</Button>
			)}
			{suggestion.kind === "bank-question" && (
				<Button size="xs" variant="outline" asChild>
					<Link href={`/questions?generate=${encodeURIComponent(suggestion.entityKey)}&generateTitle=${encodeURIComponent(suggestion.label)}`}>
						<ListChecksIcon className="size-3.5" /> Generate questions
					</Link>
				</Button>
			)}
			{suggestion.kind === "flashcard-cue" && (
				<Button size="xs" variant="outline" asChild>
					<Link href="/plugins/flashcards/library">
						<LayersIcon className="size-3.5" /> Flashcards
					</Link>
				</Button>
			)}
			<Button size="xs" variant="ghost" asChild>
				<Link href={mastery}>
					<GaugeIcon className="size-3.5" /> Mastery
				</Link>
			</Button>
		</li>
	);
}

export interface RecallDiffPanelProps {
	session: RecallSessionView;
	onSession(session: RecallSessionView): void;
	onRetry(level: 1 | 2 | 3): void;
	onPickAnother(): void;
	busy?: boolean;
}

export function RecallDiffPanel({ session, onSession, onRetry, onPickAnother, busy = false }: RecallDiffPanelProps) {
	const [preflight, setPreflight] = useState<{ freeNodes: number; inputTokensEst: number } | null>(null);
	const [semanticBusy, setSemanticBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const diff = session.diff;
	const reference = session.reference;
	if (!diff || !reference) return null;
	const labels = new Map(reference.nodes.map((node) => [node.id, node.label]));
	const labelOf = (id: string) => labels.get(id) ?? id;
	const metrics = diff.metrics;
	const freeNodes = (session.submission?.nodes ?? []).filter((node) => !node.canonicalId).length;
	const grouped = new Map<RecallVerdictColor, RecallArgumentVerdict[]>();
	for (const verdict of diff.verdicts) {
		const color = recallVerdictColor(verdict.kind);
		grouped.set(color, [...(grouped.get(color) ?? []), verdict]);
	}

	const askPreflight = async () => {
		setSemanticBusy(true);
		setError(null);
		try {
			setPreflight(await recallSemanticPreflightApi(session.id));
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not estimate the semantic grade.");
		} finally {
			setSemanticBusy(false);
		}
	};

	const runSemantic = async () => {
		setSemanticBusy(true);
		setError(null);
		try {
			const res = await recallSemanticGradeApi(session.id);
			setPreflight(null);
			onSession(res.session);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not run the semantic grade.");
		} finally {
			setSemanticBusy(false);
		}
	};

	return (
		<aside data-testid="recall-diff-panel" className="flex min-h-0 flex-col gap-4 overflow-y-auto text-sm">
			<section className="rounded-lg border border-border p-3">
				<div className="flex items-baseline justify-between gap-2">
					<h2 className="font-medium">Your reconstruction</h2>
					<p className="text-2xl font-semibold tabular-nums" data-testid="recall-score">
						{metrics.score}
						<span className="text-xs font-normal text-muted-foreground">/100</span>
					</p>
				</div>
				<div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs tabular-nums text-muted-foreground">
					<span style={{ color: RECALL_TONE_COLOR.green }}>{metrics.exact} exact</span>
					<span style={{ color: RECALL_TONE_COLOR.amber }}>{metrics.inverted + metrics.split + metrics.partial} almost</span>
					<span style={{ color: RECALL_TONE_COLOR.red }}>{metrics.missing} forgotten</span>
					<span>{metrics.extra} extra</span>
				</div>
				<dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
					<dt className="text-muted-foreground">Precision</dt>
					<dd className="tabular-nums">{percent(metrics.precision)}</dd>
					<dt className="text-muted-foreground">Recall</dt>
					<dd className="tabular-nums">{percent(metrics.recall)}</dd>
					<dt className="text-muted-foreground">Joint premises</dt>
					<dd className="tabular-nums">{percent(metrics.jointPremiseAccuracy)}</dd>
					<dt className="text-muted-foreground">Ideas matched</dt>
					<dd className="tabular-nums">
						{metrics.matchedNodes}/{metrics.referenceNodes}
					</dd>
					{duration(session.elapsedMs) && (
						<>
							<dt className="text-muted-foreground">Time</dt>
							<dd className="tabular-nums">{duration(session.elapsedMs)}</dd>
						</>
					)}
				</dl>
				{(session.masteryEventIds?.length ?? 0) > 0 && (
					<p className="mt-2 text-xs text-muted-foreground">Recorded in your mastery ledger as blank-canvas recall evidence.</p>
				)}
			</section>

			{COLOR_ORDER.map((color) => {
				const verdicts = grouped.get(color) ?? [];
				if (verdicts.length === 0) return null;
				return (
					<section key={color} data-testid={`recall-verdicts-${color}`}>
						<h3 className="mb-1.5 flex items-center gap-2 text-xs font-medium">
							<span
								aria-hidden
								className={cn("inline-block h-0 w-5 border-t-2", color === "red" && "border-dashed")}
								style={{ borderColor: RECALL_TONE_COLOR[color] }}
							/>
							{COLOR_HEADING[color]} ({verdicts.length})
						</h3>
						<ul className="space-y-1.5 text-xs leading-snug">
							{verdicts.map((verdict) => (
								<li key={verdict.refArgumentId} className="rounded-md bg-muted/30 px-2 py-1.5">
									{recallVerdictLine(verdict, labelOf)}
								</li>
							))}
						</ul>
					</section>
				);
			})}

			{diff.extras.length > 0 && (
				<p className="text-xs text-muted-foreground">
					{diff.extras.length === 1 ? "1 arrow of yours is" : `${diff.extras.length} arrows of yours are`} not in the reference (dotted grey). They are shown for reflection and never count against you.
				</p>
			)}

			{session.level > 1 && freeNodes > 0 && !session.semanticEvalUsed && (
				<section className="rounded-lg border border-border p-3 text-xs">
					<p className="text-muted-foreground">
						Your own words are matched strictly. A model can judge whether they name the right ideas, and the diff is recomputed from its answer.
					</p>
					{preflight ? (
						<div className="mt-2 flex flex-wrap items-center gap-2">
							<span>
								About <strong className="tabular-nums">{preflight.inputTokensEst.toLocaleString()}</strong> input tokens for {preflight.freeNodes}{" "}
								{preflight.freeNodes === 1 ? "idea" : "ideas"}.
							</span>
							<Button size="xs" disabled={semanticBusy} onClick={() => void runSemantic()} data-testid="recall-semantic-run">
								{semanticBusy ? "Grading…" : "Run it"}
							</Button>
							<Button size="xs" variant="ghost" disabled={semanticBusy} onClick={() => setPreflight(null)}>
								Cancel
							</Button>
						</div>
					) : (
						<Button size="xs" variant="outline" className="mt-2" disabled={semanticBusy} onClick={() => void askPreflight()} data-testid="recall-semantic-preflight">
							<SparklesIcon className="size-3.5" /> Ask for a semantic grade (AI)
						</Button>
					)}
				</section>
			)}
			{session.semanticEvalUsed && <p className="text-xs text-muted-foreground">Graded with the model's reading of your own words.</p>}
			{error && (
				<p role="alert" className="text-xs text-destructive">
					{error}
				</p>
			)}

			{diff.suggestions.length > 0 && (
				<section>
					<h3 className="mb-1 text-xs font-medium">What to do next</h3>
					<ul className="divide-y divide-border">
						{diff.suggestions.map((suggestion) => (
							<SuggestionRow key={`${suggestion.kind}:${suggestion.entityKey}`} suggestion={suggestion} />
						))}
					</ul>
				</section>
			)}

			<div className="flex flex-wrap gap-2 border-t border-border pt-3">
				<Button size="sm" variant="outline" disabled={busy} onClick={() => onRetry(session.level)} data-testid="recall-retry">
					<RotateCcwIcon className="size-3.5" /> Again, level {session.level}
				</Button>
				{session.level < 3 && (
					<Button size="sm" variant="outline" disabled={busy} onClick={() => onRetry((session.level + 1) as 2 | 3)}>
						Level {session.level + 1}
					</Button>
				)}
				<Button size="sm" variant="ghost" onClick={onPickAnother}>
					Another piece
				</Button>
			</div>
		</aside>
	);
}
