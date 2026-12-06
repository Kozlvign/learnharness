"use client";
/**
 * Fork: living glossary (docs/glossary.md).
 * The Home screen's Global Glossary right-hand panel: browse, search, filter,
 * create, edit, and delete terms across every session, jump to source sessions,
 * open linked study sheets directly on the graph, or send terms to Anki.
 */
import { useMemo, useRef, useState } from "react";
import { PlusIcon, SearchIcon, XIcon } from "lucide-react";
import { glossaryPlainText, messageAnchorId, type GlossaryResolvedEntry } from "@/src/core";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/hint";
import { cn } from "@/lib/utils";
import {
	clampSidePanelWidth,
	parseSidePanelWidth,
	SIDE_PANEL_WIDTH_KEY,
} from "@/components/side-panel-state";
import { GlossaryCard } from "./glossary-card";
import { GlossaryEntryForm } from "./glossary-editor";
import { useGlossary } from "./glossary-context";

export interface GlobalGlossaryPanelProps {
	onClose: () => void;
	onOpenStudySheet?: (nodeId: string) => void;
	onNavigate?: (href: string) => void;
}

export function GlobalGlossaryPanel({ onClose, onOpenStudySheet, onNavigate }: GlobalGlossaryPanelProps) {
	const glossary = useGlossary();
	const asideRef = useRef<HTMLElement>(null);
	const [width, setWidth] = useState(() => {
		if (typeof window === "undefined") return parseSidePanelWidth(null);
		try {
			return parseSidePanelWidth(window.localStorage.getItem(SIDE_PANEL_WIDTH_KEY));
		} catch {
			return parseSidePanelWidth(null);
		}
	});
	const [dragging, setDragging] = useState(false);
	const [query, setQuery] = useState("");
	const [domainFilter, setDomainFilter] = useState<string>("all");
	const [adding, setAdding] = useState(false);

	const domains = useMemo(() => {
		const set = new Set<string>();
		for (const entry of glossary.entries) {
			if (entry.domain) set.add(entry.domain);
		}
		return [...set].sort((a, b) => a.localeCompare(b));
	}, [glossary.entries]);

	const filtered = useMemo(() => {
		const q = query.trim().toLowerCase();
		return glossary.entries.filter((entry) => {
			if (domainFilter !== "all" && (entry.domain ?? "") !== domainFilter) return false;
			if (!q) return true;
			const haystack = [
				glossaryPlainText(entry.term),
				entry.term,
				...entry.aliases,
				entry.intuition,
				entry.definition,
				entry.domain ?? "",
				entry.chatTitle ?? "",
			]
				.join(" ")
				.toLowerCase();
			return haystack.includes(q);
		});
	}, [glossary.entries, domainFilter, query]);

	const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
		const aside = asideRef.current;
		const area = aside?.closest<HTMLElement>("[data-study-sheet-area]");
		if (event.button !== 0 || !aside || !area) return;
		event.preventDefault();
		const handle = event.currentTarget;
		const startX = event.clientX;
		const startWidth = aside.getBoundingClientRect().width;
		const areaWidth = area.getBoundingClientRect().width;
		let last = startWidth;
		handle.setPointerCapture(event.pointerId);
		setDragging(true);
		const move = (e: PointerEvent) => {
			last = clampSidePanelWidth(startWidth + (startX - e.clientX), areaWidth);
			setWidth(last);
		};
		const end = () => {
			handle.removeEventListener("pointermove", move);
			handle.removeEventListener("pointerup", end);
			handle.removeEventListener("pointercancel", end);
			setDragging(false);
			const committed = Math.round(last);
			setWidth(committed);
			try {
				window.localStorage.setItem(SIDE_PANEL_WIDTH_KEY, String(committed));
			} catch {
				/* ignore storage errors */
			}
		};
		handle.addEventListener("pointermove", move);
		handle.addEventListener("pointerup", end);
		handle.addEventListener("pointercancel", end);
	};

	const openSourceSession = (entry: GlossaryResolvedEntry) => {
		if (!entry.chatId || entry.chatDeleted) return;
		const hash = entry.sourceMessageId ? `#${messageAnchorId(entry.sourceMessageId)}` : "";
		const href = `/chat/${entry.chatId}${hash}`;
		if (onNavigate) onNavigate(href);
		else window.location.assign(href);
	};

	return (
		<aside
			ref={asideRef}
			aria-label="Global glossary"
			data-testid="global-glossary-panel"
			style={{ width }}
			className={cn(
				"lh-no-drag relative flex h-full min-w-[320px] max-w-[60vw] shrink-0 flex-col border-l border-border bg-background",
				dragging && "select-none",
			)}
		>
			{/* The header shares the home's top band, like the study sheet's:
			    it drags the window, and on Windows and Linux its right end
			    clears the native window buttons (lh-wco-gutter). */}
			<div
				data-testid="global-glossary-header"
				className="lh-drag lh-wco-gutter flex h-13 shrink-0 select-none items-center gap-2 border-b border-border px-3"
			>
				<span className="min-w-0 flex-1 truncate font-ui text-xs font-medium uppercase tracking-wide text-muted-foreground">
					{`Glossary (${glossary.entries.length})`}
				</span>
				<div className="lh-no-drag flex items-center gap-2">
					<Button
						type="button"
						variant="outline"
						size="xs"
						data-testid="global-glossary-add"
						onClick={() => setAdding((open) => !open)}
					>
						<PlusIcon aria-hidden className="size-3.5" />
						Add term
					</Button>
					<Hint label="Close glossary" side="bottom">
						<Button
							type="button"
							size="icon-xs"
							variant="ghost"
							aria-label="Close glossary"
							data-testid="global-glossary-close"
							onClick={onClose}
						>
							<XIcon aria-hidden />
						</Button>
					</Hint>
				</div>
			</div>
			{/* After the header in the DOM: the drag band never re-covers it. */}
			<div
				aria-hidden="true"
				data-testid="global-glossary-resize"
				onPointerDown={startResize}
				className="lh-no-drag absolute inset-y-0 -left-1 z-20 w-2 cursor-ew-resize touch-none"
			/>

			<div className="flex shrink-0 flex-col gap-2 border-b border-border px-3 py-2">
				<div className="flex items-center gap-1.5">
					<div className="relative flex-1">
						<SearchIcon aria-hidden className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
						<input
							type="search"
							value={query}
							onChange={(e) => setQuery(e.target.value)}
							placeholder="Search all glossary terms…"
							aria-label="Search all glossary terms"
							data-testid="global-glossary-search"
							className="h-7 w-full rounded-md border border-border bg-background pr-2 pl-7 text-xs text-foreground outline-none focus:border-foreground/40 placeholder:text-muted-foreground"
						/>
					</div>
					{domains.length > 0 && (
						<select
							value={domainFilter}
							onChange={(e) => setDomainFilter(e.target.value)}
							aria-label="Filter by subject"
							data-testid="global-glossary-domain"
							className="h-7 max-w-44 rounded-md border border-border bg-background px-2 text-xs text-foreground outline-none focus:border-foreground/40"
						>
							<option value="all">All subjects</option>
							{domains.map((domain) => (
								<option key={domain} value={domain}>
									{domain}
								</option>
							))}
						</select>
					)}
				</div>
				{glossary.error && (
					<p role="alert" className="text-[11px] text-destructive">
						{glossary.error}
					</p>
				)}
			</div>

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
					<p className="py-8 text-center text-xs text-muted-foreground" data-testid="global-glossary-empty">
						{query.trim() || domainFilter !== "all"
							? "No glossary terms match your filters."
							: "No glossary terms saved yet. Terms defined in your sessions appear here and carry over into future lessons."}
					</p>
				) : (
					filtered.map((entry) => (
						<div key={entry.id} data-testid={`global-glossary-item-${entry.id}`} className="rounded-lg border border-border bg-card p-3">
							<GlossaryCard
								entry={entry}
								inSession={false}
								ankiEnabled={glossary.ankiEnabled}
								onJumpToMessage={openSourceSession}
								onOpenStudySheet={onOpenStudySheet}
								onSendToAnki={glossary.sendToAnki}
								onEdit={glossary.editEntry}
								onDelete={glossary.deleteEntry}
							/>
						</div>
					))
				)}
			</div>
		</aside>
	);
}
