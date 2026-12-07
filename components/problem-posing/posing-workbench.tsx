"use client";
/**
 * One problem-posing challenge at work (fork, Wave 3 — Pillar 3.3): the
 * setting and its checklist, the learner's creation, the refuter (after a
 * token preflight), its verdict constraint by constraint, the nudge to
 * iterate, and the one-click save of what survived. Shared by the lab in
 * /questions and the tutor's chat card.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { CheckIcon, ShieldAlertIcon, ShieldCheckIcon, ShieldIcon, XIcon } from "lucide-react";
import {
	MISS_CLASSES,
	POSING_ATTEMPTS_MAX,
	latestPosingAttempt,
	survivingPosingAttempt,
	type MissClass,
	type PosingAttempt,
	type PosingChallengeRecord,
	type PosingConstraintRole,
	type PosingSubmission,
	type PosingVerdictKind,
} from "@/src/core";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { MISS_LABEL } from "@/components/questions/labels";
import { cn } from "@/lib/utils";
import { posingRefutePreflightApi, savePosingToBankApi, submitPosingApi } from "./api";

const ROLE_LABEL: Record<PosingConstraintRole, string> = {
	satisfy: "Keep",
	violate: "Break",
	target: "Target",
};

const VERDICT_LABEL: Record<PosingVerdictKind, string> = {
	survived: "Survived the refuter",
	partial: "Partly holds",
	refuted: "Refuted",
};

const VERDICT_TONE: Record<PosingVerdictKind, string> = {
	survived: "border-emerald-500/40 bg-emerald-500/5 text-emerald-700 dark:text-emerald-400",
	partial: "border-amber-500/40 bg-amber-500/5 text-amber-700 dark:text-amber-400",
	refuted: "border-red-500/40 bg-red-500/5 text-red-700 dark:text-red-400",
};

const CREATION_PLACEHOLDER = {
	counterexample: "Your object: define it precisely (a function, a set, a matrix, a configuration…).",
	distractor: "Your wrong answer, written exactly as it would appear among the options.",
	break_system: "The input, case or step that breaks the claim.",
} as const;

const JUSTIFICATION_PLACEHOLDER = {
	counterexample: "Why it keeps each condition and breaks the conclusion.",
	distractor: "Why it is tempting for someone who forgets the hypothesis, and why it is wrong.",
	break_system: "How exactly the claim fails on it.",
} as const;

function VerdictIcon({ verdict }: { verdict: PosingVerdictKind }) {
	if (verdict === "survived") return <ShieldCheckIcon aria-hidden className="size-4" />;
	if (verdict === "partial") return <ShieldIcon aria-hidden className="size-4" />;
	return <ShieldAlertIcon aria-hidden className="size-4" />;
}

function AttemptVerdict({ attempt, defaultOpen }: { attempt: PosingAttempt; defaultOpen: boolean }) {
	const { verdict } = attempt;
	return (
		<div className={cn("space-y-2 rounded-lg border p-3 text-sm", VERDICT_TONE[verdict.verdict])} data-testid="posing-verdict">
			<p className="flex items-center gap-1.5 font-medium">
				<VerdictIcon verdict={verdict.verdict} />
				{VERDICT_LABEL[verdict.verdict]}
			</p>
			<ul className="space-y-1 text-foreground">
				{verdict.constraintResults.map((result, index) => (
					<li key={index} className="flex gap-2 text-xs">
						{result.met ? <CheckIcon aria-label="Met" className="mt-0.5 size-3.5 shrink-0 text-emerald-600" /> : <XIcon aria-label="Not met" className="mt-0.5 size-3.5 shrink-0 text-red-600" />}
						<span>
							<span data-lh-i18n="off">{result.constraint}</span>
							{result.note && (
								<span className="text-muted-foreground">
									{" "}
									— <span data-lh-i18n="off">{result.note}</span>
								</span>
							)}
						</span>
					</li>
				))}
			</ul>
			{verdict.refinementNudge && (
				<p className="text-xs text-foreground">
					<span className="font-medium">Where to look: </span>
					<span data-lh-i18n="off">{verdict.refinementNudge}</span>
				</p>
			)}
			<details open={defaultOpen} className="text-xs text-foreground">
				<summary className="cursor-pointer text-muted-foreground">The refuter's attempt</summary>
				<p className="mt-1 whitespace-pre-wrap" data-lh-i18n="off">
					{verdict.refutationAttempt}
				</p>
			</details>
		</div>
	);
}

export function PosingWorkbench({ challenge, onChallenge, compact = false }: { challenge: PosingChallengeRecord; onChallenge(next: PosingChallengeRecord): void; compact?: boolean }) {
	const latest = latestPosingAttempt(challenge);
	const survivor = survivingPosingAttempt(challenge);
	const [creation, setCreation] = useState(latest?.submission.creation ?? "");
	const [justification, setJustification] = useState(latest?.submission.justification ?? "");
	const [missClass, setMissClass] = useState<MissClass | "">(latest?.submission.missClass ?? "");
	const [writing, setWriting] = useState(!latest?.verdict.survived);
	const [preflight, setPreflight] = useState<number | null>(null);
	const [busy, setBusy] = useState<"preflight" | "refute" | "save" | null>(null);
	const [error, setError] = useState<string | null>(null);
	const { spec } = challenge;
	const full = challenge.attempts.length >= POSING_ATTEMPTS_MAX;

	useEffect(() => {
		setPreflight(null);
	}, [creation, justification, missClass]);

	const submission = (): PosingSubmission => ({ creation, justification, ...(spec.kind === "distractor" && missClass ? { missClass } : {}) });

	const askPreflight = async () => {
		setBusy("preflight");
		setError(null);
		try {
			setPreflight((await posingRefutePreflightApi(challenge.id, submission())).inputTokensEst);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not estimate the refutation.");
		} finally {
			setBusy(null);
		}
	};

	const refute = async () => {
		setBusy("refute");
		setError(null);
		try {
			const next = await submitPosingApi(challenge.id, submission());
			setPreflight(null);
			setWriting(!latestPosingAttempt(next)?.verdict.survived);
			onChallenge(next);
		} catch (err) {
			setError(err instanceof Error ? err.message : "The refuter could not check your creation.");
		} finally {
			setBusy(null);
		}
	};

	const save = async () => {
		setBusy("save");
		setError(null);
		try {
			onChallenge((await savePosingToBankApi(challenge.id)).challenge);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not save your creation.");
		} finally {
			setBusy(null);
		}
	};

	const earlier = challenge.attempts.slice(0, -1).reverse();

	return (
		<div className="space-y-3 text-sm" data-testid="posing-workbench">
			<div className="space-y-1.5">
				{spec.context && (
					<p className={cn("whitespace-pre-wrap text-foreground", compact && "text-[13px]")} data-lh-i18n="off">
						{spec.context}
					</p>
				)}
				<p className="font-medium" data-lh-i18n="off">
					{spec.task}
				</p>
				{spec.constraints.length > 0 && (
					<ul className="space-y-1" data-testid="posing-constraints">
						{spec.constraints.map((constraint) => (
							<li key={constraint.id} className="flex gap-2 text-xs">
								<span className="mt-px shrink-0 rounded border border-border px-1 py-px text-[10px] uppercase tracking-wide text-muted-foreground">{ROLE_LABEL[constraint.role]}</span>
								<span data-lh-i18n="off">{constraint.text}</span>
							</li>
						))}
					</ul>
				)}
			</div>

			{latest && <AttemptVerdict attempt={latest} defaultOpen={!compact} />}

			{survivor && (
				<div className="flex flex-wrap items-center gap-2">
					{challenge.savedQuestionId ? (
						<p className="text-xs text-muted-foreground" data-testid="posing-saved">
							Saved to your question bank as <span className="font-medium text-foreground">Authored by me</span>.{" "}
							<Link className="underline underline-offset-2" href="/questions">
								Find it under My creations
							</Link>
						</p>
					) : (
						<Button size="sm" disabled={busy !== null} onClick={() => void save()} data-testid="posing-save">
							{busy === "save" ? "Saving…" : "Save my creation to /questions"}
						</Button>
					)}
					{!writing && !full && (
						<Button size="sm" variant="ghost" onClick={() => setWriting(true)}>
							Write another
						</Button>
					)}
				</div>
			)}

			{writing && !full && (
				<div className="space-y-2" data-testid="posing-form">
					<Textarea
						aria-label="Your creation"
						value={creation}
						onChange={(event) => setCreation(event.target.value)}
						placeholder={CREATION_PLACEHOLDER[spec.kind]}
						rows={compact ? 3 : 4}
						data-testid="posing-creation"
					/>
					<Textarea
						aria-label="Why it works"
						value={justification}
						onChange={(event) => setJustification(event.target.value)}
						placeholder={JUSTIFICATION_PLACEHOLDER[spec.kind]}
						rows={compact ? 2 : 3}
						data-testid="posing-justification"
					/>
					{spec.kind === "distractor" && (
						<label className="flex items-center gap-2 text-xs text-muted-foreground">
							The miss it reveals
							<select
								value={missClass}
								onChange={(event) => setMissClass(event.target.value as MissClass | "")}
								className="rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground"
								data-testid="posing-miss-class"
							>
								<option value="">Not said</option>
								{MISS_CLASSES.map((value) => (
									<option key={value} value={value}>
										{MISS_LABEL[value]}
									</option>
								))}
							</select>
						</label>
					)}
					<div className="flex flex-wrap items-center gap-2">
						{preflight !== null ? (
							<>
								<span className="text-xs">
									About <strong className="tabular-nums">{preflight.toLocaleString()}</strong> input tokens for the refuter.
								</span>
								<Button size="sm" disabled={busy !== null} onClick={() => void refute()} data-testid="posing-refute">
									{busy === "refute" ? "The refuter is checking…" : "Send to the refuter"}
								</Button>
								<Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => setPreflight(null)}>
									Cancel
								</Button>
							</>
						) : (
							<Button size="sm" variant="outline" disabled={busy !== null || !creation.trim() || !justification.trim()} onClick={() => void askPreflight()} data-testid="posing-preflight">
								{latest ? "Refine and test again (AI)" : "Test it against the refuter (AI)"}
							</Button>
						)}
						<span className="text-[11px] text-muted-foreground tabular-nums">
							Attempt {challenge.attempts.length + 1} of {POSING_ATTEMPTS_MAX}
						</span>
					</div>
				</div>
			)}
			{full && !survivor && <p className="text-xs text-muted-foreground">This challenge used its {POSING_ATTEMPTS_MAX} attempts. Open a new one to keep going.</p>}

			{error && (
				<p role="alert" className="text-xs text-destructive">
					{error}
				</p>
			)}

			{earlier.length > 0 && (
				<details className="text-xs">
					<summary className="cursor-pointer text-muted-foreground">Earlier attempts ({earlier.length})</summary>
					<div className="mt-2 space-y-2">
						{earlier.map((attempt) => (
							<div key={attempt.id} className="space-y-1">
								<p className="whitespace-pre-wrap text-muted-foreground" data-lh-i18n="off">
									{attempt.submission.creation}
								</p>
								<AttemptVerdict attempt={attempt} defaultOpen={false} />
							</div>
						))}
					</div>
				</details>
			)}
		</div>
	);
}
