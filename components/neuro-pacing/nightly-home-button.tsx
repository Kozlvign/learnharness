"use client";
/**
 * Home's discreet door to the nightly 3-minute replay (fork, Wave 3 —
 * Pillar 3.4b): shown only when today has generators to replay and the
 * replay is not done yet.
 */
import { MoonIcon } from "lucide-react";
import { useOptionalNeuroPacing } from "./neuro-pacing-provider";

export function NightlyReplayHomeButton() {
	const neuro = useOptionalNeuroPacing();
	const status = neuro?.status;
	if (!neuro || !status?.settings.nightlyReplayEnabled || status.nightlyAvailableCount === 0 || status.nightlyCompletedToday) return null;
	return (
		<button
			type="button"
			data-testid="home-nightly-replay"
			onClick={neuro.openNightly}
			title="Closed-memory prompts on what you learned or repaired today"
			className="lh-no-drag inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-card/90 px-2.5 font-ui text-xs font-medium text-muted-foreground backdrop-blur-sm transition-colors hover:bg-accent hover:text-foreground"
		>
			<MoonIcon aria-hidden className="size-3.5" />
			Nightly replay ({status.nightlyAvailableCount})
		</button>
	);
}
