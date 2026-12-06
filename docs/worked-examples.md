# Worked examples (fork)

When the tutor teaches a step by solving a concrete problem in several moves (a computation, an application of a rule, a classification, a short proof), it shows the solution as a **worked example** card instead of writing it out in its text. The card starts with the problem and every step hidden, so you can try each move before you see it. The delivery rule P2 ([reading flow](reading-flow.md)) makes the card the rule for every example, proof or derivation with two or more moves, including an example you ask for.

## The card

The card's header says **Worked example**, how many steps are open (for example **0 / 4 steps**), and has **Show all** and the **Open in side panel** button. Below it come the example's title, the book it comes from when the tutor took it from your material (for example "Stewart 2.1, Example 1, p. 113"), and the problem.

Under the problem, with the next step still hidden:

- **Step hint** shows only the next step's label: what is done, such as "Factor the numerator", without the work.
- **Reveal next step** shows the whole step: the label and the work with its reason. After a hint, it opens the rest of that step.
- **Show all** opens every step at once, and **Hide steps** hides them again from the first.

The takeaway, the one thing to remember from the example, shows after the last step.

Nothing of the solution shows while the tutor is still writing the example: the card shows "Writing a worked example…" until it is ready.

The progress is kept in the tab (sessionStorage, `lh.we.v1:<chat id>`): reloading the page keeps it; a new tab or window starts every example hidden.

## Fading and subgoals

A worked example can do more of the work with the learner as they progress (expertise reversal: the full solution that helps a beginner gets in the way once the skill is fluent).

- **Subgoals.** The tutor names the transferable subgoal each step serves ("Isolate the variable"). Consecutive steps under one subgoal show under a small numbered header; the steps keep one numbering.
- **Faded steps.** A faded step is a card to complete before its detail shows: either 2–3 choices, checked at once, or a short answer the learner compares with the solution and then rates (**I got it**, **Partly**, **I had to look**). **Reveal step** shows it without an attempt; nothing ever asks for a written self-explanation. A study sheet shows every step whole.
- **How much fades.** `full` fades nothing; `backward` fades the last steps (the ones marked `faded`, else `fadedCount`, by default one, or two from four steps on, always leaving the first step worked); `targeted` fades only the step marked as the bottleneck.
- **The learner's level.** In a teaching session, `<learner_mastery>` carries one scaffolding line for the node the lesson is on (the plan's cursor) when it calls for less than a full example: `backward` once the node is familiar (or proficient but not yet automatic, or mastered but fading), `targeted` when proficient but slow (labored), and `skip` (an open problem instead) when proficient and automatic, or mastered and fresh. A new, fragile, slipped or gapped node gets a full example (no line). The record of each `worked_example` keeps the scaffold in force for its node (`prescribed`).
- **What the tutor hears.** Each faded step done (completed, partly or a wrong choice, revealed without trying) and a **Show all** over pending faded steps goes quietly to the tutor before its next turn, as one line per example in `<learner_explainer_signal>` (docs/multimodal-explainers.md). The marker keeps the counts (`workedExamples`) for the audit.
- **The audit.** `npm run audit:session` has a section on worked examples (fading modes, subgoals, faded steps done alone, partly or revealed) and the lead **WE1**: a full example on a node the learner's mastery said to skip.

## In the side panel

Each worked example is listed in the side panel's **Materials** tab ([docs/side-panel.md](side-panel.md)), under its title or as "Worked example 2". **Open in side panel** opens it there, so you can keep the example beside the conversation while you answer a question below it. The card in the panel and the one in the conversation share their progress: a step revealed in one is revealed in the other. A new worked example does not switch an open panel to it.

## Elsewhere

- **Study sheets** ([docs/study-sheets.md](study-sheets.md)) use the same card, with every step shown at first. Their writer reads up to three of the session's worked examples, the nearest to the passage the idea came from, and starts from one when it fits, keeping its book reference.
- **Export as Markdown** writes each example whole: its title, source, problem, numbered steps and takeaway.
- **Side questions** see each example whole, so you can ask about any step.

## How it works

- **The tool.** `src/agent/tools/worked-example.ts`: the teacher's `worked_example` tool, always on in teaching sessions like `show_image`. It is instant and runs on the server: it refuses a blank problem, label or detail (the model retries), and stores the trimmed example as the call's `details`. The teacher gets one confirmation line. The shape and its parser are in `src/core/worked-example.ts`.
- **The prompt.** `src/agent/prompts/teacher/20-teaching.md` says when to use it (examples worth working through, before the step's check) and how to write the steps (the label is the move, not its result). `46-sources.md` asks for the `source` reference when the example comes from the learner's book.
- **The card.** `components/artifacts/worked-example-card.tsx`, registered in `components/artifacts/index.ts`. `components/worked-example.tsx` holds the reveal shared with the study sheets and the session's progress store (`WorkedExampleRevealProvider`, mounted by the chat page with its chat id and keyed by tool call id); `components/worked-example-faded-step.tsx` is the faded step's card.
- **Fading.** `src/core/worked-example-fading.ts`: the subgoal groups, which steps fade, the scaffold for a mastery level and its `<learner_mastery>` line (`src/core/mastery/context.ts`, fed the plan's cursor by `readMasteryContextNote`). The tool validates the fading (choices with a right index, a faded step for `targeted`, at least one worked step) and, in teaching sessions, records the prescription (`readWorkedExampleScaffold`, `src/server/mastery/store.ts`). The outcomes are explainer events (`worked_example_step_completed`, `worked_example_step_revealed`, `worked_example_all_revealed`, `src/core/explainer/signals.ts`).
- **Materials.** `src/core/session-materials.ts` lists the `worked-example` items; `components/side-panel.tsx` renders them.

Upstream files touched (small, marked "Fork"):

- `components/chat.tsx`: the progress provider and the "Show in chat" anchor.
- `components/plugin-renderers.tsx`: the live input card is skipped for `worked_example`, which would show the solution while it streams.
- `src/agent/tools.ts`, `src/agent/teacher-agent.ts`, `src/core/pending.ts` (the activity label), `src/core/index.ts`, `src/core/session-markdown.ts` and `src/core/side-chat.ts`.

The texts are in the pt-BR catalog (`docs/language.md`). `tests/worked-examples.test.tsx` covers the tool, the card, the shared progress, the Materials list, the side panel, the export and the side questions; `tests/worked-example-fading.test.tsx` covers subgoals, faded steps, the scaffold, the tab's storage, the signals and the audit; `tests/study-sheets-*.test.ts(x)` and `tests/study-sheets-live.test.ts` cover the sheets, extraction and Anki integration.

Knowledge-graph extraction (`src/core/coverage.ts`) and the reserve Anki writer (`src/core/anki/misses.ts`) both include accepted `worked_example` cards (problem, steps and takeaway), while messages without worked examples preserve byte-identical coverage fingerprints.
