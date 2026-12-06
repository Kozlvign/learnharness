"use client";
/**
 * Fork: the hypercorrection autopsy (mastery/bugs.ts, docs/questions-and-
 * mastery.md, "Confident misses"). Under a sure-and-wrong answer, a short
 * card asks for the rule the learner assumed, the bug's name (their known
 * bugs as chips) and, optionally, the idea they confused it with. It never
 * blocks: the runner's Enter and → still move on, and "Not now" hides it.
 * Saving re-records the answer's evidence with the autopsy, which feeds the
 * Personal Bug Library and the confusable pairs.
 */
import { useEffect, useState } from "react";
import { Loader2Icon, MicroscopeIcon, XIcon } from "lucide-react";
import { normalizeBugSlug, type MasteryAutopsy } from "@/src/core";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { searchLinksApi, type AutopsyInput, type MasteryLinkOption } from "./api";

export function HypercorrectionAutopsyCard({
	autopsy,
	bugSlugs = [],
	ownKeys = [],
	titles = {},
	onSave,
}: {
	/** The autopsy already saved, if any. */
	autopsy?: MasteryAutopsy;
	/** The learner's known bugs, most frequent first. */
	bugSlugs?: readonly string[];
	/** The question's own ideas: never offered as the confused one. */
	ownKeys?: readonly string[];
	/** Titles of known keys (the saved confusion). */
	titles?: Readonly<Record<string, string>>;
	onSave(input: AutopsyInput | null): Promise<void>;
}) {
	const [dismissed, setDismissed] = useState(false);
	const [editing, setEditing] = useState(!autopsy);
	const [rule, setRule] = useState(autopsy?.assumedRule ?? "");
	const [slug, setSlug] = useState(autopsy?.bugSlug ?? "");
	const [confused, setConfused] = useState<{ key: string; title: string } | null>(
		autopsy?.confusedWithKey ? { key: autopsy.confusedWithKey, title: titles[autopsy.confusedWithKey] ?? autopsy.confusedWithKey } : null,
	);
	const [query, setQuery] = useState("");
	const [options, setOptions] = useState<MasteryLinkOption[]>([]);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const ownSignature = ownKeys.join("\n");
	useEffect(() => {
		const q = query.trim();
		if (q.length < 2) {
			setOptions((prev) => (prev.length > 0 ? [] : prev));
			return;
		}
		const own = new Set(ownSignature.split("\n"));
		let live = true;
		const id = setTimeout(() => {
			searchLinksApi(q, { topics: true })
				.then((result) => {
					if (live) setOptions(result.options.filter((option) => !own.has(option.key)).slice(0, 8));
				})
				.catch(() => {
					if (live) setOptions([]);
				});
		}, 200);
		return () => {
			live = false;
			clearTimeout(id);
		};
	}, [query, ownSignature]);

	if (dismissed) return null;

	const normalized = normalizeBugSlug(slug);
	const empty = !rule.trim() && !normalized && !confused;

	const save = async () => {
		if (empty || busy) return;
		setBusy(true);
		setError(null);
		try {
			await onSave({
				...(rule.trim() ? { assumedRule: rule.trim() } : {}),
				...(normalized ? { bugSlug: normalized } : {}),
				...(confused ? { confusedWithKey: confused.key } : {}),
			});
			setEditing(false);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not save the autopsy.");
		} finally {
			setBusy(false);
		}
	};

	if (autopsy && !editing) {
		return (
			<div data-testid="autopsy-saved" className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-border/70 bg-muted/20 px-3 py-2 text-xs">
				<MicroscopeIcon aria-hidden className="size-3.5 text-muted-foreground" />
				<span className="font-medium">Autopsy saved</span>
				{autopsy.assumedRule && (
					<span className="text-muted-foreground">
						Assumed: <span data-lh-i18n="off">{autopsy.assumedRule}</span>
					</span>
				)}
				{autopsy.bugSlug && (
					<span data-lh-i18n="off" className="rounded-full border border-border px-2 py-0.5 font-mono">
						{autopsy.bugSlug}
					</span>
				)}
				{autopsy.confusedWithKey && (
					<span className="text-muted-foreground">
						Confused with{" "}
						<span data-lh-i18n="off">
							{titles[autopsy.confusedWithKey] ?? (confused?.key === autopsy.confusedWithKey ? confused.title : autopsy.confusedWithKey)}
						</span>
					</span>
				)}
				<button type="button" onClick={() => setEditing(true)} className="ml-auto text-muted-foreground underline hover:text-foreground">
					Edit
				</button>
			</div>
		);
	}

	return (
		<section data-testid="hypercorrection-autopsy" className="flex flex-col gap-2 rounded-md border border-[color:var(--lh-warning)]/40 bg-[color:var(--lh-warning)]/5 px-3 py-2.5">
			<div className="flex items-start gap-2">
				<MicroscopeIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-[color:var(--lh-warning)]" />
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					<p className="text-sm font-medium">What rule did you assume?</p>
					<p className="text-xs text-muted-foreground">Fifteen seconds while it is fresh: naming the wrong rule makes the right one stick. Optional.</p>
				</div>
				<button type="button" aria-label="Not now" title="Not now" onClick={() => setDismissed(true)} className="text-muted-foreground hover:text-foreground">
					<XIcon aria-hidden className="size-4" />
				</button>
			</div>
			<Input
				data-testid="autopsy-rule"
				value={rule}
				maxLength={240}
				onChange={(event) => setRule(event.target.value)}
				onKeyDown={(event) => {
					if (event.key === "Enter") {
						event.preventDefault();
						void save();
					}
				}}
				placeholder="The rule in one line"
				aria-label="The rule you assumed"
			/>
			<div className="flex flex-col gap-1.5">
				<span className="text-xs text-muted-foreground">The bug's name</span>
				{bugSlugs.length > 0 && (
					<div className="flex flex-wrap gap-1.5" data-testid="autopsy-bug-chips">
						{bugSlugs.map((known) => (
							<button
								key={known}
								type="button"
								aria-pressed={normalized === known}
								onClick={() => setSlug(normalized === known ? "" : known)}
								className={cn(
									"rounded-full border px-2 py-0.5 font-mono text-xs",
									normalized === known ? "border-primary bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:text-foreground",
								)}
							>
								<span data-lh-i18n="off">{known}</span>
							</button>
						))}
					</div>
				)}
				<Input
					data-testid="autopsy-bug"
					value={slug}
					maxLength={80}
					onChange={(event) => setSlug(event.target.value)}
					placeholder="A short name, like drop-the-domain"
					aria-label="The bug's name"
				/>
			</div>
			<div className="flex flex-col gap-1.5">
				<span className="text-xs text-muted-foreground">Confused with… (optional)</span>
				{confused ? (
					<span className="flex w-fit items-center gap-1 rounded-full border border-border px-2.5 py-0.5 text-xs">
						<span data-lh-i18n="off">{confused.title}</span>
						<button type="button" aria-label="Remove" onClick={() => setConfused(null)} className="text-muted-foreground hover:text-foreground">
							<XIcon aria-hidden className="size-3" />
						</button>
					</span>
				) : (
					<>
						<Input data-testid="autopsy-confused-search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search topics, plan nodes and propositions…" aria-label="Confused with" />
						{options.length > 0 && (
							<ul className="max-h-40 overflow-y-auto rounded-md border border-border">
								{options.map((option) => (
									<li key={option.key}>
										<button
											type="button"
											className="flex w-full flex-col items-start px-3 py-1.5 text-left text-sm hover:bg-accent"
											onClick={() => {
												setConfused({ key: option.key, title: option.title });
												setQuery("");
												setOptions([]);
											}}
										>
											<span data-lh-i18n="off">{option.title}</span>
											<span className="text-xs text-muted-foreground">
												{option.kind === "topic" ? "Topic" : option.kind === "plan" ? "Plan node" : "Proposition"}
												{option.context ? <span data-lh-i18n="off"> · {option.context}</span> : null}
											</span>
										</button>
									</li>
								))}
							</ul>
						)}
					</>
				)}
			</div>
			{error && (
				<p role="alert" className="text-xs text-destructive">
					{error}
				</p>
			)}
			<div className="flex flex-wrap items-center gap-2">
				<Button size="sm" data-testid="autopsy-save" disabled={empty || busy} onClick={() => void save()}>
					{busy && <Loader2Icon aria-hidden className="size-4 animate-spin" />}
					Save autopsy
				</Button>
				<Button size="sm" variant="ghost" onClick={() => (autopsy ? setEditing(false) : setDismissed(true))}>
					{autopsy ? "Cancel" : "Not now"}
				</Button>
			</div>
		</section>
	);
}
