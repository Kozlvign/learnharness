"use client";
/**
 * Fork: living glossary (docs/glossary.md).
 * Rich term card shown in inline popovers, the Side Panel Glossary tab, and
 * the Home Global Glossary panel. Renders Markdown + KaTeX with glossary
 * highlighting disabled inside itself (no recursive tooltips).
 */
import { useState } from "react";
import {
	ArrowUpRightIcon,
	BookOpenTextIcon,
	CheckIcon,
	EyeIcon,
	EyeOffIcon,
	GalleryVerticalEndIcon,
	Loader2Icon,
	MessageCircleQuestionIcon,
	PencilIcon,
	Trash2Icon,
} from "lucide-react";
import type { GlossaryResolvedEntry, GlossaryToolInput } from "@/src/core";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { Button } from "@/components/ui/button";
import { GlossarySurfaceContext } from "./glossary-context";
import { GlossaryEntryForm } from "./glossary-editor";

const CARD_PROSE = "[--lh-prose-size:var(--text-xs)] [--lh-prose-leading:1.5]";
const TITLE_PROSE = "[--lh-prose-size:var(--text-sm)] [--lh-prose-leading:1.3] font-semibold";

export interface GlossaryCardProps {
	entry: GlossaryResolvedEntry;
	/** Inside a session: enables session-specific actions (Hide in this session, Ask in side-chat). */
	inSession?: boolean;
	ankiEnabled?: boolean;
	onJumpToMessage?: (entry: GlossaryResolvedEntry) => void;
	onAskSideChat?: (entry: GlossaryResolvedEntry) => void;
	onOpenStudySheet?: (nodeId: string) => void;
	onSendToAnki?: (entryId: string) => Promise<{ cardId: string; status: "queued" | "sent" }>;
	onEdit?: (entryId: string, input: GlossaryToolInput) => Promise<void>;
	onDelete?: (entryId: string) => Promise<void>;
	onMute?: (entryId: string, muted: boolean) => Promise<void>;
	onClose?: () => void;
}

export function GlossaryCard({
	entry,
	inSession = false,
	ankiEnabled = false,
	onJumpToMessage,
	onAskSideChat,
	onOpenStudySheet,
	onSendToAnki,
	onEdit,
	onDelete,
	onMute,
	onClose,
}: GlossaryCardProps) {
	const [editing, setEditing] = useState(false);
	const [confirmDelete, setConfirmDelete] = useState(false);
	const [ankiBusy, setAnkiBusy] = useState(false);
	const [ankiError, setAnkiError] = useState<string | null>(null);
	const [deleting, setDeleting] = useState(false);

	if (editing && onEdit) {
		return (
			<GlossarySurfaceContext.Provider value={null}>
				<GlossaryEntryForm
					initial={entry}
					submitLabel="Save changes"
					onCancel={() => setEditing(false)}
					onSubmit={async (input) => {
						await onEdit(entry.id, input);
						setEditing(false);
					}}
				/>
			</GlossarySurfaceContext.Provider>
		);
	}

	const canJump = Boolean(
		onJumpToMessage &&
			((entry.scope === "session" && entry.sourceMessageId) || (entry.chatId && !entry.chatDeleted)),
	);
	const ankiSent = entry.ankiStatus === "sent";
	const ankiQueued = entry.ankiStatus === "queued";

	const handleAnki = async () => {
		if (!onSendToAnki || ankiBusy || ankiSent || ankiQueued) return;
		setAnkiBusy(true);
		setAnkiError(null);
		try {
			await onSendToAnki(entry.id);
		} catch (err) {
			setAnkiError(err instanceof Error ? err.message : "Could not send the term to Anki.");
		} finally {
			setAnkiBusy(false);
		}
	};

	const handleDelete = async () => {
		if (!onDelete || deleting) return;
		setDeleting(true);
		try {
			await onDelete(entry.id);
			onClose?.();
		} finally {
			setDeleting(false);
		}
	};

	return (
		<GlossarySurfaceContext.Provider value={null}>
			<div className="flex flex-col gap-2.5 text-xs" data-testid="glossary-card">
				{/* Header */}
				<div className="flex items-start justify-between gap-2">
					<div className="min-w-0 flex-1" data-lh-i18n="off">
						<ToolContentResponse mode="static" className={TITLE_PROSE}>
							{entry.term}
						</ToolContentResponse>
						<div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
							{entry.domain && (
								<span className="rounded bg-muted px-1.5 py-0.5">{entry.domain}</span>
							)}
							{inSession && entry.scope === "global" && (
								<span data-lh-i18n="on" className="truncate">
									{entry.chatTitle ? `From: ${entry.chatTitle}` : "From global glossary"}
								</span>
							)}
							{!inSession && entry.chatTitle && (
								<span data-lh-i18n="on" className="truncate">
									{entry.chatDeleted ? `From: ${entry.chatTitle} (deleted)` : `From: ${entry.chatTitle}`}
								</span>
							)}
							{entry.lookupCount > 0 && (
								<span data-lh-i18n="on" className="rounded bg-muted/70 px-1.5 py-0.5">
									{entry.lookupCount === 1 ? "Looked up 1 time" : `Looked up ${entry.lookupCount} times`}
								</span>
							)}
						</div>
					</div>
					<div className="flex shrink-0 items-center gap-0.5">
						{inSession && onMute && (
							<Button
								type="button"
								variant="ghost"
								size="icon-xs"
								title={entry.muted ? "Show in this session" : "Hide in this session"}
								aria-label={entry.muted ? "Show in this session" : "Hide in this session"}
								onClick={() => {
									void onMute(entry.id, !entry.muted);
									if (!entry.muted) onClose?.();
								}}
							>
								{entry.muted ? <EyeIcon className="size-3.5" /> : <EyeOffIcon className="size-3.5" />}
							</Button>
						)}
						{onEdit && (
							<Button
								type="button"
								variant="ghost"
								size="icon-xs"
								title="Edit term"
								aria-label="Edit term"
								onClick={() => setEditing(true)}
							>
								<PencilIcon className="size-3.5" />
							</Button>
						)}
						{onDelete && !confirmDelete && (
							<Button
								type="button"
								variant="ghost"
								size="icon-xs"
								title="Delete term"
								aria-label="Delete term"
								onClick={() => setConfirmDelete(true)}
							>
								<Trash2Icon className="size-3.5" />
							</Button>
						)}
					</div>
				</div>

				{confirmDelete && (
					<div className="flex items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1.5">
						<span className="text-[11px] text-destructive">Delete this glossary entry?</span>
						<div className="flex items-center gap-1">
							<Button type="button" variant="ghost" size="xs" onClick={() => setConfirmDelete(false)} disabled={deleting}>
								Cancel
							</Button>
							<Button type="button" variant="destructive" size="xs" onClick={handleDelete} disabled={deleting}>
								{deleting ? "Deleting…" : "Delete"}
							</Button>
						</div>
					</div>
				)}

				{/* Intuition */}
				{entry.intuition && (
					<div className="rounded-md bg-muted/50 px-2.5 py-1.5" data-lh-i18n="off">
						<div data-lh-i18n="on" className="mb-0.5 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
							Intuition
						</div>
						<ToolContentResponse mode="static" className={CARD_PROSE}>
							{entry.intuition}
						</ToolContentResponse>
					</div>
				)}

				{/* Definition */}
				<div data-lh-i18n="off">
					<div data-lh-i18n="on" className="mb-0.5 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
						Definition
					</div>
					<ToolContentResponse mode="static" className={CARD_PROSE}>
						{entry.definition}
					</ToolContentResponse>
				</div>

				{/* Example */}
				{entry.example && (
					<div className="border-l-2 border-border pl-2.5" data-lh-i18n="off">
						<div data-lh-i18n="on" className="mb-0.5 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
							Example
						</div>
						<ToolContentResponse mode="static" className={CARD_PROSE}>
							{entry.example}
						</ToolContentResponse>
					</div>
				)}

				{ankiError && (
					<p role="alert" className="text-[11px] text-destructive">
						{ankiError}
					</p>
				)}

				{/* Footer actions */}
				{(canJump || (inSession && onAskSideChat) || (entry.linkedNodeId && onOpenStudySheet) || (ankiEnabled && onSendToAnki)) && (
					<div className="flex flex-wrap items-center gap-1 border-t border-border pt-2">
						{canJump && (
							<Button
								type="button"
								variant="ghost"
								size="xs"
								className="h-6 gap-1 px-1.5 text-[11px] text-muted-foreground hover:text-foreground"
								onClick={() => {
									onJumpToMessage?.(entry);
									onClose?.();
								}}
							>
								<ArrowUpRightIcon className="size-3" />
								{inSession && entry.scope === "session" ? "Show in chat" : "Open source session"}
							</Button>
						)}
						{inSession && onAskSideChat && (
							<Button
								type="button"
								variant="ghost"
								size="xs"
								className="h-6 gap-1 px-1.5 text-[11px] text-muted-foreground hover:text-foreground"
								onClick={() => {
									onAskSideChat(entry);
									onClose?.();
								}}
							>
								<MessageCircleQuestionIcon className="size-3" />
								Ask in side-chat
							</Button>
						)}
						{entry.linkedNodeId && onOpenStudySheet && (
							<Button
								type="button"
								variant="ghost"
								size="xs"
								className="h-6 gap-1 px-1.5 text-[11px] text-muted-foreground hover:text-foreground"
								onClick={() => {
									onOpenStudySheet(entry.linkedNodeId!);
									onClose?.();
								}}
							>
								<BookOpenTextIcon className="size-3" />
								Open study sheet
							</Button>
						)}
						{ankiEnabled && onSendToAnki && (
							<Button
								type="button"
								variant="ghost"
								size="xs"
								disabled={ankiBusy || ankiSent || ankiQueued}
								className="h-6 gap-1 px-1.5 text-[11px] text-muted-foreground hover:text-foreground"
								onClick={handleAnki}
							>
								{ankiBusy ? (
									<Loader2Icon className="size-3 animate-spin" />
								) : ankiSent || ankiQueued ? (
									<CheckIcon className="size-3" />
								) : (
									<GalleryVerticalEndIcon className="size-3" />
								)}
								{ankiSent ? "In Anki" : ankiQueued ? "Queued for Anki" : "Send to Anki"}
							</Button>
						)}
					</div>
				)}
			</div>
		</GlossarySurfaceContext.Provider>
	);
}
