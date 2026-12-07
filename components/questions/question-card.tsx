"use client";
/**
 * One question in a run (fork feature, docs/questions-and-mastery.md): the
 * statement, the answer controls, the hints, the confidence and, once
 * graded, the commented answer key. Controlled: the runner owns the state
 * and the keyboard.
 *
 *  - Multiple choice: click to pick; Shift+click or right-click strikes an
 *    option out (struck options cannot be picked until restored).
 *  - True/false: two buttons.
 *  - Open: a draft, then the solution (answer, steps one at a time,
 *    commentary), then the learner's honest grade.
 *  - Error hunt (fork, Wave 2 — docs/deep-rigor.md): pick the first broken
 *    line and its fault, or declare the solution solid (error-hunt-solver).
 *  - Glossary terms hide their definitions until the question is graded;
 *    each reveal before that is counted with the answer.
 */
import { useCallback, useMemo, useRef, useState } from "react";
import {
	BookmarkIcon,
	CheckIcon,
	CircleHelpIcon,
	DumbbellIcon,
	EyeIcon,
	FlagIcon,
	GalleryVerticalEndIcon,
	ImagePlusIcon,
	Loader2Icon,
	MessageCircleQuestionIcon,
	MessageSquareTextIcon,
	SparklesIcon,
	TriangleAlertIcon,
	XIcon,
} from "lucide-react";
import {
	CONFIDENCE_BANDS,
	MISS_CLASSES,
	OPTION_LETTERS,
	questionEntityKeys,
	type ConfidenceBand,
	type ErrorHuntPick,
	type MasteryStage,
	type MissClass,
	type QuestionAttempt,
	type QuestionOutcome,
	type QuestionRecord,
} from "@/src/core";
import { HostMarkdown } from "@/components/host-markdown";
import { QuestionHints } from "@/components/question-hints";
import { GlossarySurfaceContext, type GlossarySurfaceValue } from "@/components/glossary/glossary-context";
import { useDictationTarget } from "@/components/dictation";
import { uploadImageFile } from "@/components/attachments/use-composer-images";
import { attachmentUrl } from "@/components/attachments/composer-images";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { AutopsyInput, QuestionAnswerTransition } from "./api";
import { HypercorrectionAutopsyCard } from "./hypercorrection-autopsy";
import { ErrorHuntSolver, errorHuntNextStep } from "./error-hunt-solver";
import {
	CATEGORY_LABEL,
	CONFIDENCE_LABEL,
	DIFFICULTY_LABEL,
	KIND_LABEL,
	MISS_LABEL,
	OUTCOME_LABEL,
	RUNG_LABEL,
	STAGE_LABEL,
	WILD_KIND_LABEL,
} from "./labels";
import type { ChallengeCategory } from "@/src/core";

/** What the learner has done with the question so far. */
export interface CardState {
	optionId?: string;
	tf?: boolean;
	text: string;
	dontKnow: boolean;
	eliminated: string[];
	confidence?: ConfidenceBand;
	hintsRevealed: number;
	glossaryReveals: number;
	/** Learner chose to reveal the hidden topic during a blind mixed-context run. */
	topicRevealed?: boolean;
	/** Open questions: the solution is showing (the grade comes next). */
	solutionShown: boolean;
	stepsShown: number;
	selfGrade?: { outcome: QuestionOutcome; missClass?: MissClass };
	/** Open questions: optional attached images of handwritten/notebook work. */
	attachments?: string[];
	/** Fork, Wave 2: an error hunt's pick and, from rung 5, its prose. */
	huntPick?: ErrorHuntPick;
	huntCounterexample?: string;
	huntRepair?: string;
}

export function emptyCardState(): CardState {
	return { text: "", dontKnow: false, eliminated: [], hintsRevealed: 0, glossaryReveals: 0, solutionShown: false, stepsShown: 0 };
}

/** Whether the card holds an answer to send. */
export function cardHasAnswer(question: QuestionRecord, state: CardState): boolean {
	if (state.dontKnow) return true;
	if (question.kind === "mcq") return Boolean(state.optionId);
	if (question.kind === "tf") return state.tf !== undefined;
	if (question.kind === "error_hunt") {
		const step = errorHuntNextStep(question, state);
		return step === "submit" || (step === "compare" && state.solutionShown && Boolean(state.selfGrade));
	}
	return state.solutionShown ? Boolean(state.selfGrade) : false;
}

export interface QuestionCardProps {
	question: QuestionRecord;
	state: CardState;
	onChange(patch: Partial<CardState>): void;
	/** Graded: the answer key shows. */
	attempt?: QuestionAttempt;
	/** An exam before its end: no solutions, answers stay changeable. */
	examPending: boolean;
	/** Hide topic/reason metadata until answered so mixed-context runs stay blind. */
	blindContext?: boolean;
	requireConfidence: boolean;
	glossary: GlossarySurfaceValue | null;
	topicPath?: string[];
	reason?: { title: string; category: ChallengeCategory };
	transitions?: QuestionAnswerTransition[];
	busy?: boolean;
	error?: string | null;
	onSubmit(): void;
	onDontKnow(): void;
	onSaveNote(note: string): Promise<void>;
	onToggleFlag(): void;
	onMissClass?(missClass: MissClass | null): void;
	/** M3 escalations (optional so render tests stay lean). */
	aiGrading?: boolean;
	onAiGrade?(): void;
	onOverrideGrade?(grade: { outcome: QuestionOutcome; missClass?: MissClass }): void;
	sideChatOpen?: boolean;
	onToggleSideChat?(): void;
	ankiEnabled?: boolean;
	ankiStatus?: "queued" | "sent" | "failed" | "removed";
	ankiBusy?: boolean;
	onSendToAnki?(): void;
	practiceBusy?: boolean;
	onStartPractice?(): void;
	/** Sure and wrong: save the autopsy (mastery/bugs.ts); null clears it. */
	onSaveAutopsy?(autopsy: AutopsyInput | null): Promise<void>;
	/** The learner's known bugs, for the autopsy's chips. */
	bugSlugs?: readonly string[];
	/** Titles of mastery keys (the autopsy's saved confusion). */
	keyTitles?: Readonly<Record<string, string>>;
	/** Fork, Wave 2: the question's entity stage (an error hunt's "familiar first" note). */
	stage?: MasteryStage;
}

export function QuestionCard(props: QuestionCardProps) {
	const { question, state, onChange, attempt, examPending, glossary } = props;
	const graded = Boolean(attempt);
	// Definitions stay hidden until the question is graded; a reveal before
	// then is assistance, counted with the answer.
	const surface = useMemo<GlossarySurfaceValue | null>(() => {
		if (!glossary) return null;
		return {
			...glossary,
			spoilerGuard: !graded,
			onLookup: (entryId, revealed) => {
				glossary.onLookup?.(entryId, revealed);
				if (revealed && !graded) onChange({ glossaryReveals: state.glossaryReveals + 1 });
			},
		};
	}, [glossary, graded, onChange, state.glossaryReveals]);

	const body = (
		<article data-testid="question-card" data-question-id={question.id} className="flex flex-col gap-4">
			<QuestionMeta
				question={question}
				topicPath={props.topicPath}
				reason={props.reason}
				graded={graded}
				blind={Boolean(props.blindContext && !graded && !state.topicRevealed)}
				topicRevealed={Boolean(state.topicRevealed || attempt?.topicRevealed)}
				onRevealTopic={() => onChange({ topicRevealed: true })}
			/>
			<div data-lh-i18n="off" className="text-[length:var(--lh-prose-size,1rem)]">
				<HostMarkdown text={question.stem} />
			</div>
			{question.kind === "mcq" && <McqOptions {...props} />}
			{question.kind === "tf" && <TrueFalse {...props} />}
			{question.kind === "open" && <OpenAnswer {...props} />}
			{question.kind === "error_hunt" && (
				<ErrorHuntSolver question={question} state={state} onChange={onChange} attempt={attempt} examPending={examPending} stage={props.stage} />
			)}
			{question.kind === "error_hunt" && state.solutionShown && !attempt && (
				<SelfGrade value={state.selfGrade} onChange={(selfGrade) => onChange({ selfGrade })} />
			)}
			{!graded && question.hints.length > 0 && (
				<QuestionHints
					items={question.hints}
					revealed={state.hintsRevealed}
					onReveal={() => onChange({ hintsRevealed: Math.min(question.hints.length, state.hintsRevealed + 1) })}
					testId="bank-hints"
				/>
			)}
			{!graded && !((question.kind === "open" || question.kind === "error_hunt") && state.solutionShown) && (
				<ConfidenceRow value={state.confidence} required={props.requireConfidence} onChange={(confidence) => onChange({ confidence })} />
			)}
			{!graded && <AnswerActions {...props} />}
			{props.error && <p role="alert" className="text-sm text-destructive">{props.error}</p>}
			{attempt && <AnswerReview {...props} attempt={attempt} />}
			{graded || !examPending ? null : (
				<p className="text-xs text-muted-foreground">Answers are graded when you finish the exam.</p>
			)}
		</article>
	);
	return surface ? <GlossarySurfaceContext.Provider value={surface}>{body}</GlossarySurfaceContext.Provider> : body;
}

function QuestionMeta({
	question,
	topicPath,
	reason,
	graded,
	blind,
	topicRevealed,
	onRevealTopic,
}: Pick<QuestionCardProps, "question" | "topicPath" | "reason"> & {
	graded: boolean;
	blind: boolean;
	topicRevealed: boolean;
	onRevealTopic(): void;
}) {
	const items: string[] = [KIND_LABEL[question.kind]];
	if (question.rung) items.push(`Rung ${question.rung} · ${RUNG_LABEL[question.rung] ?? ""}`);
	if (question.difficulty) items.push(DIFFICULTY_LABEL[question.difficulty]);
	const hasHiddenContext = Boolean((topicPath && topicPath.length > 0) || reason);
	return (
		<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
			{blind && hasHiddenContext ? (
				<span data-testid="blind-context-pill" className="inline-flex items-center gap-1.5 rounded-full border border-dashed border-border px-2 py-0.5">
					<span>Topic hidden</span>
					<button
						type="button"
						data-testid="reveal-topic-btn"
						onClick={onRevealTopic}
						title="Revealing the topic before answering counts as an in-context hint."
						className="inline-flex items-center gap-1 font-medium text-foreground/80 underline-offset-2 hover:text-foreground hover:underline"
					>
						<EyeIcon aria-hidden className="size-3" /> Reveal topic
					</button>
				</span>
			) : (
				<>
					{topicPath && topicPath.length > 0 && (
						<span data-lh-i18n="off" className="font-medium text-foreground/80">{topicPath.join(" › ")}</span>
					)}
				</>
			)}
			{items.map((item) => <span key={item}>{item}</span>)}
			{question.source && (
				<span data-lh-i18n="off" className="flex items-center gap-1">
					<BookmarkIcon aria-hidden className="size-3" />
					{question.source.label}
					{question.source.year ? ` · ${question.source.year}` : ""}
					{question.source.board ? ` · ${question.source.board}` : ""}
				</span>
			)}
			{!blind && reason && (
				<span className="rounded-full border border-border px-2 py-0.5">
					{CATEGORY_LABEL[reason.category]}: <span data-lh-i18n="off">{reason.title}</span>
				</span>
			)}
			{topicRevealed && (
				<span className="rounded-full border border-[color:var(--lh-warning)]/50 px-2 py-0.5 text-[color:var(--lh-warning)]">
					Topic revealed
				</span>
			)}
			{question.wildKind && (
				<span
					data-testid="question-card-wild-badge"
					className="rounded-full border border-[color:var(--lh-warning)]/40 px-2 py-0.5 text-[color:var(--lh-warning)]"
				>
					{graded ? `Wild · ${WILD_KIND_LABEL[question.wildKind]}` : "Wild Mode"}
				</span>
			)}
			{question.variantOf && (
				<span className="rounded-full border border-border px-2 py-0.5 text-muted-foreground">
					Anti-rote variant
				</span>
			)}
			{question.flagged && (
				<span className="flex items-center gap-1 text-[color:var(--lh-warning)]">
					<FlagIcon aria-hidden className="size-3" /> Flagged
				</span>
			)}
		</div>
	);
}

// ─── multiple choice ─────────────────────────────────────────────────────────

function McqOptions({ question, state, onChange, attempt }: QuestionCardProps) {
	const options = question.options ?? [];
	const chosen = attempt?.answer.kind === "mcq" ? attempt.answer.optionId : state.optionId;
	const toggleStrike = (optionId: string) => {
		const struck = state.eliminated.includes(optionId);
		onChange({
			eliminated: struck ? state.eliminated.filter((id) => id !== optionId) : [...state.eliminated, optionId],
			...(!struck && state.optionId === optionId ? { optionId: undefined } : {}),
		});
	};
	return (
		<div role="radiogroup" aria-label="Options" className="flex flex-col gap-2">
			{options.map((option, index) => {
				const struck = state.eliminated.includes(option.id);
				const selected = chosen === option.id;
				const showKey = Boolean(attempt);
				return (
					<div key={option.id} className="flex flex-col gap-1">
						<button
							type="button"
							role="radio"
							aria-checked={selected}
							data-testid="question-option"
							data-option-id={option.id}
							disabled={Boolean(attempt)}
							onClick={(event) => {
								if (event.shiftKey) return toggleStrike(option.id);
								if (struck) return;
								onChange({ optionId: option.id, dontKnow: false });
							}}
							onContextMenu={(event) => {
								if (attempt) return;
								event.preventDefault();
								toggleStrike(option.id);
							}}
							className={cn(
								"flex w-full items-start gap-3 rounded-md border px-3 py-2 text-left transition-colors disabled:cursor-default",
								!attempt && "hover:border-foreground/40",
								selected && !showKey && "border-primary bg-primary/10",
								showKey && option.correct && "border-[color:var(--lh-success)] bg-[color:var(--lh-success)]/10",
								showKey && selected && !option.correct && "border-destructive bg-destructive/10",
								!selected && !(showKey && option.correct) && "border-border",
							)}
						>
							<span
								aria-hidden
								className={cn(
									"mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold",
									selected ? "border-primary text-primary" : "border-border text-muted-foreground",
									showKey && option.correct && "border-[color:var(--lh-success)] text-[color:var(--lh-success)]",
									showKey && selected && !option.correct && "border-destructive text-destructive",
								)}
							>
								{OPTION_LETTERS[index]}
							</span>
							<span data-lh-i18n="off" className={cn("min-w-0 flex-1", struck && "text-muted-foreground line-through opacity-60")}>
								<HostMarkdown text={option.text} />
							</span>
							{showKey && option.correct && <CheckIcon aria-label="Right answer" className="mt-1 size-4 shrink-0 text-[color:var(--lh-success)]" />}
							{showKey && selected && !option.correct && <XIcon aria-label="Your answer" className="mt-1 size-4 shrink-0 text-destructive" />}
						</button>
						{showKey && option.explanation && (
							<div className={cn("ml-9 rounded-md bg-muted/40 px-3 py-2 text-sm", option.correct ? "" : "text-muted-foreground")}>
								{!option.correct && option.missClass && (
									<p className="mb-1 text-xs uppercase tracking-wide text-muted-foreground">{MISS_LABEL[option.missClass]}</p>
								)}
								<div data-lh-i18n="off"><HostMarkdown text={option.explanation} /></div>
							</div>
						)}
					</div>
				);
			})}
			{!attempt && (
				<p className="text-xs text-muted-foreground">
					Keys {OPTION_LETTERS[0]}–{OPTION_LETTERS[options.length - 1]} or 1–{options.length} pick an option; Shift+click or right-click strikes one out.
				</p>
			)}
		</div>
	);
}

// ─── true / false ────────────────────────────────────────────────────────────

function TrueFalse({ question, state, onChange, attempt }: QuestionCardProps) {
	const chosen = attempt?.answer.kind === "tf" ? attempt.answer.value : state.tf;
	const answer = question.tf?.answer;
	const choice = (value: boolean, label: string, key: string) => {
		const selected = chosen === value;
		const right = Boolean(attempt) && answer === value;
		return (
			<button
				type="button"
				role="radio"
				aria-checked={selected}
				data-testid={value ? "question-true" : "question-false"}
				disabled={Boolean(attempt)}
				onClick={() => onChange({ tf: value, dontKnow: false })}
				className={cn(
					"flex flex-1 items-center justify-center gap-2 rounded-md border px-4 py-2.5 text-sm font-medium transition-colors disabled:cursor-default",
					!attempt && "hover:border-foreground/40",
					selected && !attempt && "border-primary bg-primary/10",
					right && "border-[color:var(--lh-success)] bg-[color:var(--lh-success)]/10",
					attempt && selected && !right && "border-destructive bg-destructive/10",
					!selected && !right && "border-border",
				)}
			>
				{label}
				{!attempt && <kbd className="rounded border border-border px-1 text-[10px] text-muted-foreground">{key}</kbd>}
			</button>
		);
	};
	return (
		<div className="flex flex-col gap-2">
			<div role="radiogroup" aria-label="True or false" className="flex gap-2">
				{choice(true, "True", "C")}
				{choice(false, "False", "E")}
			</div>
			{attempt && question.tf?.explanation && (
				<div data-lh-i18n="off" className="rounded-md bg-muted/40 px-3 py-2 text-sm">
					<HostMarkdown text={question.tf.explanation} />
				</div>
			)}
		</div>
	);
}

// ─── open ────────────────────────────────────────────────────────────────────

function OpenAnswer({ question, state, onChange, attempt, examPending }: QuestionCardProps) {
	const [uploadingImage, setUploadingImage] = useState(false);
	const [uploadError, setUploadError] = useState<string | null>(null);
	const fileInputRef = useRef<HTMLInputElement>(null);
	const append = useCallback((text: string) => {
		onChange({ text: state.text ? `${state.text.replace(/\s+$/, "")}\n${text}` : text });
	}, [onChange, state.text]);
	// Dictation and the notebook's "send" land in the draft.
	useDictationTarget(append, !attempt && !state.solutionShown);
	const written = attempt?.answer.kind === "open" ? attempt.answer.text : state.text;
	const attachments = attempt?.attachments ?? state.attachments ?? [];
	const steps = question.steps ?? [];
	const showSolution = Boolean(attempt) || state.solutionShown;

	const attachFiles = async (files: FileList | null) => {
		if (!files || files.length === 0) return;
		setUploadingImage(true);
		setUploadError(null);
		try {
			const added: string[] = [];
			for (const file of Array.from(files).slice(0, Math.max(0, 6 - (state.attachments?.length ?? 0)))) {
				if (!file.type.startsWith("image/")) continue;
				added.push(await uploadImageFile(file));
			}
			if (added.length > 0) onChange({ attachments: [...(state.attachments ?? []), ...added] });
		} catch (err) {
			setUploadError(err instanceof Error ? err.message : "Could not attach image.");
		} finally {
			setUploadingImage(false);
		}
	};

	return (
		<div className="flex flex-col gap-3">
			{attempt || state.solutionShown ? (
				written || attachments.length > 0 ? (
					<div className="rounded-md border border-border px-3 py-2">
						<p className="mb-1 text-xs uppercase tracking-wide text-muted-foreground">Your answer</p>
						{written && <div data-lh-i18n="off" className="whitespace-pre-wrap text-sm">{written}</div>}
						{attachments.length > 0 && (
							<div className="mt-2 flex flex-wrap gap-2">
								{attachments.map((name) => (
									// eslint-disable-next-line @next/next/no-img-element
									<img key={name} src={attachmentUrl(name)} alt="Attached work" className="max-h-28 rounded border border-border object-contain" />
								))}
							</div>
						)}
					</div>
				) : (
					<p className="text-xs text-muted-foreground">You did not write an answer.</p>
				)
			) : (
				<div className="flex flex-col gap-2">
					<Textarea
						data-testid="open-answer"
						value={state.text}
						onChange={(event) => onChange({ text: event.target.value })}
						placeholder="Work it out here (or in the notebook), then compare with the solution or grade with AI."
						rows={6}
						className="font-mono text-sm"
					/>
					<div className="flex flex-wrap items-center gap-2">
						<input
							ref={fileInputRef}
							type="file"
							accept="image/*"
							multiple
							className="hidden"
							onChange={(e) => {
								void attachFiles(e.target.files);
								e.target.value = "";
							}}
						/>
						<Button size="xs" variant="ghost" disabled={uploadingImage || attachments.length >= 6} onClick={() => fileInputRef.current?.click()}>
							{uploadingImage ? <Loader2Icon aria-hidden className="size-3.5 animate-spin" /> : <ImagePlusIcon aria-hidden className="size-3.5" />}
							Attach photo of work
						</Button>
						{uploadError && <span role="alert" className="text-xs text-destructive">{uploadError}</span>}
					</div>
					{attachments.length > 0 && (
						<div className="flex flex-wrap gap-2">
							{attachments.map((name) => (
								<div key={name} className="relative">
									{/* eslint-disable-next-line @next/next/no-img-element */}
									<img src={attachmentUrl(name)} alt="Attached work" className="h-16 rounded border border-border object-cover" />
									<button
										type="button"
										aria-label="Remove image"
										onClick={() => onChange({ attachments: attachments.filter((n) => n !== name) })}
										className="absolute -right-1.5 -top-1.5 flex size-4 items-center justify-center rounded-full border border-border bg-card text-muted-foreground hover:text-foreground"
									>
										<XIcon className="size-2.5" />
									</button>
								</div>
							))}
						</div>
					)}
				</div>
			)}
			{showSolution && !examPending && (
				<div data-testid="open-solution" className="flex flex-col gap-3 rounded-md border border-border bg-muted/20 px-3 py-3">
					{question.answer && (
						<div>
							<p className="mb-1 text-xs uppercase tracking-wide text-muted-foreground">Final answer</p>
							<div data-lh-i18n="off"><HostMarkdown text={question.answer} /></div>
						</div>
					)}
					{steps.length > 0 && (
						<StepsReveal
							steps={steps}
							shown={attempt ? steps.length : state.stepsShown}
							onShow={(stepsShown) => onChange({ stepsShown })}
							locked={Boolean(attempt)}
						/>
					)}
					{question.commentary && !attempt && (
						<details>
							<summary className="cursor-pointer text-xs uppercase tracking-wide text-muted-foreground">Commented solution</summary>
							<div data-lh-i18n="off" className="mt-2"><HostMarkdown text={question.commentary} /></div>
						</details>
					)}
				</div>
			)}
			{state.solutionShown && !attempt && <SelfGrade value={state.selfGrade} onChange={(selfGrade) => onChange({ selfGrade })} />}
		</div>
	);
}

function StepsReveal({ steps, shown, onShow, locked }: { steps: Array<{ label: string; detail: string }>; shown: number; onShow(next: number): void; locked: boolean }) {
	const open = Math.min(shown, steps.length);
	return (
		<div className="flex flex-col gap-2">
			<p className="text-xs uppercase tracking-wide text-muted-foreground">
				Solution steps · {open}/{steps.length}
			</p>
			<ol data-lh-i18n="off" className="flex flex-col gap-2">
				{steps.slice(0, open).map((step, index) => (
					<li key={index} data-testid="solution-step" className="flex gap-3">
						<span aria-hidden className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border border-border text-[10px]">{index + 1}</span>
						<div className="min-w-0 flex-1">
							<div className="font-medium"><HostMarkdown text={step.label} /></div>
							<HostMarkdown text={step.detail} />
						</div>
					</li>
				))}
			</ol>
			{!locked && open < steps.length && (
				<div className="flex flex-wrap items-center gap-2">
					<span className="text-xs text-muted-foreground">Try the next step before revealing it.</span>
					<Button size="sm" variant="outline" data-testid="next-step" onClick={() => onShow(open + 1)}>Next step</Button>
					<Button size="sm" variant="ghost" onClick={() => onShow(steps.length)}>Show all</Button>
				</div>
			)}
		</div>
	);
}

function SelfGrade({ value, onChange }: { value?: { outcome: QuestionOutcome; missClass?: MissClass }; onChange(next: { outcome: QuestionOutcome; missClass?: MissClass }): void }) {
	return (
		<div data-testid="self-grade" className="flex flex-col gap-2 rounded-md border border-border px-3 py-2.5">
			<p className="text-sm font-medium">How did your answer compare?</p>
			<div className="flex flex-wrap gap-2">
				{(["correct", "partial", "incorrect"] as const).map((outcome) => (
					<Button
						key={outcome}
						size="sm"
						variant={value?.outcome === outcome ? "default" : "outline"}
						data-testid={`self-grade-${outcome}`}
						onClick={() => onChange({ outcome, ...(outcome !== "correct" && value?.missClass ? { missClass: value.missClass } : {}) })}
					>
						{OUTCOME_LABEL[outcome]}
					</Button>
				))}
			</div>
			{value && value.outcome !== "correct" && (
				<MissClassPicker value={value.missClass} onChange={(missClass) => onChange({ outcome: value.outcome, ...(missClass ? { missClass } : {}) })} />
			)}
			<p className="text-xs text-muted-foreground">Be strict: the grade decides what you review next.</p>
		</div>
	);
}

function MissClassPicker({ value, onChange }: { value?: MissClass; onChange(next: MissClass | null): void }) {
	return (
		<div className="flex flex-col gap-1.5">
			<p className="text-xs text-muted-foreground">What went wrong? (optional)</p>
			<div className="flex flex-wrap gap-1.5">
				{MISS_CLASSES.map((missClass) => (
					<button
						key={missClass}
						type="button"
						aria-pressed={value === missClass}
						data-testid={`miss-${missClass}`}
						onClick={() => onChange(value === missClass ? null : missClass)}
						className={cn(
							"rounded-full border px-2.5 py-0.5 text-xs transition-colors",
							value === missClass ? "border-primary bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:text-foreground",
						)}
					>
						{MISS_LABEL[missClass]}
					</button>
				))}
			</div>
		</div>
	);
}

// ─── confidence and actions ─────────────────────────────────────────────────

function ConfidenceRow({ value, required, onChange }: { value?: ConfidenceBand; required: boolean; onChange(next: ConfidenceBand | undefined): void }) {
	return (
		<div className="flex flex-wrap items-center gap-2" data-testid="confidence-row">
			<span className="text-xs text-muted-foreground">How sure are you?{required ? "" : " (optional)"}</span>
			{CONFIDENCE_BANDS.map((band, index) => (
				<button
					key={band}
					type="button"
					aria-pressed={value === band}
					data-testid={`confidence-${band}`}
					onClick={() => onChange(value === band ? undefined : band)}
					className={cn(
						"flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs transition-colors",
						value === band ? "border-primary bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:text-foreground",
					)}
				>
					{CONFIDENCE_LABEL[band]}
					<kbd className="text-[10px] text-muted-foreground">{7 + index}</kbd>
				</button>
			))}
		</div>
	);
}

function AnswerActions({ question, state, onChange, examPending, requireConfidence, busy, onSubmit, onDontKnow, aiGrading, onAiGrade, sideChatOpen, onToggleSideChat }: QuestionCardProps) {
	const needsConfidence = requireConfidence && !state.confidence;
	const isHunt = question.kind === "error_hunt";
	const hasOpenWork = isHunt
		? Boolean(state.huntCounterexample?.trim() || state.huntRepair?.trim())
		: state.text.trim().length > 0 || (state.attachments?.length ?? 0) > 0;
	if (isHunt && !examPending && !state.solutionShown) {
		// Fork, Wave 2: one button grades Acts 1–2a, or opens the reference
		// when they are right at an open rung (error-hunt-solver.tsx).
		const step = errorHuntNextStep(question, state);
		return (
			<div className="flex flex-wrap items-center gap-2">
				<Button
					data-testid="check-hunt"
					disabled={busy || aiGrading || needsConfidence || step === null}
					onClick={() => (step === "compare" ? onChange({ solutionShown: true, stepsShown: 0 }) : onSubmit())}
				>
					Check my pick <kbd className="text-[10px] opacity-70">Enter</kbd>
				</Button>
				<Button variant="ghost" disabled={busy || aiGrading} onClick={onDontKnow} data-testid="dont-know">
					<CircleHelpIcon aria-hidden className="size-4" /> {"I don't know"} <kbd className="text-[10px] text-muted-foreground">0</kbd>
				</Button>
				{onToggleSideChat && (
					<Button variant="ghost" size="sm" aria-pressed={sideChatOpen} onClick={onToggleSideChat}>
						<MessageCircleQuestionIcon aria-hidden className="size-4" /> Ask for a nudge
					</Button>
				)}
				{needsConfidence && <span className="text-xs text-muted-foreground">Say how sure you are first.</span>}
			</div>
		);
	}
	if (question.kind === "open" && !examPending && !state.solutionShown) {
		return (
			<div className="flex flex-wrap items-center gap-2">
				<Button data-testid="show-solution" disabled={busy || aiGrading || needsConfidence} onClick={() => onChange({ solutionShown: true, stepsShown: 0 })}>
					Compare with the solution
				</Button>
				{onAiGrade && (
					<Button
						variant="outline"
						data-testid="ai-grade-open"
						disabled={busy || aiGrading || needsConfidence || !hasOpenWork}
						onClick={onAiGrade}
						title="Ask AI to evaluate your written answer or attached photo against the reference solution."
					>
						{aiGrading ? <Loader2Icon aria-hidden className="size-4 animate-spin" /> : <SparklesIcon aria-hidden className="size-4" />}
						{aiGrading ? "Grading…" : "Grade with AI"}
					</Button>
				)}
				<Button variant="ghost" disabled={busy || aiGrading} onClick={onDontKnow} data-testid="dont-know">
					<CircleHelpIcon aria-hidden className="size-4" /> {"I don't know"} <kbd className="text-[10px] text-muted-foreground">0</kbd>
				</Button>
				{onToggleSideChat && (
					<Button variant="ghost" size="sm" aria-pressed={sideChatOpen} onClick={onToggleSideChat}>
						<MessageCircleQuestionIcon aria-hidden className="size-4" /> Ask for a nudge
					</Button>
				)}
				{needsConfidence && <span className="text-xs text-muted-foreground">Say how sure you are first.</span>}
			</div>
		);
	}
	const ready = cardHasAnswer(question, state)
		|| (question.kind === "open" && examPending && state.text.trim().length > 0)
		|| (isHunt && examPending && errorHuntNextStep(question, state) !== null);
	return (
		<div className="flex flex-wrap items-center gap-2">
			<Button data-testid="confirm-answer" disabled={busy || aiGrading || !ready || (needsConfidence && !state.dontKnow)} onClick={onSubmit}>
				{examPending ? "Save answer" : "Confirm"} <kbd className="text-[10px] opacity-70">Enter</kbd>
			</Button>
			{(question.kind === "open" || isHunt) && !examPending && onAiGrade && hasOpenWork && (
				<Button variant="outline" data-testid="ai-grade-open" disabled={busy || aiGrading || needsConfidence} onClick={onAiGrade}>
					{aiGrading ? <Loader2Icon aria-hidden className="size-4 animate-spin" /> : <SparklesIcon aria-hidden className="size-4" />}
					{aiGrading ? "Grading…" : "Grade with AI"}
				</Button>
			)}
			{!((question.kind === "open" || isHunt) && state.solutionShown) && (
				<Button variant="ghost" disabled={busy || aiGrading} onClick={onDontKnow} data-testid="dont-know">
					<CircleHelpIcon aria-hidden className="size-4" /> {"I don't know"} <kbd className="text-[10px] text-muted-foreground">0</kbd>
				</Button>
			)}
			{!examPending && onToggleSideChat && (
				<Button variant="ghost" size="sm" aria-pressed={sideChatOpen} onClick={onToggleSideChat}>
					<MessageCircleQuestionIcon aria-hidden className="size-4" /> Ask for a nudge
				</Button>
			)}
			{needsConfidence && <span className="text-xs text-muted-foreground">Say how sure you are first.</span>}
		</div>
	);
}

// ─── the answer key ──────────────────────────────────────────────────────────

function AnswerReview({
	question,
	attempt,
	transitions,
	onSaveNote,
	onToggleFlag,
	onMissClass,
	onOverrideGrade,
	sideChatOpen,
	onToggleSideChat,
	ankiEnabled,
	ankiStatus,
	ankiBusy,
	onSendToAnki,
	practiceBusy,
	onStartPractice,
	onSaveAutopsy,
	bugSlugs,
	keyTitles,
}: QuestionCardProps & { attempt: QuestionAttempt }) {
	const outcome = attempt.outcome;
	const overconfident = outcome === "incorrect" && attempt.confidence === "certain";
	const lucky = outcome === "correct" && attempt.confidence === "guess";
	const [overriding, setOverriding] = useState(false);
	return (
		<section data-testid="answer-review" className="flex flex-col gap-3 border-t border-border pt-3">
			<div className="flex flex-wrap items-center gap-2">
				<span
					data-testid="answer-outcome"
					className={cn(
						"rounded-full px-2.5 py-0.5 text-sm font-medium",
						outcome === "correct" && "bg-[color:var(--lh-success)]/15 text-[color:var(--lh-success)]",
						outcome === "partial" && "bg-[color:var(--lh-warning)]/15 text-[color:var(--lh-warning)]",
						outcome === "incorrect" && "bg-destructive/15 text-destructive",
					)}
				>
					{attempt.answer.kind === "dontKnow" ? "Didn't know" : OUTCOME_LABEL[outcome]}
				</span>
				{attempt.gradedBy === "ai" && <span className="text-xs text-muted-foreground">Graded by AI</span>}
				{attempt.confidence && <span className="text-xs text-muted-foreground">You said: {CONFIDENCE_LABEL[attempt.confidence]}</span>}
				{attempt.hintsRevealed > 0 && <span className="text-xs text-muted-foreground">{attempt.hintsRevealed} of {attempt.hintsTotal} hints</span>}
				{(attempt.gradedBy === "ai" || attempt.gradedBy === "self") && onOverrideGrade && (
					<button
						type="button"
						onClick={() => setOverriding((v) => !v)}
						className="text-xs text-muted-foreground underline hover:text-foreground"
					>
						{overriding ? "Cancel override" : "Override grade"}
					</button>
				)}
			</div>
			{attempt.aiFeedback && (
				<div data-testid="ai-grade-feedback" className="flex flex-col gap-1.5 rounded-md border border-border bg-muted/30 px-3.5 py-2.5 text-sm">
					<p className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
						<SparklesIcon aria-hidden className="size-3.5" /> AI feedback
					</p>
					<div data-lh-i18n="off"><HostMarkdown text={attempt.aiFeedback.summary} /></div>
					{attempt.aiFeedback.firstBreak && (
						<p className="text-xs text-muted-foreground">
							<span className="font-medium text-foreground">First break:</span> <span data-lh-i18n="off">{attempt.aiFeedback.firstBreak}</span>
						</p>
					)}
					{attempt.aiFeedback.hint && (
						<p className="text-xs text-muted-foreground">
							<span className="font-medium text-foreground">Next nudge:</span> <span data-lh-i18n="off">{attempt.aiFeedback.hint}</span>
						</p>
					)}
				</div>
			)}
			{overriding && onOverrideGrade && (
				<div className="flex flex-wrap items-center gap-2 rounded-md border border-border px-3 py-2 text-xs">
					<span className="text-muted-foreground">Set grade manually:</span>
					{(["correct", "partial", "incorrect"] as const).map((nextOutcome) => (
						<Button
							key={nextOutcome}
							size="xs"
							variant={attempt.outcome === nextOutcome ? "default" : "outline"}
							onClick={() => {
								onOverrideGrade({ outcome: nextOutcome, ...(nextOutcome !== "correct" && attempt.missClass ? { missClass: attempt.missClass } : {}) });
								setOverriding(false);
							}}
						>
							{OUTCOME_LABEL[nextOutcome]}
						</Button>
					))}
				</div>
			)}
			{overconfident && (
				<p className="flex items-center gap-1.5 text-sm text-[color:var(--lh-warning)]">
					<TriangleAlertIcon aria-hidden className="size-4" /> Sure and wrong: this one goes to the top of your review.
				</p>
			)}
			{overconfident && onSaveAutopsy && (
				<HypercorrectionAutopsyCard
					key={attempt.id}
					{...(attempt.autopsy ? { autopsy: attempt.autopsy } : {})}
					{...(bugSlugs ? { bugSlugs } : {})}
					ownKeys={questionEntityKeys(question)}
					{...(keyTitles ? { titles: keyTitles } : {})}
					onSave={onSaveAutopsy}
				/>
			)}
			{lucky && <p className="text-sm text-muted-foreground">Right, but a guess: it counts as a weak answer.</p>}
			{transitions && transitions.length > 0 && <TransitionList transitions={transitions} />}
			{question.kind === "mcq" && !question.options?.some((option) => option.explanation) && !question.commentary && (
				<p className="text-xs text-muted-foreground">This question has no commentary yet.</p>
			)}
			{question.kind !== "open" && question.commentary && (
				<details open={outcome !== "correct"} data-testid="commentary">
					<summary className="cursor-pointer text-xs uppercase tracking-wide text-muted-foreground">Commented answer</summary>
					<div data-lh-i18n="off" className="mt-2"><HostMarkdown text={question.commentary} /></div>
				</details>
			)}
			{question.kind === "open" && question.commentary && (
				<details data-testid="commentary">
					<summary className="cursor-pointer text-xs uppercase tracking-wide text-muted-foreground">Commented solution</summary>
					<div data-lh-i18n="off" className="mt-2"><HostMarkdown text={question.commentary} /></div>
				</details>
			)}
			{outcome !== "correct" && onMissClass && attempt.answer.kind !== "dontKnow" && (
				<MissClassPicker value={attempt.missClass} onChange={onMissClass} />
			)}
			{(onToggleSideChat || (ankiEnabled && onSendToAnki) || onStartPractice) && (
				<div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-2.5">
					{onToggleSideChat && (
						<Button size="sm" variant={sideChatOpen ? "secondary" : "outline"} data-testid="open-side-chat" onClick={onToggleSideChat}>
							<MessageCircleQuestionIcon aria-hidden className="size-4" /> Ask about this question
						</Button>
					)}
					{ankiEnabled && onSendToAnki && (
						<Button size="sm" variant="outline" data-testid="send-question-anki" disabled={ankiBusy || ankiStatus === "sent" || ankiStatus === "queued"} onClick={onSendToAnki}>
							<GalleryVerticalEndIcon aria-hidden className="size-4" />
							{ankiStatus === "sent" ? "In Anki" : ankiStatus === "queued" ? "Queued in Anki" : ankiBusy ? "Sending…" : "Send to Anki"}
						</Button>
					)}
					{onStartPractice && (
						<Button size="sm" variant="outline" data-testid="practice-this-gap" disabled={practiceBusy} onClick={onStartPractice}>
							{practiceBusy ? <Loader2Icon aria-hidden className="size-4 animate-spin" /> : <DumbbellIcon aria-hidden className="size-4" />}
							Practice this gap
						</Button>
					)}
				</div>
			)}
			<NoteAndFlag question={question} onSaveNote={onSaveNote} onToggleFlag={onToggleFlag} />
		</section>
	);
}

export function TransitionList({ transitions }: { transitions: QuestionAnswerTransition[] }) {
	return (
		<ul data-testid="mastery-transitions" className="flex flex-col gap-1">
			{transitions.map((transition, index) => (
				<li key={`${transition.entityKey}-${index}`} className="flex flex-wrap items-center gap-1.5 text-sm">
					<span
						aria-hidden
						className={cn(
							"size-1.5 rounded-full",
							transition.direction === "down" ? "bg-destructive" : "bg-[color:var(--lh-success)]",
						)}
					/>
					<span data-lh-i18n="off" className="font-medium">{transition.title}</span>
					<span className="text-muted-foreground">
						{STAGE_LABEL[transition.from]} → {STAGE_LABEL[transition.to]}
					</span>
				</li>
			))}
		</ul>
	);
}

function NoteAndFlag({ question, onSaveNote, onToggleFlag }: Pick<QuestionCardProps, "question" | "onSaveNote" | "onToggleFlag">) {
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState(question.note ?? "");
	const [saving, setSaving] = useState(false);
	return (
		<div className="flex flex-col gap-2">
			<div className="flex flex-wrap items-center gap-2">
				<Button size="sm" variant="ghost" data-testid="toggle-flag" aria-pressed={question.flagged} onClick={onToggleFlag}>
					<FlagIcon aria-hidden className={cn("size-4", question.flagged && "text-[color:var(--lh-warning)]")} />
					{question.flagged ? "Flagged" : "Flag for review"}
				</Button>
				{!editing && (
					<Button size="sm" variant="ghost" data-testid="edit-note" onClick={() => { setDraft(question.note ?? ""); setEditing(true); }}>
						<MessageSquareTextIcon aria-hidden className="size-4" />
						{question.note ? "Edit my note" : "Add a note"}
					</Button>
				)}
			</div>
			{question.note && !editing && (
				<div data-lh-i18n="off" className="rounded-md border border-dashed border-border px-3 py-2 text-sm">
					<HostMarkdown text={question.note} />
				</div>
			)}
			{editing && (
				<div className="flex flex-col gap-2">
					<Textarea data-testid="note-input" value={draft} onChange={(event) => setDraft(event.target.value)} rows={3} placeholder="What to remember next time." />
					<div className="flex gap-2">
						<Button
							size="sm"
							disabled={saving}
							onClick={async () => {
								setSaving(true);
								try {
									await onSaveNote(draft);
									setEditing(false);
								} finally {
									setSaving(false);
								}
							}}
						>
							Save note
						</Button>
						<Button size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
					</div>
				</div>
			)}
		</div>
	);
}
