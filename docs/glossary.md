# Living glossary (fork)

LearnHarness builds a **living glossary** as you study. Key concepts defined during a lesson are marked with a subtle dotted underline wherever they appear in tutor text — including terms with inline math such as `fechamento de $\mathbb{Q}$` — so you can check an intuition or definition in place without breaking your train of thought.

## How terms enter the glossary

Three paths work together:

1. **The tutor (`glossary_term`).** During teaching and practice, the tutor can record or refine key concepts as it introduces them, using the session's own notation and language.
2. **The background extractor.** After each settled turn, a reserve background worker reads newly covered tutor text and captures key terms the tutor left out. You can also click **Extract** in the Glossary tab to backfill an older session on demand.
3. **Select and define.** Select any word or phrase in a tutor message (including inline KaTeX formulas) and click **Add to glossary** in the selection toolbar to define it in the lesson's context and save it immediately. You can also add or edit terms manually at any time.

## Inline reading & spoiler protection

- **Teaching, Side-chat, Worked examples, and Study sheets:** hovering over a marked term opens a compact card with its **Intuition**, **Definition**, and **Example** (with full KaTeX rendering). Clicking pins the card open so you can use its actions (**Show in chat**, **Ask in side-chat**, **Open study sheet**, **Send to Anki**, **Hide in this session**, **Edit**, **Delete**).
- **Practice and Probing:** to prevent accidental spoilers, hovering over a marked term shows only **Click to reveal definition**. Clicking reveals the definition and records the reveal.
- Your own messages and code blocks are never marked.

## Two-level scope & Knowledge Graph integration

- **Session priority + global inheritance:** each session owns the versions it defines; terms from earlier sessions are automatically inherited whenever they reappear, with the current session's version taking precedence if it refines the term.
- **Homonym protection:** if an inherited term clashes with the current subject, click **Hide in this session** in its card.
- **Persistent and moldable across sessions:** deleting a session detaches its terms into the global glossary rather than erasing them, so future sessions and agents can keep reusing and improving them. Terms edited by hand keep their prose safe (agents may still add aliases, never overwrite your edits).
- **Study sheets & Anki:** terms automatically link to Knowledge Graph nodes of the same name (or an explicit `nodeId`) so **Open study sheet** jumps straight to the sheet. When Anki is enabled, **Send to Anki** queues a flashcard in one click.

## Quiet pedagogical signals

When you reveal a definition during **Practice** or **Probing**, or open the same term's card two or more times while reading in **Teaching**, a quiet note is passed to the tutor on its next turn (without appearing in the transcript or invalidating the prompt cache). The tutor can then reinforce the concept naturally.

## Browsing & settings

- **In a session:** open the Side Panel (**Ctrl+E**) and switch to the **Glossary** tab to search, filter (**All** / **This session** / **Inherited**), add, edit, or extract terms.
- **On Home:** click **Glossary** in the top bar to browse, filter by subject, and manage every glossary version across all sessions beside the Knowledge Graph.
- **Settings → Agent:** toggle **Living glossary** and **Background extraction**, and optionally pick a dedicated model and thinking level under **Models → Glossary** (unset follows the session's model).

## Storage & architecture

- **Storage:** `<data>/glossary/store.json` (entries, muted lists, lookup records, extraction watermarks) and `<data>/glossary/settings.json`.
- **Core (`src/core/glossary/`):** types and parsers (`contract.ts`), accent- and LaTeX-aware normalization (`normalize.ts`), longest-match multi-unit matcher (`match.ts`), two-level resolver and tutor signal builder (`resolve.ts`), and tool schema (`tool.ts`).
- **Agent (`src/agent/`):** tutor tool (`tools/glossary-term.ts`) and background/selection writer (`subagents/glossary-writer.ts`).
- **Server (`src/server/glossary/`):** atomic store (`store.ts`), per-chat queue (`queue.ts`), extraction & selection pipeline (`pipeline.ts`), light event-bus trigger (`trigger.ts`, started from `instrumentation.ts`), tutor bindings (`tutor.ts`), Anki export (`anki.ts`), and HTTP handlers (`http.ts`, wired under `app/api/glossary/`).
- **UI (`components/glossary/`):** rehype highlighter (`rehype-glossary.ts`), context & SSE hook (`glossary-context.tsx`), inline term mark (`glossary-term.tsx`), rich card (`glossary-card.tsx`), editor (`glossary-editor.tsx`), selection action (`selection-action.ts`), Session Side Panel tab (`session-glossary-tab.tsx`), Home Global Glossary panel (`global-glossary-panel.tsx`), and Settings rows (`glossary-settings-rows.tsx`).
