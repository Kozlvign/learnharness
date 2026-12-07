"use client";
/**
 * Commit & Check AI question generator dialog: free study request, Atlas/plan
 * nodes, or Knowledge Graph propositions, with explicit token preflight
 * (fork feature, docs/questions-and-mastery.md — M3).
 */
import { useEffect, useMemo, useState } from "react";
import { SparklesIcon } from "lucide-react";
import {
	isWildEligibleStage,
	QUESTION_DIFFICULTIES,
	QUESTION_KINDS,
	QUESTION_RUNG_MAX,
	QUESTION_RUNG_MIN,
	QUESTION_WILD_KINDS,
	type BankQuestionKind,
	type QuestionDifficulty,
	type QuestionGenerateSource,
	type QuestionNotebook,
	type QuestionPreflightGenerate,
	type QuestionTopic,
	type QuestionWildKind,
} from "@/src/core";
import { HostDialog } from "@/components/host-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
	fetchGenerationSourcesApi,
	preflightGenerateApi,
	startGenerateJobApi,
	type GenerationSourcesCatalog,
} from "./api";
import { DIFFICULTY_LABEL, KIND_LABEL, WILD_KIND_LABEL } from "./labels";
import { flattenTopics } from "./topics";

export interface GenerateDialogInitial {
	mode?: "prompt" | "atlas" | "graph";
	prompt?: string;
	topicId?: string;
	links?: string[];
	/** Fork: prefill from the Mastery drawer (a gate's formats, rungs and
	 *  focus — docs/questions-and-mastery.md). */
	kinds?: BankQuestionKind[];
	rungMin?: number;
	rungMax?: number;
	focus?: string;
}

export function QuestionGenerateDialog({
	topics,
	notebooks,
	initial,
	onClose,
	onStarted,
}: {
	topics: QuestionTopic[];
	notebooks: Array<Pick<QuestionNotebook, "id" | "name">>;
	initial?: GenerateDialogInitial;
	onClose(): void;
	onStarted(): void;
}) {
	const [mode, setMode] = useState<"prompt" | "atlas" | "graph">(initial?.mode ?? "prompt");
	const [catalog, setCatalog] = useState<GenerationSourcesCatalog | null>(null);
	const [prompt, setPrompt] = useState(initial?.prompt ?? "");
	const [style, setStyle] = useState("");
	const [chatId, setChatId] = useState("");
	const [planId, setPlanId] = useState("");
	const [nodeIds, setNodeIds] = useState<string[]>([]);
	const [propSearch, setPropSearch] = useState("");
	const [propositionIds, setPropositionIds] = useState<string[]>([]);
	const [focus, setFocus] = useState(initial?.focus ?? "");
	const [count, setCount] = useState(5);
	const [kinds, setKinds] = useState<BankQuestionKind[]>(initial?.kinds && initial.kinds.length > 0 ? initial.kinds : ["mcq"]);
	const [rungMin, setRungMin] = useState(initial?.rungMin ?? 2);
	const [rungMax, setRungMax] = useState(Math.max(initial?.rungMax ?? 4, initial?.rungMin ?? 2));
	const [difficulty, setDifficulty] = useState<QuestionDifficulty | "">("");
	const [topicId, setTopicId] = useState(initial?.topicId ?? "");
	const [notebookId, setNotebookId] = useState("");
	const [wildEnabled, setWildEnabled] = useState(false);
	const [wildSubtype, setWildSubtype] = useState<QuestionWildKind | "">("");
	const [preflight, setPreflight] = useState<QuestionPreflightGenerate | null>(null);
	const [preflighting, setPreflighting] = useState(false);
	const [starting, setStarting] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let cancelled = false;
		fetchGenerationSourcesApi()
			.then((data) => {
				if (cancelled) return;
				setCatalog(data);
				if (data.courses[0]) {
					setChatId(data.courses[0].chatId);
					setPlanId(data.courses[0].plans[0]?.planId ?? "");
				}
			})
			.catch(() => { /* keep prompt mode usable */ });
		return () => { cancelled = true; };
	}, []);

	const flatTopics = flattenTopics(topics);
	const activeCourse = catalog?.courses.find((c) => c.chatId === chatId);
	const activePlan = activeCourse?.plans.find((p) => p.planId === planId) ?? activeCourse?.plans[0];
	const filteredProps = useMemo(() => {
		const list = catalog?.propositions ?? [];
		const q = propSearch.trim().toLowerCase();
		if (!q) return list.slice(0, 80);
		return list.filter((p) => p.name.toLowerCase().includes(q) || p.statement.toLowerCase().includes(q)).slice(0, 80);
	}, [catalog, propSearch]);

	const toggleKind = (k: BankQuestionKind) => {
		setPreflight(null);
		setKinds((prev) => (prev.includes(k) ? (prev.length > 1 ? prev.filter((item) => item !== k) : prev) : [...prev, k]));
	};

	const buildSource = (): QuestionGenerateSource => {
		if (mode === "prompt") {
			return { mode: "prompt", prompt: prompt.trim(), ...(style.trim() ? { style: style.trim() } : {}) };
		}
		if (mode === "atlas") {
			return { mode: "atlas", chatId, ...(activePlan ? { planId: activePlan.planId } : {}), nodeIds, ...(focus.trim() ? { focus: focus.trim() } : {}) };
		}
		return { mode: "graph", propositionIds, ...(focus.trim() ? { focus: focus.trim() } : {}) };
	};

	const wildTargetBlocked = useMemo(() => {
		if (!wildEnabled) return false;
		if (mode === "atlas" && nodeIds.length > 0 && activePlan) {
			const pickedNodes = activePlan.nodes.filter((n) => nodeIds.includes(n.id));
			return pickedNodes.length > 0 && !pickedNodes.some((n) => isWildEligibleStage(n.stage));
		}
		if (mode === "graph" && propositionIds.length > 0 && catalog) {
			const pickedProps = catalog.propositions.filter((p) => propositionIds.includes(p.id));
			return pickedProps.length > 0 && !pickedProps.some((p) => isWildEligibleStage(p.stage));
		}
		return false;
	}, [wildEnabled, mode, nodeIds, activePlan, propositionIds, catalog]);

	const buildBody = () => ({
		source: buildSource(),
		count,
		kinds,
		rungMin,
		rungMax,
		...(difficulty ? { difficulty } : {}),
		...(topicId ? { topicId } : {}),
		...(initial?.links ? { links: initial.links } : {}),
		...(notebookId ? { notebookId } : {}),
		...(wildEnabled ? { wildMode: { enabled: true as const, ...(wildSubtype ? { subtype: wildSubtype } : {}) } } : {}),
	});

	const runPreflight = async () => {
		setPreflighting(true);
		setError(null);
		try {
			const res = await preflightGenerateApi(buildBody());
			setPreflight(res.preflight);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not prepare generation.");
		} finally {
			setPreflighting(false);
		}
	};

	const confirmStart = async () => {
		setStarting(true);
		setError(null);
		try {
			await startGenerateJobApi(buildBody());
			onStarted();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not start generation.");
		} finally {
			setStarting(false);
		}
	};

	return (
		<HostDialog
			open
			onClose={() => {
				onClose();
				return "closed";
			}}
			aria-label="Generate questions with AI"
			backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80" }}
			frame={<div data-testid="question-generate-dialog" onClick={(event) => event.stopPropagation()} className="mx-4 flex max-h-[90dvh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xl" />}
		>
			<div className="flex items-center justify-between border-b border-border px-5 py-3.5">
				<h2 className="flex items-center gap-2 font-title text-xl">
					<SparklesIcon aria-hidden className="size-5 text-primary" /> Generate questions (Commit & Check)
				</h2>
				<Button size="sm" variant="ghost" onClick={onClose}>Close</Button>
			</div>

			<div className="flex flex-col gap-4 overflow-y-auto px-5 py-4 text-sm">
				<div role="tablist" className="flex gap-1 rounded-md border border-border bg-muted/30 p-1 text-xs">
					{([
						["prompt", "By study request"],
						["atlas", "From Atlas / course"],
						["graph", "From Knowledge Graph"],
					] as const).map(([key, label]) => (
						<button
							key={key}
							type="button"
							role="tab"
							aria-selected={mode === key}
							onClick={() => { setMode(key); setPreflight(null); setError(null); }}
							className={cn(
								"flex-1 rounded px-2.5 py-1.5 font-medium transition-colors",
								mode === key ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
							)}
						>
							{label}
						</button>
					))}
				</div>

				{mode === "prompt" && (
					<div className="flex flex-col gap-3">
						<label className="flex flex-col gap-1 text-xs text-muted-foreground">
							What should the questions test?
							<Textarea
								data-testid="generate-prompt"
								rows={3}
								value={prompt}
								onChange={(e) => { setPrompt(e.target.value); setPreflight(null); }}
								placeholder="e.g. Controle de constitucionalidade (ADI, ADC, ADPF) com casos de fronteira; ou limites laterais e continuidade (Stewart 2.2–2.5)."
							/>
						</label>
						<label className="flex flex-col gap-1 text-xs text-muted-foreground">
							Style or exam board (optional)
							<Input
								value={style}
								onChange={(e) => { setStyle(e.target.value); setPreflight(null); }}
								placeholder="e.g. Cebraspe, FCC, FGV, MIT 18.01, proof-heavy"
							/>
						</label>
					</div>
				)}

				{mode === "atlas" && (
					<div className="flex flex-col gap-3">
						{!catalog || catalog.courses.length === 0 ? (
							<p className="text-xs text-muted-foreground">No courses with crystallized plan nodes yet.</p>
						) : (
							<>
								<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
									<label className="flex flex-col gap-1 text-xs text-muted-foreground">
										Course
										<select
											value={chatId}
											onChange={(e) => {
												const nextId = e.target.value;
												setChatId(nextId);
												const course = catalog.courses.find((c) => c.chatId === nextId);
												setPlanId(course?.plans[0]?.planId ?? "");
												setNodeIds([]);
												setPreflight(null);
											}}
											className="h-9 rounded-md border border-input bg-background px-2 text-sm text-foreground"
										>
											{catalog.courses.map((c) => <option key={c.chatId} value={c.chatId}>{c.title}</option>)}
										</select>
									</label>
									{activeCourse && activeCourse.plans.length > 1 && (
										<label className="flex flex-col gap-1 text-xs text-muted-foreground">
											Plan
											<select
												value={activePlan?.planId ?? ""}
												onChange={(e) => { setPlanId(e.target.value); setNodeIds([]); setPreflight(null); }}
												className="h-9 rounded-md border border-input bg-background px-2 text-sm text-foreground"
											>
												{activeCourse.plans.map((p) => <option key={p.planId} value={p.planId}>{p.title}</option>)}
											</select>
										</label>
									)}
								</div>
								{activePlan && (
									<div className="flex flex-col gap-1.5">
										<div className="flex items-center justify-between text-xs text-muted-foreground">
											<span>Plan nodes ({nodeIds.length} selected)</span>
											<button
												type="button"
												className="underline hover:text-foreground"
												onClick={() => {
													setNodeIds(nodeIds.length === activePlan.nodes.length ? [] : activePlan.nodes.map((n) => n.id));
													setPreflight(null);
												}}
											>
												{nodeIds.length === activePlan.nodes.length ? "Clear all" : "Select all"}
											</button>
										</div>
										<div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto rounded-md border border-border p-2">
											{activePlan.nodes.map((node) => {
												const picked = nodeIds.includes(node.id);
												return (
													<button
														key={node.id}
														type="button"
														onClick={() => {
															setNodeIds((prev) => (prev.includes(node.id) ? prev.filter((id) => id !== node.id) : [...prev, node.id]));
															setPreflight(null);
														}}
														className={cn(
															"rounded-full border px-2.5 py-0.5 text-xs transition-colors",
															picked ? "border-primary bg-primary/15 text-foreground" : "border-border text-muted-foreground hover:text-foreground",
														)}
													>
														<span data-lh-i18n="off">{node.title}</span>
													</button>
												);
											})}
										</div>
									</div>
								)}
								<Input value={focus} onChange={(e) => setFocus(e.target.value)} placeholder="Optional focus (e.g. edge cases, proofs, common traps)" />
							</>
						)}
					</div>
				)}

				{mode === "graph" && (
					<div className="flex flex-col gap-2.5">
						<Input value={propSearch} onChange={(e) => setPropSearch(e.target.value)} placeholder="Filter propositions…" />
						<div className="flex max-h-44 flex-col gap-1 overflow-y-auto rounded-md border border-border p-2">
							{filteredProps.length === 0 ? (
								<p className="text-xs text-muted-foreground">No propositions found in your knowledge graph.</p>
							) : filteredProps.map((prop) => {
								const picked = propositionIds.includes(prop.id);
								return (
									<label key={prop.id} className="flex cursor-pointer items-start gap-2 rounded px-1.5 py-1 text-xs hover:bg-muted/40">
										<input
											type="checkbox"
											className="mt-0.5"
											checked={picked}
											onChange={() => {
												setPropositionIds((prev) => (prev.includes(prop.id) ? prev.filter((id) => id !== prop.id) : [...prev, prop.id]));
												setPreflight(null);
											}}
										/>
										<span data-lh-i18n="off" className="min-w-0 flex-1">
											<span className="font-medium text-foreground">{prop.name}</span>
											{prop.statement ? <span className="text-muted-foreground"> — {prop.statement.slice(0, 120)}</span> : null}
										</span>
									</label>
								);
							})}
						</div>
						<Input value={focus} onChange={(e) => setFocus(e.target.value)} placeholder="Optional focus (e.g. discrimination between similar ideas)" />
					</div>
				)}

				<div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
					<label className="flex flex-col gap-1 text-xs text-muted-foreground">
						Questions
						<Input
							type="number"
							min={1}
							max={30}
							value={count}
							onChange={(e) => { setCount(Math.max(1, Math.min(30, Number(e.target.value) || 1))); setPreflight(null); }}
						/>
					</label>
					<label className="flex flex-col gap-1 text-xs text-muted-foreground">
						Min rung
						<Input
							type="number"
							min={QUESTION_RUNG_MIN}
							max={QUESTION_RUNG_MAX}
							value={rungMin}
							onChange={(e) => { setRungMin(Number(e.target.value) || 1); setPreflight(null); }}
						/>
					</label>
					<label className="flex flex-col gap-1 text-xs text-muted-foreground">
						Max rung
						<Input
							type="number"
							min={QUESTION_RUNG_MIN}
							max={QUESTION_RUNG_MAX}
							value={rungMax}
							onChange={(e) => { setRungMax(Number(e.target.value) || 6); setPreflight(null); }}
						/>
					</label>
					<label className="flex flex-col gap-1 text-xs text-muted-foreground">
						Difficulty
						<select
							value={difficulty}
							onChange={(e) => { setDifficulty(e.target.value as QuestionDifficulty | ""); setPreflight(null); }}
							className="h-9 rounded-md border border-input bg-background px-2 text-sm text-foreground"
						>
							<option value="">Any</option>
							{QUESTION_DIFFICULTIES.map((d) => <option key={d} value={d}>{DIFFICULTY_LABEL[d]}</option>)}
						</select>
					</label>
				</div>

				<div className="flex flex-wrap items-center gap-2 text-xs">
					<span className="text-muted-foreground">Types:</span>
					{QUESTION_KINDS.map((k) => (
						<button
							key={k}
							type="button"
							aria-pressed={kinds.includes(k)}
							onClick={() => toggleKind(k)}
							className={cn(
								"rounded-full border px-2.5 py-0.5 transition-colors",
								kinds.includes(k) ? "border-primary bg-primary/15 text-foreground" : "border-border text-muted-foreground hover:text-foreground",
							)}
						>
							{KIND_LABEL[k]}
						</button>
					))}
					<button
						type="button"
						data-testid="generate-preset-error-hunt"
						onClick={() => {
							setKinds(["error_hunt"]);
							setRungMin(4);
							setRungMax(6);
							setCount((prev) => Math.max(4, prev));
							setPreflight(null);
						}}
						className="ml-auto rounded-full border border-dashed border-border px-2.5 py-0.5 text-xs text-muted-foreground transition-colors hover:border-primary hover:text-foreground"
					>
						Error hunt preset (R4–6 · ~25% solid)
					</button>
				</div>
				{kinds.includes("error_hunt") && (
					<p className="text-xs text-muted-foreground">
						Error hunts target rungs 4–6; batches of 4+ automatically include at least 20% completely solid solutions to train verification rigor.
					</p>
				)}

				<div className="flex flex-col gap-2 rounded-md border border-border/80 bg-muted/20 p-2.5 text-xs">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<label className="flex cursor-pointer items-center gap-2 font-medium text-foreground">
							<input
								type="checkbox"
								checked={wildEnabled}
								onChange={(e) => {
									setWildEnabled(e.target.checked);
									setPreflight(null);
								}}
								data-testid="generate-wild-mode-toggle"
							/>
							Wild Mode (proficient+)
						</label>
						{wildEnabled && (
							<select
								aria-label="Wild Mode subtype"
								value={wildSubtype}
								onChange={(e) => {
									setWildSubtype(e.target.value as QuestionWildKind | "");
									setPreflight(null);
								}}
								className="h-7 rounded-md border border-input bg-background px-2 text-xs text-foreground"
								data-testid="generate-wild-subtype"
							>
								<option value="">Mixed subtypes</option>
								{QUESTION_WILD_KINDS.map((wk) => (
									<option key={wk} value={wk}>
										{WILD_KIND_LABEL[wk]}
									</option>
								))}
							</select>
						)}
					</div>
					<p className="text-muted-foreground">
						Real-world messy framing: irrelevant givens, missing premises to identify first, or rival tradeoffs. Unlocks once at least one target concept is Proficient.
					</p>
					{wildTargetBlocked && (
						<p className="text-[color:var(--lh-warning)]">
							None of the currently selected targets have reached Proficient yet. Pick a proficient concept or turn off Wild Mode.
						</p>
					)}
				</div>

				<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
					<label className="flex flex-col gap-1 text-xs text-muted-foreground">
						Save into topic (optional)
						<select
							value={topicId}
							onChange={(e) => setTopicId(e.target.value)}
							className="h-9 rounded-md border border-input bg-background px-2 text-sm text-foreground"
						>
							<option value="">No topic</option>
							{flatTopics.map(({ topic, depth }) => (
								<option key={topic.id} value={topic.id}>{"— ".repeat(depth)}{topic.name}</option>
							))}
						</select>
					</label>
					<label className="flex flex-col gap-1 text-xs text-muted-foreground">
						Add to notebook (optional)
						<select
							value={notebookId}
							onChange={(e) => setNotebookId(e.target.value)}
							className="h-9 rounded-md border border-input bg-background px-2 text-sm text-foreground"
						>
							<option value="">None</option>
							{notebooks.map((nb) => <option key={nb.id} value={nb.id}>{nb.name}</option>)}
						</select>
					</label>
				</div>

				{preflight && (
					<div data-testid="generate-preflight" className="rounded-md border border-border bg-muted/30 px-3.5 py-2.5 text-xs">
						<p className="font-medium text-foreground">
							Ready to generate {preflight.questionCount} {preflight.questionCount === 1 ? "question" : "questions"} (<span data-lh-i18n="off">{preflight.title}</span>)
						</p>
						<p className="mt-1 text-muted-foreground">
							{preflight.batchCount} {preflight.batchCount === 1 ? "batch" : "batches"} · ~{preflight.fullInputTokensEst.toLocaleString()} estimated input tokens · every question is solved and shortcut-checked before saving.
						</p>
					</div>
				)}

				{error && <p role="alert" className="text-xs text-destructive">{error}</p>}
			</div>

			<div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3">
				<Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
				{!preflight ? (
					<Button size="sm" variant="outline" disabled={preflighting} data-testid="preflight-generate" onClick={() => void runPreflight()}>
						{preflighting ? "Checking…" : "Estimate & preview"}
					</Button>
				) : (
					<Button size="sm" disabled={starting} data-testid="confirm-generate" onClick={() => void confirmStart()}>
						{starting ? "Starting…" : "Start generation"}
					</Button>
				)}
			</div>
		</HostDialog>
	);
}
