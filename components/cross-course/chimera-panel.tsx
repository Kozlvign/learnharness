"use client";
/**
 * Chimera problems of one accepted bridge (fork, Wave 3 — Pillar 3.2,
 * docs/wave3-synthesis-and-transfer.md): told in the second course's
 * world, solved cleanly with the first course's idea, which the stem never
 * names. Write (after a token preflight), answer, see the solution and the
 * idea behind it, grade yourself, save it to /questions.
 */
import { useState } from "react";
import Link from "next/link";
import { SparklesIcon } from "lucide-react";
import { CHIMERAS_PER_RUN_MAX, CHIMERA_SELF_GRADES, type ChimeraSelfGrade, type ChimeraView, type CrossCourseBridgeView } from "@/src/core";
import { HostMarkdown } from "@/components/host-markdown";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { answerChimeraApi, chimeraPreflightApi, generateChimerasApi, gradeChimeraApi, saveChimeraToBankApi } from "./api";

const GRADE_LABEL: Record<ChimeraSelfGrade, string> = {
	correct: "I got it",
	partial: "Partly",
	incorrect: "I missed it",
};

function ChimeraItem({ chimera, onChanged }: { chimera: ChimeraView; onChanged(): void }) {
	const [answer, setAnswer] = useState("");
	const [busy, setBusy] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const act = async (label: string, operation: () => Promise<unknown>) => {
		setBusy(label);
		setError(null);
		try {
			await operation();
			onChanged();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Something went wrong.");
		} finally {
			setBusy(null);
		}
	};
	return (
		<div className="space-y-2 rounded-lg border border-border p-3" data-testid="chimera">
			<p className="text-sm font-medium" data-lh-i18n="off">
				{chimera.title}
			</p>
			<div className="text-sm" data-lh-i18n="off">
				<HostMarkdown text={chimera.stem} />
			</div>
			{!chimera.attempt ? (
				<div className="space-y-2">
					<Textarea aria-label="Your answer" value={answer} onChange={(event) => setAnswer(event.target.value)} placeholder="Your solution, before the reveal." rows={4} data-testid="chimera-answer" />
					<Button size="sm" disabled={busy !== null || !answer.trim()} onClick={() => void act("answer", () => answerChimeraApi(chimera.id, answer))} data-testid="chimera-reveal">
						{busy === "answer" ? "Saving…" : "Reveal the solution"}
					</Button>
				</div>
			) : (
				<div className="space-y-2">
					<details className="text-xs">
						<summary className="cursor-pointer text-muted-foreground">Your answer</summary>
						<p className="mt-1 whitespace-pre-wrap" data-lh-i18n="off">
							{chimera.attempt.answer}
						</p>
					</details>
					{chimera.reveal && (
						<div className="space-y-2 rounded-md bg-muted/30 p-2.5 text-sm" data-testid="chimera-solution">
							<p className="text-xs">
								<span className="font-medium">The idea behind it: </span>
								<span data-lh-i18n="off">{chimera.reveal.generator}</span>
							</p>
							{chimera.reveal.answer && (
								<p className="text-xs">
									<span className="font-medium">Answer: </span>
									<span data-lh-i18n="off">{chimera.reveal.answer}</span>
								</p>
							)}
							<div data-lh-i18n="off">
								<HostMarkdown text={chimera.reveal.solution} />
							</div>
						</div>
					)}
					{chimera.attempt.selfGrade ? (
						<p className="text-xs text-muted-foreground">You graded yourself: {GRADE_LABEL[chimera.attempt.selfGrade]}.</p>
					) : (
						<div className="flex flex-wrap items-center gap-2">
							<span className="text-xs text-muted-foreground">How did you do?</span>
							{CHIMERA_SELF_GRADES.map((grade) => (
								<Button key={grade} size="sm" variant="outline" disabled={busy !== null} onClick={() => void act(grade, () => gradeChimeraApi(chimera.id, grade))} data-testid={`chimera-grade-${grade}`}>
									{GRADE_LABEL[grade]}
								</Button>
							))}
						</div>
					)}
				</div>
			)}
			<div className="flex flex-wrap items-center gap-2">
				{chimera.savedQuestionId ? (
					<p className="text-xs text-muted-foreground" data-testid="chimera-saved">
						Saved to your question bank.{" "}
						<Link className="underline underline-offset-2" href={`/questions?q=${encodeURIComponent(chimera.savedQuestionId)}`}>
							Open it
						</Link>
					</p>
				) : (
					<Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => void act("save", () => saveChimeraToBankApi(chimera.id))} data-testid="chimera-save">
						{busy === "save" ? "Saving…" : "Save to /questions"}
					</Button>
				)}
			</div>
			{error && (
				<p role="alert" className="text-xs text-destructive">
					{error}
				</p>
			)}
		</div>
	);
}

export function ChimeraPanel({ bridge, chimeras, onChanged }: { bridge: CrossCourseBridgeView; chimeras: readonly ChimeraView[]; onChanged(): void }) {
	const [count, setCount] = useState(1);
	const [preflight, setPreflight] = useState<number | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const step = async () => {
		setBusy(true);
		setError(null);
		try {
			if (preflight === null) {
				setPreflight((await chimeraPreflightApi(bridge.id, count)).inputTokensEst);
				return;
			}
			await generateChimerasApi(bridge.id, count);
			setPreflight(null);
			onChanged();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Something went wrong.");
		} finally {
			setBusy(false);
		}
	};
	return (
		<section className="space-y-2 border-t border-border pt-3" data-testid="chimera-panel">
			<p className="flex items-center gap-1.5 text-xs font-medium">
				<SparklesIcon aria-hidden className="size-3.5 text-primary" /> Chimera problems
			</p>
			<p className="text-xs text-muted-foreground">
				A problem told in <span data-lh-i18n="off">{bridge.courseB.title}</span> whose clean solution needs an idea from <span data-lh-i18n="off">{bridge.courseA.title}</span>. The
				problem never says which.
			</p>
			<div className="flex flex-wrap items-center gap-2">
				<label className="flex items-center gap-1.5 text-xs text-muted-foreground">
					How many
					<select
						value={count}
						onChange={(event) => {
							setCount(Number(event.target.value));
							setPreflight(null);
						}}
						className="rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground"
					>
						{Array.from({ length: CHIMERAS_PER_RUN_MAX }, (_, index) => index + 1).map((value) => (
							<option key={value} value={value}>
								{value}
							</option>
						))}
					</select>
				</label>
				{preflight !== null && (
					<span className="text-xs">
						About <strong className="tabular-nums">{preflight.toLocaleString()}</strong> input tokens.
					</span>
				)}
				<Button size="sm" variant="outline" disabled={busy} onClick={() => void step()} data-testid="chimera-generate">
					{preflight === null ? "Estimate the cost" : busy ? "Writing…" : "Write the chimeras"}
				</Button>
				{preflight !== null && (
					<Button size="sm" variant="ghost" disabled={busy} onClick={() => setPreflight(null)}>
						Cancel
					</Button>
				)}
			</div>
			{error && (
				<p role="alert" className="text-xs text-destructive">
					{error}
				</p>
			)}
			{chimeras.length > 0 && (
				<div className="space-y-2">
					{chimeras.map((chimera) => (
						<ChimeraItem key={chimera.id} chimera={chimera} onChanged={onChanged} />
					))}
				</div>
			)}
		</section>
	);
}
