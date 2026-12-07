"use client";

/**
 * The answered error hunt in the chat (fork, Wave 2 — docs/deep-rigor.md,
 * EH1): the claim, the lines with the learner's pick and the planted first
 * break, the verdict of Acts 1–2a, the learner's prose, the reference and —
 * always open — the solid or repaired version (components/questions/
 * error-hunt-reveal.tsx, shared with the /questions card).
 *
 * Falls back to the plain AnsweredCard when the call no longer parses or the
 * answer carries no graded pick (dismissed, or a plugin-composed answer).
 */
import { memo, useMemo, type ReactNode } from "react";
import { AnsweredCard } from "@/components/answered-card";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { PathText } from "@/components/file-path-chip";
import { SubmittedImages } from "@/components/submitted-images";
import { ThinkingBlock } from "@/components/thinking-block";
import { StatusBadge } from "@/components/ui/status-badge";
import { ErrorHuntLinesReview, ErrorHuntReference, ErrorHuntVerdict } from "@/components/questions/error-hunt-reveal";
import { parseErrorHuntInput, type QuestionAnswerData } from "@/src/core";

const VERDICT: Record<"correct" | "partial" | "incorrect", { text: string; color: string }> = {
	correct: { text: "correct", color: "var(--lh-success)" },
	partial: { text: "partial", color: "var(--lh-warning)" },
	incorrect: { text: "incorrect", color: "var(--lh-error)" },
};

const toolMarkdown = (text: string) => <ToolContentResponse>{text}</ToolContentResponse>;

export const ErrorHuntCard = memo(function ErrorHuntCard({
	answer,
	input,
	toolCallId,
	footer,
}: {
	answer: QuestionAnswerData;
	input?: unknown;
	toolCallId?: string;
	footer?: ReactNode;
}) {
	const parsed = useMemo(() => parseErrorHuntInput(input), [input]);
	const hunt = answer.errorHunt;
	if (!parsed || !hunt || answer.dismissed) {
		return <AnsweredCard answer={answer} input={input} toolCallId={toolCallId} footer={footer} />;
	}
	const spec = parsed.errorHunt;
	const verdict = hunt.needsOpenGrade ? { text: "line found", color: "var(--lh-success)" } : VERDICT[hunt.outcome];

	return (
		<>
			{(answer.readingThinking || answer.images?.readingThinking?.length || answer.attachments?.readingThinking?.length) && (
				<ThinkingBlock testId="reading-thinking-block" label="YOUR THINKING" text={answer.readingThinking ?? ""} images={answer.images?.readingThinking} attachments={answer.attachments?.readingThinking} defaultOpen />
			)}
			<div className="flex flex-col gap-3 rounded-xl border bg-card p-4 text-card-foreground" data-testid="error-hunt-card">
				<div>
					<div className="mb-1 flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
						Error hunt
						<StatusBadge text={verdict.text} color={verdict.color} />
						{typeof answer.hintsRevealed === "number" && answer.hintsRevealed > 0 && (
							<StatusBadge text={answer.hintsRevealed === 1 ? "1 hint used" : `${answer.hintsRevealed} hints used`} />
						)}
					</div>
					<div className="font-medium">
						<ToolContentResponse>{spec.claim}</ToolContentResponse>
					</div>
				</div>
				<ErrorHuntLinesReview spec={spec} pick={hunt.pick} md={toolMarkdown} />
				<ErrorHuntVerdict spec={spec} grade={hunt} pick={hunt.pick} />
				{hunt.needsOpenGrade && (
					<div className="text-xs text-muted-foreground">Your tutor compares your counterexample and repair with the reference.</div>
				)}
				{answer.text && <div className="lh-prose whitespace-pre-wrap">“<PathText text={answer.text} />”</div>}
				<SubmittedImages images={answer.images?.answer} attachments={answer.attachments?.answer} />
				<ErrorHuntReference spec={spec} md={toolMarkdown} />
				{footer}
			</div>
		</>
	);
});
