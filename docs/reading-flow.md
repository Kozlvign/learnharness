# Reading flow (fork)

Long explanations made some learners skip straight to the question: a wall of passive prose across a full-width column, a worked solution open all at once, nothing to look for while reading. The reading flow changes three things together: what the tutor writes, how the session shows it, and what the learner does while reading.

## What the tutor writes: core first, depth on demand

The teacher's prompt has a delivery doctrine, `src/agent/prompts/teacher/19-delivery.md`, with rule codes the tutor never shows (the audit uses them, [rigor](rigor.md)):

| Code | Rule |
|---|---|
| P1 | Each step's explanation, and each repair, opens with its core in one or two sentences inside a `> [!IMPORTANT]` callout. |
| P2 | Every example, proof or derivation with two or more moves, including an example the learner asks for, is a `worked_example` card ([worked examples](worked-examples.md)), never a numbered solution in prose. |
| P3 | Outside the callout, cards and collapsed blocks: two to five short lines per step, one idea per paragraph, nothing repeated. |
| P4 | Secondary reasoning (an edge case, why a shortcut fails, a side remark) goes in a collapsed `> [!DETAILS] Short title` block. Nothing the check needs goes there. |

`teacher/20-teaching.md` points to it and makes `worked_example` the rule for multi-move examples; `shared/40-formatting.md` documents `> [!DETAILS]` for every agent that formats Markdown.

### The teaching pace

Each session teaches at one of two paces:

- **Concise** (the default): the delivery above, then the check.
- **Question first**: every new step opens with its question (a prediction, which arrives open) before any explanation; the explanation follows the attempt, aimed at what it showed. Asking for the explanation or an example first still gets it first.

The pace chip in the session's top bar (teaching sessions only) switches the session; **Settings → Reading → Default pace** sets it for every session without its own. The tutor follows the change on its next reply: `createTeacherAgent` adds a `<teaching_pace>` note at the end of its prompt, before the session-title note ([session titles](session-titles.md)).

## How the session shows it

- **Collapsed blocks.** `> [!DETAILS] Title` renders as a closed block with a chevron and its title (Markdown and math work in both). Without a title it says *Details*.
- **Display math on the left.** Equations on their own line start near the text instead of the middle of the column (**Settings → Reading → Align display math left**, on by default). Long equations still scroll.
- **Focused reading.** **Settings → Appearance → Typography → Focused reading → Apply** sets the transcript width to 736px (about 65–75 characters a line), 17px text and, when the theme's bold is the text's own color (Default), a soft bold color: amber on dark themes, blue on light ones. Each setting stays editable afterwards.
- **The check shows what it asks.** The collapsed *Check your understanding* invitation shows up to three lines of the question, so the lesson can be read looking for what the question needs. The scroll-collapse strip keeps its single line.
- **Block focus mode.** The focus button in the top bar, or **Ctrl+Shift+O** (⌘⇧O), reads the latest tutor message one block at a time: a paragraph, a list, a callout, a collapsed block, a diagram, a worked example. The current block has full ink and a bar at its left; the others fade back. **↓** or **J** goes to the next block and **↑** or **K** back (outside text fields, and while no question is open: an open question owns the arrows), a click on a faded block moves there, and the top bar shows the position with arrows. Past the last block, a waiting check's invitation glows once. **Settings → Reading → Start sessions in block focus mode** turns it on in every session.
- **Read aloud.** *Listen*, under each tutor block (shown on hover), reads that block only with the system's own voices (Web Speech API: offline, nothing to download). Collapsed blocks, code and diagrams are not read; math is read in words in the tutor's language (`\frac{a}{b}` "a sobre b", `\sqrt{2} \notin \mathbb{Q}` "raiz de 2 não pertence aos racionais"). A block is one explanation up to its check: an answered check or a real learner input starts the next block (the same boundaries as the side question's entries), while the tutor's own tool steps stay inside it. Nothing ever starts on its own. *Stop*, **Esc**, another message's *Listen* or leaving the session stops it. **Settings → Reading → Read aloud** picks the voice (automatic: a deeper, neutral voice of the tutor's language first), the speed (0.8×–1.75×, default 1.2×) and the pitch (0.75–1.10, default 0.92), with **Test voice**.

## What the learner does while reading

*Thinking while reading*, the field under the lesson while a check waits, now asks for the core idea in one sentence, in the learner's own words, and has its own **Dictate** button (the same dictation as **Ctrl+D**, landing in this field). It stays optional: the check opens and answers as before.

### When a check stalls

A teach check can carry progressive hints, opened one at a time under the question ([rigor](rigor.md#progressive-hints)). After a while on an opened check (4 minutes by default), a quiet line appears above the answer field, or in the notebook while it is open: *Stuck? A hint can show the next step.* It offers **Show the next hint** when the check has one left, and **Ask for a hint on my notebook** when the notebook's page has notes or a sketch ([notebook](notebook.md#asking-for-a-hint)), otherwise **Ask a side question**. Its close button, or any of its actions, puts it away for that check.

No timer is ever shown. Time counts per check, only while the window is visible, and a long pause such as a sleeping computer does not count. Predictions, probe questions and checks still behind their invitation don't count. **Settings → Reading → Gentle hint nudge when stuck** turns it off; **Nudge after** sets the minutes (1–30).

## Storage

The preferences live in `<data>/reading.json`, beside upstream's settings record, so upstream's settings schema is untouched:

```json
{
	"defaultPace": "concise",
	"sessionPaces": { "<chat id>": "question-first" },
	"leftAlignMath": true,
	"focusMode": false,
	"tts": { "voiceURI": "", "rate": 1.2, "pitch": 0.92 },
	"stuckNudge": { "enabled": true, "minutes": 4 }
}
```

A session whose pace equals the default has no entry; at most 500 sessions keep their own, the oldest dropped first. A missing or unreadable file means the defaults. `GET /api/reading` reads it and `PUT /api/reading` applies a partial change (`{ "session": { "chatId": "…", "pace": null } }` clears a session's pace); writes need the `x-learnharness-reading: 1` header and a same-origin request, like the other fork controls. The root layout reads the file before the first paint, so display math is already aligned and the controls already right.

## The audit

`npm run audit:session` flags three delivery rules (review leads, the transcript decides):

- **P1**: a teaching turn that shows a `worked_example` or poses a new step's check (`intent: step`, `type: check`) or a repair, with no `> [!IMPORTANT]` callout. Predictions, climbs, reviews, challenges, exams and exercises carry no new core and are exempt.
- **P2**: a teaching turn with a numbered list of three or more items, two of them with math, and no `worked_example` card.
- **P3**: a teaching turn whose visible prose, without collapsed blocks, code and diagrams, is longer than 1800 characters.

## How it works

- `src/core/reading-prefs.ts`: the record, its sanitizer and patches, the effective pace and the `<teaching_pace>` note. `src/core/tts-text.ts`: Markdown and LaTeX as speech, in Portuguese and English, and the short pieces a voice reads.
- `src/agent/reading-prefs.ts`: the file (read again only when it changes on disk) and the note for a session; `src/server/reading-http.ts` and `app/api/reading/route.ts`: the route.
- `components/reading/`: the client store and runtime (`reading-prefs.tsx`), the session controls (`session-reading-controls.tsx`), block focus mode (`focus-mode.tsx`), read aloud (`read-aloud.ts`, `message-read-aloud.tsx`), the settings section (`reading-settings.tsx`), the Focused reading preset (`focused-reading.tsx`), the reading field's extras (`reading-thinking-extras.tsx`) and the stuck nudge's timer and line (`stuck-nudge.tsx`, placed by `DockOverlay` in `components/chat.tsx`).
- `src/core/teaching-audit.ts`: the P1, P2 and P3 flags.

Upstream files touched (small, marked "Fork"):

- `app/layout.tsx`: the first-paint attribute and the runtime.
- `app/globals.css`: display math alignment, the collapsed block's chevron, focus mode.
- `components/md-blocks.tsx`: `[!DETAILS]` parsing and rendering.
- `components/chat.tsx`: the pace chip, the focus button, *Listen* under messages, the focus controller.
- `components/question-preview.tsx`, `components/question-dock.tsx`: the three-line invitation.
- `components/reading-thinking.tsx`: the placeholder and Dictate.
- `components/settings/appearance-section.tsx`, `components/settings/settings-dialog.tsx`: Focused reading and the Reading section.
- `components/keyboard-shortcuts.tsx`, `src/core/keyboard.ts`: `toggle-focus-mode`, and Esc stops reading aloud.
- `src/agent/teacher-agent.ts`: the pace note; `src/agent/prompts/teacher/20-teaching.md`, `src/agent/prompts/shared/40-formatting.md`: the doctrine's hooks.
- `src/core/index.ts`, `src/server/index.ts`: exports.

The composed teacher prompt guard in `tests/jobs.test.ts` goes from 66k to 68k characters (the teacher is now about 66.6k). The texts are in the pt-BR catalog ([language](language.md)). `tests/reading-flow.test.ts` and `tests/reading-flow-ui.test.tsx` cover the record, the file and route, the doctrine and the note, speech text, the audit flags, the collapsed block, the invitation, the reading field, the preset, the settings, the voice picker, read aloud, the pace chip and focus mode; `tests/progressive-hints.test.tsx` covers the stuck nudge's timing, its line and its settings row.
