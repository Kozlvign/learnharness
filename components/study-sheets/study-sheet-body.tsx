"use client";
/**
 * Fork: study sheets (docs/study-sheets.md). The sheet itself: a live part
 * read from the graph (the node, its sources, its reasoning chains, the
 * practice evidence and the learner's notes) around the generated part
 * (explanation, worked example, variation, the session's materials,
 * pitfalls). Generated sections the writer left out are not shown.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { AlertTriangleIcon, DumbbellIcon, FileTextIcon, Loader2Icon, RefreshCwIcon, SparklesIcon } from "lucide-react";
import type {
	GraphNode,
	MissClass,
	StudySheetContent,
	StudySheetMaterial,
	StudySheetNote,
	StudySheetPersonalInsights,
	StudySheetUpdateAvailable,
	StudySheetView,
} from "@/src/core";
import { graphEntityKey } from "@/src/core";
import { STAGE_LABEL, FRESHNESS_LABEL } from "@/components/mastery/helpers";
import { ToolContentResponse, MessageResponse } from "@/components/ai-elements/message";
import { ChatActionsContext } from "@/components/chat";
import { DemoOutputCard } from "@/components/artifacts/demo-card";
import { VisualOutputCard } from "@/components/artifacts/visual-card";
import { ImageCard } from "@/components/artifacts/image-card";
import { PropositionEvidence } from "@/components/proposition-evidence";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { materialFallbackLabel } from "@/components/session-materials";
// Fork: worked examples (docs/worked-examples.md): the session's reveal.
import { useWorkedExampleReveal, WorkedExampleContent, WorkedExampleProgress, WorkedExampleToggle } from "@/components/worked-example";
// Fork: adaptive multimodal explainers (docs/multimodal-explainers.md).
import { ExplainerView } from "@/components/explainers/explainer-card";
import { saveStudySheetNote } from "./api";
import type { SheetChainView } from "./study-sheet-state";

/** Sheet prose: the chat's reading font and size (Appearance → reading
 *  size), with a looser leading so inline fractions and roots have room. */
const PROSE = "[--lh-prose-leading:1.65]";

function Prose({ children, className }: { children: string; className?: string }) {
	return <ToolContentResponse mode="static" className={cn(PROSE, className)}>{children}</ToolContentResponse>;
}

function Section({ title, action, children, testid }: { title: string; action?: ReactNode; children: ReactNode; testid: string }) {
	return (
		<section data-testid={testid} className="flex flex-col gap-2 border-t border-border pt-4">
			<div className="flex min-h-6 items-center justify-between gap-2">
				<h3 className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{title}</h3>
				{action}
			</div>
			{children}
		</section>
	);
}

export interface SheetSource {
	id: string;
	label: string;
	/** A session (deep link); absent for an imported notes file. */
	href?: string;
}

/** The header: the node's name and statement, and where it came from. */
function SheetHeader({ node, sources, outside }: { node: GraphNode; sources: SheetSource[]; outside: boolean }) {
	return (
		<header className="flex flex-col gap-2">
			<div data-lh-i18n="off">
				<ToolContentResponse mode="static" className="lh-sheet-title font-semibold">
					{node.name}
				</ToolContentResponse>
				<Prose className="lh-sheet-statement mt-1 text-foreground/80">{node.statement}</Prose>
			</div>
			{sources.length > 0 && (
				<div className="flex flex-wrap items-center gap-x-1 gap-y-0.5 text-xs text-muted-foreground" data-testid="study-sheet-sources">
					<span>From:</span>
					{sources.map((source, index) => (
						<span key={source.id} className="flex min-w-0 items-center gap-1">
							{source.href ? (
								<Link href={source.href} scroll={false} className="max-w-56 truncate text-foreground underline-offset-2 hover:underline">{source.label}</Link>
							) : (
								<span className="flex max-w-56 items-center gap-1 truncate"><FileTextIcon aria-hidden className="size-3 shrink-0" />{source.label}</span>
							)}
							{index < sources.length - 1 && <span aria-hidden>·</span>}
						</span>
					))}
				</div>
			)}
			{outside && (
				<p data-testid="study-sheet-outside-note" className="text-xs italic text-muted-foreground">
					Part of this sheet goes beyond what the session covered.
				</p>
			)}
		</header>
	);
}

/** The worked example: every step shown by default; "Hide steps" turns it
 *  into the session's step-by-step reveal (with the step hints), to try
 *  each step before seeing it. */
function WorkedExample({ example }: { example: NonNullable<StudySheetContent["workedExample"]> }) {
	const reveal = useWorkedExampleReveal(example.steps.length, { defaultHidden: false });
	return (
		<Section
			title="Worked example"
			testid="study-sheet-example"
			action={
				<span className="flex items-center gap-2">
					<WorkedExampleProgress reveal={reveal} />
					<WorkedExampleToggle reveal={reveal} />
				</span>
			}
		>
			<WorkedExampleContent example={example} reveal={reveal} prose={PROSE} />
		</Section>
	);
}

/** A session material, with the conversation's own cards. Figures and shown
 *  images read their pictures from their session (the chat-actions seam
 *  carries its id); demos run on their own, without the session's
 *  "tell the tutor" link. */
function MaterialView({ material }: { material: StudySheetMaterial }) {
	const { item, chatId } = material;
	const sessionActions = { chatId, syncFromServer: async () => {}, sendText: () => {}, openSetup: () => {} };
	switch (item.kind) {
		case "demo":
			return <DemoOutputCard output={item.result} messageId={item.messageId} initialInverted={item.inverted} />;
		case "figure":
			return <ChatActionsContext.Provider value={sessionActions}><VisualOutputCard output={item.result} messageId={item.messageId} initialInverted={item.inverted} /></ChatActionsContext.Provider>;
		case "image":
			return <ChatActionsContext.Provider value={sessionActions}><ImageCard part={{ type: "tool-show_image", state: "output-available", toolCallId: item.toolCallId, output: item.details }} /></ChatActionsContext.Provider>;
		case "diagram":
			return <MessageResponse>{`\`\`\`mermaid\n${item.chart}\n\`\`\``}</MessageResponse>;
		case "explainer":
			return <ExplainerView data={item.explainer} cardKey={`sheet:${item.toolCallId}`} />;
		default:
			return null;
	}
}

function Materials({ materials }: { materials: StudySheetMaterial[] }) {
	return (
		<Section title="From the session" testid="study-sheet-materials">
			<div className="flex flex-col gap-4">
				{materials.map((material) => (
					<div key={`${material.chatId}:${material.item.id}`} data-testid="study-sheet-material" className="flex flex-col gap-1">
						<div className="text-xs text-muted-foreground">
							{material.item.title ? <span data-lh-i18n="off">{material.item.title}</span> : <span>{materialFallbackLabel(material.item)}</span>}
							{material.note && <span data-lh-i18n="off"> · {material.note}</span>}
						</div>
						<MaterialView material={material} />
					</div>
				))}
			</div>
		</Section>
	);
}

function NodeChip({ id, name, onOpen }: { id: string; name: string; onOpen: (id: string) => void }) {
	return (
		<button
			type="button"
			data-testid="study-sheet-link"
			data-node-id={id}
			onClick={() => onOpen(id)}
			className="max-w-full truncate rounded-md border border-border bg-card px-2 py-0.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
		>
			<span data-lh-i18n="off">{name}</span>
		</button>
	);
}

function Connections({ chains, onOpenNode }: { chains: SheetChainView; onOpenNode: (id: string) => void }) {
	if (chains.derivedFrom.length === 0 && chains.leadsTo.length === 0) return null;
	return (
		<Section title="Connections in the graph" testid="study-sheet-connections">
			{chains.derivedFrom.length > 0 && (
				<div className="flex flex-col gap-1.5">
					<div className="text-xs text-muted-foreground">Derived from</div>
					{chains.derivedFrom.map((group, index) => (
						<div key={index} className="flex flex-wrap items-center gap-1">
							{group.map((premise, i) => (
								<span key={premise.id} className="flex items-center gap-1">
									{i > 0 && <span aria-hidden className="text-xs text-muted-foreground">+</span>}
									<NodeChip id={premise.id} name={premise.name} onOpen={onOpenNode} />
								</span>
							))}
						</div>
					))}
				</div>
			)}
			{chains.leadsTo.length > 0 && (
				<div className="flex flex-col gap-1.5">
					<div className="text-xs text-muted-foreground">Leads to</div>
					{chains.leadsTo.map((conclusion) => (
						<div key={conclusion.id} className="flex flex-wrap items-center gap-1">
							<NodeChip id={conclusion.id} name={conclusion.name} onOpen={onOpenNode} />
							{conclusion.together.length > 0 && (
								<span className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
									<span>with</span>
									{conclusion.together.map((premise) => <NodeChip key={premise.id} id={premise.id} name={premise.name} onOpen={onOpenNode} />)}
								</span>
							)}
						</div>
					))}
				</div>
			)}
		</Section>
	);
}

/** The learner's notes: saved on their own (never touched by a new
 *  generation), a moment after typing stops. */
function Notes({ nodeId, note }: { nodeId: string; note: StudySheetNote | null }) {
	const [text, setText] = useState(note?.text ?? "");
	const [state, setState] = useState<"idle" | "saving" | "saved" | "failed">("idle");
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const pending = useRef<string | null>(null);
	const flush = (value: string) => {
		pending.current = null;
		setState("saving");
		saveStudySheetNote(nodeId, value).then(() => setState("saved"), () => setState("failed"));
	};
	// Leaving the node saves what was typed.
	useEffect(() => () => {
		if (timer.current) clearTimeout(timer.current);
		if (pending.current !== null) void saveStudySheetNote(nodeId, pending.current).catch(() => {});
	}, [nodeId]);
	return (
		<Section
			title="My notes"
			testid="study-sheet-notes"
			action={<span role="status" className="text-[11px] text-muted-foreground">
				{state === "saving" ? "Saving…" : state === "saved" ? "Saved" : state === "failed" ? "Could not save" : ""}
			</span>}
		>
			<textarea
				value={text}
				data-testid="study-sheet-notes-input"
				placeholder="In your own words: what is it, and when do you use it?"
				onChange={(event) => {
					const value = event.target.value;
					setText(value);
					pending.current = value;
					setState("idle");
					if (timer.current) clearTimeout(timer.current);
					timer.current = setTimeout(() => flush(value), 600);
				}}
				className="lh-input field-sizing-content min-h-24 w-full resize-y rounded-lg border border-border bg-card px-3 py-2 text-sm outline-none placeholder:text-muted-foreground focus:border-ring"
			/>
		</Section>
	);
}

const MISS_CLASS_LABEL: Record<MissClass, string> = {
	cue: "Cue miss",
	discrimination: "Discrimination",
	execution: "Execution",
	careless: "Careless slip",
	structural: "Structural",
};

function updateSummaryParts(update: StudySheetUpdateAvailable): string[] {
	const parts: string[] = [];
	if (update.newSessions > 0) parts.push(update.newSessions === 1 ? "1 new session" : `${update.newSessions} new sessions`);
	if (update.newExamples > 0) parts.push(update.newExamples === 1 ? "1 new example" : `${update.newExamples} new examples`);
	if (update.newPitfalls > 0) parts.push(update.newPitfalls === 1 ? "1 new pitfall" : `${update.newPitfalls} new pitfalls`);
	return parts;
}

/** Calm zero-token banner shown when newer sessions, examples, or personal
 *  pitfalls arrived since this ready study sheet was written. */
function UpdateAvailableBanner({
	update,
	busy,
	onRefresh,
}: {
	update: StudySheetUpdateAvailable;
	busy: boolean;
	onRefresh: () => void;
}) {
	const parts = updateSummaryParts(update);
	return (
		<div
			role="status"
			data-testid="study-sheet-update-banner"
			className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-xs"
		>
			<div className="flex min-w-0 items-center gap-1.5 text-foreground">
				<SparklesIcon aria-hidden className="size-3.5 shrink-0 text-primary" />
				<span className="font-medium">Update available</span>
				{parts.length > 0 && (
					<span className="text-muted-foreground">· {parts.join(", ")}</span>
				)}
			</div>
			<Button
				type="button"
				size="xs"
				variant="outline"
				disabled={busy}
				data-testid="study-sheet-refresh-now"
				onClick={onRefresh}
			>
				<RefreshCwIcon aria-hidden />Refresh sheet
			</Button>
		</div>
	);
}

/** Deterministic zero-token section: personal pitfalls, open gaps, leech
 *  warnings, mastery stage, and reappearances across sessions. */
function PersonalEvolution({
	nodeId,
	insights,
}: {
	nodeId: string;
	insights: StudySheetPersonalInsights;
}) {
	const missEntries = Object.entries(insights.missClasses)
		.filter(([, n]) => typeof n === "number" && n > 0)
		.sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0));
	const hasContent =
		insights.stage !== "not_started" ||
		insights.openGaps.length > 0 ||
		insights.leechCount > 0 ||
		insights.personalPitfalls.length > 0 ||
		insights.reappearances.length > 0 ||
		missEntries.length > 0;
	if (!hasContent) return null;

	const bankHref = `/questions?link=${encodeURIComponent(graphEntityKey(nodeId))}`;
	return (
		<Section
			title="Your real pitfalls & evolution"
			testid="study-sheet-personal-insights"
			action={
				<Link
					href={bankHref}
					className="text-[11px] font-medium text-primary underline-offset-2 hover:underline"
				>
					Practice in bank
				</Link>
			}
		>
			<div className="flex flex-wrap items-center gap-1.5 text-xs">
				<span className="rounded-md border border-border bg-card px-2 py-0.5 font-medium text-foreground">
					{STAGE_LABEL[insights.stage]}
				</span>
				{insights.freshness && (
					<span className="rounded-md border border-border/70 bg-muted/40 px-2 py-0.5 text-muted-foreground">
						{FRESHNESS_LABEL[insights.freshness]}
					</span>
				)}
				{insights.overconfidentMisses > 0 && (
					<span className="inline-flex items-center gap-1 rounded-md border border-[color:var(--lh-warning)]/50 bg-[color:var(--lh-warning)]/10 px-2 py-0.5 text-foreground">
						<AlertTriangleIcon aria-hidden className="size-3 text-[color:var(--lh-warning)]" />
						{insights.overconfidentMisses === 1 ? "1 confident miss" : `${insights.overconfidentMisses} confident misses`}
					</span>
				)}
				{insights.leechCount > 0 && (
					<span className="rounded-md border border-destructive/40 bg-destructive/10 px-2 py-0.5 text-destructive">
						{insights.leechCount === 1 ? "1 flashcard lapse" : `${insights.leechCount} flashcard lapses`}
					</span>
				)}
			</div>

			{insights.openGaps.length > 0 && (
				<div className="flex flex-wrap items-center gap-1 text-xs">
					<span className="text-muted-foreground">Open gaps:</span>
					{insights.openGaps.map((gap) => (
						<span key={gap} data-lh-i18n="off" className="rounded border border-destructive/30 bg-destructive/5 px-1.5 py-0.5 font-mono text-[11px] text-foreground">
							{gap}
						</span>
					))}
				</div>
			)}

			{missEntries.length > 0 && (
				<div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
					<span>Miss pattern:</span>
					{missEntries.map(([cls, count]) => (
						<span key={cls} className="rounded bg-muted/60 px-1.5 py-0.5 text-foreground">
							{MISS_CLASS_LABEL[cls as MissClass] ?? cls} ×{count}
						</span>
					))}
				</div>
			)}

			{insights.personalPitfalls.length > 0 && (
				<ul data-testid="study-sheet-personal-pitfalls" className="flex flex-col gap-1.5 text-xs">
					{insights.personalPitfalls.map((pitfall, index) => (
						<li key={`${pitfall.at}-${index}`} className="rounded-md border border-border/70 bg-card/60 px-2.5 py-1.5">
							<div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
								{pitfall.missClass && (
									<span className="font-medium text-foreground">{MISS_CLASS_LABEL[pitfall.missClass]}</span>
								)}
								{pitfall.overconfident && (
									<span className="text-[color:var(--lh-warning)]">· Sure and wrong</span>
								)}
								<span data-lh-i18n="off">· {pitfall.at.slice(0, 10)}</span>
							</div>
							{pitfall.firstBreak && (
								<p data-lh-i18n="off" className="mt-0.5 text-foreground">{pitfall.firstBreak}</p>
							)}
							{pitfall.label && (
								<p data-lh-i18n="off" className="mt-0.5 line-clamp-2 text-muted-foreground">{pitfall.label}</p>
							)}
						</li>
					))}
				</ul>
			)}

			{insights.reappearances.length > 0 && (
				<div className="flex flex-wrap items-center gap-1.5 text-xs">
					<span className="text-muted-foreground">Also appeared in:</span>
					{insights.reappearances.map((item) => (
						item.href ? (
							<Link
								key={item.chatId}
								href={item.href}
								scroll={false}
								className="max-w-52 truncate rounded-md border border-border bg-card px-2 py-0.5 text-foreground underline-offset-2 hover:bg-accent hover:underline"
							>
								<span data-lh-i18n="off">{item.title}</span>
							</Link>
						) : (
							<span key={item.chatId} data-lh-i18n="off" className="max-w-52 truncate rounded-md border border-border bg-card px-2 py-0.5 text-foreground">
								{item.title}
							</span>
						)
					))}
				</div>
			)}
		</Section>
	);
}

/** The generated part's state line: waiting, failed, or nothing yet. */
function SheetStatus({ view, onGenerate, busy }: { view: StudySheetView; onGenerate: () => void; busy: boolean }) {
	const { status, sheet } = view;
	if (status === "generating" || status === "queued") {
		return (
			<div role="status" data-testid="study-sheet-pending" className="flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm text-muted-foreground">
				<Loader2Icon aria-hidden className="size-4 shrink-0 animate-spin" />
				<span>{status === "generating" ? "Generating study sheet…" : "Queued…"}</span>
			</div>
		);
	}
	if (status === "error" || (status === "ready" && sheet?.error)) {
		return (
			<div role="alert" data-testid="study-sheet-error" className="flex flex-col gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm">
				<span className="text-foreground">{status === "ready" ? "The last regeneration failed. This is the previous sheet." : "The study sheet could not be written."}</span>
				{sheet?.error && <span className="text-xs text-muted-foreground">{sheet.error}</span>}
				<Button type="button" size="xs" variant="outline" className="self-start" disabled={busy} data-testid="study-sheet-retry" onClick={onGenerate}>
					<RefreshCwIcon aria-hidden />Try again
				</Button>
			</div>
		);
	}
	if (status === "missing") {
		return (
			<div data-testid="study-sheet-missing" className="flex flex-col gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm text-muted-foreground">
				<span>No study sheet yet.</span>
				<Button type="button" size="xs" variant="outline" className="self-start" disabled={busy} data-testid="study-sheet-generate" onClick={onGenerate}>Generate sheet</Button>
			</div>
		);
	}
	return null;
}

export function StudySheetBody({
	node,
	sources,
	chains,
	view,
	loadError,
	busy,
	onGenerate,
	onOpenNode,
	onPractice,
}: {
	node: GraphNode;
	sources: SheetSource[];
	chains: SheetChainView;
	/** Null while the first read is on its way. */
	view: StudySheetView | null;
	loadError: string | null;
	/** A generate request is on its way. */
	busy: boolean;
	onGenerate: () => void;
	onOpenNode: (id: string) => void;
	onPractice?: () => void;
}) {
	const content = view?.sheet?.status === "ready" ? view.sheet.content : undefined;
	const regenerating = Boolean(content) && (view?.status === "generating" || view?.status === "queued");
	return (
		<article data-testid="study-sheet" data-study-sheet-surface="" data-node-id={node.id} className="flex flex-col gap-5 px-5 py-5">
			<SheetHeader node={node} sources={sources} outside={content?.outsideSessionNote === true} />
			{loadError && <p role="alert" className="text-sm text-destructive">{loadError}</p>}
			{!view && !loadError && <p role="status" className="text-sm text-muted-foreground">Loading…</p>}
			{view && <SheetStatus view={view} onGenerate={onGenerate} busy={busy} />}
			{view?.updateAvailable && !regenerating && (
				<UpdateAvailableBanner update={view.updateAvailable} busy={busy} onRefresh={onGenerate} />
			)}
			{content && (
				<div className={cn("flex flex-col gap-5 transition-opacity", regenerating && "opacity-60")}>
					<Section title="Explanation" testid="study-sheet-explanation">
						<div data-lh-i18n="off"><Prose>{content.explanation}</Prose></div>
					</Section>
					{content.workedExample && <WorkedExample key={view?.sheet?.generatedAt} example={content.workedExample} />}
					{content.variation && (
						<Section title="Variation" testid="study-sheet-variation">
							<div data-lh-i18n="off" className="flex flex-col gap-1">
								{content.variation.title && <Prose className="font-medium">{content.variation.title}</Prose>}
								<Prose>{content.variation.body}</Prose>
							</div>
						</Section>
					)}
					{view && view.materials.length > 0 && <Materials materials={view.materials} />}
					{content.pitfalls && content.pitfalls.length > 0 && (
						<Section title="Common pitfalls" testid="study-sheet-pitfalls">
							<ul data-lh-i18n="off" className={cn("flex flex-col gap-2", PROSE)}>
								{content.pitfalls.map((pitfall, index) => (
									<li key={index} className="flex gap-2">
										{/* Centred on the pitfall's first line (prose size × leading). */}
										<span aria-hidden className="mt-[calc((var(--lh-prose-size)*var(--lh-prose-leading)_-_0.375rem)/2)] size-1.5 shrink-0 rounded-full bg-muted-foreground/60" />
										<Prose className="min-w-0 flex-1">{pitfall}</Prose>
									</li>
								))}
							</ul>
						</Section>
					)}
				</div>
			)}
			{view?.personalInsights && <PersonalEvolution nodeId={node.id} insights={view.personalInsights} />}
			<Connections chains={chains} onOpenNode={onOpenNode} />
			<Section title="Practice" testid="study-sheet-practice">
				<PropositionEvidence nodeId={node.id} />
				{onPractice && (
					<Button type="button" size="sm" variant="outline" className="self-start" data-testid="study-sheet-practice-button" onClick={onPractice}>
						<DumbbellIcon aria-hidden />Practice this idea
					</Button>
				)}
			</Section>
			{view && <Notes key={node.id} nodeId={node.id} note={view.note} />}
		</article>
	);
}
