# Study time (fork)

Track how long you study across teaching sessions, practice, flashcards, and off-screen work, with a focus guard built for desktop study and factual analytics by day, week, month, year, and all time.

## How it works on screen

- **Always in the top bar.** A compact monospace timer pill sits in the top bar of sessions and plugin views (`TopBar`) and in the top header of Home and New session, regardless of whether the sidebar is open or closed.
- **Calm by default.** The clock counts up and shows minutes only (`35m`, `1h 12m`) so seconds do not create clock pressure. You can switch to `Seconds` or `Hidden` in **Settings → Study time**.
- **Automatic start in sessions.** Sending a message or answering a question while the timer is stopped starts it automatically in that session's context (session, folder, and mode). You can turn auto-start off in Settings, or start/pause/finish manually from the pill or with **Ctrl+Shift+T** (⌘⇧T on macOS).
- **Automatic context segmentation.** Moving from one session to another (or to Flashcards) while the timer is running closes the previous segment and continues under the new context without restarting. Brief visits to Home (< 30 seconds) keep the current session context intact.
- **Off-screen study (PDF / notebook).** Toggle **Off-screen (PDF / notebook)** in the timer popover when reading a book or solving exercises on paper. Window-blur and in-app inactivity pauses are suspended for that sitting, while sleep/lock protection stays active: a sleep ends the sitting here too, so paper study done while the computer slept goes in as a manual entry (**Statistics → History**).
- **Soft block goals and timed breaks.** Pick an optional soft target (`20m` / `25m` / `40m` / `50m`) for a quiet hairline progress bar that never interrupts your work when reached, or take a timed break (`5m` / `10m` / `15m`) that notifies you when it ends.
- **Focus guard and calm reconciliation.** When LearnHarness loses focus while you use another program (default **3 minutes**) or sits inactive without an active AI turn (default **5 minutes**), or immediately when the screen locks, the timer pauses cleanly. On return, a neutral card (`Away for…`, `Inactive for…`, `Screen locked for…`) offers **Discard** (default), **Count as study**, or **Adjust**.
- **Time off the air never counts.** When the computer sleeps or shuts down, or the app closes (even when Windows kills it during a shutdown), the sitting ends at that moment, the way quitting the app does: what you studied before stays saved, any pending away time is dropped, and the timer returns to idle with no card. The desktop app ends it on the suspend signal; for every other case the server stamps a liveness pulse every 30 seconds while the timer is not idle, and a silence of more than 3 minutes ends the sitting at the last pulse.
- **Silent desktop notifications.** Desktop notifications (`Reply ready`, `Study timer paused`, `Break finished`) are always silent by default (`silent: true`) to respect auditory sensitivity. An optional low-pitched gentle tone is off by default in **Settings → Study time**, with a **Test sound** button.

## Statistics

Click **Statistics** in the timer popover or press **Ctrl+Shift+E** (⌘⇧E) to open the wide statistics modal over your current view (without closing your session or losing drafts/scroll):

- **Overview:** period selector (`Day`, `Week`, `Month`, `Year`, `All`) with previous/next navigation, factual summary (total, neutral delta vs previous period, active days, daily averages, average/longest block), SVG bar chart stackable by **Type** (`Teaching`, `Practice`, `Flashcards`, `General`) or **Subject** (folder), breakdown by subject and session, and period learning activity (practice problems concluded/solved, graph propositions added, Anki cards created).
- **Patterns:** annual consistency heatmap (52–53 weeks) and time-of-day distribution (`Morning`, `Afternoon`, `Evening`, `Late night`).
- **History:** add manual study entries, edit or delete recorded blocks, and export all blocks as CSV or JSON.

Each chat session's accumulated study time also appears as a quiet row inside its **StatsBar** detail popover.

## Storage and calendar rules

All records live under `<data>/study-time/`, separate from upstream's `settings.json` and `chats/*.json`:

- `settings.json` — timer, focus guard, notification, and calendar preferences.
- `state.json` — active timer state, heartbeat, liveness pulse (`lastAliveAt`), and pending away gap.
- `blocks.jsonl` — one JSON object per study interval (`startedAt`, `endedAt`, `durationMs`, `kind`, `chatId`, `chatTitle`, `folderId`, `folderName`, `source`, optional `note`).

Calendar defaults (all configurable in **Settings → Study time**):

- **Study day starts at 04:00** — late-night study before 04:00 counts toward the previous day; blocks crossing the boundary split accurately across days.
- **Week starts on Monday**.
- **Minimum automatic segment: 1 minute** — brief clicks below the threshold are discarded automatically.
- **Preserved history** — deleting a session or folder keeps past study records using their saved title/folder snapshots.
- **Clean shutdown** — quitting the desktop app finalizes any running block cleanly via graceful shutdown so overnight phantom blocks do not accumulate. A sleep, a Windows shutdown or a crash ends the sitting at the last liveness pulse instead, so the night is never offered as study time. A window that stops sending heartbeats while the server stays up (a closed browser tab) recovers up to the last heartbeat and offers the rest as an unrecorded gap.

## Upstream files touched (small, marked `Fork`)

- `src/core/events.ts`, `src/core/keyboard.ts`, `src/core/index.ts`: `study-time-changed` event, shortcuts (`toggle-study-timer`, `open-study-stats`), and core exports.
- `src/server/index.ts`, `instrumentation.ts`: HTTP handler exports, graceful-shutdown flush, and the liveness pulse.
- `electron/main.cjs`, `electron/preload.cjs`: `electron/study-guard.cjs` focus/power/silent-notification bridge and `lh:study-time` graceful shutdown channel.
- `components/sidebar.tsx`, `components/top-bar.tsx`, `components/home.tsx`, `components/new-session.tsx`, `components/stats-bar.tsx`, `components/keyboard-shortcuts.tsx`, `components/settings/settings-dialog.tsx`: provider, pill placement, StatsBar row, shortcut claim, and Settings section.
- `src/core/i18n/catalog/pt-BR.json`: Portuguese translations.
