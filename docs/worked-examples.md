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

The progress lives in memory while the session is open. Reloading the session, or opening it again, starts every example hidden.

## In the side panel

Each worked example is listed in the side panel's **Materials** tab ([docs/side-panel.md](side-panel.md)), under its title or as "Worked example 2". **Open in side panel** opens it there, so you can keep the example beside the conversation while you answer a question below it. The card in the panel and the one in the conversation share their progress: a step revealed in one is revealed in the other. A new worked example does not switch an open panel to it.

## Elsewhere

- **Study sheets** ([docs/study-sheets.md](study-sheets.md)) use the same card, with every step shown at first. Their writer reads up to three of the session's worked examples, the nearest to the passage the idea came from, and starts from one when it fits, keeping its book reference.
- **Export as Markdown** writes each example whole: its title, source, problem, numbered steps and takeaway.
- **Side questions** see each example whole, so you can ask about any step.

## How it works

- **The tool.** `src/agent/tools/worked-example.ts`: the teacher's `worked_example` tool, always on in teaching sessions like `show_image`. It is instant and runs on the server: it refuses a blank problem, label or detail (the model retries), and stores the trimmed example as the call's `details`. The teacher gets one confirmation line. The shape and its parser are in `src/core/worked-example.ts`.
- **The prompt.** `src/agent/prompts/teacher/20-teaching.md` says when to use it (examples worth working through, before the step's check) and how to write the steps (the label is the move, not its result). `46-sources.md` asks for the `source` reference when the example comes from the learner's book.
- **The card.** `components/artifacts/worked-example-card.tsx`, registered in `components/artifacts/index.ts`. `components/worked-example.tsx` holds the reveal shared with the study sheets and the session's progress store (`WorkedExampleRevealProvider`, mounted by the chat page and keyed by tool call id).
- **Materials.** `src/core/session-materials.ts` lists the `worked-example` items; `components/side-panel.tsx` renders them.

Upstream files touched (small, marked "Fork"):

- `components/chat.tsx`: the progress provider and the "Show in chat" anchor.
- `components/plugin-renderers.tsx`: the live input card is skipped for `worked_example`, which would show the solution while it streams.
- `src/agent/tools.ts`, `src/agent/teacher-agent.ts`, `src/core/pending.ts` (the activity label), `src/core/index.ts`, `src/core/session-markdown.ts` and `src/core/side-chat.ts`.

The texts are in the pt-BR catalog (`docs/language.md`). `tests/worked-examples.test.tsx` covers the tool, the card, the shared progress, the Materials list, the side panel, the export and the side questions; `tests/study-sheets-*.test.ts(x)` and `tests/study-sheets-live.test.ts` cover the sheets, extraction and Anki integration.

Knowledge-graph extraction (`src/core/coverage.ts`) and the reserve Anki writer (`src/core/anki/misses.ts`) both include accepted `worked_example` cards (problem, steps and takeaway), while messages without worked examples preserve byte-identical coverage fingerprints.
