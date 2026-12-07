"use client";
/**
 * Unified Explainer card (fork feature, docs/multimodal-explainers.md).
 *
 * Used in 4 places with identical behavior:
 *   1. Native `explainer` tool call in the chat transcript (`ExplainerCard`)
 *   2. In-place recast tabs on any tutor message (`ExplainerView`)
 *   3. Session Side Panel (`ExplainerView`, sharing frame/step progress by key)
 *   4. Knowledge Graph Study Sheets (`ExplainerView`)
 */
import { useCallback, useMemo, useState } from "react";
import { CheckIcon, LayersIcon, SendIcon } from "lucide-react";
import {
	explainerKindLabel,
	parseExplainer,
	type ArtifactPartProps,
	type ExplainerData,
} from "@/src/core";
import { BrailleSpinner } from "@/components/braille-spinner";
import { Shimmer } from "@/components/ai-elements/shimmer";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { OpenInSidePanelButton } from "@/components/side-panel-context";
import { useExplainerSession } from "./api";
import {
	AnalogyView,
	AnatomyView,
	ContrastView,
	MicroCheckStrip,
	PuzzleView,
	SandboxView,
	StepperView,
	StoryboardView,
	type ExplainerInteractionCallbacks,
} from "./views";
import { VariationView } from "./variation-view";
import { variationOutcomeLabel, type VariationOutcome } from "@/src/core";

export function ExplainerCard({ part }: ArtifactPartProps) {
	if (part.state === "input-streaming") {
		return (
			<div data-testid="explainer-pending" className="my-2 flex items-center gap-2 text-xs text-muted-foreground">
				<BrailleSpinner label="Building interactive explanation…" />
				<Shimmer duration={1} className="text-xs">Building interactive explanation…</Shimmer>
			</div>
		);
	}
	const data = part.state === "output-available" ? parseExplainer(part.output) : null;
	if (!data) {
		return (
			<div data-testid="explainer-failed" className="my-2 text-xs text-muted-foreground">
				{part.state === "output-available" ? "Explanation shown, but it could not be displayed." : "The explanation could not be shown."}
			</div>
		);
	}
	return <ExplainerView data={data} cardKey={part.toolCallId} toolCallId={part.toolCallId} />;
}

export function ExplainerView({
	data,
	cardKey,
	toolCallId,
	autoPlayChalkboard = false,
	onChalkboardComplete,
}: {
	data: ExplainerData;
	cardKey: string;
	/** Set for native tool calls so "Open in side panel" can target the material. */
	toolCallId?: string;
	autoPlayChalkboard?: boolean;
	onChalkboardComplete?: () => void;
}) {
	const session = useExplainerSession();
	const [localIndex, setLocalIndex] = useState(0);
	const [selectedAnatomyPart, setSelectedAnatomyPart] = useState<string | null>(null);
	const [ankiBusy, setAnkiBusy] = useState(false);
	const [ankiError, setAnkiError] = useState<string | null>(null);

	const sharedIndex = session ? session.getCardIndex(cardKey) : localIndex;
	const setSharedIndex = useCallback((idx: number) => {
		if (session) session.setCardIndex(cardKey, idx);
		else setLocalIndex(idx);
	}, [session, cardKey]);

	const ankiSavedId = session?.state.ankiCards[cardKey];

	const handleAnki = async () => {
		if (!session || ankiBusy || ankiSavedId) return;
		setAnkiBusy(true);
		setAnkiError(null);
		try {
			await session.sendToAnki(cardKey, data);
		} catch (err) {
			setAnkiError(err instanceof Error ? err.message : "Could not send to Anki.");
		} finally {
			setAnkiBusy(false);
		}
	};

	const callbacks = useMemo<ExplainerInteractionCallbacks>(() => ({
		onPartClick: (partLabel) => session?.recordEvent({ kind: "anatomy_part_clicked", sourceId: cardKey, explainerKind: data.kind, label: partLabel }),
		onMicroCheck: (ok, label) => session?.recordEvent({ kind: "micro_check_answered", sourceId: cardKey, explainerKind: data.kind, label, ok }),
		onSandboxMission: (completed, label) => session?.recordEvent({
			kind: completed ? "sandbox_mission_completed" : "sandbox_mission_skipped",
			sourceId: cardKey,
			explainerKind: "sandbox",
			label,
			ok: completed,
		}),
		onPuzzleOutcome: (solved, attempts, label) => session?.recordEvent({
			kind: solved ? "puzzle_completed" : "puzzle_revealed",
			sourceId: cardKey,
			explainerKind: "puzzle",
			label,
			ok: solved,
			attempts,
		}),
		onChalkboardPlay: (title) => session?.recordEvent({ kind: "chalkboard_played", sourceId: cardKey, explainerKind: "storyboard", label: title }),
		onChalkboardComplete,
	}), [session, cardKey, data.kind, onChalkboardComplete]);

	// Fork, Wave 2 (docs/deep-rigor.md): a finished variation set's quiet signal.
	const onVariationComplete = useCallback((outcome: VariationOutcome) => {
		session?.recordEvent({
			kind: "variation_completed",
			sourceId: cardKey,
			explainerKind: "variation",
			label: variationOutcomeLabel(data.title, outcome),
			ok: outcome.missed.length === 0,
			attempts: outcome.correct,
		});
	}, [session, cardKey, data.title]);

	const shouldAutoPlay = autoPlayChalkboard || Boolean(session?.voiceLoopEnabled && data.kind === "storyboard");

	return (
		<section
			data-testid="explainer-card"
			data-explainer-kind={data.kind}
			className="my-4 flex flex-col gap-3 rounded-xl border border-border bg-card px-4 py-3.5"
		>
			{/* Header */}
			<div className="flex min-h-6 items-center justify-between gap-2">
				<div className="flex min-w-0 items-center gap-2">
					<span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-primary/12 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-primary">
						<LayersIcon className="size-3" aria-hidden />
						{explainerKindLabel(data.kind)}
					</span>
					<h3 className="truncate text-sm font-semibold text-foreground">{data.title}</h3>
				</div>
				<div className="flex shrink-0 items-center gap-1">
					{session && (
						<button
							type="button"
							data-testid="explainer-send-anki"
							disabled={ankiBusy || Boolean(ankiSavedId)}
							onClick={() => void handleAnki()}
							title={ankiSavedId ? "Sent to Anki" : "Send to Anki"}
							className="lh-no-drag flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-default disabled:opacity-65"
						>
							{ankiSavedId ? <CheckIcon className="size-3 text-success" aria-hidden /> : <SendIcon className="size-3" aria-hidden />}
							<span>{ankiSavedId ? "In Anki" : ankiBusy ? "Saving…" : "Anki"}</span>
						</button>
					)}
					{toolCallId && <OpenInSidePanelButton target={{ toolCallId }} />}
				</div>
			</div>

			{ankiError && <p className="text-xs text-error">{ankiError}</p>}

			{/* Core verbal anchor (satisfies P1/V1) */}
			<div className="rounded-lg border-l-2 border-primary bg-primary/6 px-3 py-2 text-sm text-foreground">
				<ToolContentResponse mode="static" className="text-sm">{data.core}</ToolContentResponse>
				{data.source && <p className="mt-1 text-[11px] text-muted-foreground">{data.source}</p>}
			</div>

			{/* Kind body */}
			{data.kind === "storyboard" && (
				<StoryboardView
					data={data}
					frameIndex={sharedIndex}
					onFrameChange={setSharedIndex}
					autoPlay={shouldAutoPlay}
					callbacks={callbacks}
				/>
			)}
			{data.kind === "anatomy" && (
				<AnatomyView
					data={data}
					callbacks={callbacks}
					onPartSelected={(id) => setSelectedAnatomyPart(id)}
				/>
			)}
			{data.kind === "contrast" && <ContrastView data={data} />}
			{data.kind === "stepper" && (
				<StepperView data={data} stepIndex={sharedIndex} onStepChange={setSharedIndex} />
			)}
			{data.kind === "analogy" && <AnalogyView data={data} />}
			{data.kind === "puzzle" && <PuzzleView data={data} seed={cardKey} callbacks={callbacks} />}
			{data.kind === "sandbox" && <SandboxView data={data} callbacks={callbacks} />}
			{data.kind === "variation" && <VariationView key={cardKey} data={data} onComplete={onVariationComplete} />}

			{/* Optional non-blocking active micro-check */}
			{data.microCheck && (
				<MicroCheckStrip
					check={data.microCheck}
					selectedPartId={selectedAnatomyPart}
					onAnswer={callbacks.onMicroCheck}
				/>
			)}

			{/* Takeaway */}
			{data.takeaway && (
				<div className="border-t border-border/60 pt-2 text-xs text-muted-foreground">
					<span className="font-semibold text-foreground">Takeaway: </span>
					<ToolContentResponse mode="static" className="inline text-xs">{data.takeaway}</ToolContentResponse>
				</div>
			)}
		</section>
	);
}
