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
 * Inside a session (WorkedExampleRevealProvider, mounted by the chat page)
 * the card in the conversation and its copy in the side panel share their
 * progress by tool call id. It lives in memory only: reopening or reloading
 * the session starts every example hidden again.
 */
import { createContext, useCallback, useContext, useState, useSyncExternalStore, type ReactNode } from "react";
import { BookOpenIcon } from "lucide-react";
import type { WorkedExampleData } from "@/src/core";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

// ─── the reveal state ───────────────────────────────────────────────────────

export interface WorkedExampleRevealState {
	/** Step-by-step mode; false shows every step. */
	hidden: boolean;
	/** Steps shown whole in step-by-step mode. */
	revealed: number;
	/** The next step's label shows (its hint). */
	hinted: boolean;
}

const HIDDEN: WorkedExampleRevealState = Object.freeze({ hidden: true, revealed: 0, hinted: false });
const SHOWN: WorkedExampleRevealState = Object.freeze({ hidden: false, revealed: 0, hinted: false });

export interface WorkedExampleRevealStore {
	get(key: string): WorkedExampleRevealState | undefined;
	update(key: string, initial: WorkedExampleRevealState, next: (state: WorkedExampleRevealState) => WorkedExampleRevealState): void;
	subscribe(listener: () => void): () => void;
}

/** One session's shared progress, keyed by tool call id. */
export function createWorkedExampleRevealStore(): WorkedExampleRevealStore {
	const states = new Map<string, WorkedExampleRevealState>();
	const listeners = new Set<() => void>();
	return {
		get: (key) => states.get(key),
		update(key, initial, next) {
			const previous = states.get(key) ?? initial;
			const value = next(previous);
			if (value === previous) return;
			states.set(key, value);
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

/** The session's shared progress (the chat page mounts one per session). */
export function WorkedExampleRevealProvider({ children }: { children: ReactNode }) {
	const [store] = useState(createWorkedExampleRevealStore);
	return <WorkedExampleRevealContext.Provider value={store}>{children}</WorkedExampleRevealContext.Provider>;
}

const unsubscribed = () => {};
const noSubscription = () => unsubscribed;

export interface WorkedExampleReveal {
	total: number;
	/** Steps shown whole. */
	shown: number;
	hidden: boolean;
	all: boolean;
	/** The next step's label shows, without its detail. */
	hinted: boolean;
	revealNext: () => void;
	showHint: () => void;
	showAll: () => void;
	hideSteps: () => void;
}

/** The reveal of one example. With a `shareKey` inside a session, its
 *  progress is the session's; otherwise it is this component's own. */
export function useWorkedExampleReveal(total: number, { defaultHidden, shareKey }: { defaultHidden: boolean; shareKey?: string }): WorkedExampleReveal {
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
	const shown = state.hidden ? Math.min(state.revealed, total) : total;
	const all = shown >= total;
	return {
		total,
		shown,
		hidden: state.hidden,
		all,
		hinted: state.hidden && state.hinted && !all,
		revealNext: () => update((s) => ({ ...s, revealed: Math.min(s.revealed + 1, total), hinted: false })),
		showHint: () => update((s) => (s.hinted ? s : { ...s, hinted: true })),
		showAll: () => update((s) => ({ ...s, hidden: false, hinted: false })),
		hideSteps: () => update(() => HIDDEN),
	};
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
export function WorkedExampleToggle({ reveal }: { reveal: WorkedExampleReveal }) {
	return reveal.hidden && !reveal.all ? (
		<Button type="button" size="xs" variant="ghost" data-testid="worked-example-show-all" onClick={reveal.showAll}>Show all</Button>
	) : (
		<Button type="button" size="xs" variant="ghost" data-testid="worked-example-hide-steps" onClick={reveal.hideSteps}>Hide steps</Button>
	);
}

function Prose({ children, className }: { children: string; className?: string }) {
	return <ToolContentResponse mode="static" className={className}>{children}</ToolContentResponse>;
}

/** The example itself: title, source, problem, the steps shown so far, the
 *  reveal controls and, after the last step, the takeaway. `prose` sets the
 *  reading type of its markdown (the sheet's leading is looser than the
 *  chat's); the step list carries it too, so each step number centres on
 *  its step's first line. */
export function WorkedExampleContent({ example, reveal, prose }: { example: WorkedExampleData; reveal: WorkedExampleReveal; prose?: string }) {
	const hint = reveal.hinted ? example.steps[reveal.shown] : undefined;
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
			{(reveal.shown > 0 || hint) && (
				<ol data-lh-i18n="off" aria-live="polite" className={cn("flex flex-col gap-3", prose)}>
					{example.steps.slice(0, reveal.shown).map((step, index) => (
						<li key={index} data-testid="worked-example-step" className="flex gap-3">
							<StepNumber n={index + 1} />
							<div className="flex min-w-0 flex-1 flex-col gap-1">
								<Prose className={cn(prose, "font-medium")}>{step.label}</Prose>
								<Prose className={prose}>{step.detail}</Prose>
							</div>
						</li>
					))}
					{hint && (
						<li key={reveal.shown} data-testid="worked-example-step-hint" className="flex gap-3">
							<StepNumber n={reveal.shown + 1} dashed />
							<div className="flex min-w-0 flex-1 flex-col gap-1">
								<Prose className={cn(prose, "font-medium")}>{hint.label}</Prose>
							</div>
						</li>
					)}
				</ol>
			)}
			{!reveal.all && (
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
