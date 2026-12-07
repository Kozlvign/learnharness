"use client";
/**
 * The question bank page, /questions (fork feature,
 * docs/questions-and-mastery.md): the notebooks and topics panel, the
 * searchable list, the editor, and the runs (?run=<id>).
 */
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
	BookOpenCheckIcon,
	FileUpIcon,
	FolderTreeIcon,
	HammerIcon,
	PanelLeftIcon,
	PencilIcon,
	PlusIcon,
	SparklesIcon,
	Trash2Icon,
	WandSparklesIcon,
	XIcon,
	ZapIcon,
} from "lucide-react";
import {
	SMART_NOTEBOOKS,
	type BankQuestionKind,
	type QuestionFilter,
	type QuestionJobView,
	type QuestionRecord,
	type QuestionSort,
	type SmartNotebookId,
} from "@/src/core";
import { TopBar } from "@/components/top-bar";
import { useCoalescedRefresh } from "@/components/use-coalesced-refresh";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
	createNotebookApi,
	createRunApi,
	createTopicApi,
	deleteNotebookApi,
	deleteQuestionApi,
	deleteTopicApi,
	fetchQuestionBank,
	fetchQuestionJobsApi,
	saveQuestionSettingsApi,
	startTriageSprintApi,
	updateNotebookApi,
	updateTopicApi,
	type QuestionBankOverview,
	type QuestionListItem,
	type RunRequest,
} from "./api";
import { QuestionBrowser } from "./question-browser";
import { QuestionEditor } from "./question-editor";
import { QuestionExtractDialog } from "./question-extract-dialog";
import { QuestionGenerateDialog, type GenerateDialogInitial } from "./question-generate-dialog";
import { QuestionJobsBar } from "./question-jobs-bar";
import { QuestionRunner } from "./question-runner";
import { ReconsolidationBanner } from "./reconsolidation-banner";
// Fork, Wave 3 (docs/wave3-synthesis-and-transfer.md): the problem-posing lab.
import { PosingLabDialog } from "@/components/problem-posing/posing-lab-dialog";
import { MODE_LABEL, SMART_DETAIL, SMART_LABEL } from "./labels";
import { flattenTopics } from "./topics";

const VIEW_KEY = "lh.questions.view";

interface SavedView {
	filter: QuestionFilter;
	sort: QuestionSort;
}

/** The last filter and sort, for coming back from a run (this tab only). */
function readSavedView(): SavedView {
	try {
		const raw = JSON.parse(sessionStorage.getItem(VIEW_KEY) ?? "null") as SavedView | null;
		if (raw && typeof raw === "object" && raw.filter && typeof raw.filter === "object") return { filter: raw.filter, sort: raw.sort ?? "newest" };
	} catch {
		/* unavailable */
	}
	return { filter: {}, sort: "newest" };
}

/** The generator's presets for a gate's rung and kind: that kind, from
 *  that rung to one above. */
function generateSpecPreset(spec: { minRung: number; preferredKind: BankQuestionKind } | undefined): Pick<GenerateDialogInitial, "kinds" | "rungMin" | "rungMax"> {
	if (!spec) return {};
	return { kinds: [spec.preferredKind], rungMin: spec.minRung, rungMax: Math.min(6, spec.minRung + 1) };
}

function writeSavedView(view: SavedView) {
	try {
		sessionStorage.setItem(VIEW_KEY, JSON.stringify(view));
	} catch {
		/* unavailable */
	}
}

export function QuestionsScreen({
	runId,
	startAt,
	initialTopicId = null,
	initialLink = null,
	initialGenerateKey = null,
	initialGenerateTitle = null,
	initialGenerateRung = null,
	initialGenerateKind = null,
	initialForgeKey = null,
}: {
	runId: string | null;
	startAt: string | null;
	initialTopicId?: string | null;
	initialLink?: string | null;
	initialGenerateKey?: string | null;
	initialGenerateTitle?: string | null;
	/** The rung and kind the topic's gate needs (from the Mastery drawer). */
	initialGenerateRung?: number | null;
	initialGenerateKind?: BankQuestionKind | null;
	/** Open the problem-posing lab on this mastery key (Wave 3). */
	initialForgeKey?: string | null;
}) {
	const router = useRouter();
	const [overview, setOverview] = useState<QuestionBankOverview | null>(null);
	const [overviewError, setOverviewError] = useState<string | null>(null);
	const [filter, setFilter] = useState<QuestionFilter>({});
	const [sort, setSort] = useState<QuestionSort>("newest");
	const [restored, setRestored] = useState(false);
	const [editing, setEditing] = useState<{ question: QuestionRecord | null; linkTitles?: Record<string, string> } | null>(null);
	const [extracting, setExtracting] = useState(false);
	const [generating, setGenerating] = useState<GenerateDialogInitial | null>(null);
	// Fork, Wave 3: the problem-posing lab (null = closed; "" = no preselected target).
	const [forging, setForging] = useState<string | null>(initialForgeKey);
	const [jobs, setJobs] = useState<QuestionJobView[]>([]);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [panelOpen, setPanelOpen] = useState(true);

	useEffect(() => {
		if (initialTopicId) {
			setFilter({ topicIds: [initialTopicId] });
			setSort("newest");
			setRestored(true);
			return;
		}
		if (initialLink) {
			setFilter({ links: [initialLink] });
			setSort("newest");
			setRestored(true);
			return;
		}
		const saved = readSavedView();
		setFilter(saved.filter);
		setSort(saved.sort);
		setRestored(true);
	}, [initialTopicId, initialLink]);
	useEffect(() => {
		if (!initialGenerateKey) return;
		const title = initialGenerateTitle || initialGenerateKey;
		const isTopic = initialGenerateKey.startsWith("topic:");
		const spec = initialGenerateRung && initialGenerateKind ? { minRung: initialGenerateRung, preferredKind: initialGenerateKind } : undefined;
		setGenerating({
			mode: "prompt",
			prompt: spec ? `Create practice questions at rung ${spec.minRung} or above covering: ${title}.` : `Create diagnostic practice questions covering: ${title}.`,
			...(isTopic ? { topicId: initialGenerateKey.slice("topic:".length) } : { links: [initialGenerateKey] }),
			...generateSpecPreset(spec),
		});
	}, [initialGenerateKey, initialGenerateTitle, initialGenerateRung, initialGenerateKind]);
	useEffect(() => {
		if (restored) writeSavedView({ filter, sort });
	}, [filter, sort, restored]);

	const loadOverview = useCallback(async () => {
		try {
			const [bank, jobList] = await Promise.all([
				fetchQuestionBank(),
				fetchQuestionJobsApi().catch(() => [] as QuestionJobView[]),
			]);
			setOverview(bank);
			setJobs(jobList);
			setOverviewError(null);
		} catch (err) {
			setOverviewError(err instanceof Error ? err.message : "Could not load the question bank.");
		}
	}, []);
	useEffect(() => {
		void loadOverview();
	}, [loadOverview]);
	// Fork (docs/performance.md): one refetch per burst of notifications.
	useCoalescedRefresh(["questions-changed", "mastery-changed"], () => loadOverview());

	const startRun = useCallback(async (body: RunRequest) => {
		setBusy(true);
		setError(null);
		try {
			const result = await createRunApi(body);
			if (!result.run) {
				setError(body.mode === "challenge"
					? "Nothing to challenge yet: answer some questions with a topic first, or add questions to the topics you study."
					: "No questions to practice.");
				return;
			}
			router.push(`/questions?run=${encodeURIComponent(result.run.id)}`);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not start the run.");
		} finally {
			setBusy(false);
		}
	}, [router]);

	/** A structural triage sprint over the selected topic or linked idea
	 *  (the whole bank otherwise): at once from the bank's triage items, or a
	 *  job that writes them. */
	const startTriage = useCallback(async () => {
		setBusy(true);
		setError(null);
		setNotice(null);
		try {
			const topicIds = filter.topicIds ?? [];
			const entityKeys = filter.links ?? [];
			const result = await startTriageSprintApi({ ...(topicIds.length > 0 ? { topicIds } : {}), ...(entityKeys.length > 0 ? { entityKeys } : {}) });
			if (result.kind === "run") {
				router.push(`/questions?run=${encodeURIComponent(result.runId)}`);
				return;
			}
			setNotice("Writing triage items. Start the sprint again when the job is done.");
			void loadOverview();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not start the triage sprint.");
		} finally {
			setBusy(false);
		}
	}, [filter.topicIds, filter.links, router, loadOverview]);

	const act = useCallback(async (operation: () => Promise<unknown>) => {
		setError(null);
		try {
			await operation();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Something went wrong.");
		}
	}, []);

	const title = (
		<h1 data-plugin-chrome-title className="min-w-0 truncate font-title text-3xl tracking-tight">Questions</h1>
	);

	return (
		<div className="flex h-dvh min-w-0 flex-col" data-testid="questions-screen">
			<TopBar>
				{!runId && (
					<Button variant="ghost" size="icon-sm" aria-label={panelOpen ? "Hide notebooks and topics" : "Show notebooks and topics"} aria-pressed={panelOpen} onClick={() => setPanelOpen((open) => !open)}>
						<PanelLeftIcon className="size-4" />
					</Button>
				)}
				{title}
				<div className="min-w-4 flex-1" aria-hidden="true" />
				{!runId && (
					<>
						<Button size="sm" variant="outline" disabled={busy} data-testid="extract-questions" onClick={() => setExtracting(true)} title="Extract exercises from a PDF or text file.">
							<FileUpIcon aria-hidden className="size-4" /> Import PDF
						</Button>
						<Button size="sm" variant="outline" disabled={busy} data-testid="generate-questions" onClick={() => setGenerating({ topicId: filter.topicIds?.length === 1 ? filter.topicIds[0] : undefined })} title="Generate Commit & Check questions from a request, Atlas or Knowledge Graph.">
							<WandSparklesIcon aria-hidden className="size-4" /> Generate
						</Button>
						<Button size="sm" variant="outline" disabled={busy} data-testid="forge-problem" onClick={() => setForging("")} title="Author a counterexample, a distractor or a breaking case, test it against a refuter, and save what survives.">
							<HammerIcon aria-hidden className="size-4" /> Forge problem
						</Button>
						<Button size="sm" variant="outline" disabled={busy} data-testid="start-challenge" onClick={() => void startRun({ mode: "challenge" })} title="The questions that most move your mastery now: slipped topics, fragile ones, ones ready to master and fading ones.">
							<SparklesIcon aria-hidden className="size-4" /> Mastery challenge
						</Button>
						<Button size="sm" variant="outline" disabled={busy} data-testid="start-triage" onClick={() => void startTriage()} title="Quick items that train recognizing a problem's structure (first move, surface trap, dead end) without solving it. Uses the selected topic when there is one.">
							<ZapIcon aria-hidden className="size-4" /> Triage sprint
						</Button>
						<Button size="sm" data-testid="new-question" onClick={() => setEditing({ question: null })}>
							<PlusIcon aria-hidden className="size-4" /> New question
						</Button>
					</>
				)}
			</TopBar>
			{runId ? (
				<QuestionRunner
					key={runId}
					runId={runId}
					startAt={startAt}
					requireConfidence={overview?.settings.requireConfidence ?? false}
					ankiEnabled={overview?.ankiEnabled ?? false}
					onGenerateMissing={(titles, entityKeys) => {
						router.push("/questions");
						setGenerating({
							mode: "prompt",
							prompt: `Create diagnostic practice questions covering these topics: ${titles.join(", ")}.`,
							links: entityKeys,
						});
					}}
				/>
			) : (
				<div className="flex min-h-0 flex-1">
					{panelOpen && (
						<BankPanel
							overview={overview}
							filter={filter}
							onFilter={setFilter}
							onAct={act}
							onOpenRun={(id) => router.push(`/questions?run=${encodeURIComponent(id)}`)}
						/>
					)}
					<div className="flex min-h-0 min-w-0 flex-1 flex-col">
						<QuestionJobsBar jobs={jobs} onChanged={() => void loadOverview()} />
						{overviewError && <p role="alert" className="px-5 pt-3 text-sm text-destructive">{overviewError}</p>}
						{overview?.reconsolidation && (
							<ReconsolidationBanner
								queue={overview.reconsolidation}
								onRun={(id) => router.push(`/questions?run=${encodeURIComponent(id)}`)}
								onNotice={(message) => {
									setError(null);
									setNotice(message);
								}}
								onError={(message) => setError(message)}
								onChanged={() => void loadOverview()}
							/>
						)}
						{notice && <p role="status" data-testid="questions-notice" className="px-5 pt-3 text-sm text-muted-foreground">{notice}</p>}
						{overview && !overview.masteryEnabled && (
							<p className="border-b border-border px-5 py-2 text-xs text-muted-foreground">
								Mastery recording is off (Settings): answers are kept here but do not move your mastery.
							</p>
						)}
						{restored && (
							<QuestionBrowser
								overview={overview}
								filter={filter}
								onFilter={setFilter}
								sort={sort}
								onSort={setSort}
								busy={busy}
								error={error}
								onPractice={(start) => startRun({ mode: "drill", filter, sort, ...(start ? { startAt: start } : {}) })}
								onExam={(size, minutes) => startRun({ mode: "exam", filter, sort, size, ...(minutes ? { timeLimitMinutes: minutes } : {}) })}
								onSaveNotebook={(name) => act(async () => {
									const { notebook } = await createNotebookApi({ name, filter, sort });
									setFilter({ notebookId: notebook.id });
								})}
								onEdit={(item: QuestionListItem) => setEditing({ question: item.question, linkTitles: item.linkTitles })}
								onDelete={(questionId) => act(() => deleteQuestionApi(questionId))}
								onAddToNotebook={(notebookId, questionId) => act(() => updateNotebookApi(notebookId, { add: [questionId] }))}
								onRemoveFromNotebook={(notebookId, questionId) => act(() => updateNotebookApi(notebookId, { remove: [questionId] }))}
								onNewQuestion={() => setEditing({ question: null })}
							/>
						)}
					</div>
				</div>
			)}
			{editing && (
				<QuestionEditor
					question={editing.question}
					topics={overview?.topics ?? []}
					{...(editing.linkTitles ? { linkTitles: editing.linkTitles } : {})}
					{...(!editing.question && filter.topicIds?.length === 1 ? { defaultTopicId: filter.topicIds[0] } : {})}
					onClose={() => setEditing(null)}
					onSaved={() => {
						setEditing(null);
						void loadOverview();
					}}
				/>
			)}
			{extracting && (
				<QuestionExtractDialog
					topics={overview?.topics ?? []}
					notebooks={overview?.notebooks ?? []}
					{...(filter.topicIds?.length === 1 ? { defaultTopicId: filter.topicIds[0] } : {})}
					onClose={() => setExtracting(false)}
					onStarted={() => {
						setExtracting(false);
						void loadOverview();
					}}
				/>
			)}
			{forging !== null && <PosingLabDialog initialTarget={forging || null} onClose={() => setForging(null)} />}
			{generating && (
				<QuestionGenerateDialog
					topics={overview?.topics ?? []}
					notebooks={overview?.notebooks ?? []}
					initial={generating}
					onClose={() => setGenerating(null)}
					onStarted={() => {
						setGenerating(null);
						void loadOverview();
					}}
				/>
			)}
		</div>
	);
}

// ─── the panel ──────────────────────────────────────────────────────────────

function BankPanel({ overview, filter, onFilter, onAct, onOpenRun }: {
	overview: QuestionBankOverview | null;
	filter: QuestionFilter;
	onFilter(next: QuestionFilter): void;
	onAct(operation: () => Promise<unknown>): Promise<void>;
	onOpenRun(id: string): void;
}) {
	const selectSmart = (id: SmartNotebookId) => onFilter(filter.smart === id ? {} : { smart: id });
	const selectNotebook = (id: string) => onFilter(filter.notebookId === id ? {} : { notebookId: id });
	const selectTopic = (id: string) => onFilter(filter.topicIds?.length === 1 && filter.topicIds[0] === id ? {} : { topicIds: [id] });
	return (
		<aside data-testid="bank-panel" className="flex w-64 shrink-0 flex-col gap-5 overflow-y-auto border-r border-border px-3 py-4 max-md:hidden">
			<Section title="All questions">
				<PanelRow active={Object.keys(filter).filter((key) => key !== "text").length === 0} onClick={() => onFilter({})} count={overview?.totals.questions}>
					Everything
				</PanelRow>
			</Section>

			<Section title="Smart notebooks" icon={<SparklesIcon className="size-3" />}>
				{SMART_NOTEBOOKS.map((id) => (
					<PanelRow key={id} active={filter.smart === id} onClick={() => selectSmart(id)} count={overview?.smart[id]} title={SMART_DETAIL[id]} testId={`smart-${id}`}>
						{SMART_LABEL[id]}
					</PanelRow>
				))}
			</Section>

			<NotebookSection overview={overview} activeId={filter.notebookId} onSelect={selectNotebook} onAct={onAct} onCleared={() => onFilter({})} />

			<TopicSection overview={overview} activeIds={filter.topicIds} onSelect={selectTopic} onAct={onAct} onCleared={() => onFilter({})} />

			{overview && overview.runs.length > 0 && (
				<Section title="Recent runs">
					{overview.runs.map((run) => (
						<PanelRow key={run.id} onClick={() => onOpenRun(run.id)} count={`${run.answered}/${run.total}`}>
							<span className="flex min-w-0 flex-col">
								<span data-lh-i18n="off" className="truncate">{run.title}</span>
								<span className="text-[11px] text-muted-foreground">{MODE_LABEL[run.mode]}{run.finishedAt ? "" : " · in progress"}</span>
							</span>
						</PanelRow>
					))}
				</Section>
			)}

			{overview && (
				<Section title="Settings">
					<label className="flex items-start gap-2 px-2 text-xs text-muted-foreground">
						<input
							type="checkbox"
							className="mt-0.5"
							checked={overview.settings.requireConfidence}
							onChange={(event) => void onAct(() => saveQuestionSettingsApi({ requireConfidence: event.target.checked }))}
							data-testid="require-confidence"
						/>
						<span>Ask how sure I am before every answer (guess, unsure, certain).</span>
					</label>
					<label className="mt-1.5 flex items-start gap-2 px-2 text-xs text-muted-foreground">
						<input
							type="checkbox"
							className="mt-0.5"
							checked={overview.settings.autoCaptureMistakes}
							onChange={(event) => void onAct(() => saveQuestionSettingsApi({ autoCaptureMistakes: event.target.checked }))}
							data-testid="auto-capture-mistakes"
						/>
						<span>Auto-capture mistakes from lessons and practice.</span>
					</label>
				</Section>
			)}
		</aside>
	);
}

function Section({ title, icon, action, children }: { title: string; icon?: React.ReactNode; action?: React.ReactNode; children: React.ReactNode }) {
	return (
		<section className="flex flex-col gap-0.5">
			<div className="mb-1 flex items-center gap-1.5 px-2">
				{icon && <span aria-hidden className="text-muted-foreground/70">{icon}</span>}
				<span className="text-xs uppercase tracking-widest text-muted-foreground/70">{title}</span>
				<div className="flex-1" />
				{action}
			</div>
			{children}
		</section>
	);
}

function PanelRow({ active, onClick, count, title, depth = 0, children, actions, testId }: {
	active?: boolean;
	onClick(): void;
	count?: number | string;
	title?: string;
	depth?: number;
	children: React.ReactNode;
	actions?: React.ReactNode;
	testId?: string;
}) {
	return (
		<div className={cn("group flex items-center rounded-md text-sm", active ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/50 hover:text-foreground")}>
			<button type="button" onClick={onClick} title={title} data-testid={testId} aria-pressed={active} className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1 text-left" style={{ paddingLeft: `${0.5 + depth * 0.75}rem` }}>
				<span className="min-w-0 flex-1 truncate">{children}</span>
				{count !== undefined && <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{count}</span>}
			</button>
			{actions && <span className="flex shrink-0 items-center pr-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">{actions}</span>}
		</div>
	);
}

function InlineName({ initial, placeholder, onSubmit, onCancel }: { initial: string; placeholder: string; onSubmit(name: string): Promise<void>; onCancel(): void }) {
	const [name, setName] = useState(initial);
	return (
		<Input
			autoFocus
			value={name}
			placeholder={placeholder}
			className="h-7 text-sm"
			onChange={(event) => setName(event.target.value)}
			onBlur={onCancel}
			onKeyDown={(event) => {
				if (event.key === "Enter" && name.trim()) {
					event.preventDefault();
					void onSubmit(name.trim());
				}
				if (event.key === "Escape") {
					event.preventDefault();
					onCancel();
				}
			}}
		/>
	);
}

function NotebookSection({ overview, activeId, onSelect, onAct, onCleared }: {
	overview: QuestionBankOverview | null;
	activeId?: string;
	onSelect(id: string): void;
	onAct(operation: () => Promise<unknown>): Promise<void>;
	onCleared(): void;
}) {
	const [adding, setAdding] = useState(false);
	const [renaming, setRenaming] = useState<string | null>(null);
	const [deleting, setDeleting] = useState<string | null>(null);
	const notebooks = overview?.notebooks ?? [];
	return (
		<Section
			title="My notebooks"
			icon={<BookOpenCheckIcon className="size-3" />}
			action={<Button size="icon-xs" variant="ghost" aria-label="New notebook" onClick={() => setAdding(true)}><PlusIcon /></Button>}
		>
			{notebooks.length === 0 && !adding && <p className="px-2 text-xs text-muted-foreground/70">Save a filter as a notebook, or add questions from their menu.</p>}
			{notebooks.map((notebook) => renaming === notebook.id ? (
				<InlineName key={notebook.id} initial={notebook.name} placeholder="Notebook name" onCancel={() => setRenaming(null)} onSubmit={async (name) => {
					await onAct(() => updateNotebookApi(notebook.id, { name }));
					setRenaming(null);
				}} />
			) : (
				<PanelRow
					key={notebook.id}
					active={activeId === notebook.id}
					onClick={() => onSelect(notebook.id)}
					count={notebook.count}
					actions={deleting === notebook.id ? (
						<>
							<Button size="xs" variant="ghost" className="text-destructive" onClick={() => void onAct(async () => {
								await deleteNotebookApi(notebook.id);
								if (activeId === notebook.id) onCleared();
							}).then(() => setDeleting(null))}>Delete</Button>
							<Button size="icon-xs" variant="ghost" aria-label="Keep" onClick={() => setDeleting(null)}><XIcon /></Button>
						</>
					) : (
						<>
							<Button size="icon-xs" variant="ghost" aria-label="Rename" onClick={() => setRenaming(notebook.id)}><PencilIcon /></Button>
							<Button size="icon-xs" variant="ghost" aria-label="Delete the notebook" onClick={() => setDeleting(notebook.id)}><Trash2Icon /></Button>
						</>
					)}
				>
					<span data-lh-i18n="off">{notebook.name}</span>
				</PanelRow>
			))}
			{adding && (
				<InlineName initial="" placeholder="Notebook name" onCancel={() => setAdding(false)} onSubmit={async (name) => {
					await onAct(() => createNotebookApi({ name }));
					setAdding(false);
				}} />
			)}
		</Section>
	);
}

function TopicSection({ overview, activeIds, onSelect, onAct, onCleared }: {
	overview: QuestionBankOverview | null;
	activeIds?: string[];
	onSelect(id: string): void;
	onAct(operation: () => Promise<unknown>): Promise<void>;
	onCleared(): void;
}) {
	const [adding, setAdding] = useState<{ parentId: string | null } | null>(null);
	const [renaming, setRenaming] = useState<string | null>(null);
	const [deleting, setDeleting] = useState<string | null>(null);
	const rows = flattenTopics(overview?.topics ?? []);
	return (
		<Section
			title="Topics"
			icon={<FolderTreeIcon className="size-3" />}
			action={<Button size="icon-xs" variant="ghost" aria-label="New subject" onClick={() => setAdding({ parentId: null })}><PlusIcon /></Button>}
		>
			{rows.length === 0 && !adding && <p className="px-2 text-xs text-muted-foreground/70">Subjects and their topics; each one gets a mastery stage.</p>}
			{rows.map(({ topic, depth }) => (
				<div key={topic.id} className="flex flex-col">
					{renaming === topic.id ? (
						<InlineName initial={topic.name} placeholder="Topic name" onCancel={() => setRenaming(null)} onSubmit={async (name) => {
							await onAct(() => updateTopicApi(topic.id, { name }));
							setRenaming(null);
						}} />
					) : (
						<PanelRow
							active={activeIds?.length === 1 && activeIds[0] === topic.id}
							onClick={() => onSelect(topic.id)}
							count={topic.count}
							depth={depth}
							testId="topic-row"
							actions={deleting === topic.id ? (
								<>
									<Button size="xs" variant="ghost" className="text-destructive" title="Its subtopics and questions move up a level." onClick={() => void onAct(async () => {
										await deleteTopicApi(topic.id);
										if (activeIds?.includes(topic.id)) onCleared();
									}).then(() => setDeleting(null))}>Delete</Button>
									<Button size="icon-xs" variant="ghost" aria-label="Keep" onClick={() => setDeleting(null)}><XIcon /></Button>
								</>
							) : (
								<>
									<Button size="icon-xs" variant="ghost" aria-label="New subtopic" onClick={() => setAdding({ parentId: topic.id })}><PlusIcon /></Button>
									<Button size="icon-xs" variant="ghost" aria-label="Rename" onClick={() => setRenaming(topic.id)}><PencilIcon /></Button>
									<Button size="icon-xs" variant="ghost" aria-label="Delete the topic" onClick={() => setDeleting(topic.id)}><Trash2Icon /></Button>
								</>
							)}
						>
							<span data-lh-i18n="off">{topic.name}</span>
						</PanelRow>
					)}
					{adding?.parentId === topic.id && (
						<div style={{ paddingLeft: `${(depth + 1) * 0.75}rem` }}>
							<InlineName initial="" placeholder="Subtopic name" onCancel={() => setAdding(null)} onSubmit={async (name) => {
								await onAct(() => createTopicApi({ name, parentId: topic.id }));
								setAdding(null);
							}} />
						</div>
					)}
				</div>
			))}
			{adding?.parentId === null && (
				<InlineName initial="" placeholder="Subject name" onCancel={() => setAdding(null)} onSubmit={async (name) => {
					await onAct(() => createTopicApi({ name, parentId: null }));
					setAdding(null);
				}} />
			)}
		</Section>
	);
}
