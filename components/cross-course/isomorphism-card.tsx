"use client";
/**
 * One structural bridge (fork, Wave 3 — Pillar 3.2,
 * docs/wave3-synthesis-and-transfer.md): accept or dismiss a proposal,
 * then the inverted mapping card: link each idea of the first course to
 * its counterpart in the second (shuffled), say where the isomorphism
 * breaks, and only then see the reference. The break statement is checked
 * against the reference breaks by the learner, or by a model on request.
 */
import { useMemo, useState, type ReactNode } from "react";
import { CheckIcon, GitCompareArrowsIcon, XIcon } from "lucide-react";
import type { CrossCourseBridgeView } from "@/src/core";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { aiCheckBridgeApi, breakPreflightApi, mapBridgeApi, selfCheckBridgeApi, updateBridgeApi } from "./api";

const STATUS_LABEL: Record<CrossCourseBridgeView["status"], string> = {
	proposed: "Proposed",
	accepted: "Accepted",
	completed: "Mapped",
	dismissed: "Dismissed",
};

function useAction(onChanged: (bridge: CrossCourseBridgeView) => void) {
	const [busy, setBusy] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const run = async <T,>(label: string, operation: () => Promise<T>, then?: (value: T) => void) => {
		setBusy(label);
		setError(null);
		try {
			const value = await operation();
			if (then) then(value);
			else onChanged(value as unknown as CrossCourseBridgeView);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Something went wrong.");
		} finally {
			setBusy(null);
		}
	};
	return { busy, error, run };
}

function MappingForm({ bridge, onChanged }: { bridge: CrossCourseBridgeView; onChanged(bridge: CrossCourseBridgeView): void }) {
	const [links, setLinks] = useState<Record<string, string>>({});
	const [statement, setStatement] = useState("");
	const { busy, error, run } = useAction(onChanged);
	const used = new Set(Object.values(links).filter(Boolean));
	const linked = Object.values(links).filter(Boolean).length;
	return (
		<div className="space-y-3" data-testid="bridge-mapping-form">
			<p className="text-xs text-muted-foreground">
				Link each idea of <span data-lh-i18n="off">{bridge.courseA.title}</span> to the idea that plays the same role in{" "}
				<span data-lh-i18n="off">{bridge.courseB.title}</span>. The second column is shuffled.
			</p>
			<ul className="space-y-1.5">
				{bridge.card.aItems.map((item) => (
					<li key={item.id} className="grid gap-1.5 sm:grid-cols-[1fr_auto_1fr] sm:items-center">
						<span className="rounded-md border border-border bg-muted/30 px-2.5 py-1.5 text-xs" data-lh-i18n="off">
							{item.label}
						</span>
						<span aria-hidden className="hidden text-muted-foreground sm:block">
							↔
						</span>
						<select
							aria-label={`Counterpart of ${item.label}`}
							value={links[item.id] ?? ""}
							onChange={(event) => setLinks((current) => ({ ...current, [item.id]: event.target.value }))}
							className="rounded-md border border-border bg-background px-2 py-1.5 text-xs"
							data-testid="bridge-link"
						>
							<option value="">Not sure</option>
							{bridge.card.bItems.map((option) => (
								<option key={option.id} value={option.id} disabled={used.has(option.id) && links[item.id] !== option.id}>
									{option.label}
								</option>
							))}
						</select>
					</li>
				))}
			</ul>
			<label className="block space-y-1">
				<span className="text-xs font-medium">Where does this isomorphism break?</span>
				<Textarea
					value={statement}
					onChange={(event) => setStatement(event.target.value)}
					placeholder="A relation that holds on one side and fails on the other, a boundary where the mapping stops, a quantity with no counterpart…"
					rows={3}
					data-testid="bridge-break-statement"
				/>
			</label>
			<div className="flex flex-wrap items-center gap-2">
				<Button
					size="sm"
					disabled={busy !== null || !statement.trim()}
					onClick={() =>
						void run("map", () =>
							mapBridgeApi(
								bridge.id,
								Object.fromEntries(bridge.card.aItems.map((item) => [item.id, links[item.id] || null])),
								statement,
							),
						)
					}
					data-testid="bridge-submit-mapping"
				>
					{busy === "map" ? "Checking…" : "Check my mapping"}
				</Button>
				<span className="text-[11px] text-muted-foreground tabular-nums">
					{linked} of {bridge.card.aItems.length} linked
				</span>
			</div>
			{error && (
				<p role="alert" className="text-xs text-destructive">
					{error}
				</p>
			)}
		</div>
	);
}

function Reveal({ bridge, onChanged }: { bridge: CrossCourseBridgeView; onChanged(bridge: CrossCourseBridgeView): void }) {
	const attempt = bridge.attempt!;
	const reveal = bridge.reveal!;
	const [covered, setCovered] = useState<number[]>([]);
	const [preflight, setPreflight] = useState<number | null>(null);
	const { busy, error, run } = useAction(onChanged);
	const bLabelOf = useMemo(() => new Map(bridge.card.bItems.map((item) => [item.id, item.label])), [bridge.card.bItems]);
	const correct = new Set(attempt.correctPairIds);
	const check = attempt.breakCheck;
	return (
		<div className="space-y-3" data-testid="bridge-reveal">
			<p className="text-sm font-medium tabular-nums">
				{attempt.correctPairIds.length} of {reveal.pairs.length} pairs matched
			</p>
			<ul className="space-y-1.5">
				{reveal.pairs.map((pair) => {
					const yours = attempt.mapping[pair.id];
					const hit = correct.has(pair.id);
					return (
						<li key={pair.id} className="flex gap-2 text-xs">
							{hit ? <CheckIcon aria-label="Matched" className="mt-0.5 size-3.5 shrink-0 text-emerald-600" /> : <XIcon aria-label="Missed" className="mt-0.5 size-3.5 shrink-0 text-red-600" />}
							<span className="min-w-0">
								<span data-lh-i18n="off">
									{pair.domainALabel} ↔ {pair.domainBLabel}
								</span>
								<span className="text-muted-foreground">
									{" "}
									— <span data-lh-i18n="off">{pair.structuralRole}</span>
								</span>
								{!hit && (
									<span className="block text-muted-foreground">
										{yours ? (
											<>
												You linked <span data-lh-i18n="off">{bLabelOf.get(yours) ?? yours}</span>.
											</>
										) : (
											"You left it blank."
										)}
									</span>
								)}
							</span>
						</li>
					);
				})}
			</ul>
			<div className="space-y-1.5 rounded-lg border border-border p-3">
				<p className="text-xs font-medium">You said it breaks here</p>
				<p className="whitespace-pre-wrap text-xs" data-lh-i18n="off">
					{attempt.learnerBreakStatement}
				</p>
				<p className="pt-1 text-xs font-medium">Where it breaks (reference)</p>
				<ul className="space-y-1">
					{reveal.knownBreaks.map((text, index) => (
						<li key={index} className="flex gap-2 text-xs">
							{check ? (
								check.coveredBreaks.includes(index) ? (
									<CheckIcon aria-label="Named" className="mt-0.5 size-3.5 shrink-0 text-emerald-600" />
								) : (
									<span aria-hidden className="mt-0.5 size-3.5 shrink-0 text-center text-muted-foreground">
										·
									</span>
								)
							) : (
								<input
									type="checkbox"
									aria-label={`My statement names break ${index + 1}`}
									checked={covered.includes(index)}
									onChange={(event) => setCovered((current) => (event.target.checked ? [...current, index] : current.filter((value) => value !== index)))}
									className="mt-0.5"
									data-testid="bridge-break-covered"
								/>
							)}
							<span data-lh-i18n="off">{text}</span>
						</li>
					))}
				</ul>
			</div>
			{check ? (
				<p className={cn("text-xs", check.namesBreak ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400")} data-testid="bridge-break-result">
					{check.namesBreak ? "Your statement names a real break." : "Your statement names none of the reference breaks."} {check.by === "ai" ? "(checked by the model)" : "(your own check)"}
					{check.feedback && (
						<span className="mt-1 block text-foreground" data-lh-i18n="off">
							{check.feedback}
						</span>
					)}
				</p>
			) : (
				<div className="flex flex-wrap items-center gap-2">
					<span className="text-xs text-muted-foreground">Tick the breaks your statement names, or let a model check it.</span>
					<Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void run("self", () => selfCheckBridgeApi(bridge.id, covered))} data-testid="bridge-self-check">
						{busy === "self" ? "Saving…" : "Save my check"}
					</Button>
					{preflight === null ? (
						<Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => void run("preflight", () => breakPreflightApi(bridge.id), (value) => setPreflight(value.inputTokensEst))}>
							Check with AI
						</Button>
					) : (
						<>
							<span className="text-xs">
								About <strong className="tabular-nums">{preflight.toLocaleString()}</strong> input tokens.
							</span>
							<Button size="sm" disabled={busy !== null} onClick={() => void run("ai", () => aiCheckBridgeApi(bridge.id))} data-testid="bridge-ai-check">
								{busy === "ai" ? "Checking…" : "Run the check"}
							</Button>
							<Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => setPreflight(null)}>
								Cancel
							</Button>
						</>
					)}
				</div>
			)}
			{error && (
				<p role="alert" className="text-xs text-destructive">
					{error}
				</p>
			)}
		</div>
	);
}

export function IsomorphismCard({ bridge, onChanged, children }: { bridge: CrossCourseBridgeView; onChanged(bridge: CrossCourseBridgeView): void; children?: ReactNode }) {
	const { busy, error, run } = useAction(onChanged);
	return (
		<article className="space-y-3 rounded-xl border border-border bg-card p-4 text-sm" data-testid="bridge-card">
			<header className="space-y-1">
				<div className="flex flex-wrap items-center gap-2">
					<GitCompareArrowsIcon aria-hidden className="size-4 text-primary" />
					<h3 className="min-w-0 flex-1 font-medium" data-lh-i18n="off">
						{bridge.title}
					</h3>
					<span className="rounded border border-border px-1.5 py-px text-[10px] uppercase tracking-wide text-muted-foreground">{STATUS_LABEL[bridge.status]}</span>
				</div>
				<p className="text-xs text-muted-foreground">
					<span data-lh-i18n="off">{bridge.courseA.title}</span> ↔ <span data-lh-i18n="off">{bridge.courseB.title}</span>
				</p>
				{bridge.abstractPattern && (
					<p className="text-xs" data-lh-i18n="off">
						{bridge.abstractPattern}
					</p>
				)}
			</header>

			{bridge.status === "proposed" || bridge.status === "dismissed" ? (
				<div className="flex flex-wrap items-center gap-2">
					<Button size="sm" disabled={busy !== null} onClick={() => void run("accept", () => updateBridgeApi(bridge.id, "accept"))} data-testid="bridge-accept">
						{bridge.status === "dismissed" ? "Restore" : "Accept"}
					</Button>
					{bridge.status === "proposed" && (
						<Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => void run("dismiss", () => updateBridgeApi(bridge.id, "dismiss"))} data-testid="bridge-dismiss">
							Dismiss
						</Button>
					)}
					<span className="text-xs text-muted-foreground">Accept it to map it yourself; its pairs stay hidden until you do.</span>
				</div>
			) : bridge.attempt ? (
				<Reveal bridge={bridge} onChanged={onChanged} />
			) : (
				<MappingForm bridge={bridge} onChanged={onChanged} />
			)}
			{error && (
				<p role="alert" className="text-xs text-destructive">
					{error}
				</p>
			)}
			{children}
		</article>
	);
}
