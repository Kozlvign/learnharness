"use client";
/**
 * Finding questions (fork feature, docs/questions-and-mastery.md): instant
 * search, filter chips with live counts, the sorted list, and the ways in:
 * practice what matches, start an exam from it, or keep it as a notebook.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	CheckIcon,
	FilterIcon,
	FlagIcon,
	MessageSquareTextIcon,
	MinusIcon,
	MoreHorizontalIcon,
	PencilIcon,
	PlayIcon,
	SearchIcon,
	SparklesIcon,
	Trash2Icon,
	XIcon,
} from "lucide-react";
import {
	QUESTION_DIFFICULTIES,
	QUESTION_KINDS,
	QUESTION_ORIGINS,
	QUESTION_RUNG_MAX,
	QUESTION_RUNG_MIN,
	QUESTION_SORTS,
	QUESTION_STATUSES,
	type QuestionCounts,
	type QuestionFilter,
	type QuestionSort,
} from "@/src/core";
import { QuestionSnippet } from "@/components/question-preview";
import { useCoalescedRefresh } from "@/components/use-coalesced-refresh";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
	morphQuestionApi,
	preflightMorphQuestionApi,
	queryQuestionsApi,
	type MorphQuestionPreflightResponse,
	type QuestionBankOverview,
	type QuestionListItem,
} from "./api";
import { DIFFICULTY_LABEL, KIND_LABEL, ORIGIN_LABEL, OUTCOME_LABEL, SMART_LABEL, SORT_LABEL, STATUS_LABEL, WILD_KIND_LABEL } from "./labels";

const PAGE = 50;

type ArrayKey = "kinds" | "origins" | "difficulties" | "statuses" | "tags";

function toggleIn<T extends string>(list: readonly T[] | undefined, value: T): T[] | undefined {
	const next = list?.includes(value) ? list.filter((item) => item !== value) : [...(list ?? []), value];
	return next.length > 0 ? next : undefined;
}

export function activeFilterCount(filter: QuestionFilter): number {
	let count = 0;
	for (const key of ["kinds", "origins", "difficulties", "statuses", "tags", "topicIds"] as const) count += filter[key]?.length ?? 0;
	if (filter.rungMin || filter.rungMax) count += 1;
	if (filter.noTopic) count += 1;
	if (filter.notebookId) count += 1;
	if (filter.smart) count += 1;
	if (filter.archived) count += 1;
	return count;
}

export interface QuestionBrowserProps {
	overview: QuestionBankOverview | null;
	filter: QuestionFilter;
	onFilter(next: QuestionFilter): void;
	sort: QuestionSort;
	onSort(next: QuestionSort): void;
	onPractice(startAt?: string): Promise<void>;
	onExam(size: number, minutes: number | null): Promise<void>;
	/** Keep what the filter matches now as a notebook. */
	onSaveNotebook(name: string): Promise<void>;
	onEdit(item: QuestionListItem): void;
	onDelete(questionId: string): Promise<void>;
	onAddToNotebook(notebookId: string, questionId: string): Promise<void>;
	onRemoveFromNotebook(notebookId: string, questionId: string): Promise<void>;
	onNewQuestion(): void;
	busy: boolean;
	error: string | null;
}

export function QuestionBrowser(props: QuestionBrowserProps) {
	const { overview, filter, onFilter, sort, onSort } = props;
	const [items, setItems] = useState<QuestionListItem[]>([]);
	const [total, setTotal] = useState(0);
	const [counts, setCounts] = useState<QuestionCounts | null>(null);
	const [loading, setLoading] = useState(true);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [showFilters, setShowFilters] = useState(false);
	const [text, setText] = useState(filter.text ?? "");
	const request = useRef(0);
	const loaded = useRef(PAGE);

	// Typing filters at once, without a request per key.
	useEffect(() => setText(filter.text ?? ""), [filter.text]);
	useEffect(() => {
		if ((filter.text ?? "") === text) return;
		const id = setTimeout(() => onFilter({ ...filter, text: text.trim() ? text : undefined }), 150);
		return () => clearTimeout(id);
	}, [text, filter, onFilter]);

	const fetchPage = useCallback(async (offset: number, limit: number) => {
		const ticket = ++request.current;
		setLoading(true);
		try {
			const result = await queryQuestionsApi({ filter, sort, offset, limit });
			if (ticket !== request.current) return;
			setItems((prev) => (offset === 0 ? result.items : [...prev, ...result.items]));
			setTotal(result.total);
			setCounts(result.counts);
			setLoadError(null);
			loaded.current = offset + result.items.length;
		} catch (err) {
			if (ticket === request.current) setLoadError(err instanceof Error ? err.message : "Could not load the questions.");
		} finally {
			if (ticket === request.current) setLoading(false);
		}
	}, [filter, sort]);

	useEffect(() => {
		void fetchPage(0, PAGE);
	}, [fetchPage]);

	// Answers, edits and other windows: re-read what is showing.
	// Fork (docs/performance.md): one re-read per burst of notifications.
	useCoalescedRefresh(["questions-changed", "mastery-changed"], () => fetchPage(0, Math.min(200, Math.max(PAGE, loaded.current))), {
		accept: (type) => type !== "mastery-changed" || filter.smart === "ready" || filter.smart === "aging",
	});

	const topics = useMemo(() => new Map((overview?.topics ?? []).map((topic) => [topic.id, topic.name])), [overview]);
	const notebooks = overview?.notebooks ?? [];
	const notebook = filter.notebookId ? notebooks.find((item) => item.id === filter.notebookId) : undefined;

	const toggle = <K extends ArrayKey>(key: K, value: NonNullable<QuestionFilter[K]>[number]) => {
		const next = { ...filter, [key]: toggleIn(filter[key] as string[] | undefined, value as string) };
		if (!next[key]) delete next[key];
		onFilter(next);
	};
	const clear = (keys: Array<keyof QuestionFilter>) => {
		const next = { ...filter };
		for (const key of keys) delete next[key];
		onFilter(next);
	};

	const activeChips: Array<{ key: string; label: string; remove(): void }> = [];
	if (filter.smart) activeChips.push({ key: "smart", label: SMART_LABEL[filter.smart], remove: () => clear(["smart"]) });
	if (notebook) activeChips.push({ key: "notebook", label: `Notebook: ${notebook.name}`, remove: () => clear(["notebookId"]) });
	for (const topicId of filter.topicIds ?? []) activeChips.push({ key: `topic-${topicId}`, label: topics.get(topicId) ?? "Topic", remove: () => onFilter({ ...filter, topicIds: toggleIn(filter.topicIds, topicId) }) });
	if (filter.noTopic) activeChips.push({ key: "no-topic", label: "No topic", remove: () => clear(["noTopic"]) });
	for (const status of filter.statuses ?? []) activeChips.push({ key: `status-${status}`, label: STATUS_LABEL[status], remove: () => toggle("statuses", status) });
	for (const kind of filter.kinds ?? []) activeChips.push({ key: `kind-${kind}`, label: KIND_LABEL[kind], remove: () => toggle("kinds", kind) });
	for (const difficulty of filter.difficulties ?? []) activeChips.push({ key: `difficulty-${difficulty}`, label: DIFFICULTY_LABEL[difficulty], remove: () => toggle("difficulties", difficulty) });
	for (const origin of filter.origins ?? []) activeChips.push({ key: `origin-${origin}`, label: ORIGIN_LABEL[origin], remove: () => toggle("origins", origin) });
	for (const tag of filter.tags ?? []) activeChips.push({ key: `tag-${tag}`, label: `#${tag}`, remove: () => toggle("tags", tag) });
	if (filter.rungMin || filter.rungMax) activeChips.push({ key: "rung", label: `Rung ${filter.rungMin ?? QUESTION_RUNG_MIN}–${filter.rungMax ?? QUESTION_RUNG_MAX}`, remove: () => clear(["rungMin", "rungMax"]) });
	if (filter.archived) activeChips.push({ key: "archived", label: "Archived", remove: () => clear(["archived"]) });

	return (
		<div className="flex min-h-0 min-w-0 flex-1 flex-col">
			<div className="flex flex-col gap-2 border-b border-border px-5 py-3">
				<div className="flex flex-wrap items-center gap-2">
					<div className="relative min-w-48 flex-1">
						<SearchIcon aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
						<Input
							data-testid="question-search"
							value={text}
							onChange={(event) => setText(event.target.value)}
							placeholder="Search statements, options, commentary, tags…"
							className="pl-8"
						/>
					</div>
					<Button variant={showFilters ? "secondary" : "outline"} size="sm" onClick={() => setShowFilters((open) => !open)} aria-expanded={showFilters} data-testid="toggle-filters">
						<FilterIcon aria-hidden className="size-4" /> Filters{activeFilterCount(filter) > 0 ? ` (${activeFilterCount(filter)})` : ""}
					</Button>
					<select aria-label="Sort" value={sort} onChange={(event) => onSort(event.target.value as QuestionSort)} className="h-8 rounded-md border border-border bg-background px-2 text-sm">
						{QUESTION_SORTS.map((item) => <option key={item} value={item}>{SORT_LABEL[item]}</option>)}
					</select>
				</div>
				{showFilters && <FilterPanel filter={filter} onFilter={onFilter} toggle={toggle} tags={overview?.tags ?? []} />}
				{activeChips.length > 0 && (
					<div className="flex flex-wrap items-center gap-1.5" data-testid="active-filters">
						{activeChips.map((chip) => (
							<span key={chip.key} className="flex items-center gap-1 rounded-full border border-primary/40 bg-primary/5 px-2.5 py-0.5 text-xs">
								<span data-lh-i18n={chip.key.startsWith("topic-") || chip.key.startsWith("tag-") || chip.key === "notebook" ? "off" : undefined}>{chip.label}</span>
								<button type="button" aria-label="Remove the filter" onClick={chip.remove} className="text-muted-foreground hover:text-foreground"><XIcon className="size-3" /></button>
							</span>
						))}
						<button type="button" className="text-xs text-muted-foreground underline-offset-2 hover:underline" onClick={() => onFilter(filter.text ? { text: filter.text } : {})}>Clear all</button>
					</div>
				)}
				<RunBar {...props} total={total} counts={counts} />
			</div>
			<div className="min-h-0 flex-1 overflow-y-auto">
				{loadError && <p role="alert" className="px-5 py-3 text-sm text-destructive">{loadError}</p>}
				{props.error && <p role="alert" className="px-5 py-3 text-sm text-destructive">{props.error}</p>}
				{!loading && items.length === 0 && !loadError && (
					<EmptyState hasQuestions={(overview?.totals.questions ?? 0) > 0} onNew={props.onNewQuestion} />
				)}
				<ol data-testid="question-list" className="flex flex-col">
					{items.map((item, position) => (
						<QuestionRow
							key={item.question.id}
							item={item}
							position={position}
							notebooks={notebooks}
							currentNotebookId={filter.notebookId}
							onSolve={() => void props.onPractice(item.question.id)}
							onEdit={() => props.onEdit(item)}
							onDelete={() => props.onDelete(item.question.id)}
							onAddToNotebook={(notebookId) => props.onAddToNotebook(notebookId, item.question.id)}
							onRemoveFromNotebook={(notebookId) => props.onRemoveFromNotebook(notebookId, item.question.id)}
							onMorphed={() => void fetchPage(0, PAGE)}
						/>
					))}
				</ol>
				{items.length < total && (
					<div className="flex justify-center py-4">
						<Button variant="outline" size="sm" disabled={loading} onClick={() => void fetchPage(items.length, PAGE)}>
							Show more ({total - items.length} left)
						</Button>
					</div>
				)}
			</div>
		</div>
	);
}

function FilterPanel({ filter, onFilter, toggle, tags }: {
	filter: QuestionFilter;
	onFilter(next: QuestionFilter): void;
	toggle<K extends ArrayKey>(key: K, value: NonNullable<QuestionFilter[K]>[number]): void;
	tags: Array<{ tag: string; count: number }>;
}) {
	const rungs = Array.from({ length: QUESTION_RUNG_MAX - QUESTION_RUNG_MIN + 1 }, (_, i) => i + QUESTION_RUNG_MIN);
	return (
		<div data-testid="filter-panel" className="flex flex-col gap-2.5 rounded-md border border-border px-3 py-2.5">
			<ChipGroup label="Status">
				{QUESTION_STATUSES.map((status) => (
					<FilterChip key={status} active={filter.statuses?.includes(status) ?? false} onClick={() => toggle("statuses", status)}>{STATUS_LABEL[status]}</FilterChip>
				))}
			</ChipGroup>
			<ChipGroup label="Type">
				{QUESTION_KINDS.map((kind) => (
					<FilterChip key={kind} active={filter.kinds?.includes(kind) ?? false} onClick={() => toggle("kinds", kind)}>{KIND_LABEL[kind]}</FilterChip>
				))}
			</ChipGroup>
			<ChipGroup label="Difficulty">
				{QUESTION_DIFFICULTIES.map((difficulty) => (
					<FilterChip key={difficulty} active={filter.difficulties?.includes(difficulty) ?? false} onClick={() => toggle("difficulties", difficulty)}>{DIFFICULTY_LABEL[difficulty]}</FilterChip>
				))}
			</ChipGroup>
			<ChipGroup label="Rung">
				<select aria-label="Lowest rung" value={filter.rungMin ?? ""} onChange={(event) => onFilter({ ...filter, rungMin: event.target.value ? Number(event.target.value) : undefined })} className="h-7 rounded-md border border-border bg-background px-1.5 text-xs">
					<option value="">from</option>
					{rungs.map((rung) => <option key={rung} value={rung}>{rung}</option>)}
				</select>
				<select aria-label="Highest rung" value={filter.rungMax ?? ""} onChange={(event) => onFilter({ ...filter, rungMax: event.target.value ? Number(event.target.value) : undefined })} className="h-7 rounded-md border border-border bg-background px-1.5 text-xs">
					<option value="">to</option>
					{rungs.map((rung) => <option key={rung} value={rung}>{rung}</option>)}
				</select>
			</ChipGroup>
			<ChipGroup label="Origin">
				{QUESTION_ORIGINS.map((origin) => (
					<FilterChip key={origin} active={filter.origins?.includes(origin) ?? false} onClick={() => toggle("origins", origin)}>{ORIGIN_LABEL[origin]}</FilterChip>
				))}
			</ChipGroup>
			{tags.length > 0 && (
				<ChipGroup label="Tags">
					{tags.slice(0, 40).map(({ tag, count }) => (
						<FilterChip key={tag} active={filter.tags?.includes(tag) ?? false} onClick={() => toggle("tags", tag)}>
							<span data-lh-i18n="off">#{tag}</span> <span className="text-muted-foreground">{count}</span>
						</FilterChip>
					))}
				</ChipGroup>
			)}
			<ChipGroup label="More">
				<FilterChip active={filter.noTopic === true} onClick={() => onFilter({ ...filter, noTopic: filter.noTopic ? undefined : true })}>No topic</FilterChip>
				<FilterChip active={filter.archived === true} onClick={() => onFilter({ ...filter, archived: filter.archived ? undefined : true })}>Archived</FilterChip>
			</ChipGroup>
		</div>
	);
}

function ChipGroup({ label, children }: { label: string; children: React.ReactNode }) {
	return (
		<div className="flex flex-wrap items-center gap-1.5">
			<span className="w-20 shrink-0 text-xs text-muted-foreground">{label}</span>
			{children}
		</div>
	);
}

function FilterChip({ active, onClick, children }: { active: boolean; onClick(): void; children: React.ReactNode }) {
	return (
		<button
			type="button"
			aria-pressed={active}
			onClick={onClick}
			className={cn(
				"rounded-full border px-2.5 py-0.5 text-xs transition-colors",
				active ? "border-primary bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:text-foreground",
			)}
		>
			{children}
		</button>
	);
}

function RunBar({ total, counts, busy, onPractice, onExam, onSaveNotebook, filter }: QuestionBrowserProps & { total: number; counts: QuestionCounts | null }) {
	const [mode, setMode] = useState<"idle" | "exam" | "notebook">("idle");
	const [size, setSize] = useState("10");
	const [minutes, setMinutes] = useState("");
	const [name, setName] = useState("");
	const [saving, setSaving] = useState(false);
	const startExam = async () => {
		const n = Number(size);
		const m = Number(minutes);
		await onExam(Number.isInteger(n) && n >= 1 ? Math.min(n, 200) : 10, minutes.trim() && Number.isInteger(m) && m >= 1 ? Math.min(m, 600) : null);
		setMode("idle");
	};
	const saveNotebook = async () => {
		if (!name.trim()) return;
		setSaving(true);
		try {
			await onSaveNotebook(name);
			setMode("idle");
			setName("");
		} finally {
			setSaving(false);
		}
	};
	return (
		<div className="flex flex-col gap-2">
			<div className="flex flex-wrap items-center gap-x-4 gap-y-2">
				<p data-testid="question-counts" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
					<span className="font-medium tabular-nums">{total} {total === 1 ? "question" : "questions"}</span>
					{counts && (
						<>
							<span className="tabular-nums text-muted-foreground">{counts.unsolved} not answered</span>
							<span className="tabular-nums text-destructive/90">{counts.wrong} missed</span>
							<span className="tabular-nums text-[color:var(--lh-success)]">{counts.right} right</span>
						</>
					)}
				</p>
				<div className="ml-auto flex flex-wrap gap-2">
					<Button size="sm" disabled={busy || total === 0} data-testid="practice-filtered" onClick={() => void onPractice()}>
						<PlayIcon aria-hidden className="size-4" /> Practice these
					</Button>
					<Button size="sm" variant="outline" disabled={busy || total === 0} data-testid="exam-filtered" onClick={() => setMode(mode === "exam" ? "idle" : "exam")}>Start an exam</Button>
					<Button size="sm" variant="ghost" disabled={busy || total === 0 || Boolean(filter.notebookId)} onClick={() => setMode(mode === "notebook" ? "idle" : "notebook")}>Save as notebook</Button>
				</div>
			</div>
			{mode === "exam" && (
				<div className="flex flex-wrap items-center gap-2 rounded-md border border-border px-3 py-2 text-sm" data-testid="exam-setup">
					<label className="flex items-center gap-1.5">Questions <Input value={size} onChange={(event) => setSize(event.target.value)} inputMode="numeric" className="h-8 w-16" /></label>
					<label className="flex items-center gap-1.5">Time limit (minutes, optional) <Input value={minutes} onChange={(event) => setMinutes(event.target.value)} inputMode="numeric" className="h-8 w-16" placeholder="—" /></label>
					<span className="text-xs text-muted-foreground">A random sample of what matches, mixed across topics; graded at the end.</span>
					<Button size="sm" disabled={busy} onClick={() => void startExam()} data-testid="start-exam">Start</Button>
				</div>
			)}
			{mode === "notebook" && (
				<div className="flex flex-wrap items-center gap-2 rounded-md border border-border px-3 py-2 text-sm">
					<Input autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder="Notebook name" className="h-8 max-w-64" onKeyDown={(event) => { if (event.key === "Enter") void saveNotebook(); }} />
					<span className="text-xs text-muted-foreground">Keeps the {total} questions that match now.</span>
					<Button size="sm" disabled={saving || !name.trim()} onClick={() => void saveNotebook()}>Save</Button>
				</div>
			)}
		</div>
	);
}

function EmptyState({ hasQuestions, onNew }: { hasQuestions: boolean; onNew(): void }) {
	return (
		<div className="flex flex-col items-center gap-3 px-5 py-16 text-center text-sm text-muted-foreground">
			{hasQuestions ? <p>No question matches these filters.</p> : (
				<>
					<p>The bank is empty. Write a question, or capture one from a book or a session.</p>
					<Button size="sm" onClick={onNew}>New question</Button>
				</>
			)}
		</div>
	);
}

function QuestionRow({ item, position, notebooks, currentNotebookId, onSolve, onEdit, onDelete, onAddToNotebook, onRemoveFromNotebook, onMorphed }: {
	item: QuestionListItem;
	position: number;
	notebooks: QuestionBankOverview["notebooks"];
	currentNotebookId?: string;
	onSolve(): void;
	onEdit(): void;
	onDelete(): Promise<void>;
	onAddToNotebook(notebookId: string): Promise<void>;
	onRemoveFromNotebook(notebookId: string): Promise<void>;
	onMorphed(): void;
}) {
	const { question, stats, topicPath, roteRisk } = item;
	const [menu, setMenu] = useState(false);
	const [confirmDelete, setConfirmDelete] = useState(false);
	const [morphPreflight, setMorphPreflight] = useState<MorphQuestionPreflightResponse | null>(null);
	const [morphBusy, setMorphBusy] = useState(false);
	const [morphError, setMorphError] = useState<string | null>(null);
	const last = stats.lastOutcome;

	const startMorphPreflight = async () => {
		setMenu(false);
		setMorphBusy(true);
		setMorphError(null);
		try {
			const pf = await preflightMorphQuestionApi(question.id, roteRisk?.milestone);
			setMorphPreflight(pf);
		} catch (err) {
			setMorphError(err instanceof Error ? err.message : "Could not estimate variant morphing.");
		} finally {
			setMorphBusy(false);
		}
	};

	const confirmMorph = async () => {
		if (!morphPreflight) return;
		setMorphBusy(true);
		setMorphError(null);
		try {
			await morphQuestionApi(question.id, morphPreflight.milestone);
			setMorphPreflight(null);
			onMorphed();
		} catch (err) {
			setMorphError(err instanceof Error ? err.message : "Could not morph an isomorphic variant.");
		} finally {
			setMorphBusy(false);
		}
	};

	return (
		<li data-testid="question-row" data-question-id={question.id} className="group flex flex-col gap-2 border-b border-border/60 px-5 py-3 hover:bg-accent/30">
			<div className="flex items-start gap-3">
			<span className="w-8 shrink-0 pt-0.5 text-right text-xs tabular-nums text-muted-foreground">{position + 1}</span>
			<button type="button" onClick={onSolve} className="flex min-w-0 flex-1 flex-col items-start gap-1 text-left" data-testid="solve-question">
				<span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
					{topicPath.length > 0 && <span data-lh-i18n="off" className="text-foreground/80">{topicPath.join(" › ")}</span>}
					<span>{KIND_LABEL[question.kind]}</span>
					{/* Fork, Wave 3: the learner's own creation (problem posing). */}
					{question.origin === "authored" && (
						<span data-testid="question-authored-badge" className="rounded border border-primary/40 px-1 text-primary">
							{ORIGIN_LABEL.authored}
						</span>
					)}
					{question.wildKind && (
						<span data-testid="question-wild-badge" className="rounded border border-[color:var(--lh-warning)]/40 px-1 text-[color:var(--lh-warning)]">
							Wild · {WILD_KIND_LABEL[question.wildKind]}
						</span>
					)}
					{question.variantOf && (
						<span data-testid="question-variant-badge" className="rounded border border-border px-1 text-muted-foreground">
							Variant
						</span>
					)}
					{roteRisk && (
						<span
							data-testid="question-rote-risk-badge"
							title={`Stability ${roteRisk.stabilityDays}d · answered right ${roteRisk.correctCount}×`}
							className="rounded border border-[color:var(--lh-warning)]/50 bg-[color:var(--lh-warning)]/10 px-1 text-[color:var(--lh-warning)]"
						>
							Rote risk (S ≥ {roteRisk.milestone}d)
						</span>
					)}
					{question.rung && <span>Rung {question.rung}</span>}
					{question.difficulty && <span>{DIFFICULTY_LABEL[question.difficulty]}</span>}
					{question.source && <span data-lh-i18n="off">{question.source.label}{question.source.year ? ` · ${question.source.year}` : ""}</span>}
					{question.tags.map((tag) => <span key={tag} data-lh-i18n="off">#{tag}</span>)}
				</span>
				<span data-lh-i18n="off" className="block w-full min-w-0 text-sm"><QuestionSnippet lines={2}>{question.stem}</QuestionSnippet></span>
			</button>
			<div className="flex shrink-0 items-center gap-2 pt-0.5">
				{roteRisk && !morphPreflight && (
					<Button
						size="xs"
						variant="outline"
						disabled={morphBusy}
						data-testid="question-morph-button"
						onClick={() => void startMorphPreflight()}
					>
						<SparklesIcon aria-hidden className="size-3" />
						Morph variant
					</Button>
				)}
				{question.flagged && <FlagIcon aria-label="Flagged" className="size-3.5 text-[color:var(--lh-warning)]" />}
				{question.note && <MessageSquareTextIcon aria-label="Has my note" className="size-3.5 text-muted-foreground" />}
				{stats.attempts > 0 && (
					<span className="flex items-center gap-1 text-xs tabular-nums text-muted-foreground" title={last ? `Last: ${OUTCOME_LABEL[last]}` : undefined}>
						{last === "correct" && <CheckIcon aria-hidden className="size-3.5 text-[color:var(--lh-success)]" />}
						{last === "partial" && <MinusIcon aria-hidden className="size-3.5 text-[color:var(--lh-warning)]" />}
						{last === "incorrect" && <XIcon aria-hidden className="size-3.5 text-destructive" />}
						{stats.correct}/{stats.attempts}
					</span>
				)}
				<div className="relative">
					<Button size="icon-xs" variant="ghost" aria-label="More" aria-expanded={menu} onClick={() => { setMenu((open) => !open); setConfirmDelete(false); }}>
						<MoreHorizontalIcon />
					</Button>
					{menu && (
						<div className="absolute right-0 top-7 z-20 flex w-56 flex-col rounded-md border border-border bg-popover py-1 text-sm shadow-lg" onMouseLeave={() => setMenu(false)}>
							<MenuItem onClick={() => { setMenu(false); onSolve(); }}><PlayIcon className="size-3.5" /> Practice from here</MenuItem>
							<MenuItem onClick={() => { setMenu(false); onEdit(); }}><PencilIcon className="size-3.5" /> Edit</MenuItem>
							<MenuItem onClick={() => void startMorphPreflight()}><SparklesIcon className="size-3.5" /> Morph variant</MenuItem>
							{currentNotebookId && (
								<MenuItem onClick={() => { setMenu(false); void onRemoveFromNotebook(currentNotebookId); }}>Remove from this notebook</MenuItem>
							)}
							{notebooks.filter((notebook) => notebook.id !== currentNotebookId).slice(0, 8).map((notebook) => (
								<MenuItem key={notebook.id} onClick={() => { setMenu(false); void onAddToNotebook(notebook.id); }}>
									Add to <span data-lh-i18n="off" className="truncate">{notebook.name}</span>
								</MenuItem>
							))}
							{confirmDelete ? (
								<MenuItem danger onClick={() => { setMenu(false); void onDelete(); }}><Trash2Icon className="size-3.5" /> Delete for good</MenuItem>
							) : (
								<MenuItem danger onClick={() => setConfirmDelete(true)}><Trash2Icon className="size-3.5" /> Delete…</MenuItem>
							)}
						</div>
					)}
				</div>
			</div>
			</div>
			{(morphPreflight || morphError) && (
				<div className="ml-11 flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs">
					{morphPreflight && (
						<>
							<span>
								Isomorphic variant ({morphPreflight.milestone}d): about{" "}
								<strong className="tabular-nums">{morphPreflight.inputTokensEst.toLocaleString()}</strong> input tokens.
							</span>
							<Button size="xs" disabled={morphBusy} onClick={() => void confirmMorph()} data-testid="question-morph-confirm">
								{morphBusy ? "Morphing…" : "Generate variant"}
							</Button>
							<Button size="xs" variant="ghost" disabled={morphBusy} onClick={() => setMorphPreflight(null)}>
								Cancel
							</Button>
						</>
					)}
					{morphError && <span role="alert" className="text-destructive">{morphError}</span>}
				</div>
			)}
		</li>
	);
}

function MenuItem({ onClick, children, danger }: { onClick(): void; children: React.ReactNode; danger?: boolean }) {
	return (
		<button type="button" onClick={onClick} className={cn("flex items-center gap-2 px-3 py-1.5 text-left hover:bg-accent", danger && "text-destructive")}>
			{children}
		</button>
	);
}
