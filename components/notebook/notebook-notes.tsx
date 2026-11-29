"use client";
/**
 * The notebook's notes pane (fork feature, docs/notebook.md): free text for
 * thinking while studying. Preview renders it like the tutor's prose,
 * Markdown and $math$ included. While the pane shows, dictation writes here.
 */
import { useCallback, type RefObject } from "react";
import { EyeIcon, PencilIcon } from "lucide-react";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { useOverlayDictationTarget } from "@/components/dictation";
import { cn } from "@/lib/utils";

export function notebookWordCount(text: string): number {
	const words = text.trim().match(/\S+/g);
	return words ? words.length : 0;
}

export interface NotebookNotesProps {
	text: string;
	preview: boolean;
	onPreview(preview: boolean): void;
	onChange(text: string): void;
	/** Dictation's destination while this pane shows. */
	onDictate(text: string): void;
	dictationClaim: boolean;
	inputRef?: RefObject<HTMLTextAreaElement | null>;
}

export function NotebookNotes({ text, preview, onPreview, onChange, onDictate, dictationClaim, inputRef }: NotebookNotesProps) {
	const dictate = useCallback((spoken: string) => onDictate(spoken), [onDictate]);
	useOverlayDictationTarget(dictate, dictationClaim);
	const words = notebookWordCount(text);
	const characters = text.length;
	return (
		<div data-testid="notebook-notes" className="flex h-full min-h-0 flex-col">
			<div className="flex items-center gap-1 border-b border-border/60 px-2 py-1 text-xs text-muted-foreground">
				<div role="group" aria-label="Notes view" className="flex items-center rounded-md bg-muted/40 p-0.5">
					<button
						type="button"
						aria-pressed={!preview}
						data-testid="notebook-write"
						onClick={() => onPreview(false)}
						className={cn("flex h-5 items-center gap-1 rounded px-1.5 transition-colors", !preview ? "bg-card text-foreground shadow-sm" : "hover:text-foreground")}
					>
						<PencilIcon className="size-3" />
						Write
					</button>
					<button
						type="button"
						aria-pressed={preview}
						data-testid="notebook-preview"
						onClick={() => onPreview(true)}
						className={cn("flex h-5 items-center gap-1 rounded px-1.5 transition-colors", preview ? "bg-card text-foreground shadow-sm" : "hover:text-foreground")}
					>
						<EyeIcon className="size-3" />
						Preview
					</button>
				</div>
				<span className="flex-1" />
				<span data-testid="notebook-word-count" className="flex items-center gap-1 tabular-nums text-muted-foreground/70">
					<span>{words === 1 ? "1 word" : `${words} words`}</span>
					<span aria-hidden>·</span>
					<span>{characters === 1 ? "1 character" : `${characters} characters`}</span>
				</span>
			</div>
			{preview ? (
				<div data-testid="notebook-notes-preview" className="min-h-0 flex-1 overflow-y-auto px-4 py-2 text-sm">
					{text.trim() ? <ToolContentResponse>{text}</ToolContentResponse> : <p className="text-muted-foreground/70">Nothing written on this page yet.</p>}
				</div>
			) : (
				<textarea
					ref={inputRef}
					value={text}
					onChange={(e) => onChange(e.target.value)}
					aria-label="Notes"
					data-testid="notebook-textarea"
					spellCheck
					placeholder="Write your thoughts, steps and questions. Preview shows Markdown and $math$."
					className="lh-input min-h-0 w-full flex-1 resize-none bg-transparent px-4 py-2 outline-none placeholder:text-muted-foreground/60"
				/>
			)}
		</div>
	);
}
