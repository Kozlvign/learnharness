"use client";
/**
 * Persisted streaming side-chat attached to a question bank item
 * (fork feature, docs/questions-and-mastery.md — M3).
 */
import { useEffect, useRef, useState } from "react";
import { Loader2Icon, SendIcon, Trash2Icon, XIcon } from "lucide-react";
import type { QuestionSideThread } from "@/src/core";
import { HostMarkdown } from "@/components/host-markdown";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { clearQuestionSideChatApi, fetchQuestionSideChatApi, streamQuestionSideChatApi } from "./api";

export function QuestionSideChat({
	questionId,
	includeAttempt,
	onClose,
}: {
	questionId: string;
	includeAttempt: boolean;
	onClose(): void;
}) {
	const [thread, setThread] = useState<QuestionSideThread | null>(null);
	const [streamingText, setStreamingText] = useState<string | null>(null);
	const [input, setInput] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const abortRef = useRef<AbortController | null>(null);
	const bottomRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		let cancelled = false;
		setError(null);
		fetchQuestionSideChatApi(questionId)
			.then((data) => { if (!cancelled) setThread(data); })
			.catch((err) => { if (!cancelled) setError(err instanceof Error ? err.message : "Could not load conversation."); });
		return () => {
			cancelled = true;
			abortRef.current?.abort();
		};
	}, [questionId]);

	useEffect(() => {
		bottomRef.current?.scrollIntoView({ block: "nearest" });
	}, [thread?.messages.length, streamingText]);

	const send = async () => {
		const text = input.trim();
		if (!text || busy) return;
		abortRef.current?.abort();
		const ctrl = new AbortController();
		abortRef.current = ctrl;
		setBusy(true);
		setError(null);
		setInput("");
		setStreamingText("");
		try {
			await streamQuestionSideChatApi(
				questionId,
				{ text, includeAttempt },
				(event) => {
					if (event.type === "thread") setThread(event.thread);
					else if (event.type === "text") setStreamingText(event.text);
					else if (event.type === "done") {
						setThread(event.thread);
						setStreamingText(null);
					} else if (event.type === "error") {
						setError(event.error);
						setStreamingText(null);
					}
				},
				ctrl.signal,
			);
		} catch (err) {
			if (!ctrl.signal.aborted) {
				setError(err instanceof Error ? err.message : "Could not ask right now.");
			}
			setStreamingText(null);
		} finally {
			setBusy(false);
		}
	};

	const clear = async () => {
		if (busy) return;
		try {
			await clearQuestionSideChatApi(questionId);
			setThread({ questionId, messages: [], updatedAt: new Date().toISOString() });
			setError(null);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not clear conversation.");
		}
	};

	const messages = thread?.messages ?? [];

	return (
		<section data-testid="question-side-chat" className="flex flex-col gap-3 rounded-lg border border-border bg-muted/20 p-3.5">
			<div className="flex items-center justify-between gap-2">
				<span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Ask about this question</span>
				<div className="flex items-center gap-1">
					{messages.length > 0 && (
						<Button size="icon-xs" variant="ghost" aria-label="Clear conversation" disabled={busy} onClick={() => void clear()}>
							<Trash2Icon className="size-3.5" />
						</Button>
					)}
					<Button size="icon-xs" variant="ghost" aria-label="Close" onClick={onClose}>
						<XIcon className="size-3.5" />
					</Button>
				</div>
			</div>

			{messages.length === 0 && streamingText === null && (
				<p className="text-xs text-muted-foreground">
					{includeAttempt
						? "Ask why an option fails, walk through a step you missed, or check a variation."
						: "Ask for a nudge on how to start without spoiling the answer."}
				</p>
			)}

			{(messages.length > 0 || streamingText !== null) && (
				<div className="flex max-h-80 flex-col gap-2.5 overflow-y-auto pr-1 text-sm">
					{messages.map((msg) => (
						<div
							key={msg.id}
							className={msg.role === "user" ? "self-end rounded-md bg-primary/10 px-3 py-2 text-foreground" : "rounded-md border border-border bg-card px-3 py-2"}
						>
							<div data-lh-i18n="off">
								<HostMarkdown text={msg.text} />
							</div>
						</div>
					))}
					{streamingText !== null && (
						<div className="rounded-md border border-border bg-card px-3 py-2">
							{streamingText ? (
								<div data-lh-i18n="off"><HostMarkdown text={streamingText} /></div>
							) : (
								<span className="flex items-center gap-1.5 text-xs text-muted-foreground">
									<Loader2Icon className="size-3.5 animate-spin" /> Thinking…
								</span>
							)}
						</div>
					)}
					<div ref={bottomRef} />
				</div>
			)}

			{error && <p role="alert" className="text-xs text-destructive">{error}</p>}

			<div className="flex items-end gap-2">
				<Textarea
					data-testid="side-chat-input"
					rows={2}
					value={input}
					disabled={busy}
					onChange={(e) => setInput(e.target.value)}
					onKeyDown={(e) => {
						if (e.key === "Enter" && !e.shiftKey) {
							e.preventDefault();
							void send();
						}
					}}
					placeholder="Ask a follow-up… (Enter to send)"
					className="min-h-10 text-sm"
				/>
				<Button size="sm" disabled={busy || !input.trim()} data-testid="side-chat-send" onClick={() => void send()}>
					{busy ? <Loader2Icon className="size-4 animate-spin" /> : <SendIcon className="size-4" />}
				</Button>
			</div>
		</section>
	);
}
