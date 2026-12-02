# Notebook (fork)

Each session has a notebook for your own thinking while you study: notes, steps, worked calculations and sketches. It opens from the session's bottom dock, so you can reread the lesson above it while you write.

Open or close it with the **Notebook** button to the right of **Dictate**, or with **Ctrl+.** (⌘. on macOS). You can change the shortcut in **Settings → Keyboard**. A dot on the button means this session's notebook already holds something.

## The drawer

The open notebook takes the place of the message box, or of the question or problem, above the stats row. What it covers is only hidden: your draft, attached images, the question's answer and your thinking stay exactly as they were, and closing the notebook brings them back. While the notebook is open, scrolling up to reread the lesson never folds it away.

- **Height.** Drag the handle at the top to make it taller or shorter. Drag it almost to the bottom and release to close the notebook. Double-click the handle, or use the expand button, to switch between a comfortable height and a tall one. With the handle focused, ↑ and ↓ resize it. The height is remembered.
- **Width.** The notebook widens to the conversation's width (it never covers the side panel).
- **Esc** inside the notebook closes it. It never stops a turn or a dictation from there.

## Notes, Sketch, Split

- **Notes** is free text. **Preview** renders it like the tutor's text, with Markdown and `$math$`.
- **Sketch** is an endless page for drawing. The pen follows a stylus's pressure (a mouse draws an even line). There is a highlighter, an eraser that removes whole strokes, and the hand to move the page; the right or middle mouse button moves it too, and a stylus's eraser end erases. Pick one of five colors (the theme's ink, blue, red, green, amber), three thicknesses, and plain, dotted, grid or ruled paper. **Ctrl+Z** and **Ctrl+Shift+Z** (⌘ on macOS) undo and redo while the sketch has focus; clearing the page can be undone too. Each page remembers where you moved it and opens there again, also after closing the notebook, leaving the session or restarting the app. **Back to start** returns to the page's origin.
- **Split** shows both side by side, or one above the other when the window is narrow.

Each notebook has pages. **+** adds one; double-click a page to rename it. The trash button deletes the current page (never the last one), and **Undo** brings it back for a few seconds.

**Session** shows this session's notebook. **Global** shows one notebook shared by every session, for formulas and summaries you want everywhere.

## Dictation

While Notes or Split shows, **Dictate** (Ctrl+D) writes into the current page. In Sketch, and once the notebook closes, dictation goes back to the field below as before. A dictation already recording keeps writing where it started.

## Private until you send it

The tutor never reads the notebook on its own. When you want to show your work, **Send to …** puts it in the field dictation would reach with the notebook closed (the message box, *Thinking while reading*, the question, or the practice problem's thinking), and the notebook closes so you can see it there before you submit:

- In Notes, the selected text, or the whole page when nothing is selected.
- In Sketch, the drawing as an image, cropped to the ink, dark on white, at most 1568 pixels on its longest side ([images](images.md)).
- In Split, both.

A plugin's question takes the text but no images; a plugin's problem takes neither, so the button does not show there.

## Asking for a hint

**Ask for a hint**, beside **Send to …**, asks for a push without submitting anything. It sends what is on screen, as **Send to …** would (the notes or their selection, the sketch as an image, or both in Split), to the current step's side conversation, which opens beside the notebook with the request already sent: *Can I have a hint on my working?*, with the sketch attached. The notes go along as unsubmitted working, after the question's own *Your thinking*. The notebook stays open.

The side helper sees the sketch when the session's model reads images ([images](images.md#in-side-conversations)), says briefly what is already right, finds the first place the work stalls, and gives only the smallest nudge: what to look at, the rule in words, or the same move on other numbers. It never solves the open question; asking again goes one step further. The tutor gets the exchange like any side conversation, told that an image was attached. The button shows whenever the session has a step to ask about.

## The question while you work

When a question is open or a practice problem is active, the question strip at the top of the notebook opens **expanded by default** so the full rendered stem (Markdown and `$math$`), its kind label and any subtitle/details stay readable while you work; a discreet chevron lets you fold a long stem to one line when you need more room. A check still waiting behind *Check your understanding* is never shown there: the strip only says that a check is waiting, with a link back to it.

When the question has answer options (in a study session or in the question bank), an **Options (N)** toggle on the strip's header starts **collapsed by default** (and re-collapses on each new question) so distractors stay out of the way until you check them, showing any chosen letter or answer inline even while folded. Expanding it renders the options in a compact adaptive grid (up to four columns for short options, two columns for medium ones, or a vertical list for long ones) synced live with the question below — without auto-submitting — including **I don't know** and **Shift+click / right-click** strikeout (synced with the card in the question bank, kept locally per question in sessions). When the question carries progressive hints, **Hint (0/2)** under the strip opens them one at a time, sharing the count with the question below ([rigor](rigor.md#progressive-hints)). The stuck nudge shows under the strip while the notebook is open ([reading flow](reading-flow.md#when-a-check-stalls)).

## Storage

Notebooks live under `<data>/notebooks/`, apart from upstream's records:

- `sessions/<session id>.json` — one session's notebook.
- `global.json` — the shared notebook.
- `prefs.json` — the drawer's height, view, scope, tool, color, thickness and paper.

Changes save a moment after you stop typing or drawing, and right away when you close the notebook, switch between Session and Global, leave the session or close the window. If a save fails, the notebook keeps the change and tries again; the header says so. A notebook file that can no longer be read is kept beside it as `<name>.corrupt-<time>` instead of being overwritten. Deleting a session does not delete its notebook file.

`GET /api/notebook` (`?scope=session&chatId=…`, `?scope=global`, and `&summary=1` for the dot) and `PUT /api/notebook` read and save a notebook; `GET/PUT /api/notebook/prefs` read and change the preferences. Writes need the `x-learnharness-notebook: 1` header and a same-origin request, like the other fork controls.

## How it works

- `src/core/notebook.ts` is pure: the record shapes, the sanitizer every read and write passes through (with caps on pages, text, strokes and points), the stroke geometry adapted from Drawing Pad (`plugins/drawing-pad/src/strokes.ts`), the cropped export size, and the drawer's height rules.
- `src/server/notebook/` stores the files atomically (`src/store/atomic-write.ts`) and serves the routes in `app/api/notebook/`.
- `components/notebook/` holds the client: `notebook-store.ts` keeps the state outside React, so typing re-renders only the drawer, saves after a pause, one save at a time per notebook, and keeps each page's undo history while the session is open; `notebook-drawer.tsx`, `notebook-notes.tsx`, `notebook-sketch.tsx` and `notebook-paint.ts` are the drawer, the panes and the painting; `notebook-button.tsx` is the button and `use-notebook.ts` the dock's hook and shortcut.
- The dock hides what the notebook covers with `inert` and no height, so its fields keep their state but take no focus, keys or room, and their keyboard handlers stay quiet.
- Dictation's target is a small stack (`components/dictation.tsx`): the open notebook's claim outranks the docks' claims, and releasing a claim restores the one beneath it. `appendToUnderlyingPrimaryInput` reaches the field below the notebook for **Send to …**; images go through the same intake as dropped images (`components/attachments/drop-target.ts`).

Upstream files touched (small, marked "Fork"):

- `components/chat.tsx` (`DockOverlay`): the drawer, the hidden dock, the width, the paused fold machine, the peek, the send target, the shared hint count and the nudge; `Chat` wires **Ask for a hint** to the side conversation (`openAndAsk` in `components/use-side-thread.ts`).
- `components/stats-bar.tsx`: the `notebookSlot` beside dictation.
- `components/dictation.tsx`: the claims stack and `appendToUnderlyingPrimaryInput`.
- `src/core/keyboard.ts`, `components/keyboard-shortcuts.tsx`: the `toggle-notebook` action.
- `src/core/index.ts`, `src/server/index.ts`: exports.

The texts are in the pt-BR catalog ([language](language.md)). `tests/notebook-core.test.ts`, `tests/notebook-store.test.ts`, `tests/notebook-ui.test.tsx` and `tests/notebook-dictation.test.tsx` cover the records, the geometry, the client store, the storage and routes, the drawer and the dictation claims.
