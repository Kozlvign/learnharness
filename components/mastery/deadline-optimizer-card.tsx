"use client";
/**
 * Exam deadlines on /mastery (fork feature, docs/questions-and-mastery.md,
 * "Exam deadlines"): each deadline's countdown, the mean expected R on exam
 * day E[R(T)], how many topics reach it below the target, the reviews worth
 * the most now, a 1-click "Review for exam" challenge, and an inline editor
 * (add, change, remove) saved in the mastery settings.
 */
import { useMemo, useState } from "react";
import { CalendarClockIcon, PencilIcon, PlusIcon, SparklesIcon, Trash2Icon } from "lucide-react";
import {
	DEADLINE_TARGET_R_DEFAULT,
	DEADLINE_TARGET_R_MAX,
	DEADLINE_TARGET_R_MIN,
	MASTERY_DEADLINE_TITLE_MAX,
	MASTERY_DEADLINES_MAX,
	type DeadlineProjection,
	type MasteryDeadline,
	type MasteryEntityView,
} from "@/src/core";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { saveMasterySettingsApi } from "./api";
import { formatRetrievability, formatShortDate } from "./helpers";

interface ScopeOption {
	kind: MasteryDeadline["scopeKind"];
	id: string;
	label: string;
}

/** The courses (sessions with a plan) and bank topics a deadline can cover. */
export function deadlineScopeOptions(entities: readonly MasteryEntityView[]): ScopeOption[] {
	const chats = new Map<string, string>();
	const topics = new Map<string, string>();
	for (const entity of entities) {
		if (entity.missing) continue;
		if (entity.kind === "plan" && entity.chatId && !chats.has(entity.chatId)) {
			chats.set(entity.chatId, entity.courseTitle ?? entity.chatTitle ?? entity.planTitle ?? entity.chatId);
		} else if (entity.kind === "topic" && entity.topicId && !topics.has(entity.topicId)) {
			topics.set(entity.topicId, entity.title);
		}
	}
	const byLabel = (a: ScopeOption, b: ScopeOption) => a.label.localeCompare(b.label);
	return [
		...[...chats].map(([id, label]): ScopeOption => ({ kind: "chat", id, label })).sort(byLabel),
		...[...topics].map(([id, label]): ScopeOption => ({ kind: "topic", id, label })).sort(byLabel),
	];
}

function scopeValue(kind: MasteryDeadline["scopeKind"], id: string): string {
	return `${kind}:${id}`;
}

function todayIso(): string {
	const now = new Date();
	return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function newDeadlineId(): string {
	if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
	return `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

interface Draft {
	id: string | null;
	title: string;
	scope: string;
	targetDate: string;
	targetPercent: number;
}

function countdownLabel(projection: DeadlineProjection): string {
	if (!projection.active) return "Past";
	if (projection.daysLeft <= 0) return "Today";
	return `D-${projection.daysLeft}`;
}

export function DeadlineOptimizerCard({
	projections,
	deadlines,
	entities,
	titleOf,
	onSelectEntity,
	onReviewForExam,
	onChanged,
	busyAction,
}: {
	projections: readonly DeadlineProjection[];
	deadlines: readonly MasteryDeadline[];
	entities: readonly MasteryEntityView[];
	titleOf(key: string): string;
	onSelectEntity(key: string): void;
	onReviewForExam(deadlineId: string): void;
	/** Called after the deadlines were saved (the caller reloads the overview). */
	onChanged(): void;
	busyAction?: boolean;
}) {
	const scopes = useMemo(() => deadlineScopeOptions(entities), [entities]);
	const scopeLabel = useMemo(() => new Map(scopes.map((scope) => [scopeValue(scope.kind, scope.id), scope.label])), [scopes]);
	const [draft, setDraft] = useState<Draft | null>(null);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const save = async (next: MasteryDeadline[]) => {
		setSaving(true);
		setError(null);
		try {
			await saveMasterySettingsApi({ deadlines: next });
			setDraft(null);
			onChanged();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not save the deadlines.");
		} finally {
			setSaving(false);
		}
	};

	const startAdd = () => {
		setError(null);
		setDraft({
			id: null,
			title: "",
			scope: scopes[0] ? scopeValue(scopes[0].kind, scopes[0].id) : "",
			targetDate: "",
			targetPercent: Math.round(DEADLINE_TARGET_R_DEFAULT * 100),
		});
	};

	const startEdit = (deadline: MasteryDeadline) => {
		setError(null);
		setDraft({
			id: deadline.id,
			title: deadline.title,
			scope: scopeValue(deadline.scopeKind, deadline.scopeId),
			targetDate: deadline.targetDate,
			targetPercent: Math.round((deadline.targetR ?? DEADLINE_TARGET_R_DEFAULT) * 100),
		});
	};

	const submitDraft = () => {
		if (!draft) return;
		const title = draft.title.replace(/\s+/g, " ").trim();
		const separator = draft.scope.indexOf(":");
		const scopeKind = draft.scope.slice(0, separator);
		const scopeId = draft.scope.slice(separator + 1);
		if (!title) return setError("Give the exam a name.");
		if (separator < 0 || (scopeKind !== "chat" && scopeKind !== "topic") || !scopeId) return setError("Choose what the exam covers.");
		if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.targetDate)) return setError("Choose the exam date.");
		const targetR = Math.round(draft.targetPercent) / 100;
		const deadline: MasteryDeadline = {
			id: draft.id ?? newDeadlineId(),
			scopeKind,
			scopeId,
			title: title.slice(0, MASTERY_DEADLINE_TITLE_MAX),
			targetDate: draft.targetDate,
			...(targetR !== DEADLINE_TARGET_R_DEFAULT ? { targetR } : {}),
		};
		const next = draft.id ? deadlines.map((item) => (item.id === draft.id ? deadline : item)) : [...deadlines, deadline];
		void save(next);
	};

	const remove = (deadlineId: string) => void save(deadlines.filter((item) => item.id !== deadlineId));

	const minPercent = Math.round(DEADLINE_TARGET_R_MIN * 100);
	const maxPercent = Math.round(DEADLINE_TARGET_R_MAX * 100);

	return (
		<section data-testid="deadline-optimizer" className="flex flex-col gap-3 rounded-xl border border-border bg-card px-5 py-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
					<CalendarClockIcon aria-hidden className="size-4 text-primary" /> Exam deadlines
				</h2>
				{!draft && deadlines.length < MASTERY_DEADLINES_MAX && (
					<Button size="xs" variant="outline" data-testid="deadline-add" disabled={saving || scopes.length === 0} onClick={startAdd}>
						<PlusIcon aria-hidden /> Add exam
					</Button>
				)}
			</div>

			{projections.length === 0 && !draft && (
				<p className="text-xs text-muted-foreground">
					{scopes.length === 0
						? "Study a course or answer questions in a bank topic first; then add its exam date here."
						: "Add an exam date to see what to review before it, and how much you are likely to recall on the day."}
				</p>
			)}

			{projections.length > 0 && (
				<ul className="flex flex-col gap-2">
					{projections.map((projection) => {
						const { deadline } = projection;
						const scope = scopeLabel.get(scopeValue(deadline.scopeKind, deadline.scopeId));
						const below = projection.expectedR !== null && projection.expectedR < projection.targetR;
						return (
							<li
								key={deadline.id}
								data-testid="deadline-row"
								className={cn("flex flex-col gap-2 rounded-lg border border-border/70 bg-muted/20 px-3.5 py-2.5 text-xs", !projection.active && "opacity-70")}
							>
								<div className="flex flex-wrap items-center justify-between gap-2">
									<div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
										<span
											className={cn(
												"rounded-full border px-2 py-0.5 font-semibold tabular-nums",
												projection.active && projection.daysLeft <= 7 ? "border-[color:var(--lh-warning)] text-[color:var(--lh-warning)]" : "border-border text-foreground",
											)}
										>
											{countdownLabel(projection)}
										</span>
										<span data-lh-i18n="off" className="truncate font-semibold text-foreground">{deadline.title}</span>
										<span className="text-muted-foreground">
											{formatShortDate(projection.targetAt)} · {deadline.scopeKind === "chat" ? "Course" : "Topic"}
											{scope ? ": " : ""}
											{scope && <span data-lh-i18n="off">{scope}</span>}
										</span>
									</div>
									<div className="flex shrink-0 items-center gap-1">
										{projection.active && (
											<Button
												size="xs"
												disabled={busyAction || saving}
												data-testid="deadline-review"
												onClick={() => onReviewForExam(deadline.id)}
											>
												<SparklesIcon aria-hidden /> Review for exam
											</Button>
										)}
										<Button size="icon-xs" variant="ghost" aria-label="Edit exam" title="Edit exam" disabled={saving} onClick={() => startEdit(deadline)}>
											<PencilIcon aria-hidden />
										</Button>
										<Button size="icon-xs" variant="ghost" aria-label="Remove exam" title="Remove exam" disabled={saving} onClick={() => remove(deadline.id)}>
											<Trash2Icon aria-hidden />
										</Button>
									</div>
								</div>
								<p className="text-muted-foreground">
									Expected recall on exam day:{" "}
									<strong className={cn("tabular-nums", below ? "text-[color:var(--lh-warning)]" : "text-foreground")}>
										{formatRetrievability(projection.expectedR)}
									</strong>{" "}
									(target {formatRetrievability(projection.targetR)}) ·{" "}
									<strong className="tabular-nums text-foreground">{projection.belowTarget}</strong> of {projection.tracked} below target
									{projection.unlearned > 0 && <> · {projection.unlearned} not learned yet</>}
								</p>
								{projection.active && projection.top.length > 0 && (
									<div className="flex flex-wrap items-center gap-1.5">
										<span className="text-muted-foreground">Review first:</span>
										{projection.top.slice(0, 4).map((item) => (
											<button
												key={item.key}
												type="button"
												onClick={() => onSelectEntity(item.key)}
												title={`Recall on exam day ${formatRetrievability(item.rAtExam)} now, ${formatRetrievability(item.rAtExamIfReviewed)} if reviewed today`}
												className="rounded-full border border-border bg-background px-2 py-0.5 hover:border-foreground/40"
											>
												<span data-lh-i18n="off" className="font-medium text-foreground">{titleOf(item.key)}</span>
												<span className="ml-1 tabular-nums text-muted-foreground">
													{formatRetrievability(item.rAtExam)} → {formatRetrievability(item.rAtExamIfReviewed)}
												</span>
											</button>
										))}
									</div>
								)}
							</li>
						);
					})}
				</ul>
			)}

			{draft && (
				<form
					data-testid="deadline-form"
					className="grid grid-cols-1 gap-3 rounded-lg border border-border bg-background/60 p-3 text-xs sm:grid-cols-2"
					onSubmit={(event) => {
						event.preventDefault();
						submitDraft();
					}}
				>
					<label className="flex flex-col gap-1">
						<span className="text-muted-foreground">Exam name</span>
						<Input
							value={draft.title}
							maxLength={MASTERY_DEADLINE_TITLE_MAX}
							onChange={(event) => setDraft({ ...draft, title: event.target.value })}
							placeholder="Midterm, certification, final…"
							className="h-8 text-xs"
						/>
					</label>
					<label className="flex flex-col gap-1">
						<span className="text-muted-foreground">Covers</span>
						<select
							value={draft.scope}
							onChange={(event) => setDraft({ ...draft, scope: event.target.value })}
							className="h-8 rounded-md border border-border bg-background px-2 text-xs text-foreground"
						>
							{draft.scope && !scopeLabel.has(draft.scope) && <option value={draft.scope}>Removed scope</option>}
							{scopes.some((scope) => scope.kind === "chat") && (
								<optgroup label="Courses">
									{scopes
										.filter((scope) => scope.kind === "chat")
										.map((scope) => (
											<option key={scopeValue(scope.kind, scope.id)} value={scopeValue(scope.kind, scope.id)} data-lh-i18n="off">
												{scope.label}
											</option>
										))}
								</optgroup>
							)}
							{scopes.some((scope) => scope.kind === "topic") && (
								<optgroup label="Bank topics">
									{scopes
										.filter((scope) => scope.kind === "topic")
										.map((scope) => (
											<option key={scopeValue(scope.kind, scope.id)} value={scopeValue(scope.kind, scope.id)} data-lh-i18n="off">
												{scope.label}
											</option>
										))}
								</optgroup>
							)}
						</select>
					</label>
					<label className="flex flex-col gap-1">
						<span className="text-muted-foreground">Exam date (09:00)</span>
						<input
							type="date"
							value={draft.targetDate}
							min={draft.id ? undefined : todayIso()}
							onChange={(event) => setDraft({ ...draft, targetDate: event.target.value })}
							className="h-8 rounded-md border border-border bg-background px-2 text-xs text-foreground"
						/>
					</label>
					<label className="flex flex-col gap-1">
						<span className="text-muted-foreground">Target recall on the day</span>
						<span className="flex items-center gap-2">
							<input
								type="range"
								min={minPercent}
								max={maxPercent}
								step={1}
								value={draft.targetPercent}
								onChange={(event) => setDraft({ ...draft, targetPercent: Number(event.target.value) })}
								className="flex-1"
								aria-label="Target recall on the day"
							/>
							<span className="w-10 text-right tabular-nums text-foreground">{draft.targetPercent}%</span>
						</span>
					</label>
					<div className="flex items-center justify-end gap-2 sm:col-span-2">
						<Button type="button" size="xs" variant="ghost" disabled={saving} onClick={() => { setDraft(null); setError(null); }}>
							Cancel
						</Button>
						<Button type="submit" size="xs" disabled={saving} data-testid="deadline-save">
							{draft.id ? "Save exam" : "Add exam"}
						</Button>
					</div>
				</form>
			)}

			{error && <p role="alert" className="text-xs text-destructive">{error}</p>}
		</section>
	);
}
