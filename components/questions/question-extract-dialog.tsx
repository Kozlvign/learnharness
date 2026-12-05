"use client";
/**
 * Import PDF / text exercises into the question bank with explicit page-range
 * selection and token preflight (fork feature, docs/questions-and-mastery.md — M3).
 */
import { useEffect, useRef, useState } from "react";
import { FileUpIcon, Loader2Icon } from "lucide-react";
import {
	QUESTION_CHUNK_BUDGET_DEFAULT,
	type AtlasPageRange,
	type QuestionNotebook,
	type QuestionPreflightExtract,
	type QuestionSourceSummary,
	type QuestionTopic,
} from "@/src/core";
import { HostDialog } from "@/components/host-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { loadLocalQuestionSourceApi, preflightExtractApi, startExtractJobApi, uploadQuestionSourceApi } from "./api";
import { flattenTopics } from "./topics";

export function QuestionExtractDialog({
	topics,
	notebooks,
	defaultTopicId,
	initialLocalPdfPath,
	initialPageRanges,
	initialLinks,
	initialSourceLabel,
	onClose,
	onStarted,
}: {
	topics: QuestionTopic[];
	notebooks: Array<Pick<QuestionNotebook, "id" | "name">>;
	defaultTopicId?: string;
	initialLocalPdfPath?: string | null;
	initialPageRanges?: readonly AtlasPageRange[];
	initialLinks?: readonly string[];
	initialSourceLabel?: string;
	onClose(): void;
	onStarted(): void;
}) {
	const firstRange = initialPageRanges?.find((r) => !r.isAnswerKey) ?? initialPageRanges?.[0];
	const [source, setSource] = useState<QuestionSourceSummary | null>(null);
	const [uploading, setUploading] = useState(false);
	const [pageFrom, setPageFrom] = useState(firstRange ? String(firstRange.pageFrom) : "");
	const [pageTo, setPageTo] = useState(firstRange ? String(firstRange.pageTo) : "");
	const [sourceLabel, setSourceLabel] = useState(initialSourceLabel ?? "");
	const [board, setBoard] = useState("");
	const [year, setYear] = useState("");
	const [topicId, setTopicId] = useState(defaultTopicId ?? "");
	const [notebookId, setNotebookId] = useState("");
	const [generateCommentary, setGenerateCommentary] = useState(true);
	const [preflight, setPreflight] = useState<QuestionPreflightExtract | null>(null);
	const [preflighting, setPreflighting] = useState(false);
	const [starting, setStarting] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const abortRef = useRef<AbortController | null>(null);
	const fileInputRef = useRef<HTMLInputElement>(null);

	useEffect(() => () => abortRef.current?.abort(), []);

	// Auto-load local PDF referenced in the course chat when provided.
	useEffect(() => {
		if (!initialLocalPdfPath) return;
		abortRef.current?.abort();
		const ctrl = new AbortController();
		abortRef.current = ctrl;
		setUploading(true);
		setError(null);
		loadLocalQuestionSourceApi(initialLocalPdfPath, ctrl.signal)
			.then((loaded) => {
				if (ctrl.signal.aborted) return;
				setSource(loaded);
				setSourceLabel((prev) => prev || loaded.name.replace(/\.(pdf|txt|md)$/i, ""));
				if (!firstRange && loaded.isPdf && loaded.totalPages > 0) {
					setPageFrom("1");
					setPageTo(String(loaded.totalPages));
				}
			})
			.catch((err: unknown) => {
				if (!ctrl.signal.aborted) {
					setError(err instanceof Error ? `${err.message} You can still upload the PDF manually below.` : "Could not load local PDF; upload it manually below.");
				}
			})
			.finally(() => {
				if (!ctrl.signal.aborted) setUploading(false);
			});
	}, [initialLocalPdfPath]);

	const flatTopics = flattenTopics(topics);

	const handleFile = async (file: File | undefined) => {
		if (!file) return;
		abortRef.current?.abort();
		const ctrl = new AbortController();
		abortRef.current = ctrl;
		setUploading(true);
		setError(null);
		setPreflight(null);
		try {
			const uploaded = await uploadQuestionSourceApi(file, ctrl.signal);
			setSource(uploaded);
			setSourceLabel(uploaded.name.replace(/\.(pdf|txt|md)$/i, ""));
			if (uploaded.isPdf && uploaded.totalPages > 0) {
				setPageFrom("1");
				setPageTo(String(uploaded.totalPages));
			} else {
				setPageFrom("");
				setPageTo("");
			}
		} catch (err) {
			if (!ctrl.signal.aborted) {
				setError(err instanceof Error ? err.message : "Could not convert this file.");
			}
		} finally {
			setUploading(false);
		}
	};

	const buildBody = () => ({
		sourceId: source!.id,
		...(pageFrom.trim() ? { pageFrom: Number(pageFrom) } : {}),
		...(pageTo.trim() ? { pageTo: Number(pageTo) } : {}),
		chunkBudgetTokens: QUESTION_CHUNK_BUDGET_DEFAULT,
		generateCommentary,
		...(sourceLabel.trim() ? { sourceLabel: sourceLabel.trim() } : {}),
		...(board.trim() ? { board: board.trim() } : {}),
		...(year.trim() && Number.isInteger(Number(year)) ? { year: Number(year) } : {}),
		...(topicId ? { topicId } : {}),
		...(notebookId ? { notebookId } : {}),
		...(initialLinks && initialLinks.length > 0 ? { links: [...initialLinks] } : {}),
	});

	const runPreflight = async () => {
		if (!source) return;
		setPreflighting(true);
		setError(null);
		try {
			const res = await preflightExtractApi(buildBody());
			setPreflight(res.preflight);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not run preflight.");
		} finally {
			setPreflighting(false);
		}
	};

	const confirmStart = async () => {
		if (!source) return;
		setStarting(true);
		setError(null);
		try {
			await startExtractJobApi(buildBody());
			onStarted();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not start extraction.");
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
			aria-label="Extract questions from PDF or text"
			backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80" }}
			frame={<div data-testid="question-extract-dialog" onClick={(event) => event.stopPropagation()} className="mx-4 flex max-h-[90dvh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xl" />}
		>
			<div className="flex items-center justify-between border-b border-border px-5 py-3.5">
				<h2 className="font-title text-xl">Extract from PDF or text</h2>
				<Button size="sm" variant="ghost" onClick={onClose}>Close</Button>
			</div>
			<div className="flex flex-col gap-4 overflow-y-auto px-5 py-4 text-sm">
				<div className="flex flex-col gap-2">
					<input
						ref={fileInputRef}
						type="file"
						accept=".pdf,.txt,.md,application/pdf,text/plain,text/markdown"
						className="hidden"
						onChange={(e) => void handleFile(e.target.files?.[0])}
					/>
					<div className="flex flex-wrap items-center gap-2">
						<Button size="sm" variant="outline" disabled={uploading} onClick={() => fileInputRef.current?.click()}>
							{uploading ? <Loader2Icon className="size-4 animate-spin" /> : <FileUpIcon className="size-4" />}
							{source ? "Choose another file" : "Choose PDF or text file"}
						</Button>
						{source && (
							<span data-lh-i18n="off" className="text-xs text-muted-foreground">
								{source.name}
								{source.isPdf ? ` · ${source.textPages}/${source.totalPages} text pages` : ""}
								{` · ~${source.estimatedSourceTokens.toLocaleString()} tokens`}
							</span>
						)}
					</div>
					{source && source.notices.length > 0 && (
						<ul className="flex flex-col gap-1 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
							{source.notices.map((notice, i) => <li key={i}>{notice}</li>)}
						</ul>
					)}
				</div>

				{source && (
					<>
						{initialPageRanges && initialPageRanges.length > 0 && source.isPdf && (
							<div className="flex flex-col gap-1.5">
								<span className="text-xs text-muted-foreground">Detected ranges from plan sources (click to select)</span>
								<div className="flex flex-wrap gap-1.5">
									{initialPageRanges.map((range, idx) => {
										const active = pageFrom === String(range.pageFrom) && pageTo === String(range.pageTo);
										return (
											<button
												key={`${range.pageFrom}-${range.pageTo}-${idx}`}
												type="button"
												onClick={() => {
													setPageFrom(String(range.pageFrom));
													setPageTo(String(range.pageTo));
													setSourceLabel(range.label.slice(0, 120));
													setPreflight(null);
												}}
												className={`cursor-pointer rounded-md border px-2 py-1 text-left text-[11px] transition-colors ${
													active
														? "border-primary bg-primary/10 font-medium text-foreground"
														: "border-border/70 bg-muted/30 text-muted-foreground hover:bg-accent hover:text-foreground"
												}`}
											>
												<span data-lh-i18n="off">{range.label}</span>
											</button>
										);
									})}
								</div>
							</div>
						)}
						{source.isPdf && source.totalPages > 0 && (
							<div className="grid grid-cols-2 gap-3">
								<label className="flex flex-col gap-1 text-xs text-muted-foreground">
									Start page
									<Input
										type="number"
										min={1}
										max={source.totalPages}
										value={pageFrom}
										onChange={(e) => { setPageFrom(e.target.value); setPreflight(null); }}
									/>
								</label>
								<label className="flex flex-col gap-1 text-xs text-muted-foreground">
									End page
									<Input
										type="number"
										min={1}
										max={source.totalPages}
										value={pageTo}
										onChange={(e) => { setPageTo(e.target.value); setPreflight(null); }}
									/>
								</label>
							</div>
						)}

						<div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
							<label className="flex flex-col gap-1 text-xs text-muted-foreground sm:col-span-2">
								Source label
								<Input
									value={sourceLabel}
									onChange={(e) => setSourceLabel(e.target.value)}
									placeholder="e.g. Stewart Ch. 2.2 or ENEM 2024"
								/>
							</label>
							<label className="flex flex-col gap-1 text-xs text-muted-foreground">
								Year (optional)
								<Input type="number" value={year} onChange={(e) => setYear(e.target.value)} placeholder="2024" />
							</label>
						</div>

						<div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
							<label className="flex flex-col gap-1 text-xs text-muted-foreground">
								Exam board (optional)
								<Input value={board} onChange={(e) => setBoard(e.target.value)} placeholder="FCC, Cebraspe…" />
							</label>
							<label className="flex flex-col gap-1 text-xs text-muted-foreground">
								Topic (optional)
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
								Add to notebook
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

						<label className="flex items-center gap-2 text-xs text-muted-foreground">
							<input
								type="checkbox"
								checked={generateCommentary}
								onChange={(e) => setGenerateCommentary(e.target.checked)}
							/>
							Write commented solutions, distractor diagnostics and progressive hints when the file lacks them
						</label>

						{preflight && (
							<div data-testid="extract-preflight" className="rounded-md border border-border bg-muted/30 px-3.5 py-2.5 text-xs">
								<p className="font-medium text-foreground">
									Ready to extract from <span data-lh-i18n="off">{preflight.sourceName}</span>
									{preflight.pageFrom && preflight.pageTo ? ` (pages ${preflight.pageFrom}–${preflight.pageTo})` : ""}
								</p>
								<p className="mt-1 text-muted-foreground">
									{preflight.chunkCount} {preflight.chunkCount === 1 ? "chunk" : "chunks"} · ~{preflight.fullInputTokensEst.toLocaleString()} estimated input tokens.
									Work runs in the background; accepted chunks save immediately.
								</p>
							</div>
						)}
					</>
				)}

				{error && <p role="alert" className="text-xs text-destructive">{error}</p>}
			</div>

			<div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3">
				<Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
				{source && !preflight && (
					<Button size="sm" variant="outline" disabled={preflighting} onClick={() => void runPreflight()}>
						{preflighting ? "Checking…" : "Estimate & preview"}
					</Button>
				)}
				{preflight && (
					<Button size="sm" disabled={starting} data-testid="confirm-extract" onClick={() => void confirmStart()}>
						{starting ? "Starting…" : "Start extraction"}
					</Button>
				)}
			</div>
		</HostDialog>
	);
}
