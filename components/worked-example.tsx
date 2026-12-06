"use client";
/**
 * Fork: worked examples (docs/worked-examples.md). The step-by-step reveal
 * the session's worked example cards, the side panel and the study sheets
 * share.
 *
 * In a session the steps start hidden: "Step hint" shows the next step's
 * label alone (what is done), "Reveal next step" shows the whole step, and
 * "Show all" opens every step. In a study sheet every step shows at first;
 * "Hide steps" turns it into the same reveal. The takeaway shows after the
 * last step.
 *
 * Fading and subgoals ("Fading and subgoals"): consecutive steps sharing a
 * subgoal show under it; a faded step (worked-example-fading.ts) is a card
 * the learner completes (a short answer compared with the solution, or 2–3
 * choices) before its detail shows, or reveals directly. Each outcome goes
 * to the tutor as an `explainer-signal` (the card's `telemetry`).
 *
 * Inside a session (WorkedExampleRevealProvider, mounted by the chat page)
 * the card in the conversation and its copy in the side panel share their
 * progress by tool call id, mirrored in the tab's sessionStorage
 * (`lh.we.v1:<chatId>`): reloading the tab keeps it; a new tab starts every
 * example hidden again.
 */
import { createContext, useCallback, useContext, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { BookOpenIcon } from "lucide-react";
import { fadedStepIndexes, groupWorkedExampleSubgoals, type WorkedExampleData } from "@/src/core";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { Button } from "@/components/ui/button";
import { WorkedExampleFadedStep, type FadedStepRecord } from "@/components/worked-example-faded-step";
import { cn } from "@/lib/utils";

// ─── the reveal state ───────────────────────────────────────────────────────

export type { FadedStepOutcome, FadedStepRecord } from "@/components/worked-example-faded-step";

export interface WorkedExampleRevealState {
	/** Step-by-step mode; false shows every step. */
	hidden: boolean;
	/** Steps shown whole in step-by-step mode. */
	revealed: number;
	/** The next step's label shows (its hint). */
	hinted: boolean;
	/** How each faded step was done, by step index. */
	faded?: Readonly<Record<number, FadedStepRecord>>;
}

const HIDDEN: WorkedExampleRevealState = Object.freeze({ hidden: true, revealed: 0, hinted: false });
const SHOWN: WorkedExampleRevealState = Object.freeze({ hidden: false, revealed: 0, hinted: false });

export interface WorkedExampleRevealStore {
	get(key: string): WorkedExampleRevealState | undefined;
	update(key: string, initial: WorkedExampleRevealState, next: (state: WorkedExampleRevealState) => WorkedExampleRevealState): void;
	subscribe(listener: () => void): () => void;
}

/** The sessionStorage key of a session's progress. */
export function workedExampleStorageKey(chatId: string): string {
	return `lh.we.v1:${chatId}`;
}

function isFadedRecord(value: unknown): value is FadedStepRecord {
	if (!value || typeof value !== "object") return false;
	const r = value as Record<string, unknown>;
	return (r.mode === "choice" || r.mode === "open" || r.mode === "revealed") &&
		(r.outcome === "self_solved" || r.outcome === "partial" || r.outcome === "revealed") &&
		(r.draft === undefined || typeof r.draft === "string") &&
		(r.choice === undefined || (typeof r.choice === "number" && Number.isInteger(r.choice)));
}

/** A stored state, defensively. */
function parseRevealState(raw: unknown): WorkedExampleRevealState | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const r = raw as Record<string, unknown>;
	if (typeof r.hidden !== "boolean" || typeof r.hinted !== "boolean") return null;
	if (typeof r.revealed !== "number" || !Number.isInteger(r.revealed) || r.revealed < 0) return null;
	const faded: Record<number, FadedStepRecord> = {};
	if (r.faded && typeof r.faded === "object" && !Array.isArray(r.faded)) {
		for (const [index, record] of Object.entries(r.faded)) {
			if (/^\d+$/.test(index) && isFadedRecord(record)) faded[Number(index)] = record;
		}
	}
	return { hidden: r.hidden, revealed: r.revealed, hinted: r.hinted, ...(Object.keys(faded).length > 0 ? { faded } : {}) };
}

function loadStates(storageKey: string | undefined): Map<string, WorkedExampleRevealState> {
	const states = new Map<string, WorkedExampleRevealState>();
	if (!storageKey || typeof window === "undefined") return states;
	try {
		const raw = JSON.parse(window.sessionStorage.getItem(storageKey) ?? "null") as unknown;
		if (raw && typeof raw === "object" && !Array.isArray(raw)) {
			for (const [key, value] of Object.entries(raw)) {
				const state = parseRevealState(value);
				if (state) states.set(key, state);
			}
		}
	} catch {
		/* storage blocked or malformed: start fresh */
	}
	return states;
}

function saveStates(storageKey: string | undefined, states: ReadonlyMap<string, WorkedExampleRevealState>): void {
	if (!storageKey || typeof window === "undefined") return;
	try {
		window.sessionStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(states)));
	} catch {
		/* storage blocked or full: the progress stays in memory */
	}
}

/** One session's shared progress, keyed by tool call id; mirrored in
 *  sessionStorage under `storageKey` when given. */
export function createWorkedExampleRevealStore(options: { storageKey?: string } = {}): WorkedExampleRevealStore {
	const states = loadStates(options.storageKey);
	const listeners = new Set<() => void>();
	return {
		get: (key) => states.get(key),
		update(key, initial, next) {
			const previous = states.get(key) ?? initial;
			const value = next(previous);
			if (value === previous) return;
			states.set(key, value);
			saveStates(options.storageKey, states);
			for (const listener of [...listeners]) listener();
		},
		subscribe(listener) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
	};
}

const WorkedExampleRevealContext = createContext<WorkedExampleRevealStore | null>(null);

/** The session's shared progress (the chat page mounts one per session;
 *  with `chatId` it survives a reload of the tab). */
export function WorkedExampleRevealProvider({ chatId, children }: { chatId?: string; children: ReactNode }) {
	const store = useMemo(() => createWorkedExampleRevealStore(chatId ? { storageKey: workedExampleStorageKey(chatId) } : {}), [chatId]);
	return <WorkedExampleRevealContext.Provider value={store}>{children}</WorkedExampleRevealContext.Provider>;
}

const unsubscribed = () => {};
const noSubscription = () => unsubscribed;
const NO_FADED: readonly number[] = Object.freeze([]);

export interface WorkedExampleReveal {
	total: number;
	/** Steps shown whole. */
	shown: number;
	hidden: boolean;
	all: boolean;
	/** The next step's label shows, without its detail. */
	hinted: boolean;
	/** The steps the learner completes before seeing them. */
	faded: ReadonlySet<number>;
	/** How each faded step was done. */
	fadedOutcomes: Readonly<Record<number, FadedStepRecord>>;
	/** The next step is a faded one waiting for the learner. */
	nextFaded: boolean;
	revealNext: () => void;
	showHint: () => void;
	showAll: () => void;
	hideSteps: () => void;
	/** A faded step done (completed or revealed): it shows, and the steps up to it. */
	completeFaded: (index: number, record: FadedStepRecord) => void;
}

/** The reveal of one example. With a `shareKey` inside a session, its
 *  progress is the session's; otherwise it is this component's own.
 *  `faded` lists the steps the learner completes first. */
export function useWorkedExampleReveal(
	total: number,
	{ defaultHidden, shareKey, faded = NO_FADED }: { defaultHidden: boolean; shareKey?: string; faded?: readonly number[] },
): WorkedExampleReveal {
	const store = useContext(WorkedExampleRevealContext);
	const key = store && shareKey ? shareKey : null;
	const initial = defaultHidden ? HIDDEN : SHOWN;
	const [local, setLocal] = useState<WorkedExampleRevealState>(initial);
	const subscribe = useCallback((listener: () => void) => (key && store ? store.subscribe(listener) : noSubscription()), [store, key]);
	const snapshot = useCallback(() => (key && store ? store.get(key) ?? initial : initial), [store, key, initial]);
	const shared = useSyncExternalStore(subscribe, snapshot, () => initial);
	const state = key ? shared : local;
	const update = useCallback((next: (state: WorkedExampleRevealState) => WorkedExampleRevealState) => {
		if (key && store) store.update(key, initial, next);
		else setLocal(next);
	}, [store, key, initial]);
	const fadedSet = useMemo(() => new Set(faded.filter((index) => index >= 0 && index < total)), [faded, total]);
	const shown = state.hidden ? Math.min(state.revealed, total) : total;
	const all = shown >= total;
	const fadedOutcomes = state.faded ?? {};
	return {
		total,
		shown,
		hidden: state.hidden,
		all,
		hinted: state.hidden && state.hinted && !all,
		faded: fadedSet,
		fadedOutcomes,
		nextFaded: state.hidden && !all && fadedSet.has(shown) && !fadedOutcomes[shown],
		revealNext: () => update((s) => ({ ...s, revealed: Math.min(s.revealed + 1, total), hinted: false })),
		showHint: () => update((s) => (s.hinted ? s : { ...s, hinted: true })),
		showAll: () => update((s) => ({ ...s, hidden: false, hinted: false })),
		hideSteps: () => update(() => HIDDEN),
		completeFaded: (index, record) =>
			update((s) => ({
				...s,
				revealed: Math.min(Math.max(s.revealed, index + 1), total),
				hinted: false,
				faded: { ...(s.faded ?? {}), [index]: record },
			})),
	};
}

// ─── telemetry ──────────────────────────────────────────────────────────────

/** Where a faded step's outcome goes (the session's explainer signals). */
export interface WorkedExampleTelemetry {
	stepDone(stepIndex: number, record: FadedStepRecord): void;
	allRevealed(): void;
}

// ─── the pieces ─────────────────────────────────────────────────────────────

/** "2 / 5 steps". */
export function WorkedExampleProgress({ reveal, className }: { reveal: WorkedExampleReveal; className?: string }) {
	return (
		<span data-testid="worked-example-progress" className={cn("text-xs tabular-nums text-muted-foreground", className)}>
			{reveal.total === 1 ? `${reveal.shown} / 1 step` : `${reveal.shown} / ${reveal.total} steps`}
		</span>
	);
}

/** "Show all" while steps are hidden, else "Hide steps". */
export function WorkedExampleToggle({ reveal, telemetry }: { reveal: WorkedExampleReveal; telemetry?: WorkedExampleTelemetry }) {
	const showAll = () => {
		const pending = [...reveal.faded].some((index) => index >= reveal.shown && !reveal.fadedOutcomes[index]);
		if (pending) telemetry?.allRevealed();
		reveal.showAll();
	};
	return reveal.hidden && !reveal.all ? (
		<Button type="button" size="xs" variant="ghost" data-testid="worked-example-show-all" onClick={showAll}>Show all</Button>
	) : (
		<Button type="button" size="xs" variant="ghost" data-testid="worked-example-hide-steps" onClick={reveal.hideSteps}>Hide steps</Button>
	);
}

function Prose({ children, className }: { children: string; className?: string }) {
	return <ToolContentResponse mode="static" className={className}>{children}</ToolContentResponse>;
}

const OUTCOME_NOTE: Record<FadedStepRecord["outcome"], string> = {
	self_solved: "You completed this step",
	partial: "You completed part of this step",
	revealed: "Revealed",
};

/** The example itself: title, source, problem, the steps shown so far
 *  (under their subgoals), the reveal controls or the faded step waiting
 *  for the learner and, after the last step, the takeaway. `prose` sets the
 *  reading type of its markdown (the sheet's leading is looser than the
 *  chat's); the step list carries it too, so each step number centres on
 *  its step's first line. */
export function WorkedExampleContent({
	example,
	reveal,
	prose,
	telemetry,
}: {
	example: WorkedExampleData;
	reveal: WorkedExampleReveal;
	prose?: string;
	telemetry?: WorkedExampleTelemetry;
}) {
	const pendingFaded = reveal.nextFaded ? reveal.shown : null;
	const hint = reveal.hinted && pendingFaded === null ? example.steps[reveal.shown] : undefined;
	// The steps on screen: the ones shown, then the hinted or faded one.
	const visible = reveal.shown + (hint || pendingFaded !== null ? 1 : 0);
	const groups = groupWorkedExampleSubgoals(example.steps.slice(0, visible));
	const subgoals = groupWorkedExampleSubgoals(example.steps).filter((group) => group.subgoal !== null);
	const subgoalNumber = (subgoal: string) => subgoals.findIndex((group) => group.subgoal === subgoal) + 1;
	const done = (index: number, record: FadedStepRecord) => {
		reveal.completeFaded(index, record);
		telemetry?.stepDone(index, record);
	};
	return (
		<div data-testid="worked-example" className="flex flex-col gap-3">
			{(example.title || example.source) && (
				<div className="flex flex-col gap-1">
					{example.title && <div data-lh-i18n="off" className="font-medium"><Prose className={prose}>{example.title}</Prose></div>}
					{example.source && (
						<p data-testid="worked-example-source" className="flex items-center gap-1.5 text-xs text-muted-foreground">
							<BookOpenIcon aria-hidden className="size-3 shrink-0" />
							<span data-lh-i18n="off">{example.source}</span>
						</p>
					)}
				</div>
			)}
			<div data-lh-i18n="off"><Prose className={prose}>{example.problem}</Prose></div>
			{visible > 0 && (
				<ol data-lh-i18n="off" aria-live="polite" className={cn("flex flex-col gap-3", prose)}>
					{groups.flatMap((group) => [
						...(group.subgoal
							? [
									<li key={`subgoal-${group.steps[0]!.index}`} data-testid="worked-example-subgoal" className="flex items-center gap-2 pt-1 text-xs text-muted-foreground">
										<span aria-hidden className="rounded-full border border-border px-1.5 font-ui text-[10px] tabular-nums">{subgoalNumber(group.subgoal)}</span>
										<span className="font-medium uppercase tracking-wide">{group.subgoal}</span>
									</li>,
								]
							: []),
						...group.steps.map(({ step, index }) => {
							if (index === pendingFaded) {
								return (
									<li key={index} data-testid="worked-example-faded" className="flex gap-3">
										<StepNumber n={index + 1} dashed />
										<div className="min-w-0 flex-1">
											<WorkedExampleFadedStep step={step} prose={prose} renderProse={(text, className) => <Prose className={className}>{text}</Prose>} onDone={(record) => done(index, record)} />
										</div>
									</li>
								);
							}
							if (hint && index === reveal.shown) {
								return (
									<li key={index} data-testid="worked-example-step-hint" className="flex gap-3">
										<StepNumber n={index + 1} dashed />
										<div className="flex min-w-0 flex-1 flex-col gap-1">
											<Prose className={cn(prose, "font-medium")}>{step.label}</Prose>
										</div>
									</li>
								);
							}
							const outcome = reveal.fadedOutcomes[index];
							return (
								<li key={index} data-testid="worked-example-step" className="flex gap-3">
									<StepNumber n={index + 1} />
									<div className="flex min-w-0 flex-1 flex-col gap-1">
										<Prose className={cn(prose, "font-medium")}>{step.label}</Prose>
										<Prose className={prose}>{step.detail}</Prose>
										{outcome && (
											<span data-testid="worked-example-faded-outcome" data-lh-i18n="on" className="text-xs text-muted-foreground">
												{OUTCOME_NOTE[outcome.outcome]}
											</span>
										)}
									</div>
								</li>
							);
						}),
					])}
				</ol>
			)}
			{!reveal.all && pendingFaded === null && (
				<div className="flex flex-wrap items-center gap-2" data-testid="worked-example-reveal-row">
					<span className="text-xs text-muted-foreground">Try the next step before revealing it.</span>
					<span className="flex items-center gap-1">
						{!reveal.hinted && (
							<Button type="button" size="xs" variant="ghost" data-testid="worked-example-hint" onClick={reveal.showHint}>Step hint</Button>
						)}
						<Button type="button" size="xs" variant="outline" data-testid="worked-example-reveal-next" onClick={reveal.revealNext}>Reveal next step</Button>
					</span>
				</div>
			)}
			{reveal.all && example.takeaway && (
				<div data-lh-i18n="off" data-testid="worked-example-takeaway" className="rounded-lg border-l-2 border-primary bg-accent/40 px-3 py-2">
					<Prose className={prose}>{example.takeaway}</Prose>
				</div>
			)}
		</div>
	);
}

/** The faded steps of an example (stable per example). */
export function useFadedSteps(example: WorkedExampleData): readonly number[] {
	return useMemo(() => fadedStepIndexes(example), [example]);
}

/** The step's number, centred on the first line of its label: the line box
 *  is the prose size times its leading, the badge 1.25rem. */
function StepNumber({ n, dashed }: { n: number; dashed?: boolean }) {
	return (
		<span
			aria-hidden
			className={cn(
				"mt-[max(0px,calc((var(--lh-prose-size)*var(--lh-prose-leading)_-_1.25rem)/2))] flex size-5 shrink-0 items-center justify-center rounded-full font-ui text-[11px] tabular-nums text-foreground",
				dashed ? "border border-dashed border-muted-foreground/60" : "bg-accent",
			)}
		>
			{n}
		</span>
	);
}
