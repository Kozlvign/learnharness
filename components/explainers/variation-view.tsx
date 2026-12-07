"use client";
/**
 * Minimal-pair variation sets (fork, Wave 2 — docs/deep-rigor.md): the
 * `variation` explainer kind. A frozen base case stays pinned on top; the
 * micro-variants arrive one at a time, each changing ONE ingredient. The
 * learner predicts the effect with one tap (or the 1–5 keys while the card
 * has focus), the reveal follows at once, and the next variant appears.
 * No timer: the rhythm is the learner's. A finished set reports a quiet
 * `variation_completed` signal for the tutor.
 */
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { CheckCircle2Icon, LockIcon, RotateCcwIcon, XCircleIcon } from "lucide-react";
import { variationStageLabel, type VariationExplainer, type VariationOutcome } from "@/src/core";
import { cn } from "@/lib/utils";
import { ToolContentResponse } from "@/components/ai-elements/message";

export function variationOutcomeOf(data: VariationExplainer, picks: ReadonlyArray<number | null>): VariationOutcome {
	let correct = 0;
	const missed: string[] = [];
	data.variants.forEach((variant, index) => {
		const pick = picks[index];
		if (pick === null || pick === undefined) return;
		if (pick === variant.correctChipIndex) correct++;
		else missed.push(variant.changedIngredient);
	});
	return { correct, total: data.variants.length, missed };
}

export function VariationView({
	data,
	onComplete,
}: {
	data: VariationExplainer;
	/** Called once when every variant has a prediction. */
	onComplete?: (outcome: VariationOutcome) => void;
}) {
	const [picks, setPicks] = useState<Array<number | null>>(() => data.variants.map(() => null));
	const current = picks.findIndex((pick) => pick === null);
	const done = current === -1;
	const reported = useRef(false);
	const onCompleteRef = useRef(onComplete);
	onCompleteRef.current = onComplete;

	useEffect(() => {
		if (!done || reported.current) return;
		reported.current = true;
		onCompleteRef.current?.(variationOutcomeOf(data, picks));
	}, [done, data, picks]);

	const pick = (variantIndex: number, chipIndex: number) => {
		setPicks((prev) => {
			if (prev[variantIndex] !== null) return prev;
			const next = [...prev];
			next[variantIndex] = chipIndex;
			return next;
		});
	};

	const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		if (done || event.altKey || event.ctrlKey || event.metaKey) return;
		const digit = Number(event.key);
		if (!Number.isInteger(digit) || digit < 1 || digit > data.predictionChips.length) return;
		event.preventDefault();
		pick(current, digit - 1);
	};

	const restart = () => {
		setPicks(data.variants.map(() => null));
	};

	const outcome = variationOutcomeOf(data, picks);
	const firstMiss = data.variants.findIndex((variant, index) => picks[index] !== null && picks[index] !== variant.correctChipIndex);

	return (
		<div
			data-testid="explainer-variation"
			tabIndex={0}
			onKeyDown={onKeyDown}
			className="flex flex-col gap-2.5 rounded-lg outline-none focus-visible:ring-1 focus-visible:ring-primary/50"
		>
			{/* The frozen base case, pinned. */}
			<div data-testid="variation-base" className="rounded-lg border border-border bg-muted/35 px-3 py-2.5">
				<div className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
					<LockIcon className="size-3" aria-hidden />
					<span>Base case (frozen)</span>
				</div>
				<ToolContentResponse mode="static" className="text-sm">{data.baseCase}</ToolContentResponse>
				<div className="mt-1.5 inline-flex max-w-full items-baseline gap-1 rounded-full bg-background/80 px-2 py-0.5 text-[11px] text-muted-foreground">
					<span className="shrink-0 font-medium">Held fixed:</span>
					<ToolContentResponse mode="static" className="inline min-w-0 text-[11px]">{data.invariantContext}</ToolContentResponse>
				</div>
			</div>

			{/* The variants, one at a time; answered ones stay stacked above. */}
			<ol className="flex flex-col gap-2">
				{data.variants.map((variant, index) => {
					if (!done && index > current) return null;
					const picked = picks[index];
					const answered = picked !== null && picked !== undefined;
					const right = answered && picked === variant.correctChipIndex;
					return (
						<li
							key={variant.id}
							data-testid={`variation-variant-${index}`}
							data-state={answered ? (right ? "right" : "missed") : "open"}
							className={cn(
								"flex flex-col gap-2 rounded-lg border px-3 py-2.5",
								!answered && "border-primary/40 bg-card",
								answered && right && "border-success/40 bg-success/5",
								answered && !right && "border-warning/40 bg-warning/5",
							)}
						>
							<div className="flex flex-wrap items-center gap-1.5 text-[11px]">
								<span className="rounded-full bg-primary/12 px-1.5 py-0.5 font-semibold uppercase tracking-wide text-primary">
									{`${variationStageLabel(variant.stage)} #${index + 1}`}
								</span>
								<span className="text-muted-foreground">Changes:</span>
								<span className="min-w-0 font-medium text-foreground" data-lh-i18n="off">{variant.changedIngredient}</span>
							</div>
							<ToolContentResponse mode="static" className="text-sm">{variant.variant}</ToolContentResponse>

							{!answered && (
								<div className="flex flex-col gap-1.5">
									<span className="text-[11px] text-muted-foreground">What happens? Predict before the reveal.</span>
									<div className="flex flex-wrap gap-1.5" role="group" aria-label="Prediction">
										{data.predictionChips.map((chip, chipIndex) => (
											<button
												key={chipIndex}
												type="button"
												data-testid={`variation-chip-${chipIndex}`}
												onClick={() => pick(index, chipIndex)}
												className="flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-background/70 px-2.5 py-1 text-xs transition-colors hover:border-primary/60 hover:bg-accent"
											>
												<kbd className="font-mono text-[10px] text-muted-foreground">{chipIndex + 1}</kbd>
												<span>{chip}</span>
											</button>
										))}
									</div>
								</div>
							)}

							{answered && (
								<div className="flex items-start gap-1.5 text-xs">
									{right
										? <CheckCircle2Icon className="mt-0.5 size-3.5 shrink-0 text-success" aria-hidden />
										: <XCircleIcon className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />}
									<div className="flex min-w-0 flex-col gap-0.5">
										<span className="text-foreground">
											<span className="font-medium">{data.predictionChips[variant.correctChipIndex]}</span>
											{!right && <span className="text-muted-foreground">{` · you predicted: ${data.predictionChips[picked!]}`}</span>}
										</span>
										<ToolContentResponse mode="static" className="text-xs text-foreground/90">{variant.reveal}</ToolContentResponse>
									</div>
								</div>
							)}
						</li>
					);
				})}
			</ol>

			{done && (
				<div data-testid="variation-summary" className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2 text-xs">
					<div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
						<span className="font-medium text-foreground">{`${outcome.correct}/${outcome.total} predictions right`}</span>
						{firstMiss >= 0 && (
							<span className="text-muted-foreground">{`Tripped by: ${variationStageLabel(data.variants[firstMiss]!.stage)} #${firstMiss + 1}`}</span>
						)}
					</div>
					<button
						type="button"
						onClick={restart}
						className="flex cursor-pointer items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
					>
						<RotateCcwIcon className="size-3" aria-hidden />
						Try again
					</button>
				</div>
			)}
		</div>
	);
}
