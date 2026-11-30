"use client";

import { BrailleSpinner } from "@/components/braille-spinner";
import { Shimmer } from "@/components/ai-elements/shimmer";
import { OpenInSidePanelButton } from "@/components/side-panel-context";
import {
	useWorkedExampleReveal,
	WorkedExampleContent,
	WorkedExampleProgress,
	WorkedExampleToggle,
} from "@/components/worked-example";
import { parseWorkedExample, type ArtifactPartProps, type WorkedExampleData } from "@/src/core";

/**
 * Fork: worked examples (docs/worked-examples.md). The teacher's
 * worked_example call in the conversation: the problem with its steps
 * hidden, revealed by the learner (components/worked-example.tsx). While
 * the call streams, only a working line shows, never its content: the
 * solution must not show before the learner asks for it.
 */
export function WorkedExampleCard({ part }: ArtifactPartProps) {
	if (part.state === "input-streaming") {
		return (
			<div data-testid="worked-example-pending" className="my-2 flex items-center gap-2 text-xs text-muted-foreground">
				<BrailleSpinner label="Writing a worked example…" />
				<Shimmer duration={1} className="text-xs">Writing a worked example…</Shimmer>
			</div>
		);
	}
	const example = part.state === "output-available" ? parseWorkedExample(part.output) : null;
	if (!example) {
		return (
			<div data-testid="worked-example-failed" className="my-2 text-xs text-muted-foreground">
				{part.state === "output-available" ? "Worked example shown, but it could not be displayed." : "The worked example could not be shown."}
			</div>
		);
	}
	return <WorkedExampleView example={example} toolCallId={part.toolCallId} />;
}

/** The card itself; the side panel renders the same one, sharing its
 *  progress with the conversation's copy by tool call id. */
export function WorkedExampleView({ example, toolCallId }: { example: WorkedExampleData; toolCallId: string }) {
	const reveal = useWorkedExampleReveal(example.steps.length, { defaultHidden: true, shareKey: toolCallId });
	return (
		<section data-testid="worked-example-card" className="my-4 flex flex-col gap-3 rounded-xl border border-border bg-card px-4 py-3">
			<div className="flex min-h-6 items-center justify-between gap-2">
				<div className="flex min-w-0 items-baseline gap-2">
					<h3 className="shrink-0 text-xs font-medium uppercase tracking-wide text-muted-foreground">Worked example</h3>
					<WorkedExampleProgress reveal={reveal} />
				</div>
				<div className="flex shrink-0 items-center gap-1">
					<WorkedExampleToggle reveal={reveal} />
					<OpenInSidePanelButton target={{ toolCallId }} />
				</div>
			</div>
			<WorkedExampleContent example={example} reveal={reveal} />
		</section>
	);
}
