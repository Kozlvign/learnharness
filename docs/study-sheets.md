# Study sheets (fork)

Each node of the knowledge graph has a **study sheet**: a longer page about the idea, made for coming back to it later. It explains the idea in detail, works an example step by step, shows the session's own demos, figures and diagrams about it, and lists the common pitfalls. Around that, it shows what the graph knows live: where the idea came from, what it is derived from, what it leads to, your practice history and your own notes.

## Opening a sheet

Click a node: its card has an **Open sheet** button. The sheet opens in a panel on the right of the graph, and the graph narrows to make room (nothing is covered). While the panel is open:

- clicking another node shows its sheet directly, without the card;
- the node shown has a ring in the graph;
- **‹ ›** at the top go back and forward through the sheets you opened;
- the nodes under **Derived from** and **Leads to** open their own sheet, and the graph glides to them.

**Ctrl+E** (⌘E on macOS, the session side panel's shortcut) closes the panel, or reopens it on the last sheet (or on the node whose card is open). Drag its left edge to resize it: from 320 px up to 60% of the area beside the sidebar, 480 px at first. The width is remembered on this device.

## What a sheet holds

From top to bottom:

1. **The node**: its name and statement, and where it came from (links to the session's passage, or the imported notes file).
2. **Explanation**: the intuition first, then the precise statement: terms, conditions, when it holds and when it doesn't.
3. **Worked example**: a problem solved step by step, each step with what is done and why, and the book it comes from when it is one of the session's examples from your material. All steps show at first, with how many there are (for example **4 / 4 steps**); **Hide steps** turns it into the session's reveal ([worked-examples.md](worked-examples.md)), one step at a time, so you can try each step before seeing it: **Step hint** shows the next step's label alone, **Reveal next step** the whole step, and **Show all** brings them all back. The takeaway shows after the last step.
4. **Variation**: a second case where something changes, when it teaches something new.
5. **From the session**: the session's demos, figures, shown images and diagrams that illustrate this idea, with a note on what to look at. Demos run here as in the session.
6. **Common pitfalls**: the usual mistakes and non-examples.
7. **Connections in the graph**: **Derived from** (each line is one argument whose premises are used together) and **Leads to**.
8. **Practice**: your practice history for the idea ([docs/evidence.md](evidence.md)) and **Practice this idea**, which picks the node in the composer and switches it to practice, so you say what to practice and send.
9. **My notes**: what you write here is saved a moment after you stop typing. Regenerating the sheet never touches it.

Sections 2 to 6 are written by a model and adapt to the idea: a simple fact gets a short sheet, and a section that wouldn't help is left out. When the session said little about the idea (and always for imported notes), part of the sheet comes from outside it, and the sheet says so under the statement.

## When sheets are written

- **New nodes from a session**: in the background, right after the extraction adds them to the graph, one sheet at a time.
- **Nodes from imported notes, and nodes from before this feature**: when you open them. **Generate missing sheets** (in the graph's top bar, and in the panel's header) writes all of them, in the background.
- **Regenerate** (↻ in the panel's header) writes the sheet again, with an optional request such as "simpler" or "another example with negative numbers". The old sheet stays on screen, dimmed, until the new one is ready. If writing fails, the old sheet stays and the failure is shown above it, with **Try again**.

The writer reads the node, its reasoning chains, and the tutor's explanations around the passage the node came from (about 12,000 characters, more after the passage than before it), plus a list of the session's materials it may point to and up to three of the session's worked examples, whole, the nearest to the passage first. It uses the session's notation and examples, starting from the session's worked example when one fits and keeping its book reference, so the sheet brings the lesson back.

**The model** is the one the extractor uses: the model of the session the node came from, with its thinking level (the Strong slot for imported notes). **Settings → Agent → Models → Study sheets** can set another model and thinking level; **Default** follows the session. A model whose connection does not allow background use refuses, and the sheet says so. The generations count in the graph's costs, as their own **Study sheets** stage and in the recent runs.

## Storage

Everything lives in `<data>/study-sheets/`, beside the graph, never in its ledgers:

- `<nodeId>.json`: the written sheet (`status` ready or error, the model, the source session and passage, the optional request, the content).
- `notes/<nodeId>.json`: your notes, apart from the sheet.
- `settings.json`: the optional model override.
- `usage.jsonl`: one line per generation, success or failure, for the costs.

Deleting a node (or a session or source with its nodes) deletes its sheet and notes, and stops a generation in progress. The usage log stays.

## How it works

- **The trigger.** After each batch merges, the session extraction (`src/agent/subagents/extraction.ts`) announces the nodes it created on the server bus as `graph-nodes-created`. A light listener started with the server (`src/server/study-sheets/trigger.ts`, from `instrumentation.ts`) puts them in the queue. Notes imports announce nothing.
- **The queue.** `src/server/study-sheets/queue.ts`: one sheet at a time, de-duplicated by node. A sheet you open or regenerate goes to the front; the rest go to the back. The writer module is loaded on the first job. Every change is announced as `study-sheets-changed`, and open views re-read.
- **The context.** `src/server/study-sheets/context.ts`: the node, its chains, the session excerpt around the node's first provenance point in a session that still exists, the session's materials (`src/core/session-materials.ts`, the side panel's list, moved to core so the server can read it) and its worked examples (at most three), nearest to the passage first.
- **The writer.** `src/agent/subagents/study-sheet-writer.ts`, a single-submit agent like the Anki card writer: one `submit_study_sheet` call, checked at the submit seam (an explanation, coherent steps, material ids from the list). It writes in the tutor's language.
- **The job.** `src/server/study-sheets/pipeline.ts` resolves the model (the override, else `sessionSubagentEngine` like the extractor), writes the sheet unless the node was deleted meanwhile, and logs the usage.
- **The API.** `src/server/study-sheets/http.ts`: `GET /api/study-sheets` (each node's status and the queue), `POST /api/study-sheets/generate-missing`, `GET /api/study-sheets/<id>` (the sheet, the notes, and the materials resolved from the session), `POST /api/study-sheets/<id>/generate` (`{ force?, instruction? }`), `PUT /api/study-sheets/<id>/note` and `GET/PUT /api/study-sheets/settings`. Writes need the same-origin rule and the `x-learnharness-study-sheets` header, like the other fork controls.
- **The panel.** `components/study-sheets/`: the state machine (`study-sheet-state.ts`: open, the node, the back and forward history, deleted nodes), the panel (`study-sheet-panel.tsx`), the sheet (`study-sheet-body.tsx`, whose worked example is the session's own reveal, `components/worked-example.tsx`) and the Settings row (`study-sheet-model-row.tsx`). The graph view owns the panel's state and portals it into a column of the home beside the graph.

Upstream files touched (small, marked "Fork"):

- `components/home.tsx`: the graph and the panel side by side, and "Practice this idea".
- `components/graph-view.tsx`: the panel's state, **Open sheet**, **Generate missing sheets**, Ctrl+E, and the costs' stage.
- `components/graph-canvas.ts`: the ring on the node shown, and the glide to a node.
- `components/settings/agent-section.tsx`: the Study sheets row.
- `src/agent/subagents/extraction.ts`: the `graph-nodes-created` announcement.
- `src/core/events.ts`, `src/core/cost-summary.ts`, `src/core/keyboard.ts` (Ctrl+E is now listed with the global shortcuts), `src/core/index.ts`, `src/server/index.ts`, `instrumentation.ts`.
- `src/server/graph.ts`, `src/server/chats.ts` and `src/server/source-deletion.ts`: the sheets of deleted nodes, and their usage in the costs.
- `src/server/subagent-engines.ts`: `tierEngine` exported, for the model override.

The texts are in the pt-BR catalog (`docs/language.md`). `tests/study-sheets-core.test.ts`, `tests/study-sheets-server.test.ts`, `tests/study-sheets-ui.test.tsx` and `tests/study-sheets-live.test.ts` cover the records, the panel's state, the costs, the writer (on a faux model), the store, the context, the queue, the trigger, the API, the panel, live personal pitfalls, and re-encounter refreshes.

### Live personal pitfalls & updates

Every study sheet also renders a zero-token **Your real pitfalls & evolution** section derived live from the unified Mastery Ledger (following canonical bridges), Question Bank attempts (`firstBreak` and missed distractors), flashcard lapses, and later sessions where the proposition reappeared. When a ready sheet gains new sessions, worked examples, or personal pitfalls since it was last written, an **Update available** banner offers a 1-click **Refresh sheet** rewrite (which feeds the writer both later-session excerpts and your actual pitfalls). **Settings → Agent → Models → Auto-refresh study sheets** (`autoRefreshOnReencounter`, off by default) optionally rewrites ready sheets automatically in the background when a proposition is linked to a new session.
