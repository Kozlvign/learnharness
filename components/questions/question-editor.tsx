"use client";
/**
 * Write or change a question by hand (fork feature,
 * docs/questions-and-mastery.md): the statement, the answer (options,
 * true/false or a reference solution), hints, commentary, and what it
 * counts for in the mastery ledger (its topic and links). A multiple-choice
 * question can be marked a triage item (questions/triage.ts).
 */
import { useEffect, useId, useMemo, useState } from "react";
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, Trash2Icon, XIcon } from "lucide-react";
import {
	MISS_CLASSES,
	OPTION_LETTERS,
	QUESTION_DIFFICULTIES,
	QUESTION_HINTS_MAX,
	QUESTION_LINKS_MAX,
	QUESTION_OPTIONS_MAX,
	QUESTION_OPTIONS_MIN,
	QUESTION_RUNG_MAX,
	QUESTION_RUNG_MIN,
	QUESTION_STEPS_MAX,
	TRIAGE_SUBTYPES,
	type BankQuestionKind,
	type MissClass,
	type QuestionDifficulty,
	type QuestionRecord,
	type QuestionTopic,
	type QuestionTriageMeta,
	type TriageSubtype,
} from "@/src/core";
import { HostDialog } from "@/components/host-dialog";
import { HostMarkdown } from "@/components/host-markdown";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { createQuestionApi, createTopicApi, searchLinksApi, updateQuestionApi, type MasteryLinkOption } from "./api";
import { DIFFICULTY_LABEL, KIND_LABEL, MISS_LABEL, RUNG_LABEL, TRIAGE_SUBTYPE_DETAIL, TRIAGE_SUBTYPE_LABEL } from "./labels";
import { flattenTopics } from "./topics";

interface OptionDraft {
	id?: string;
	text: string;
	correct: boolean;
	explanation: string;
	missClass: MissClass | "";
}

interface EditorDraft {
	kind: BankQuestionKind;
	stem: string;
	options: OptionDraft[];
	tfAnswer: boolean | null;
	tfExplanation: string;
	tfMissClass: MissClass | "";
	answer: string;
	steps: Array<{ label: string; detail: string }>;
	hints: string[];
	commentary: string;
	topicId: string;
	links: string[];
	tags: string;
	rung: number | null;
	difficulty: QuestionDifficulty | "";
	sourceLabel: string;
	sourceYear: string;
	sourceBoard: string;
	sourcePage: string;
	/** The triage subtype (multiple choice only); "" when not a triage item. */
	triage: TriageSubtype | "";
	/** The stored metadata, kept while the subtype stays the same. */
	triageMeta?: QuestionTriageMeta;
}

/** A new question's rung: transfer, the scale's middle (docs/rigor.md E2). */
const DEFAULT_RUNG = 3;

function blankOption(): OptionDraft {
	return { text: "", correct: false, explanation: "", missClass: "" };
}

function draftOf(question: QuestionRecord | null, topicId?: string): EditorDraft {
	if (!question) {
		return {
			kind: "mcq",
			stem: "",
			options: [blankOption(), blankOption(), blankOption(), blankOption()].map((option, index) => ({ ...option, correct: index === 0 })),
			tfAnswer: null,
			tfExplanation: "",
			tfMissClass: "",
			answer: "",
			steps: [],
			hints: [],
			commentary: "",
			topicId: topicId ?? "",
			links: [],
			tags: "",
			rung: DEFAULT_RUNG,
			difficulty: "",
			sourceLabel: "",
			sourceYear: "",
			sourceBoard: "",
			sourcePage: "",
			triage: "",
		};
	}
	return {
		kind: question.kind,
		stem: question.stem,
		options: question.options
			? question.options.map((option) => ({ id: option.id, text: option.text, correct: option.correct, explanation: option.explanation ?? "", missClass: option.missClass ?? "" }))
			: [{ ...blankOption(), correct: true }, blankOption()],
		tfAnswer: question.tf ? question.tf.answer : null,
		tfExplanation: question.tf?.explanation ?? "",
		tfMissClass: question.tf?.missClass ?? "",
		answer: question.answer ?? "",
		steps: question.steps?.map((step) => ({ ...step })) ?? [],
		hints: [...question.hints],
		commentary: question.commentary ?? "",
		topicId: question.topicId ?? "",
		links: [...question.links],
		tags: question.tags.join(", "),
		rung: question.rung ?? null,
		difficulty: question.difficulty ?? "",
		sourceLabel: question.source?.label ?? "",
		sourceYear: question.source?.year ? String(question.source.year) : "",
		sourceBoard: question.source?.board ?? "",
		sourcePage: question.source?.page ? String(question.source.page) : "",
		triage: question.triage?.subtype ?? "",
		...(question.triage ? { triageMeta: question.triage } : {}),
	};
}

/** The request body: every field explicit, so a cleared one is cleared. */
function bodyOf(draft: EditorDraft): Record<string, unknown> {
	const int = (value: string) => (/^\d+$/.test(value.trim()) ? Number(value.trim()) : undefined);
	return {
		kind: draft.kind,
		stem: draft.stem,
		options: draft.kind === "mcq"
			? draft.options.map((option) => ({
				...(option.id ? { id: option.id } : {}),
				text: option.text,
				correct: option.correct,
				...(option.explanation.trim() ? { explanation: option.explanation } : {}),
				...(option.missClass && !option.correct ? { missClass: option.missClass } : {}),
			}))
			: null,
		tf: draft.kind === "tf" && draft.tfAnswer !== null
			? { answer: draft.tfAnswer, ...(draft.tfExplanation.trim() ? { explanation: draft.tfExplanation } : {}), ...(draft.tfMissClass ? { missClass: draft.tfMissClass } : {}) }
			: null,
		answer: draft.answer,
		steps: draft.steps.filter((step) => step.label.trim() || step.detail.trim()),
		hints: draft.hints.filter((hint) => hint.trim()),
		commentary: draft.commentary,
		topicId: draft.topicId || null,
		links: draft.links,
		tags: draft.tags.split(",").map((tag) => tag.trim()).filter(Boolean),
		rung: draft.rung,
		difficulty: draft.difficulty || null,
		source: draft.sourceLabel.trim()
			? {
				label: draft.sourceLabel,
				...(int(draft.sourceYear) ? { year: int(draft.sourceYear) } : {}),
				...(draft.sourceBoard.trim() ? { board: draft.sourceBoard } : {}),
				...(int(draft.sourcePage) ? { page: int(draft.sourcePage) } : {}),
			}
			: null,
		triage: draft.kind === "mcq" && draft.triage
			? { ...(draft.triageMeta?.subtype === draft.triage ? draft.triageMeta : {}), subtype: draft.triage }
			: null,
	};
}

export interface QuestionEditorProps {
	question: QuestionRecord | null;
	topics: QuestionTopic[];
	/** Link titles already known (the list's), by key. */
	linkTitles?: Record<string, string>;
	defaultTopicId?: string;
	onClose(): void;
	onSaved(question: QuestionRecord): void;
}

export function QuestionEditor({ question, topics, linkTitles, defaultTopicId, onClose, onSaved }: QuestionEditorProps) {
	const headingId = useId();
	const [draft, setDraft] = useState<EditorDraft>(() => draftOf(question, defaultTopicId));
	const [preview, setPreview] = useState(false);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [localTopics, setLocalTopics] = useState(topics);
	const [titles, setTitles] = useState<Record<string, string>>(linkTitles ?? {});
	useEffect(() => setLocalTopics(topics), [topics]);
	const set = (patch: Partial<EditorDraft>) => setDraft((prev) => ({ ...prev, ...patch }));

	const save = async () => {
		setSaving(true);
		setError(null);
		try {
			const body = bodyOf(draft);
			const result = question ? await updateQuestionApi(question.id, body) : await createQuestionApi({ ...body, origin: "manual" });
			onSaved(result.question);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not save the question.");
		} finally {
			setSaving(false);
		}
	};

	return (
		<HostDialog
			open
			onClose={() => {
				if (saving) return "blocked";
				onClose();
				return "closed";
			}}
			aria-labelledby={headingId}
			backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80", "data-testid": "question-editor-backdrop" }}
			frame={<div data-testid="question-editor" onClick={(event) => event.stopPropagation()} className="mx-4 flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xl" />}
		>
			<div className="flex items-center gap-3 border-b border-border px-5 py-3">
				<h2 id={headingId} className="text-sm font-semibold">{question ? "Edit question" : "New question"}</h2>
				<div className="flex-1" />
				<Button size="icon-sm" variant="ghost" aria-label="Close" onClick={onClose}><XIcon className="size-4" /></Button>
			</div>
			<div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-5 py-4">
				<Field label="Type">
					<div className="flex gap-1.5" role="radiogroup" aria-label="Type">
						{(["mcq", "tf", "open"] as const).map((kind) => (
							<Chip key={kind} active={draft.kind === kind} onClick={() => set({ kind })} testId={`editor-kind-${kind}`}>{KIND_LABEL[kind]}</Chip>
						))}
					</div>
				</Field>

				<Field label="Statement" hint="Markdown, with $math$ and code.">
					<div className="flex flex-col gap-2">
						<div className="flex gap-1.5">
							<Chip active={!preview} onClick={() => setPreview(false)}>Write</Chip>
							<Chip active={preview} onClick={() => setPreview(true)}>Preview</Chip>
						</div>
						{preview ? (
							<div data-lh-i18n="off" className="min-h-24 rounded-md border border-border px-3 py-2">
								{draft.stem.trim() ? <HostMarkdown text={draft.stem} /> : <span className="text-sm text-muted-foreground">Nothing to preview.</span>}
							</div>
						) : (
							<Textarea data-testid="editor-stem" value={draft.stem} onChange={(event) => set({ stem: event.target.value })} rows={6} className="font-mono text-sm" />
						)}
					</div>
				</Field>

				{draft.kind === "mcq" && <OptionsEditor options={draft.options} onChange={(options) => set({ options })} />}

				{draft.kind === "tf" && (
					<Field label="Answer key">
						<div className="flex flex-col gap-2">
							<div className="flex gap-1.5" role="radiogroup" aria-label="Answer key">
								<Chip active={draft.tfAnswer === true} onClick={() => set({ tfAnswer: true })} testId="editor-tf-true">True</Chip>
								<Chip active={draft.tfAnswer === false} onClick={() => set({ tfAnswer: false })} testId="editor-tf-false">False</Chip>
							</div>
							<Textarea value={draft.tfExplanation} onChange={(event) => set({ tfExplanation: event.target.value })} rows={2} placeholder="Why (shown after the answer)." className="text-sm" />
							<MissClassSelect value={draft.tfMissClass} onChange={(tfMissClass) => set({ tfMissClass })} label="A wrong verdict usually means" />
						</div>
					</Field>
				)}

				{draft.kind === "open" && (
					<>
						<Field label="Final answer" hint="One line the learner compares against.">
							<Textarea value={draft.answer} onChange={(event) => set({ answer: event.target.value })} rows={2} className="font-mono text-sm" />
						</Field>
						<StepsEditor steps={draft.steps} onChange={(steps) => set({ steps })} />
					</>
				)}

				<Field label={`Hints (up to ${QUESTION_HINTS_MAX})`} hint="Least revealing first.">
					<div className="flex flex-col gap-2">
						{draft.hints.map((hint, index) => (
							<div key={index} className="flex items-start gap-2">
								<span className="mt-2 w-12 shrink-0 text-xs text-muted-foreground">Hint {index + 1}</span>
								<Textarea value={hint} rows={2} className="text-sm" onChange={(event) => set({ hints: draft.hints.map((item, position) => (position === index ? event.target.value : item)) })} />
								<Button size="icon-sm" variant="ghost" aria-label="Remove the hint" onClick={() => set({ hints: draft.hints.filter((_, position) => position !== index) })}><Trash2Icon className="size-4" /></Button>
							</div>
						))}
						{draft.hints.length < QUESTION_HINTS_MAX && (
							<Button size="sm" variant="ghost" className="self-start" onClick={() => set({ hints: [...draft.hints, ""] })}><PlusIcon className="size-4" /> Add a hint</Button>
						)}
					</div>
				</Field>

				<Field label={draft.kind === "open" ? "Commented solution" : "Commented answer"} hint="Shown after answering.">
					<Textarea value={draft.commentary} onChange={(event) => set({ commentary: event.target.value })} rows={4} className="text-sm" />
				</Field>

				<div className="grid gap-5 sm:grid-cols-2">
					<Field label="Topic" hint="Its mastery stage moves with every answer.">
						<TopicPicker topics={localTopics} value={draft.topicId} onChange={(topicId) => set({ topicId })} onCreated={(topic) => { setLocalTopics((prev) => [...prev, topic]); set({ topicId: topic.id }); }} />
					</Field>
					<Field label="Rung" hint="How far the question stretches the idea.">
						<select
							value={draft.rung ?? ""}
							onChange={(event) => set({ rung: event.target.value ? Number(event.target.value) : null })}
							className="h-9 rounded-md border border-border bg-background px-2 text-sm"
						>
							<option value="">Not set</option>
							{Array.from({ length: QUESTION_RUNG_MAX - QUESTION_RUNG_MIN + 1 }, (_, i) => i + QUESTION_RUNG_MIN).map((rung) => (
								<option key={rung} value={rung}>{rung} · {RUNG_LABEL[rung]}</option>
							))}
						</select>
					</Field>
				</div>

				{draft.kind === "mcq" && (
					<Field label="Triage item" hint="A quick structure-recognition item for triage sprints: it counts only as light evidence.">
						<select
							value={draft.triage}
							data-testid="editor-triage"
							onChange={(event) => set({ triage: event.target.value as TriageSubtype | "" })}
							className="h-9 rounded-md border border-border bg-background px-2 text-sm sm:max-w-xs"
						>
							<option value="">Not a triage item</option>
							{TRIAGE_SUBTYPES.map((subtype) => (
								<option key={subtype} value={subtype} title={TRIAGE_SUBTYPE_DETAIL[subtype]}>{TRIAGE_SUBTYPE_LABEL[subtype]}</option>
							))}
						</select>
					</Field>
				)}

				<Field label={`Linked ideas (up to ${QUESTION_LINKS_MAX})`} hint="Plan nodes and propositions this question also counts for.">
					<LinkPicker links={draft.links} titles={titles} onChange={(links) => set({ links })} onTitles={(next) => setTitles((prev) => ({ ...prev, ...next }))} />
				</Field>

				<div className="grid gap-5 sm:grid-cols-2">
					<Field label="Difficulty">
						<div className="flex gap-1.5">
							{QUESTION_DIFFICULTIES.map((difficulty) => (
								<Chip key={difficulty} active={draft.difficulty === difficulty} onClick={() => set({ difficulty: draft.difficulty === difficulty ? "" : difficulty })}>{DIFFICULTY_LABEL[difficulty]}</Chip>
							))}
						</div>
					</Field>
					<Field label="Tags" hint="Separated by commas.">
						<Input value={draft.tags} onChange={(event) => set({ tags: event.target.value })} />
					</Field>
				</div>

				<Field label="Reference" hint="Book, exam or list it came from.">
					<div className="grid gap-2 sm:grid-cols-[1fr_6rem_8rem_6rem]">
						<Input value={draft.sourceLabel} onChange={(event) => set({ sourceLabel: event.target.value })} placeholder="Stewart 2.2 #31" />
						<Input value={draft.sourceYear} onChange={(event) => set({ sourceYear: event.target.value })} placeholder="Year" inputMode="numeric" />
						<Input value={draft.sourceBoard} onChange={(event) => set({ sourceBoard: event.target.value })} placeholder="Board" />
						<Input value={draft.sourcePage} onChange={(event) => set({ sourcePage: event.target.value })} placeholder="Page" inputMode="numeric" />
					</div>
				</Field>
			</div>
			<div className="flex items-center gap-3 border-t border-border px-5 py-3">
				{error && <p role="alert" className="min-w-0 flex-1 text-sm text-destructive">{error}</p>}
				<div className="ml-auto flex gap-2">
					<Button variant="ghost" onClick={onClose} disabled={saving}>Cancel</Button>
					<Button onClick={() => void save()} disabled={saving} data-testid="editor-save">{question ? "Save" : "Add question"}</Button>
				</div>
			</div>
		</HostDialog>
	);
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
	return (
		<div className="flex flex-col gap-1.5">
			<div className="flex flex-wrap items-baseline gap-2">
				<span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</span>
				{hint && <span className="text-xs text-muted-foreground/70">{hint}</span>}
			</div>
			{children}
		</div>
	);
}

function Chip({ active, onClick, children, testId }: { active: boolean; onClick(): void; children: React.ReactNode; testId?: string }) {
	return (
		<button
			type="button"
			aria-pressed={active}
			data-testid={testId}
			onClick={onClick}
			className={cn(
				"rounded-full border px-3 py-1 text-xs transition-colors",
				active ? "border-primary bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:text-foreground",
			)}
		>
			{children}
		</button>
	);
}

function MissClassSelect({ value, onChange, label }: { value: MissClass | ""; onChange(next: MissClass | ""): void; label: string }) {
	return (
		<label className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
			{label}
			<select value={value} onChange={(event) => onChange(event.target.value as MissClass | "")} className="h-7 rounded-md border border-border bg-background px-1.5 text-xs text-foreground">
				<option value="">—</option>
				{MISS_CLASSES.map((missClass) => <option key={missClass} value={missClass}>{MISS_LABEL[missClass]}</option>)}
			</select>
		</label>
	);
}

function OptionsEditor({ options, onChange }: { options: OptionDraft[]; onChange(next: OptionDraft[]): void }) {
	const update = (index: number, patch: Partial<OptionDraft>) => onChange(options.map((option, position) => (position === index ? { ...option, ...patch } : option)));
	return (
		<Field label="Options" hint="Mark the right one; explain each so a miss teaches something.">
			<div className="flex flex-col gap-3">
				{options.map((option, index) => (
					<div key={index} className="flex flex-col gap-1.5 rounded-md border border-border px-3 py-2">
						<div className="flex items-start gap-2">
							<button
								type="button"
								role="radio"
								aria-checked={option.correct}
								aria-label={`Option ${OPTION_LETTERS[index]} is right`}
								data-testid="editor-option-correct"
								onClick={() => onChange(options.map((item, position) => ({ ...item, correct: position === index })))}
								className={cn(
									"mt-1.5 flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold",
									option.correct ? "border-[color:var(--lh-success)] bg-[color:var(--lh-success)]/15 text-[color:var(--lh-success)]" : "border-border text-muted-foreground",
								)}
							>
								{OPTION_LETTERS[index]}
							</button>
							<Textarea data-testid="editor-option-text" value={option.text} rows={2} className="text-sm" onChange={(event) => update(index, { text: event.target.value })} />
							<Button size="icon-sm" variant="ghost" aria-label="Remove the option" disabled={options.length <= QUESTION_OPTIONS_MIN} onClick={() => {
								const next = options.filter((_, position) => position !== index);
								if (!next.some((item) => item.correct) && next[0]) next[0] = { ...next[0], correct: true };
								onChange(next);
							}}>
								<Trash2Icon className="size-4" />
							</Button>
						</div>
						<Textarea value={option.explanation} rows={1} className="ml-8 text-sm" placeholder={option.correct ? "Why it is right." : "Why it tempts, and why it fails."} onChange={(event) => update(index, { explanation: event.target.value })} />
						{!option.correct && (
							<div className="ml-8"><MissClassSelect value={option.missClass} onChange={(missClass) => update(index, { missClass })} label="Picking it usually means" /></div>
						)}
					</div>
				))}
				{options.length < QUESTION_OPTIONS_MAX && (
					<Button size="sm" variant="ghost" className="self-start" onClick={() => onChange([...options, blankOption()])}><PlusIcon className="size-4" /> Add an option</Button>
				)}
			</div>
		</Field>
	);
}

function StepsEditor({ steps, onChange }: { steps: Array<{ label: string; detail: string }>; onChange(next: Array<{ label: string; detail: string }>): void }) {
	const move = (index: number, by: number) => {
		const next = [...steps];
		const [item] = next.splice(index, 1);
		next.splice(index + by, 0, item!);
		onChange(next);
	};
	return (
		<Field label="Solution steps" hint="Revealed one at a time.">
			<div className="flex flex-col gap-2">
				{steps.map((step, index) => (
					<div key={index} className="flex items-start gap-2 rounded-md border border-border px-3 py-2">
						<span className="mt-2 w-5 shrink-0 text-xs text-muted-foreground">{index + 1}.</span>
						<div className="flex min-w-0 flex-1 flex-col gap-1.5">
							<Input value={step.label} placeholder="What this step does" onChange={(event) => onChange(steps.map((item, position) => (position === index ? { ...item, label: event.target.value } : item)))} />
							<Textarea value={step.detail} rows={2} className="font-mono text-sm" placeholder="The working" onChange={(event) => onChange(steps.map((item, position) => (position === index ? { ...item, detail: event.target.value } : item)))} />
						</div>
						<div className="flex flex-col">
							<Button size="icon-xs" variant="ghost" aria-label="Move up" disabled={index === 0} onClick={() => move(index, -1)}><ArrowUpIcon /></Button>
							<Button size="icon-xs" variant="ghost" aria-label="Move down" disabled={index === steps.length - 1} onClick={() => move(index, 1)}><ArrowDownIcon /></Button>
							<Button size="icon-xs" variant="ghost" aria-label="Remove the step" onClick={() => onChange(steps.filter((_, position) => position !== index))}><Trash2Icon /></Button>
						</div>
					</div>
				))}
				{steps.length < QUESTION_STEPS_MAX && (
					<Button size="sm" variant="ghost" className="self-start" onClick={() => onChange([...steps, { label: "", detail: "" }])}><PlusIcon className="size-4" /> Add a step</Button>
				)}
			</div>
		</Field>
	);
}

export function TopicPicker({ topics, value, onChange, onCreated }: { topics: QuestionTopic[]; value: string; onChange(id: string): void; onCreated(topic: QuestionTopic): void }) {
	const rows = useMemo(() => flattenTopics(topics), [topics]);
	const [adding, setAdding] = useState(false);
	const [name, setName] = useState("");
	const [error, setError] = useState<string | null>(null);
	const create = async () => {
		setError(null);
		try {
			const { topic } = await createTopicApi({ name, parentId: value || null });
			onCreated(topic);
			setAdding(false);
			setName("");
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not create the topic.");
		}
	};
	return (
		<div className="flex flex-col gap-1.5">
			<select data-testid="editor-topic" value={value} onChange={(event) => onChange(event.target.value)} className="h-9 rounded-md border border-border bg-background px-2 text-sm">
				<option value="">No topic</option>
				{rows.map(({ topic, depth }) => (
					<option key={topic.id} value={topic.id}>{`${"  ".repeat(depth)}${depth ? "› " : ""}${topic.name}`}</option>
				))}
			</select>
			{adding ? (
				<div className="flex gap-1.5">
					<Input autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder={value ? "Subtopic of the selected topic" : "New subject"} onKeyDown={(event) => {
						if (event.key === "Enter") { event.preventDefault(); void create(); }
						if (event.key === "Escape") { event.preventDefault(); setAdding(false); }
					}} />
					<Button size="sm" onClick={() => void create()} disabled={!name.trim()}>Add</Button>
				</div>
			) : (
				<Button size="xs" variant="ghost" className="self-start" onClick={() => setAdding(true)}><PlusIcon /> {value ? "New subtopic" : "New topic"}</Button>
			)}
			{error && <p role="alert" className="text-xs text-destructive">{error}</p>}
		</div>
	);
}

function LinkPicker({ links, titles, onChange, onTitles }: { links: string[]; titles: Record<string, string>; onChange(next: string[]): void; onTitles(next: Record<string, string>): void }) {
	const [query, setQuery] = useState("");
	const [options, setOptions] = useState<MasteryLinkOption[]>([]);
	const [error, setError] = useState<string | null>(null);
	useEffect(() => {
		const q = query.trim();
		if (q.length < 2) {
			setOptions([]);
			return;
		}
		let live = true;
		const id = setTimeout(() => {
			searchLinksApi(q)
				.then((result) => { if (live) { setOptions(result.options); setError(null); } })
				.catch((err) => { if (live) setError(err instanceof Error ? err.message : "Could not search."); });
		}, 200);
		return () => {
			live = false;
			clearTimeout(id);
		};
	}, [query]);
	return (
		<div className="flex flex-col gap-2">
			{links.length > 0 && (
				<div className="flex flex-wrap gap-1.5">
					{links.map((key) => (
						<span key={key} className="flex items-center gap-1 rounded-full border border-border px-2.5 py-0.5 text-xs">
							<span data-lh-i18n="off">{titles[key] ?? key}</span>
							<button type="button" aria-label="Remove the link" onClick={() => onChange(links.filter((item) => item !== key))} className="text-muted-foreground hover:text-foreground"><XIcon className="size-3" /></button>
						</span>
					))}
				</div>
			)}
			{links.length < QUESTION_LINKS_MAX && (
				<Input data-testid="editor-link-search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search plan nodes and propositions…" />
			)}
			{error && <p role="alert" className="text-xs text-destructive">{error}</p>}
			{options.length > 0 && (
				<ul className="max-h-48 overflow-y-auto rounded-md border border-border">
					{options.filter((option) => !links.includes(option.key)).map((option) => (
						<li key={option.key}>
							<button
								type="button"
								className="flex w-full flex-col items-start px-3 py-1.5 text-left text-sm hover:bg-accent"
								onClick={() => {
									onTitles({ [option.key]: option.title });
									onChange([...links, option.key]);
									setQuery("");
									setOptions([]);
								}}
							>
								<span data-lh-i18n="off">{option.title}</span>
								<span className="text-xs text-muted-foreground">
									{option.kind === "plan" ? "Plan node" : "Proposition"}
									{option.context ? <span data-lh-i18n="off"> · {option.context}</span> : null}
								</span>
							</button>
						</li>
					))}
				</ul>
			)}
		</div>
	);
}
