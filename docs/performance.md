# Performance

The fork keeps every read the app makes on each turn cheap, and keeps the
model's prompt cache warm from one turn to the next. Nothing here changes
what is stored or what the learner sees. Reads get faster and requests get
cheaper.

## Read caches

Each store keeps its last read in memory, keyed by the file's signature
(modification and change times, size and inode). Every read checks the
signature first, so a write from anywhere, inside this process or not, is
seen on the next read. Writes through the store also drop the entry.

| Store | What is cached | Notes |
|---|---|---|
| Chats (`src/store/chats.ts`) | The parsed record of the 24 most recently read sessions (at most 96 MB), and the list summary of every session | `listChats` re-reads only the files that changed since the last list. `getChat` hands every caller the same record: treat it as read-only and change it through the store's writers. Under tests the cached records are frozen, so a caller that changes one in place fails loudly. |
| Graph (`src/store/graph.ts`, `src/core/graph.ts`) | Each ledger's lines, and the merged graph per revision | An append through the store extends the cached lines instead of re-reading the ledger. `getGraph` rebuilds the merged graph only when the nodes or chains ledger changed. |
| Practice evidence (`src/server/evidence.ts`) | Each practice session's items | Kept until the session's record or the graph changes. |
| Mastery (`src/server/mastery/store.ts`) | The entities and sync files, and the replay | See below. |
| Question bank (`src/server/questions/store.ts`) | The bank, the runs, the attempts and the per-question statistics | See below. |

## The mastery replay

The replay is rebuilt only when something it depends on changes. When the
only change is new evidence that happened after everything already
replayed (the usual case: an answer), the cached replay is extended with
the new events alone (`extendMasteryReplay`). The result is the same as a
full replay; a test checks this on 5,000 events. A full replay still runs
when:

- an event lands before the replay's last one (a backfilled answer),
- a stored event is replaced (a regrade),
- the prerequisite edges or the study day's rollover hour change,
- another process wrote the ledger.

`snapshot.json` is written off the request path, a few seconds after the
last replay, and once more when the desktop app shuts the server down.

## The question bank's runs

Runs (drills, exams, challenges) live in `<data>/questions/runs.json`, apart
from the questions in `store.json`. Starting a run, answering inside it and
finishing it rewrite only the runs. A bank written by an older version keeps
its runs in `store.json`; they are read from there until the first write
moves them to `runs.json`.

## The prompt cache

The system prompt holds only what changes when the learner changes it: the
composed doctrine, plugin instructions, `<teaching_pace>` and the
`<session_title>` note. It is byte-identical from turn to turn.

The notes that change on almost every turn (`<course_atlas>`,
`<learner_mastery>`) are the turn's tutor state (`src/core/tutor-state.ts`):
one user-role block inserted after the transcript the turn started from.
Every request of the run carries the same block at the same place, so each
request extends the previous one's prefix and the provider's cache (and the
Claude Code CLI's live process) keeps working. The block is never saved: the
next turn builds a fresh one after its own starting transcript, so it is as
compaction-proof as the old system-prompt tail.

The bridges that keep a live session (Claude Code and Antigravity,
`src/agent/claude/transcript.ts`) match a conversation without the block.
Its wire message carries an invisible tag (`isTutorStateMessage`), the
messages a session has seen are fingerprinted without it, and the next run's
fresh block reaches the same session with that run's input: after the
learner's message, or inside the answer's tool result. Without this, the
old block missing from the next run's history broke the match, and every
turn reopened the session with a text replay of the whole conversation.

## Live notifications

A learner action can announce several changes in a row (an answer announces
`questions-changed`, then `mastery-changed` from the ledger, then again from
the session sync). Views refetch through `useCoalescedRefresh`
(`components/use-coalesced-refresh.ts`): one refetch a moment after the last
notification of a burst, and never two at once.

`mastery-changed` may carry a scope: `chatIds` (the sessions whose plan nodes
may have changed) and `kinds` (the entity kinds that may have changed). A
notification without a scope concerns everything. A session's views skip
mastery changes scoped to other sessions.
