"use client";
/**
 * Fork: living glossary (docs/glossary.md).
 * The session Side Panel's "Glossary" tab: browse, search, filter, add, edit,
 * extract on demand, jump to chat, ask in side-chat, open study sheets, or
 * send terms to Anki.
 */
import { useMemo, useState } from "react";
import { Loader2Icon, PlusIcon, SearchIcon, SparklesIcon } from "lucide-react";
import { glossaryPlainText, type GlossaryResolvedEntry } from "@/src/core";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { GlossaryCard } from "./glossary-card";
import { GlossaryEntryForm } from "./glossary-editor";
import type { GlossaryController } from "./glossary-context";

type FilterMode = "all" | "session" | "global";

export interface SessionGlossaryTabProps {
	glossary: GlossaryController;
	definingSelection?: string | null;
	defineError?: string | null;
	onJumpToMessage?: (entry: GlossaryResolvedEntry) => void;
	onAskSideChat?: (entry: GlossaryResolvedEntry) => void;
	onOpenStudySheet?: (nodeId: string) => void;
}

export function SessionGlossaryTab({
	glossary,
	definingSelection,
	defineError,
	onJumpToMessage,
	onAskSideChat,
	onOpenStudySheet,
}: SessionGlossaryTabProps) {
	const [query, setQuery] = useState("");
	const [filter, setFilter] = useState<FilterMode>("all");
	const [adding, setAdding] = useState(false);
	const [extractError, setExtractError] = useState<string | null>(null);

	const enabled = glossary.settings?.enabled ?? true;
	const busy = Boolean(glossary.extractor?.running || glossary.extractor?.queued);

	const counts = useMemo(() => {
		let session = 0;
		let global = 0;
		for (const entry of glossary.entries) {
			if (entry.scope === "session") session++;
			else global++;
		}
		return { all: glossary.entries.length, session, global };
	}, [glossary.entries]);

	const filtered = useMemo(() => {
		const q = query.trim().toLowerCase();
		return glossary.entries.filter((entry) => {
			if (filter === "session" && entry.scope !== "session") return false;
			if (filter === "global" && entry.scope !== "global") return false;
			if (!q) return true;
			const haystack = [
				glossaryPlainText(entry.term),
				entry.term,
				...entry.aliases,
				entry.intuition,
				entry.definition,
				entry.domain ?? "",
			]
				.join(" ")
				.toLowerCase();
			return haystack.includes(q);
		});
	}, [glossary.entries, filter, query]);

	const handleExtract = async () => {
		setExtractError(null);
		try {
			await glossary.extractNow();
		} catch (err) {
			setExtractError(err instanceof Error ? err.message : "Could not start glossary extraction.");
		}
	};

	return (
		<div className="flex min-h-0 flex-1 flex-col" data-testid="session-glossary-tab">
			{/* Controls */}
			<div className="flex shrink-0 flex-col gap-2 border-b border-border px-3 py-2">
				<div className="flex items-center gap-1.5">
					<div className="relative flex-1">
						<SearchIcon aria-hidden className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
						<input
							type="search"
							value={query}
							onChange={(e) => setQuery(e.target.value)}
							placeholder="Search glossary…"
							aria-label="Search glossary"
							data-testid="glossary-search"
							className="h-7 w-full rounded-md border border-border bg-background pr-2 pl-7 text-xs text-foreground outline-none focus:border-foreground/40 placeholder:text-muted-foreground"
						/>
					</div>
					<Button
						type="button"
						variant="outline"
						size="xs"
						data-testid="glossary-add-button"
						onClick={() => setAdding((open) => !open)}
					>
						<PlusIcon aria-hidden className="size-3.5" />
						Add
					</Button>
					<Button
						type="button"
						variant="outline"
						size="xs"
						data-testid="glossary-extract-button"
						disabled={!enabled || busy}
						title="Extract key terms from this session"
						onClick={handleExtract}
					>
						{busy ? <Loader2Icon aria-hidden className="size-3.5 animate-spin" /> : <SparklesIcon aria-hidden className="size-3.5" />}
						Extract
					</Button>
				</div>

				<div className="flex items-center gap-1" role="tablist" aria-label="Filter glossary terms">
					{([
						{ id: "all", label: `All (${counts.all})` },
						{ id: "session", label: `This session (${counts.session})` },
						{ id: "global", label: `Inherited (${counts.global})` },
					] as const).map((item) => (
						<button
							key={item.id}
							type="button"
							role="tab"
							aria-selected={filter === item.id}
							data-testid={`glossary-filter-${item.id}`}
							onClick={() => setFilter(item.id)}
							className={cn(
								"rounded-sm px-2 py-0.5 text-[11px] font-medium transition-colors",
								filter === item.id
									? "bg-accent text-foreground"
									: "text-muted-foreground hover:text-foreground",
							)}
						>
							{item.label}
						</button>
					))}
				</div>

				{!enabled && (
					<p className="text-[11px] text-muted-foreground">
						Inline glossary marks are turned off in Settings → Agent.
					</p>
				)}
				{definingSelection && (
					<div className="flex items-center gap-1.5 rounded-md bg-muted/60 px-2 py-1 text-[11px] text-muted-foreground" data-testid="glossary-defining-status">
						<Loader2Icon aria-hidden className="size-3 animate-spin shrink-0" />
						<span className="truncate">{`Defining “${definingSelection}”…`}</span>
					</div>
				)}
				{(defineError || extractError || glossary.extractor?.error || glossary.error) && (
					<p role="alert" className="text-[11px] text-destructive">
						{defineError || extractError || glossary.extractor?.error || glossary.error}
					</p>
				)}
			</div>

			{/* Body */}
			<div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
				{adding && (
					<div className="rounded-lg border border-border bg-card p-3">
						<GlossaryEntryForm
							submitLabel="Add term"
							onCancel={() => setAdding(false)}
							onSubmit={async (input) => {
								await glossary.createEntry(input);
								setAdding(false);
							}}
						/>
					</div>
				)}

				{glossary.loading && glossary.entries.length === 0 ? (
					<p className="py-6 text-center text-xs text-muted-foreground">Loading glossary…</p>
				) : filtered.length === 0 ? (
					<div className="flex flex-col items-center gap-2 py-8 text-center text-xs text-muted-foreground" data-testid="glossary-empty">
						<p>
							{query.trim()
								? "No glossary terms match your search."
								: "No terms in this session's glossary yet. The tutor adds key terms as the lesson unfolds, or you can select any phrase in the chat and click Add to glossary."}
						</p>
						{!query.trim() && enabled && (
							<Button type="button" variant="outline" size="xs" disabled={busy} onClick={handleExtract}>
								{busy ? <Loader2Icon aria-hidden className="size-3.5 animate-spin" /> : <SparklesIcon aria-hidden className="size-3.5" />}
								Extract glossary
							</Button>
						)}
					</div>
				) : (
					filtered.map((entry) => (
						<div
							key={entry.id}
							data-testid={`glossary-item-${entry.id}`}
							className={cn(
								"rounded-lg border border-border bg-card p-3 transition-opacity",
								entry.muted && "opacity-60",
							)}
						>
							{entry.muted && (
								<div className="mb-1.5 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
									Hidden in this session
								</div>
							)}
							<GlossaryCard
								entry={entry}
								inSession
								ankiEnabled={glossary.ankiEnabled}
								onJumpToMessage={onJumpToMessage}
								onAskSideChat={onAskSideChat}
								onOpenStudySheet={onOpenStudySheet}
								onSendToAnki={glossary.sendToAnki}
								onEdit={glossary.editEntry}
								onDelete={glossary.deleteEntry}
								onMute={glossary.muteEntry}
							/>
						</div>
					))
				)}
			</div>
		</div>
	);
}
