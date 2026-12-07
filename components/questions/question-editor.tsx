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
	ERROR_HUNT_FAULT_CATEGORIES,
	ERROR_HUNT_LINES_MAX,
	ERROR_HUNT_LINES_MIN,
	MISS_CLASSES,
	OPTION_LETTERS,
	QUESTION_DIFFICULTIES,
	QUESTION_HINTS_MAX,
	QUESTION_KINDS,
	QUESTION_LINKS_MAX,
	QUESTION_OPTIONS_MAX,
	QUESTION_OPTIONS_MIN,
	QUESTION_RUNG_MAX,
	QUESTION_RUNG_MIN,
	QUESTION_STEPS_MAX,
	TRIAGE_SUBTYPES,
	type BankQuestionKind,
	type ErrorHuntFaultCategory,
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
import { FAULT_CATEGORY_LABEL } from "./error-hunt-picker";
import { DIFFICULTY_LABEL, KIND_LABEL, MISS_LABEL, RUNG_LABEL, TRIAGE_SUBTYPE_DETAIL, TRIAGE_SUBTYPE_LABEL } from "./labels";
import { flattenTopics } from "./topics";

interface OptionDraft {
	id?: string;
	text: string;
	correct: boolean;
	explanation: string;
	missClass: MissClass | "";
}

interface ErrorHuntEditorDraft {
	claim: string;
	lines: Array<{ id: string; label: string; content: string }>;
	isSolid: boolean;
	firstBreakIndex: number;
	faultCategory: ErrorHuntFaultCategory;
	breakExplanation: string;
	minimalCounterexample: string;
	minimalRepair: string;
	irrecoverableThesis: boolean;
	cleanVersion: string;
	bugSlug: string;
	missClass: MissClass | "";
}

function blankErrorHunt(): ErrorHuntEditorDraft {
	return {
		claim: "",
		lines: [
			{ id: "L1", label: "", content: "" },
			{ id: "L2", label: "", content: "" },
			{ id: "L3", label: "", content: "" },
		],
		isSolid: false,
		firstBreakIndex: 1,
		faultCategory: "silent-hypothesis",
		breakExplanation: "",
		minimalCounterexample: "",
		minimalRepair: "",
		irrecoverableThesis: false,
		cleanVersion: "",
		bugSlug: "",
		missClass: "",
	};
}

interface EditorDraft {
	kind: BankQuestionKind;
	stem: string;
	options: OptionDraft[];
	tfAnswer: boolean | null;
	tfExplanation: string;
	tfMissClass: MissClass | "";
	errorHunt: ErrorHuntEditorDraft;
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
			errorHunt: blankErrorHunt(),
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
		errorHunt: question.errorHunt
			? {
				claim: question.errorHunt.claim,
				lines: question.errorHunt.lines.map((line, i) => ({ id: line.id || `L${i + 1}`, label: line.label ?? "", content: line.content })),
				isSolid: question.errorHunt.isSolid,
				firstBreakIndex: question.errorHunt.firstBreakIndex ?? 0,
				faultCategory: question.errorHunt.faultCategory ?? "silent-hypothesis",
				breakExplanation: question.errorHunt.breakExplanation,
				minimalCounterexample: question.errorHunt.minimalCounterexample ?? "",
				minimalRepair: question.errorHunt.minimalRepair ?? "",
				irrecoverableThesis: question.errorHunt.irrecoverableThesis === true,
				cleanVersion: question.errorHunt.cleanVersion,
				bugSlug: question.errorHunt.bugSlug ?? "",
				missClass: question.errorHunt.missClass ?? "",
			}
			: blankErrorHunt(),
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
		errorHunt: draft.kind === "error_hunt"
			? {
				claim: draft.errorHunt.claim.trim() || draft.stem.trim(),
				lines: draft.errorHunt.lines.map((line, i) => ({
					id: `L${i + 1}`,
					...(line.label.trim() ? { label: line.label.trim() } : {}),
					content: line.content,
				})),
				isSolid: draft.errorHunt.isSolid,
				...(!draft.errorHunt.isSolid ? {
					firstBreakIndex: Math.max(0, Math.min(draft.errorHunt.lines.length - 1, draft.errorHunt.firstBreakIndex)),
					faultCategory: draft.errorHunt.faultCategory,
					...(draft.errorHunt.irrecoverableThesis ? { irrecoverableThesis: true } : {}),
					...(draft.errorHunt.bugSlug.trim() ? { bugSlug: draft.errorHunt.bugSlug.trim().toLowerCase() } : {}),
					...(draft.errorHunt.missClass ? { missClass: draft.errorHunt.missClass } : {}),
				} : {}),
				breakExplanation: draft.errorHunt.breakExplanation,
				...(draft.errorHunt.minimalCounterexample.trim() ? { minimalCounterexample: draft.errorHunt.minimalCounterexample } : {}),
				...(draft.errorHunt.minimalRepair.trim() ? { minimalRepair: draft.errorHunt.minimalRepair } : {}),
				cleanVersion: draft.errorHunt.cleanVersion,
			}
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
					<div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Type">
						{QUESTION_KINDS.map((kind) => (
							<Chip
								key={kind}
								active={draft.kind === kind}
								onClick={() => set({
									kind,
									...(kind === "error_hunt" && (draft.rung === null || draft.rung < 4) ? { rung: 4 } : {}),
								})}
								testId={`editor-kind-${kind}`}
							>
								{KIND_LABEL[kind]}
							</Chip>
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

				{draft.kind === "error_hunt" && (
					<ErrorHuntEditor value={draft.errorHunt} onChange={(errorHunt) => set({ errorHunt })} />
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

function ErrorHuntEditor({ value, onChange }: { value: ErrorHuntEditorDraft; onChange(next: ErrorHuntEditorDraft): void }) {
	const set = (patch: Partial<ErrorHuntEditorDraft>) => onChange({ ...value, ...patch });
	const updateLine = (index: number, patch: Partial<ErrorHuntEditorDraft["lines"][number]>) =>
		set({ lines: value.lines.map((line, i) => (i === index ? { ...line, ...patch } : line)) });
	const addLine = () => {
		if (value.lines.length >= ERROR_HUNT_LINES_MAX) return;
		set({ lines: [...value.lines, { id: `L${value.lines.length + 1}`, label: "", content: "" }] });
	};
	const removeLine = (index: number) => {
		if (value.lines.length <= ERROR_HUNT_LINES_MIN) return;
		const next = value.lines.filter((_, i) => i !== index).map((line, i) => ({ ...line, id: `L${i + 1}` }));
		set({ lines: next, firstBreakIndex: Math.min(value.firstBreakIndex, next.length - 1) });
	};

	return (
		<div data-testid="editor-error-hunt" className="flex flex-col gap-4 rounded-lg border border-border/80 bg-muted/20 p-3.5">
			<Field label="Claim or problem" hint="Defaults to the statement above if left empty.">
				<Input value={value.claim} onChange={(e) => set({ claim: e.target.value })} placeholder="Claim being proved or problem being solved" />
			</Field>
			<Field label={`Solution lines (${ERROR_HUNT_LINES_MIN}–${ERROR_HUNT_LINES_MAX})`} hint="One atomic, checkable move per line.">
				<div className="flex flex-col gap-2">
					{value.lines.map((line, index) => (
						<div key={index} className="flex items-start gap-2 rounded-md border border-border bg-background p-2">
							<span className="mt-2 shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">L{index + 1}</span>
							<div className="flex min-w-0 flex-1 flex-col gap-1.5">
								<Input
									value={line.label}
									onChange={(e) => updateLine(index, { label: e.target.value })}
									placeholder="Optional step label"
									className="h-7 text-xs"
								/>
								<Textarea
									data-testid={`editor-eh-line-${index}`}
									value={line.content}
									onChange={(e) => updateLine(index, { content: e.target.value })}
									rows={2}
									placeholder="Line content (Markdown / $math$ / code)"
									className="font-mono text-xs"
								/>
							</div>
							{value.lines.length > ERROR_HUNT_LINES_MIN && (
								<Button size="icon-sm" variant="ghost" aria-label="Remove line" onClick={() => removeLine(index)}>
									<Trash2Icon className="size-4" />
								</Button>
							)}
						</div>
					))}
					{value.lines.length < ERROR_HUNT_LINES_MAX && (
						<Button size="sm" variant="ghost" className="self-start" onClick={addLine}>
							<PlusIcon className="size-4" /> Add line
						</Button>
					)}
				</div>
			</Field>

			<Field label="Verdict">
				<div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Error hunt verdict">
					<Chip active={!value.isSolid} onClick={() => set({ isSolid: false })} testId="editor-eh-flawed">Contains a break</Chip>
					<Chip active={value.isSolid} onClick={() => set({ isSolid: true })} testId="editor-eh-solid">100% solid solution</Chip>
				</div>
			</Field>

			{!value.isSolid && (
				<div className="grid gap-3 sm:grid-cols-2">
					<Field label="First broken line">
						<select
							data-testid="editor-eh-first-break"
							value={value.firstBreakIndex}
							onChange={(e) => set({ firstBreakIndex: Number(e.target.value) })}
							className="h-9 rounded-md border border-border bg-background px-2 text-sm"
						>
							{value.lines.map((_, i) => <option key={i} value={i}>Line L{i + 1}</option>)}
						</select>
					</Field>
					<Field label="Fault category">
						<select
							data-testid="editor-eh-fault-category"
							value={value.faultCategory}
							onChange={(e) => set({ faultCategory: e.target.value as ErrorHuntFaultCategory })}
							className="h-9 rounded-md border border-border bg-background px-2 text-sm"
						>
							{ERROR_HUNT_FAULT_CATEGORIES.map((category) => (
								<option key={category} value={category}>{FAULT_CATEGORY_LABEL[category]}</option>
							))}
						</select>
					</Field>
				</div>
			)}

			<Field label={value.isSolid ? "Why the solution holds" : "Why that line breaks"}>
				<Textarea
					data-testid="editor-eh-explanation"
					value={value.breakExplanation}
					onChange={(e) => set({ breakExplanation: e.target.value })}
					rows={2}
					className="text-sm"
				/>
			</Field>

			{!value.isSolid && (
				<>
					<div className="grid gap-3 sm:grid-cols-2">
						<Field label="Minimal counterexample (optional)" hint="Required for R5–6 open grading.">
							<Textarea value={value.minimalCounterexample} onChange={(e) => set({ minimalCounterexample: e.target.value })} rows={2} className="text-sm" />
						</Field>
						<Field label="Minimal repair (optional)">
							<Textarea value={value.minimalRepair} onChange={(e) => set({ minimalRepair: e.target.value })} rows={2} className="text-sm" />
						</Field>
					</div>
					<div className="flex flex-wrap items-center gap-4 text-xs">
						<label className="flex items-center gap-1.5 text-muted-foreground">
							<input type="checkbox" checked={value.irrecoverableThesis} onChange={(e) => set({ irrecoverableThesis: e.target.checked })} />
							Thesis is irrecoverable
						</label>
						<label className="flex items-center gap-1.5 text-muted-foreground">
							Bug slug (optional):
							<Input value={value.bugSlug} onChange={(e) => set({ bugSlug: e.target.value })} placeholder="e.g. divide-by-zero" className="h-7 w-44 text-xs" />
						</label>
						<MissClassSelect value={value.missClass} onChange={(missClass) => set({ missClass })} label="Miss class" />
					</div>
				</>
			)}

			<Field label="Clean repaired version" hint="Always shown at the close so the learner leaves with the valid solution.">
				<Textarea
					data-testid="editor-eh-clean-version"
					value={value.cleanVersion}
					onChange={(e) => set({ cleanVersion: e.target.value })}
					rows={3}
					className="font-mono text-sm"
				/>
			</Field>
		</div>
	);
}
