import type { ComponentType } from "react";
import type { ArtifactPartProps } from "@/src/core";
import { DemoCard } from "@/components/artifacts/demo-card";
import { JobCard, PdfJobCard } from "@/components/artifacts/job-card";
import { VisualCard } from "@/components/artifacts/visual-card";
import { ImageCard } from "@/components/artifacts/image-card";
import { ProbeDoneCard } from "@/components/artifacts/probe-done-card";
import { ToolCallCard } from "@/components/artifacts/tool-call-card";
import { ProblemCard, ConcludeCard } from "@/components/practice-cards";
// Fork: Anki cards (docs/anki.md).
import { AnkiCardChip } from "@/components/anki/anki-card-chip";
// Fork: new courses (docs/rigor.md).
import { CourseCreatedCard } from "@/components/course-cards";
// Fork: worked examples (docs/worked-examples.md).
import { WorkedExampleCard } from "@/components/artifacts/worked-example-card";
// Fork: adaptive multimodal explainers (docs/multimodal-explainers.md).
import { ExplainerCard } from "@/components/explainers/explainer-card";
// Fork, Wave 2: Protégé & Viva Voce invitation card.
import { ProtegeInviteCard } from "@/components/artifacts/protege-invite-card";
// Fork, Wave 3: the problem-posing card (docs/wave3-synthesis-and-transfer.md).
import { PosingChatCard } from "@/components/problem-posing/posing-chat-card";

/**
 * Artifact renderer registry — the extension point for tool-part UI.
 *
 * chat.tsx renders any tool part it doesn't specially handle (i.e. not
 * quiz/ask) by looking the tool name up here. Add your renderer — do NOT
 * edit chat.tsx (see docs/archive/plan.md file-ownership rules).
 *
 * Typical shape: while the part is input-available render an activity card
 * (the chat view's jobs feed reads GET /api/jobs?chatId=…; on completion call
 * ChatActionsContext.syncFromServer()); when output-available render the
 * artifact itself from part.output.
 */
export const artifactRenderers: Record<string, ComponentType<ArtifactPartProps>> = {
	research: JobCard,
	pdf: PdfJobCard, // sources v0 — live smoke 2026-09-19 caught the gap: without this the tool-pdf dispatch part rendered nothing
	// plan_* parts render nothing inline by design: the phase seam is a
	// message-level boundary, drawn by PhaseDivider in chat.tsx (the old
	// part-level plan_init divider retired with it).
	// Artifacts (W6 fills in the components):
	demo: DemoCard,
	visual: VisualCard,
	// A learner image shown as-is (issue #363): the picture itself, inline.
	show_image: ImageCard,
	// The probe conclusion: the assessment belongs to the learner as much as
	// to the transcript (docs/archive/probe-teach-split.md §2). Plain v1 card.
	probe_done: ProbeDoneCard,
	// The learner-filesystem set (sources v1): one quiet expandable
	// tool-call card each — collapsed one-liner (tool name + headline
	// argument), full input/output on expand.
	read: ToolCallCard,
	ls: ToolCallCard,
	find: ToolCallCard,
	grep: ToolCallCard,
	// The practice pair (2026-10-04): the pose renders the statement ONLY
	// (the commitment lives in the call's arguments and never renders);
	// the conclusion carries the outcome + verdict + the reveal.
	problem: ProblemCard,
	conclude: ConcludeCard,
	// The prober's graph tools (wave 7): same quiet expandable card —
	// collapsed one-liner (tool name + the session id for
	// list_propositions), the tool's own compact row-per-line output
	// (name / level / date) verbatim on expand, exactly the read/ls
	// discipline (their results are pre-formatted strings too).
	list_sessions: ToolCallCard,
	list_propositions: ToolCallCard,
	anki_card: AnkiCardChip, // Fork: Anki cards (docs/anki.md).
	create_course: CourseCreatedCard, // Fork: new courses (docs/rigor.md).
	// Fork: worked examples (docs/worked-examples.md): renders its own
	// working state too (see plugin-renderers.tsx), steps hidden at first.
	worked_example: WorkedExampleCard,
	// Fork: adaptive multimodal explainers (docs/multimodal-explainers.md).
	explainer: ExplainerCard,
	// Fork, Wave 2: Protégé & Viva Voce invitation card.
	protege_invite: ProtegeInviteCard,
	// Fork, Wave 3: the problem-posing card (PP1).
	problem_posing_challenge: PosingChatCard,
};
