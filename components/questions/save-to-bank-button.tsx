"use client";
/**
 * 1-click "Save to bank" button rendered in session cards (Teaching
 * AnsweredCard & Practice ConcludeCard) — fork feature,
 * docs/questions-and-mastery.md (M3).
 */
import { useState } from "react";
import Link from "next/link";
import { BookmarkCheckIcon, BookmarkPlusIcon } from "lucide-react";
import { captureSessionQuestionApi } from "./api";

export function SaveToBankButton({
	chatId,
	callId,
	savedQuestionId,
	onSaved,
}: {
	chatId: string;
	callId: string;
	savedQuestionId?: string;
	onSaved?(questionId: string): void;
}) {
	const [localId, setLocalId] = useState<string | undefined>(savedQuestionId);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const effectiveId = localId ?? savedQuestionId;

	if (effectiveId) {
		return (
			<Link
				href="/questions"
				data-testid="saved-in-bank"
				className="inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
			>
				<BookmarkCheckIcon aria-hidden className="size-3.5 text-[color:var(--lh-success)]" />
				Saved in bank
			</Link>
		);
	}

	return (
		<span className="inline-flex items-center gap-2">
			<button
				type="button"
				disabled={busy}
				data-testid="save-to-bank"
				onClick={async () => {
					setBusy(true);
					setError(null);
					try {
						const res = await captureSessionQuestionApi({ chatId, callId });
						setLocalId(res.question.id);
						onSaved?.(res.question.id);
					} catch (err) {
						setError(err instanceof Error ? err.message : "Could not save to bank.");
					} finally {
						setBusy(false);
					}
				}}
				className="inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
			>
				<BookmarkPlusIcon aria-hidden className="size-3.5" />
				{busy ? "Saving…" : "Save to bank"}
			</button>
			{error && <span role="alert" className="text-xs text-destructive">{error}</span>}
		</span>
	);
}
