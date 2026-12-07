"use client";
/**
 * A run of questions (fork feature, docs/questions-and-mastery.md): a
 * practice drill, an exam, a mastery challenge, a prerequisite check or a
 * triage sprint (a calm pace bar over each triage item). A reconsolidation
 * check asks a confidence for every answer, whatever the setting; a sure-
 * and-wrong answer offers its autopsy (hypercorrection-autopsy.tsx).
 *
 *  - Drill, challenge, prerequisite check: each answer is graded at once and
 *    moves the mastery ledger; the answer key follows.
 *  - Exam: answers are saved, changeable, and graded when the exam ends;
 *    an optional calm timer ends it when time is up.
 *
 * Keys (outside text fields): A–F / 1–6 pick, C / E true or false, 7 / 8 / 9
 * confidence, 0 don't know, H hint, Enter confirm (then next), ← → move.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeftIcon, ArrowRightIcon, EyeIcon, EyeOffIcon, FlagIcon, NotebookPenIcon, SparklesIcon, TimerIcon } from "lucide-react";
import {
	messageAnchorId,
	OPTION_LETTERS,
	type GlossaryResolvedEntry,
	type MissClass,
	type QuestionAnswer,
	type QuestionAttempt,
	type QuestionOutcome,
	type QuestionRecord,
	type QuestionRunDraft,
} from "@/src/core";
import { useServerEvent } from "@/components/server-events";
// Fork, Wave 3 (docs/wave3-synthesis-and-transfer.md): a finished run is a natural boundary.
import { useStudyBoundaryOnEdge } from "@/components/neuro-pacing/boundary";
import { useGlossary, type GlossarySurfaceValue } from "@/components/glossary/glossary-context";
import { NotebookDrawer, type NotebookPeek, type NotebookPeekOptions } from "@/components/notebook/notebook-drawer";
import { useNotebookDock } from "@/components/notebook/use-notebook";
import { SessionStarter } from "@/components/start-session";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
	aiGradeOpenApi,
	answerApi,
	buildPracticeEscalationApi,
	fetchRun,
	finishRunApi,
	regradeApi,
	sendQuestionToAnkiApi,
	updateQuestionApi,
	type AnswerPayload,
	type AutopsyInput,
	type QuestionAnswerTransition,
	type QuestionRunView,
} from "./api";
import { cardHasAnswer, emptyCardState, QuestionCard, type CardState } from "./question-card";
import { errorHuntNextStep } from "./error-hunt-solver";
import { pickErrorHuntLine } from "./error-hunt-picker";
import { GateGapList } from "./gate-gap-list";
import { QuestionSideChat } from "./question-side-chat";
import { RunReport } from "./run-report";
import { KIND_LABEL, MODE_LABEL } from "./labels";
import { TriageRunnerBar } from "./triage-runner-bar";

/** The question bank's notebook: one pseudo-session for every run. */
export const QUESTION_BANK_NOTEBOOK_ID = "question-bank";
/** One visit to a question counts at most this long. */
const VISIT_CAP_MS = 30 * 60_000;

function cardFromDraft(draft: QuestionRunDraft): CardState {
	const state = emptyCardState();
	if (draft.answer.kind === "mcq") state.optionId = draft.answer.optionId;
	if (draft.answer.kind === "tf") state.tf = draft.answer.value;
	if (draft.answer.kind === "open") state.text = draft.answer.text;
	if (draft.answer.kind === "dontKnow") state.dontKnow = true;
	if (draft.answer.kind === "error_hunt") {
		state.huntPick = draft.answer.pick;
		state.huntCounterexample = draft.answer.counterexample ?? "";
		state.huntRepair = draft.answer.repair ?? "";
	}
	return {
		...state,
		...(draft.confidence ? { confidence: draft.confidence } : {}),
		hintsRevealed: draft.hintsRevealed,
		glossaryReveals: draft.glossaryReveals,
		...(draft.topicRevealed ? { topicRevealed: true } : {}),
		eliminated: draft.eliminated ?? [],
	};
}

function answerOf(question: QuestionRecord, state: CardState): QuestionAnswer | null {
	if (state.dontKnow) return { kind: "dontKnow" };
	if (question.kind === "mcq") return state.optionId ? { kind: "mcq", optionId: state.optionId } : null;
	if (question.kind === "tf") return state.tf === undefined ? null : { kind: "tf", value: state.tf };
	if (question.kind === "error_hunt") {
		if (!state.huntPick) return null;
		const counterexample = state.huntCounterexample?.trim();
		const repair = state.huntRepair?.trim();
		return { kind: "error_hunt", pick: state.huntPick, ...(counterexample ? { counterexample } : {}), ...(repair ? { repair } : {}) };
	}
	return { kind: "open", text: state.text };
}

/** Fork, Wave 2: "Check my pick" from the keyboard (error-hunt-solver.tsx). */
function checkHunt(question: QuestionRecord, state: CardState, patchCard: (patch: Partial<CardState>) => void, submit: () => Promise<void>): void {
	const step = errorHuntNextStep(question, state);
	if (step === "compare") patchCard({ solutionShown: true, stepsShown: 0 });
	else if (step === "submit") void submit();
}

function isTyping(target: EventTarget | null): boolean {
	return target instanceof HTMLElement && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable);
}

/** Tell the study timer that the learner is working (it may auto-start). */
function markStudy() {
	window.dispatchEvent(new CustomEvent("lh:study-activity", { detail: { kind: "questions" } }));
}

export function QuestionRunner({
	runId,
	startAt,
	requireConfidence: requireConfidenceSetting,
	ankiEnabled = false,
	onGenerateMissing,
}: {
	runId: string;
	startAt?: string | null;
	requireConfidence: boolean;
	ankiEnabled?: boolean;
	onGenerateMissing?(titles: string[], entityKeys: string[]): void;
}) {
	const router = useRouter();
	const [view, setView] = useState<QuestionRunView | null>(null);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [index, setIndex] = useState(0);
	const [cards, setCards] = useState<Record<string, CardState>>({});
	const [transitions, setTransitions] = useState<Record<string, QuestionAnswerTransition[]>>({});
	const [busy, setBusy] = useState(false);
	const [aiGrading, setAiGrading] = useState(false);
	const [sideChatFor, setSideChatFor] = useState<string | null>(null);
	const [ankiStatusById, setAnkiStatusById] = useState<Record<string, "queued" | "sent" | "failed" | "removed">>({});
	const [ankiBusy, setAnkiBusy] = useState(false);
	const [practiceBusy, setPracticeBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [finishing, setFinishing] = useState(false);
	const [confirmFinish, setConfirmFinish] = useState(false);
	const [timerHidden, setTimerHidden] = useState(false);
	const [now, setNow] = useState(() => Date.now());
	const dirty = useRef(new Set<string>());
	const elapsed = useRef<Record<string, number>>({});
	const shownAt = useRef<{ questionId: string; at: number } | null>(null);
	const rootRef = useRef<HTMLDivElement>(null);
	const scrollRef = useRef<HTMLDivElement>(null);
	const initialized = useRef(false);

	const load = useCallback(async () => {
		try {
			const next = await fetchRun(runId);
			setView(next);
			setLoadError(null);
			return next;
		} catch (err) {
			setLoadError(err instanceof Error ? err.message : "Could not load the run.");
			return null;
		}
	}, [runId]);

	useEffect(() => {
		initialized.current = false;
		void load().then((next) => {
			if (!next || initialized.current) return;
			initialized.current = true;
			const drafts = next.run.drafts ?? {};
			setCards(Object.fromEntries(Object.entries(drafts).map(([questionId, draft]) => [questionId, cardFromDraft(draft)])));
			const start = startAt ? next.questions.findIndex((question) => question.id === startAt) : -1;
			const firstOpen = next.questions.findIndex((question) => !next.attempts[question.id] && !drafts[question.id]);
			setIndex(start >= 0 ? start : Math.max(0, firstOpen));
		});
	}, [load, startAt]);

	useServerEvent("questions-changed", () => {
		void load();
	});

	const run = view?.run ?? null;
	const requireConfidence = requireConfidenceSetting || run?.forceConfidence === true;
	const questions = useMemo(() => view?.questions ?? [], [view]);
	const question = questions[index] ?? null;
	const exam = run?.feedback === "end";
	const finished = Boolean(run?.finishedAt);
	useStudyBoundaryOnEdge(finished && run ? run.id : null, "questions-run", "set", runId);
	const examPending = exam && !finished;
	const attempt: QuestionAttempt | undefined = question ? view?.attempts[question.id] : undefined;
	const state = (question && cards[question.id]) || emptyCardState();

	// Time on each question: from when it shows to when it is answered or left.
	const settleTime = useCallback(() => {
		const current = shownAt.current;
		if (!current) return;
		const spent = Math.min(VISIT_CAP_MS, Math.max(0, Date.now() - current.at));
		elapsed.current[current.questionId] = (elapsed.current[current.questionId] ?? 0) + spent;
		shownAt.current = { questionId: current.questionId, at: Date.now() };
	}, []);
	useEffect(() => {
		if (!question) return;
		shownAt.current = { questionId: question.id, at: Date.now() };
		return () => {
			settleTime();
			shownAt.current = null;
		};
	}, [question, settleTime]);

	// The exam's calm timer.
	const deadline = run?.timeLimitMs && !finished ? Date.parse(run.createdAt) + run.timeLimitMs : null;
	useEffect(() => {
		if (!deadline) return;
		const id = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(id);
	}, [deadline]);

	// Glossary terms in the questions (the global glossary).
	const glossary = useGlossary();
	const jumpToGlossarySession = useCallback((entry: GlossaryResolvedEntry) => {
		if (!entry.chatId || entry.chatDeleted) return;
		const hash = entry.sourceMessageId ? `#${messageAnchorId(entry.sourceMessageId)}` : "";
		window.location.assign(`/chat/${entry.chatId}${hash}`);
	}, []);
	const glossarySurface = useMemo<GlossarySurfaceValue>(() => ({
		enabled: glossary.settings?.enabled ?? true,
		entries: glossary.entries,
		byId: glossary.byId,
		matcher: glossary.matcher,
		spoilerGuard: true,
		ankiEnabled: glossary.ankiEnabled,
		onJumpToMessage: jumpToGlossarySession,
		onSendToAnki: glossary.sendToAnki,
		onEdit: glossary.editEntry,
		onDelete: glossary.deleteEntry,
	}), [glossary.settings?.enabled, glossary.entries, glossary.byId, glossary.matcher, glossary.ankiEnabled, glossary.sendToAnki, glossary.editEntry, glossary.deleteEntry, jumpToGlossarySession]);

	// The scratch notebook (docs/notebook.md), shared by every run.
	const notebook = useNotebookDock({ chatId: QUESTION_BANK_NOTEBOOK_ID, scopeRef: rootRef });

	const patchCard = useCallback((patch: Partial<CardState>) => {
		if (!question) return;
		const questionId = question.id;
		if ("optionId" in patch || "tf" in patch || "text" in patch || "dontKnow" in patch || "confidence" in patch || "topicRevealed" in patch || "huntPick" in patch || "huntCounterexample" in patch || "huntRepair" in patch) dirty.current.add(questionId);
		setError(null);
		setCards((prev) => ({ ...prev, [questionId]: { ...(prev[questionId] ?? emptyCardState()), ...patch } }));
	}, [question]);

	const payloadOf = useCallback((target: QuestionRecord, card: CardState, override?: QuestionAnswer): AnswerPayload | null => {
		const answer = override ?? answerOf(target, card);
		if (!answer) return null;
		return {
			questionId: target.id,
			answer,
			...(card.selfGrade && (answer.kind === "open" || answer.kind === "error_hunt") ? { selfGrade: card.selfGrade } : {}),
			...(card.confidence && answer.kind !== "dontKnow" ? { confidence: card.confidence } : {}),
			hintsRevealed: card.hintsRevealed,
			glossaryReveals: card.glossaryReveals,
			...(card.topicRevealed ? { topicRevealed: true } : {}),
			elapsedMs: Math.round(elapsed.current[target.id] ?? 0),
			...(card.eliminated.length > 0 ? { eliminated: card.eliminated } : {}),
		};
	}, []);

	/** Save an exam answer (it stays changeable until the end). */
	const saveDraft = useCallback(async (target: QuestionRecord) => {
		if (!examPending || !dirty.current.has(target.id)) return true;
		const card = cards[target.id];
		if (!card) return true;
		const payload = payloadOf(target, card);
		if (!payload || (payload.answer.kind === "open" && !payload.answer.text)) return true;
		try {
			await answerApi(runId, payload);
			dirty.current.delete(target.id);
			markStudy();
			return true;
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not save the answer.");
			return false;
		}
	}, [examPending, cards, payloadOf, runId]);

	const goTo = useCallback(async (next: number) => {
		if (!question || next < 0 || next >= questions.length || next === index) return;
		settleTime();
		await saveDraft(question);
		setError(null);
		setIndex(next);
		scrollRef.current?.scrollTo({ top: 0 });
	}, [question, questions.length, index, settleTime, saveDraft]);

	const submit = useCallback(async (override?: QuestionAnswer) => {
		if (!question || !run || busy || attempt || finished) return;
		settleTime();
		const card = cards[question.id] ?? emptyCardState();
		const payload = payloadOf(question, override ? { ...card, dontKnow: override.kind === "dontKnow" } : card, override);
		if (!payload) return;
		if (requireConfidence && !payload.confidence && payload.answer.kind !== "dontKnow") {
			setError("Say how sure you are first: 7 guess, 8 unsure, 9 certain.");
			return;
		}
		if (examPending) {
			if (payload.answer.kind === "open" && !payload.answer.text) return;
			if (override) patchCard({ dontKnow: true, optionId: undefined, tf: undefined });
			dirty.current.add(question.id);
			setBusy(true);
			try {
				await answerApi(runId, payload);
				dirty.current.delete(question.id);
				markStudy();
				if (index < questions.length - 1) {
					setIndex(index + 1);
					scrollRef.current?.scrollTo({ top: 0 });
				}
			} catch (err) {
				setError(err instanceof Error ? err.message : "Could not save the answer.");
			} finally {
				setBusy(false);
			}
			return;
		}
		if (!override && !cardHasAnswer(question, card)) return;
		setBusy(true);
		setError(null);
		try {
			const result = await answerApi(runId, payload);
			if (result.attempt) {
				const graded = result.attempt;
				setView((prev) => (prev ? { ...prev, attempts: { ...prev.attempts, [question.id]: graded } } : prev));
				setTransitions((prev) => ({ ...prev, [question.id]: result.transitions }));
			}
			dirty.current.delete(question.id);
			markStudy();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not save the answer.");
		} finally {
			setBusy(false);
		}
	}, [question, run, busy, attempt, finished, settleTime, cards, payloadOf, requireConfidence, examPending, patchCard, runId, index, questions.length]);

	const finish = useCallback(async () => {
		if (!run || finishing) return;
		setFinishing(true);
		setConfirmFinish(false);
		try {
			if (question) {
				settleTime();
				await saveDraft(question);
			}
			const next = await finishRunApi(runId);
			setView(next);
			markStudy();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not finish the run.");
		} finally {
			setFinishing(false);
		}
	}, [run, finishing, question, settleTime, saveDraft, runId]);

	// Time is up: the exam ends by itself.
	const remaining = deadline ? deadline - now : null;
	const expired = remaining !== null && remaining <= 0;
	useEffect(() => {
		if (expired && examPending && !finishing) void finish();
	}, [expired, examPending, finishing, finish]);

	const saveNote = useCallback(async (note: string) => {
		if (!question) return;
		const { question: updated } = await updateQuestionApi(question.id, { note });
		setView((prev) => (prev ? { ...prev, questions: prev.questions.map((item) => (item.id === updated.id ? updated : item)) } : prev));
	}, [question]);

	const toggleFlag = useCallback(async () => {
		if (!question) return;
		try {
			const { question: updated } = await updateQuestionApi(question.id, { flagged: !question.flagged });
			setView((prev) => (prev ? { ...prev, questions: prev.questions.map((item) => (item.id === updated.id ? updated : item)) } : prev));
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not flag the question.");
		}
	}, [question]);

	const changeMissClass = useCallback(async (missClass: MissClass | null) => {
		if (!attempt || !question) return;
		try {
			const result = await regradeApi(attempt.id, { missClass });
			if (result.attempt) {
				const graded = result.attempt;
				setView((prev) => (prev ? { ...prev, attempts: { ...prev.attempts, [question.id]: graded } } : prev));
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not save the miss.");
		}
	}, [attempt, question]);

	const saveAutopsy = useCallback(async (autopsy: AutopsyInput | null) => {
		if (!attempt || !question) return;
		const result = await regradeApi(attempt.id, { autopsy });
		if (result.attempt) {
			const graded = result.attempt;
			setView((prev) => (prev ? { ...prev, attempts: { ...prev.attempts, [question.id]: graded } } : prev));
		}
	}, [attempt, question]);

	const overrideOpenGrade = useCallback(async (selfGrade: { outcome: QuestionOutcome; missClass?: MissClass }) => {
		if (!attempt || !question) return;
		try {
			const result = await regradeApi(attempt.id, { selfGrade });
			if (result.attempt) {
				const graded = result.attempt;
				setView((prev) => (prev ? { ...prev, attempts: { ...prev.attempts, [question.id]: graded } } : prev));
			}
			if (result.transitions.length > 0) {
				setTransitions((prev) => ({ ...prev, [question.id]: result.transitions }));
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not change the grade.");
		}
	}, [attempt, question]);

	const runAiGrade = useCallback(async () => {
		if (!question || !run || aiGrading || attempt || finished) return;
		settleTime();
		const card = cards[question.id] ?? emptyCardState();
		if (requireConfidence && !card.confidence) {
			setError("Say how sure you are first: 7 guess, 8 unsure, 9 certain.");
			return;
		}
		setAiGrading(true);
		setError(null);
		try {
			const huntAnswer = question.kind === "error_hunt" ? answerOf(question, card) : null;
			const result = await aiGradeOpenApi(runId, {
				questionId: question.id,
				answerText: card.text,
				// Fork, Wave 2: an error hunt sends its pick and prose (docs/deep-rigor.md).
				...(huntAnswer?.kind === "error_hunt" ? { answer: huntAnswer } : {}),
				...(card.attachments && card.attachments.length > 0 ? { attachments: card.attachments } : {}),
				...(card.confidence ? { confidence: card.confidence } : {}),
				hintsRevealed: card.hintsRevealed,
				glossaryReveals: card.glossaryReveals,
				...(card.topicRevealed ? { topicRevealed: true } : {}),
				elapsedMs: Math.round(elapsed.current[question.id] ?? 0),
			});
			if (result.attempt) {
				const graded = result.attempt;
				setView((prev) => (prev ? { ...prev, attempts: { ...prev.attempts, [question.id]: graded } } : prev));
			}
			if (result.transitions.length > 0) {
				setTransitions((prev) => ({ ...prev, [question.id]: result.transitions }));
			}
			markStudy();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not grade with AI.");
		} finally {
			setAiGrading(false);
		}
	}, [question, run, aiGrading, attempt, finished, settleTime, cards, requireConfidence, runId]);

	const sendToAnki = useCallback(async () => {
		if (!question || ankiBusy) return;
		setAnkiBusy(true);
		setError(null);
		try {
			const missedOptionId = attempt && attempt.outcome !== "correct" && attempt.answer.kind === "mcq"
				? attempt.answer.optionId
				: undefined;
			const res = await sendQuestionToAnkiApi(question.id, { missedOptionId });
			setAnkiStatusById((prev) => ({ ...prev, [question.id]: res.status }));
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not send to Anki.");
		} finally {
			setAnkiBusy(false);
		}
	}, [question, ankiBusy, attempt]);

	const startPractice = useCallback(async () => {
		if (!question || practiceBusy) return;
		setPracticeBusy(true);
		setError(null);
		try {
			const payload = await buildPracticeEscalationApi(question.id);
			const starter = new SessionStarter();
			const target = await starter.start(
				{
					title: payload.title,
					kind: "practice",
					...(payload.propositions.length > 0 ? { graphContext: { propositions: payload.propositions } } : {}),
				},
				fetch,
				undefined,
				{ text: payload.openingPrompt, images: [] },
			);
			if (target) router.push(target);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not start practice session.");
		} finally {
			setPracticeBusy(false);
		}
	}, [question, practiceBusy, router]);

	// ─── keys ───────────────────────────────────────────────────────────────
	const keyState = useRef({ question, state, attempt, finished, examPending, index, submit, goTo, patchCard, busy });
	keyState.current = { question, state, attempt, finished, examPending, index, submit, goTo, patchCard, busy };
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			const k = keyState.current;
			if (!k.question || k.finished || event.defaultPrevented) return;
			if (document.querySelector("[aria-modal='true']")) return;
			if (!rootRef.current?.isConnected) return;
			const typing = isTyping(event.target);
			if (typing) {
				if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !k.attempt) {
					event.preventDefault();
					if (k.question.kind === "open" && !k.examPending && !k.state.solutionShown) k.patchCard({ solutionShown: true, stepsShown: 0 });
					else if (k.question.kind === "error_hunt" && !k.examPending && !k.state.solutionShown) checkHunt(k.question, k.state, k.patchCard, k.submit);
					else void k.submit();
				}
				return;
			}
			if (event.ctrlKey || event.metaKey || event.altKey) return;
			const key = event.key.length === 1 ? event.key.toUpperCase() : event.key;
			const graded = Boolean(k.attempt);
			if (key === "ArrowRight" || key === "N") {
				event.preventDefault();
				void k.goTo(k.index + 1);
				return;
			}
			if (key === "ArrowLeft" || key === "P") {
				event.preventDefault();
				void k.goTo(k.index - 1);
				return;
			}
			if (key === "Enter") {
				event.preventDefault();
				if (graded) void k.goTo(k.index + 1);
				else if (k.question.kind === "open" && !k.examPending && !k.state.solutionShown) k.patchCard({ solutionShown: true, stepsShown: 0 });
				else if (k.question.kind === "error_hunt" && !k.examPending && !k.state.solutionShown) checkHunt(k.question, k.state, k.patchCard, k.submit);
				else void k.submit();
				return;
			}
			if (graded || k.busy) return;
			if (key === "7" || key === "8" || key === "9") {
				const band = (["guess", "unsure", "certain"] as const)[Number(key) - 7]!;
				k.patchCard({ confidence: k.state.confidence === band ? undefined : band });
				return;
			}
			if (key === "0") {
				void k.submit({ kind: "dontKnow" });
				return;
			}
			if (key === "H") {
				const total = k.question.hints.length;
				if (k.state.hintsRevealed < total) k.patchCard({ hintsRevealed: k.state.hintsRevealed + 1 });
				return;
			}
			if (k.question.kind === "mcq") {
				const options = k.question.options ?? [];
				let position = OPTION_LETTERS.indexOf(key as (typeof OPTION_LETTERS)[number]);
				if (position < 0 && /^[1-6]$/.test(key)) position = Number(key) - 1;
				const option = position >= 0 ? options[position] : undefined;
				if (option && !k.state.eliminated.includes(option.id)) k.patchCard({ optionId: option.id, dontKnow: false });
				return;
			}
			if (k.question.kind === "tf") {
				if (key === "C" || key === "T") k.patchCard({ tf: true, dontKnow: false });
				if (key === "E" || key === "F") k.patchCard({ tf: false, dontKnow: false });
			}
			// Fork, Wave 2: an error hunt's lines (1–6) and "solid" (S).
			if (k.question.kind === "error_hunt" && !k.state.solutionShown) {
				const lines = k.question.errorHunt?.lines.length ?? 0;
				if (/^[1-6]$/.test(key) && Number(key) <= lines) k.patchCard({ huntPick: pickErrorHuntLine(k.state.huntPick, Number(key) - 1), dontKnow: false });
				if (key === "S") k.patchCard({ huntPick: { kind: "solid" }, dontKnow: false });
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, []);

	if (loadError && !view) {
		return (
			<div className="flex flex-col gap-3 px-5 py-6 text-sm">
				<p role="alert" className="text-destructive">{loadError}</p>
				<Button variant="outline" className="self-start" onClick={() => router.push("/questions")}>Back to the bank</Button>
			</div>
		);
	}
	if (!view || !run) return <p role="status" className="px-5 py-6 text-sm text-muted-foreground">Loading…</p>;

	if (finished) {
		return (
			<div ref={rootRef} className="flex min-h-0 flex-1 flex-col overflow-y-auto">
				<RunReport view={view} onReload={() => void load()} />
			</div>
		);
	}

	const answeredCount = questions.filter((item) => view.attempts[item.id] || (exam && (run.drafts?.[item.id] || (cards[item.id] && !dirty.current.has(item.id) && answerOf(item, cards[item.id]!))))).length;
	const reason = question && run.reasons?.[question.id];
	const notebookPeekOptions: NotebookPeekOptions | undefined = !question
		? undefined
		: question.kind === "mcq" && question.options?.length
			? (() => {
				const graded = Boolean(attempt);
				const chosen = attempt?.answer.kind === "mcq" ? attempt.answer.optionId : state.optionId;
				return {
					items: question.options.map((opt, idx) => ({
						id: opt.id,
						letter: OPTION_LETTERS[idx],
						label: opt.text,
						selected: chosen === opt.id,
						eliminated: state.eliminated.includes(opt.id),
						disabled: graded,
						correct: graded && Boolean(opt.correct),
						wrongSelected: graded && chosen === opt.id && !opt.correct,
					})),
					onToggle: (optionId) => {
						if (graded || state.eliminated.includes(optionId)) return;
						patchCard({ optionId, dontKnow: false });
					},
					onEliminate: (optionId) => {
						if (graded) return;
						const struck = state.eliminated.includes(optionId);
						patchCard({
							eliminated: struck ? state.eliminated.filter((id) => id !== optionId) : [...state.eliminated, optionId],
							...(!struck && state.optionId === optionId ? { optionId: undefined } : {}),
						});
					},
					dontKnow: {
						selected: attempt ? attempt.answer.kind === "dontKnow" : state.dontKnow,
						disabled: graded,
						onToggle: () => {
							if (!graded) patchCard({ dontKnow: !state.dontKnow, optionId: undefined });
						},
					},
				};
			})()
			: question.kind === "tf"
				? (() => {
					const graded = Boolean(attempt);
					const chosen = attempt?.answer.kind === "tf" ? attempt.answer.value : state.tf;
					const answer = question.tf?.answer;
					return {
						items: [
							{
								id: "true",
								label: "True",
								translatable: true,
								selected: chosen === true,
								disabled: graded,
								correct: graded && answer === true,
								wrongSelected: graded && chosen === true && answer !== true,
							},
							{
								id: "false",
								label: "False",
								translatable: true,
								selected: chosen === false,
								disabled: graded,
								correct: graded && answer === false,
								wrongSelected: graded && chosen === false && answer !== false,
							},
						],
						onToggle: (id) => {
							if (!graded) patchCard({ tf: id === "true", dontKnow: false });
						},
						dontKnow: {
							selected: attempt ? attempt.answer.kind === "dontKnow" : state.dontKnow,
							disabled: graded,
							onToggle: () => {
								if (!graded) patchCard({ dontKnow: !state.dontKnow, tf: undefined });
							},
						},
					};
				})()
				: undefined;
	const notebookPeek: NotebookPeek | null = question
		? {
			kind: "question",
			id: question.id,
			label: KIND_LABEL[question.kind],
			text: question.stem,
			options: notebookPeekOptions,
		}
		: null;
	const hintsState = question && !attempt && question.hints.length > 0
		? { items: question.hints, revealed: state.hintsRevealed, onReveal: () => patchCard({ hintsRevealed: Math.min(question.hints.length, state.hintsRevealed + 1) }) }
		: null;

	return (
		<div ref={rootRef} data-testid="question-runner" className="flex min-h-0 flex-1 flex-col">
			<div className="flex flex-wrap items-center gap-3 border-b border-border px-5 py-2.5">
				<div className="flex min-w-0 flex-col">
					<span className="text-xs uppercase tracking-wider text-muted-foreground">{MODE_LABEL[run.mode]}</span>
					<span data-lh-i18n="off" className="truncate text-sm font-medium">{run.title}</span>
				</div>
				<div className="min-w-4 flex-1" />
				{remaining !== null && (
					<button
						type="button"
						data-testid="exam-timer"
						onClick={() => setTimerHidden((hidden) => !hidden)}
						className={cn("flex items-center gap-1.5 rounded-md px-2 py-1 text-sm tabular-nums text-muted-foreground hover:text-foreground", remaining < 60_000 && "text-[color:var(--lh-warning)]")}
						title={timerHidden ? "Show the time left" : "Hide the time left"}
					>
						<TimerIcon aria-hidden className="size-4" />
						{timerHidden ? <EyeIcon aria-label="Show the time left" className="size-3.5" /> : (
							<>
								{formatClock(Math.max(0, remaining))}
								<EyeOffIcon aria-hidden className="size-3.5 opacity-50" />
							</>
						)}
					</button>
				)}
				<span className="text-sm tabular-nums text-muted-foreground">
					{answeredCount}/{questions.length} answered
				</span>
				<Button size="sm" variant="ghost" onClick={notebook.toggle} aria-pressed={notebook.open} data-testid="runner-notebook">
					<NotebookPenIcon aria-hidden className="size-4" /> Notebook
				</Button>
				{confirmFinish ? (
					<span className="flex items-center gap-2 text-sm">
						{questions.length - answeredCount > 0 ? `${questions.length - answeredCount} unanswered.` : ""} Finish?
						<Button size="sm" onClick={() => void finish()} disabled={finishing} data-testid="confirm-finish">Finish</Button>
						<Button size="sm" variant="ghost" onClick={() => setConfirmFinish(false)}>Keep going</Button>
					</span>
				) : (
					<Button size="sm" variant="outline" disabled={finishing} data-testid="finish-run" onClick={() => (answeredCount < questions.length ? setConfirmFinish(true) : void finish())}>
						{exam ? "Finish exam" : "Finish"}
					</Button>
				)}
				<Button size="sm" variant="ghost" onClick={() => router.push("/questions")}>Back to the bank</Button>
			</div>
			<div className="flex min-h-0 flex-1">
				<div ref={scrollRef} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
					<div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-5 py-6">
						{run.gaps && run.gaps.length > 0 && index === 0 && run.gaps.some((gap) => gap.gateSpec) && (
							<GateGapList gaps={run.gaps} titleOf={(key) => view.titles[key] ?? key} />
						)}
						{run.gaps && run.gaps.length > 0 && index === 0 && !run.gaps.some((gap) => gap.gateSpec) && (
							<div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
								<span>
									No unused questions for: <span data-lh-i18n="off">{[...new Set(run.gaps.map((gap) => view.titles[gap.entityKey] ?? gap.entityKey))].join(", ")}</span>.
								</span>
								{onGenerateMissing && (
									<Button
										size="xs"
										variant="outline"
										data-testid="generate-missing-gaps"
										onClick={() => {
											const keys = [...new Set(run.gaps!.map((g) => g.entityKey))];
											const names = [...new Set(run.gaps!.map((g) => view.titles[g.entityKey] ?? g.entityKey))];
											onGenerateMissing(names, keys);
										}}
									>
										<SparklesIcon aria-hidden className="size-3" /> Generate missing questions
									</Button>
								)}
							</div>
						)}
						<div className="flex items-center gap-2 text-sm text-muted-foreground">
							<span className="tabular-nums">Question {index + 1} of {questions.length}</span>
						</div>
						{question ? (
							<>
								{run.mode === "triage" && question.triage && (
									<TriageRunnerBar
										key={`triage-${question.id}`}
										meta={question.triage}
										{...(attempt ? { answeredMs: attempt.elapsedMs } : {})}
										priorMs={elapsed.current[question.id] ?? 0}
									/>
								)}
								<QuestionCard
									key={question.id}
									question={question}
									state={state}
									onChange={patchCard}
									{...(attempt ? { attempt } : {})}
									examPending={examPending}
									blindContext={run.mixedContext}
									requireConfidence={requireConfidence}
									glossary={glossarySurface}
									{...(view.topicPaths[question.id] ? { topicPath: view.topicPaths[question.id] } : {})}
									{...(reason ? { reason: { title: view.titles[reason.entityKey] ?? reason.entityKey, category: reason.category } } : {})}
									{...(transitions[question.id] ? { transitions: transitions[question.id] } : {})}
									busy={busy}
									error={error}
									onSubmit={() => void submit()}
									onDontKnow={() => void submit({ kind: "dontKnow" })}
									onSaveNote={saveNote}
									onToggleFlag={() => void toggleFlag()}
									onMissClass={(missClass) => void changeMissClass(missClass)}
									aiGrading={aiGrading}
									onAiGrade={(question.kind === "open" || question.kind === "error_hunt") && !examPending ? () => void runAiGrade() : undefined}
									onOverrideGrade={(next) => void overrideOpenGrade(next)}
									sideChatOpen={sideChatFor === question.id}
									onToggleSideChat={!examPending ? () => setSideChatFor((curr) => (curr === question.id ? null : question.id)) : undefined}
									ankiEnabled={ankiEnabled}
									ankiStatus={ankiStatusById[question.id] ?? (question.ankiCardId ? "sent" : undefined)}
									ankiBusy={ankiBusy}
									onSendToAnki={() => void sendToAnki()}
									practiceBusy={practiceBusy}
									onStartPractice={() => void startPractice()}
									onSaveAutopsy={saveAutopsy}
									{...(view.bugSlugs ? { bugSlugs: view.bugSlugs } : {})}
									keyTitles={view.titles}
									{...(view.stages?.[question.id] ? { stage: view.stages[question.id] } : {})}
								/>
								{sideChatFor === question.id && (
									<QuestionSideChat
										key={`sc-${question.id}`}
										questionId={question.id}
										includeAttempt={Boolean(attempt)}
										onClose={() => setSideChatFor(null)}
									/>
								)}
							</>
						) : (
							<p className="text-sm text-muted-foreground">This question was deleted.</p>
						)}
						<div className="flex items-center justify-between gap-2">
							<Button variant="ghost" size="sm" disabled={index === 0} onClick={() => void goTo(index - 1)}>
								<ArrowLeftIcon aria-hidden className="size-4" /> Previous
							</Button>
							{index < questions.length - 1 ? (
								<Button variant={attempt ? "default" : "ghost"} size="sm" data-testid="next-question" onClick={() => void goTo(index + 1)}>
									Next <ArrowRightIcon aria-hidden className="size-4" />
								</Button>
							) : (
								<Button size="sm" variant={attempt || exam ? "default" : "ghost"} onClick={() => (answeredCount < questions.length ? setConfirmFinish(true) : void finish())}>
									{exam ? "Finish exam" : "See the report"}
								</Button>
							)}
						</div>
					</div>
				</div>
				<nav aria-label="Questions in this run" className="hidden w-44 shrink-0 overflow-y-auto border-l border-border p-3 lg:block">
					<div className="grid grid-cols-5 gap-1.5" data-testid="run-grid">
						{questions.map((item, position) => {
							const graded = view.attempts[item.id];
							const saved = exam && (run.drafts?.[item.id] || (cards[item.id] && !dirty.current.has(item.id) && answerOf(item, cards[item.id]!)));
							return (
								<button
									key={item.id}
									type="button"
									aria-current={position === index ? "true" : undefined}
									aria-label={`Question ${position + 1}`}
									onClick={() => void goTo(position)}
									className={cn(
										"relative flex aspect-square items-center justify-center rounded border text-xs tabular-nums transition-colors",
										position === index ? "border-primary text-foreground" : "border-border text-muted-foreground hover:text-foreground",
										graded?.outcome === "correct" && "bg-[color:var(--lh-success)]/20",
										graded?.outcome === "partial" && "bg-[color:var(--lh-warning)]/20",
										graded?.outcome === "incorrect" && "bg-destructive/20",
										!graded && saved && "bg-primary/15",
									)}
								>
									{position + 1}
									{item.flagged && <FlagIcon aria-hidden className="absolute -right-1 -top-1 size-2.5 text-[color:var(--lh-warning)]" />}
								</button>
							);
						})}
					</div>
				</nav>
			</div>
			{notebook.open && (
				<div className="px-3 pb-3">
					<NotebookDrawer
						store={notebook.store}
						columnRef={scrollRef}
						onClose={() => notebook.setOpen(false)}
						peek={notebookPeek}
						sendTarget={question?.kind === "open" && !attempt && !state.solutionShown ? { label: "Send to the answer", images: false } : null}
						hints={hintsState}
					/>
				</div>
			)}
		</div>
	);
}

function formatClock(ms: number): string {
	const total = Math.ceil(ms / 1000);
	const hours = Math.floor(total / 3600);
	const minutes = Math.floor((total % 3600) / 60);
	const seconds = total % 60;
	const mm = String(minutes).padStart(hours ? 2 : 1, "0");
	return `${hours ? `${hours}:` : ""}${mm}:${String(seconds).padStart(2, "0")}`;
}
