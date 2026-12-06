# Question bank and mastery (fork)

Two sibling screens share one record of what you know:

- the **Question bank** (`/questions`): practice questions quickly and find where your knowledge fails;
- **Mastery** (`/mastery`): where each topic stands, how it changed over time, and why.

Both read and write the **mastery ledger**, a persistent record of every answer you give anywhere in LearnHarness. The ledger is built in milestones:

| Milestone | Scope | Status |
|---|---|---|
| M1 | Mastery engine, persistent ledger, automatic backfill, API | **Done** |
| M2 | Bank core and quick solving | **Done** ([Question bank](#question-bank-m2)) |
| M3 | PDF extraction, commit-and-check generation, AI escalation | **Done** ([Acquisition and AI escalation](#acquisition-and-ai-escalation-m3)) |
| M4 | Mastery screen, mastery challenges, evolution | **Done** ([Mastery and evolution screen](#mastery-and-evolution-screen-m4)) |
| M5 | Atlas, graph, explain verdict, tutor prompt | **Done** ([Deep ecosystem integration](#deep-ecosystem-integration-m5)) |

All five milestones are complete. Both screens, the Atlas, the Knowledge Graph, Teaching and Practice read and write the shared mastery ledger.

## What is tracked

An **entity** is something you can know:

- `plan:<chatId>:<nodeId>`: a node of a teaching session's plan (every plan of an Atlas, or the single plan);
- `graph:<propositionId>`: a proposition of the knowledge graph (practice targets);
- `topic:<topicId>`: a topic of the question bank.

An **event** is one piece of evidence about one or more entities: an answered teach check, a concluded practice problem, a bank answer, a flashcard review. Events are kept forever; the stages are recomputed from them.

## Stages

`not_started → attempted → familiar → proficient → mastered`

The stage says how much evidence you have shown. It is not a score.

| Stage | How you get there |
|---|---|
| attempted | Any miss, "I don't know", a lucky guess (confidence below 40), heavy help (R3+ hints in practice, two or more hints in teaching), a partial answer, or a single true/false coin flip. |
| familiar | Valid non-guess evidence (`≥ 1.0` weighted points — e.g., an open R3+ answer or two multiple-choice answers; points reset after a counted miss). A single answer never skips straight to proficient. |
| proficient | Cumulative independent non-guess evidence (`≥ 2.5` weighted points across `≥ 2` distinct questions/checks), at least one independent non-T/F confident transfer proof (rung 3+ or non-recall practice), two consecutive answers without a miss, zero open gaps, and (for plan nodes) passing a challenge/exam, an R4+ independent check, or 2 reasoned/open R3+ checks. |
| mastered | At least `2` distinct independent confident answers **in a genuine blind mixed context** (topic hidden until answered; interleaved across topics), **spaced** from `proficientAt` (`≥ 24h`, or `≥ 12h` on a new study day), including at least one strong non-T/F transfer/production check and spread across either `2` distinct study days or `≥ 24h` with a strong R4+/open/exam/practice check. |

Evidence is weighted by format (`tf` 0.35 < bare `mcq` 0.5–0.8 < reasoned `mcq` 0.95–1.15 < `open`/`explain`/`practice` 1.2–1.6), confidence (`guess` = 0, `unsure` = 0.55×, absent = 0.85× except practice = 1.0×, `certain` = 1.0×), assistance (`hintsRevealed` or `glossaryReveals > 0` = light help; revealing a hidden topic marks `givenAway`), verbatim repeat attenuation (repeating the same `questionId` within 14 days nudges freshness only and never promotes stages), and multi-entity attenuation (secondary links receive partial credit).

Misses lower the stage by what they show, and partially roll back progress toward the next stage:

- A first **careless** slip changes nothing; a second one in a row counts.
- On **familiar**, a miss lowers the stage only when it is serious: "I don't know", a structural miss, a confident miss, or a second miss in a row.
- On **proficient or mastered**, a miss counts only when it is at a level you have already shown: out of context, or at a rung no higher than your highest. Struggling with a harder climb is not a regression.
- It lowers the stage **two levels** when it is both confident (certainty 80+) and conceptual (a cue or structural miss), or, on mastered, when it is either.
- "I don't know" is a miss, never a guess.
- **Flag recovery:** restoring your previous `peakStage` clears the active `regressedAt` flag, and two consecutive calibrated independent successes clear `overconfidentMissAt` (while historical counts and transitions remain intact).

Help on a mastered topic in a mixed context ("heavy help retest") moves it down one level. A **partial** answer moves a new topic to familiar and a mastered one in a mixed context down one level.

Gaps: a teach check with intent `repair` and a `gap` slug opens that gap on the entity. A proficient or mastered entity drops one level; while any gap is open, nothing reaches proficient. A correct answer in a `review` or `exam` check closes the gap.

Each change is a **transition** with a direction: `up`, `down`, `recovered` (back up after a regression, not past the previous peak) or `reaffirmed` (a spaced success at the same stage).

## Freshness

Time never lowers a stage. Freshness says when to recheck, independently of the stage. It is a continuous **retrievability** R(t), the chance of still recalling the topic `t` days after its last success, on the FSRS power-law curve (`src/core/mastery/fsrs.ts`):

R(t) = (1 + F·t / S)^(−c), with F = 0.9^(−1/c) − 1, so R(S) = 90% for any decay `c` (0.5 by default).

`S` is the topic's **stability** in days. The three states are bands of R:

- `fresh` while R ≥ 90% (up to `t = S`);
- `aging` while R ≥ 78% (up to `t ≈ 2.74·S` with the default curve);
- `due` below 78%. `dueAt` is when R reaches 78%.

These are the default bands. A topic inside the prerequisite DAG is kept at bands set by how much builds on it ([dynamic R target](#implicit-repetition-and-centrality)).

The stability starts at 3 days for familiar, 7 for proficient and 14 for mastered (reaching a stage never lowers it). It then follows FSRS-4.5 with its published weights, together with a difficulty `D` from 1 to 10 (5 to start):

- **Only strong successes grow it:** an independent, confident, non-true/false answer at rung 3+, spaced from the last success, on a topic at proficient or above. It is rated `good`, or `easy` when the answer was also fluent (see below). The lower R was at that moment, the more S grows; a higher D grows it more slowly. Capped at 365 days.
- **Weak successes refresh nothing** (true/false, assisted, guessed, unsure or a recent repeat).
- **A counted miss is a lapse:** S drops to FSRS's post-lapse stability, floored at 3 days (2 after a conceptual or overconfident miss) and never above the stability before the miss; D rises.

`halfLifeDays` is kept as a mirror of the stability for older readers; the views also report the days until R reaches 50%.

**Calibration.** Once you have 12 spaced retests, the curve the views read is fitted to them: the decay `c` (0.2–0.9) and a stability scale `α` (0.5–2, read as α·S) that minimize the log-loss of whether each retest held, pulled toward the defaults so a few retests cannot bend it far. When the fit is no better than the default curve, the default stands. It is refitted after every 5 new retests. The replay itself always uses the default curve; only the views, the challenge order and the radar read the calibrated one.

**Implicit refresh.** An independent, calibrated success (not a guess, not a verbatim repeat), at rung 4+ or on a topic already proficient, also credits the prerequisites it rests on, up to four levels up, by weighted paths ([FIRe](#implicit-repetition-and-centrality)). Their stage does not change. The same success also extends the [flashcards](#flashcards) of the propositions it covers.

**Retests.** A graded answer on a proficient or mastered topic, spaced from its last success, is a retest. It "held" when it was correct without heavy help. Each records the stability and difficulty before it. Retention reports group retests by how long it had been (up to 3, 7, 30 days, and longer) and by how far along their own curve they came (`t / S` up to 0.5, 1, 2, 4, and beyond), and carry the calibration.

## Implicit repetition and centrality

`src/core/mastery/fire.ts`. Pure and deterministic; it reads the prerequisite DAG and never moves a stage.

**FIRe (fractional implicit repetition).** An advanced success (above) credits the prerequisites it rests on, up to four levels up:

- Each DAG edge has an encompassing weight by where it comes from: a plan tree's edge 0.55, a graph chain's premise 0.50, an Atlas `requires` edge 0.35 (0.50 for an edge stored before kinds existed).
- A path's weight is the product of its edges'. Paths under 5% are dropped.
- The paths that reach one prerequisite combine as a noisy-OR, 1 − Π(1 − w), capped at 65%: implicit credit never stands in for direct evidence.
- The credit moves the prerequisite's freshness anchor forward by that share of its stability, never past the success.
- On a proficient or mastered prerequisite credited after real spacing, the stability also grows by at most 20% × weight × maturity (time since its anchor over its stability, held between 0.15 and 1).
- Only prerequisites familiar or above, with no open gap and no active regression, are credited: the credit never hides a real gap.

**Knockout.** The other hand: a structural miss, a regression from proficient or mastered, or a newly opened gap on a prerequisite raises an alert on what builds on it, two levels down (`prereqAlertAt`, with its source and distance). The alerted entity's stability is capped at 5 days one level down and 10 two levels down, so it comes back for a check soon. No stage moves. An independent calibrated success on the entity, or the prerequisite's own recovery (back at its peak with no open gap), clears the alert. Alerted topics come right after linked-concept misses in a mastery challenge.

**Centrality and the dynamic R target.** How much builds on a topic sets the retrievability it is kept at:

| Tier | Rule | Fresh from | Due below |
|---|---|---|---|
| Fundamental | 2+ direct or 3+ transitive dependents | 94% | 86% |
| Intermediate | at least one dependent | 90% | 78% |
| Leaf | prerequisites, no dependent | 85% | 72% |
| Outside the DAG | no edge | 90% | 78% |

Freshness, the mastery challenge's order, the radar's `due` and the views all read the topic's own bands.

## Exam deadlines

`src/core/mastery/deadline.ts`, the **Exam deadlines** card on the Mastery map.

A deadline is a day, a scope (a course with its Atlas, or a bank root topic) and a target retrievability (90% by default, 75–97%). The exam is at 09:00 local time on its day. Up to 20 deadlines are kept in the mastery settings.

For each topic in scope with a memory state (familiar or above):

- **R at the exam** if nothing is reviewed before;
- **R at the exam if reviewed now:** one successful FSRS `good` step, then the curve read from now;
- the **marginal gain** is the difference, weighted by centrality (fundamental 1.35, intermediate 1.0, leaf 0.8).

The card shows each exam's countdown, the mean expected R on the day over the tracked topics, how many reach it below target and the reviews worth the most. Topics that already reach the exam above target are left alone; topics below familiar are counted as not yet learned. **Review for exam** starts a mastery challenge kept to the deadline's scope (`deadlineId`), titled `Exam review: <title>`. While any deadline is ahead, every mastery challenge puts the topics that reach an exam below target first among the aging ones, by gain on the day.

## Fluency (automaticity)

Fluency is a third axis, beside the stage and freshness. It never changes a stage or an evidence weight. Accurate but slow answers on a topic that many others build on overload working memory later, so the time of each answer counts.

- **Samples:** every independent, non-guess, correct answer with a time (`elapsedMs`), divided by the time expected for its format and rung: true/false 15 s, multiple choice 35 s, open 90 s (45 s unknown), times 0.6, 0.85, 1, 1.5, 2.2 or 3 for rungs 1 to 6. Times under 0.8 s are dropped; the ratio is held between 0.1 and 6. The last 8 are kept.
- **State,** from the median ratio: `automatic` up to 1.0 (with at least 2 samples), `developing` up to 1.8, `labored` above.
- **Fundamental:** a topic with at least 2 direct or 3 transitive dependents in the prerequisite DAG.

A labored fundamental shows a **Slow · 2.3×** badge, offers a **Fluency drill (5)**, is a root-cause suspect (`slow-fundamental`) once proficient, and is listed in the tutor's `<learner_mastery>` digest so it offers quick 30-second warmups before heavy multi-step problems.

## Root-cause radar

When a topic shows two misses within 30 days, or one cue or structural miss, the radar walks its prerequisites up to three levels and lists the suspects, nearest first:

- `unverified`: no evidence at all;
- `fragile`: only attempted;
- `familiar-only`: never strong;
- `due`: not checked for too long;
- `open-gap`: a gap is still open;
- `slow-fundamental`: proficient or above, but a labored fundamental (see Fluency).

Prerequisites come from:

- the plan trees' edges;
- the Atlas's `requires` edges, from the last nodes of the required plan to the first nodes of the plan that needs it;
- the graph's chains (each premise is a prerequisite of the conclusion).

The walk crosses [linked concepts](#linked-concepts) at no cost. A missed bank topic reaches the lesson node it is linked to, that node's prerequisites, and the propositions linked to those, in any course. A linked entity the learner never studied is not listed as a suspect: its link already says what it would.

## Linked concepts

A lesson's plan node, the propositions the graph extracted from that lesson and the bank topic whose questions practice it are often the same idea under three keys. The ledger links them, without a model (`src/core/mastery/bridge.ts`):

- **Plan node ↔ proposition.** A proposition remembers each message where it came up. The message is placed in the lesson: the node of a teach check posed in it, else of the next teach check in the same turn, else the node the lesson was on (the plan's cursor; a review or exam check does not move it). A point with no message anchor, or one the transcript cannot place, falls back to the proposition's name or an alias matching exactly one node's title.
- **Topic ↔ plan node or proposition.** A topic is linked to an entity when at least 2 of its questions, or at least half of them, link it.

The sync finds the links: a session's when it is folded or when the graph's provenance in it changes, the bank's when its questions change. They are stored in `entities.json`. A linked proposition gets a snapshot, so it shows in the overview.

Evidence crosses a link in one step, asymmetrically, and the ledger still holds each event once:

- **A strong success** (independent, calibrated, R3+ application or production, not a repeat) credits each linked entity with half its weight, as its own item, with transfer proof. A plan node's challenge passes only from an R4+, open or practice success. The credit can reach familiar and proficient, never mastered: mastered needs the entity's own spaced successes. A linked entity already familiar or above is refreshed. Stage changes it causes have the reason `bridged`.
- **A conceptual or confident miss, or a regression,** raises an alert on each linked entity already studied (`bridgedAlertAt`, with its source) and lowers its half-life to at most 3 days, so it comes back for a recheck soon. The stage is left alone. An independent calibrated success on the entity clears the alert.

The entity drawer lists the links under **Linked concepts**. A session's `<learner_mastery>` covers the entities linked to its own, and a `mastery-changed` scope includes the sessions of linked plan nodes.

## Flashcards

The Flashcards plugin and the ledger feed each other (`src/server/mastery/flashcards-bridge.ts`, the plugin's `apply-implicit-credit` operation).

**Reviews are evidence.** Each review of a card made from a graph proposition is an event on `graph:<propositionId>`: source `flashcards`, out of context, dedupe key `flashcard:<review id>`. Again is a miss of the cue type, Hard a partial answer, Good and Easy a success. Cards made from files or by hand have no proposition and stay out. The sync reads the plugin's `flashcards.json` when its signature changed, and a review in the plugin schedules a sync as a settled turn does. A reviewed proposition gets a snapshot, so it shows in the overview.

**Leeches.** A proposition is a leech when its cards were forgotten (Again) 3 times in 14 days, or twice in a row on the same card. Two independent successes outside flashcards, or two Good or Easy reviews on different study days, clear it. A leech is listed in `<learner_mastery>`, which tells the tutor to rebuild the idea with a contrast or an example instead of drilling the card. The prober's map tags it, and the entity drawer shows a warning.

**Successes elsewhere extend the cards.** An independent success outside flashcards asks the plugin to push back the next review of the cards it covers. The success must be correct, without hints or a given-away topic, not a guess, not true/false, and at rung 3+ or a non-recall practice problem.

| Cards | Weight |
|---|---|
| The success's propositions, and the propositions [linked](#linked-concepts) to its entities | 1 |
| Their prerequisites up to four levels up | Their [FIRe](#implicit-repetition-and-centrality) weight (at most 0.65) |

The plugin decides what a card takes:

- Only a card in review whose proposition is still in the graph. New cards and cards in learning or relearning are left alone.
- Not a card reviewed on the success's study day or after the success, nor one forgotten twice or more in the last 14 days.
- The card's stability grows by `stability × 0.35 × weight × maturity`. The maturity is the time since the card's last review over its stability, between 0.15 and 1 (the time counts up to twice the stability). Implicit credit never takes a stability past 180 days. The due date moves by the same number of days, rounded.
- In one study day a card takes the credit of its strongest success, not the sum.
- Each success applies once, even after the ledger is rebuilt: the plugin keeps the last 2,000 (`implicitReceipts`). The first backfill sends nothing, so old work never moves today's cards.

A disabled or missing Flashcards plugin is not an error: the cards keep their schedule.

## Triage sprints

`src/core/questions/triage.ts`. Perceptual drills that train recognizing a problem's structure fast, without solving it.

A **triage item** is a multiple-choice question with `triage` metadata, tagged `triage` and `triage:<subtype>`:

| Subtype | It asks | Target time |
|---|---|---|
| `first_move` | Which principle or first step this problem calls for | 12 s |
| `surface_trap` | Which of two near-twin stems needs which method | 15 s |
| `dead_end` | Which tempting approach goes nowhere, and why | 12 s |

A question may also carry its own target (3–60 s) and the structural axis it tests (principle, constraint, first step, viability, isomorphism); generated items set them. The editor marks a multiple-choice question as a triage item of a subtype.

A **sprint** (**Triage sprint** on the bank, for the topic or linked idea filtered, else the whole bank) takes 15 items by default (up to 40): never-answered ones first, then the ones answered longest ago, balanced across subtypes and concepts, and two in a row differ in concept and subtype whenever the pool allows. With fewer than 6 items in scope it writes them instead (a Commit & Check job of rung 2–3 multiple-choice triage items). The runner names the item's subtype and shows a calm bar that fills up to its target time (never a countdown); the report adds accuracy, the median time, the share right within the target, the speed change from the first half to the second, and each subtype's numbers.

**In the ledger** a triage hit is light evidence:

- it counts toward familiar only (0.45 of a normal item, less when unsure or helped), never toward proficient or mastered, and never as proof of production;
- on a topic familiar or above it nudges freshness by 25% of the stability, never FSRS growth;
- its time feeds a separate **perceptual fluency** axis (against the item's target), not the production fluency above;
- it does not clear alerts, leeches or a regression, does not refresh prerequisites, earns no linked-concept credit and is not a retest.

## Confident misses

`src/core/mastery/bugs.ts`, `src/server/questions/reconsolidation.ts`. A miss answered with certainty (confidence band `certain`, not "I don't know") is the most correctable kind once the wrong rule is out in the open. No model runs without a click.

**Autopsy.** Under a sure-and-wrong answer in the bank, a short card asks for the rule you assumed, the bug's name (your known bugs as chips) and, optionally, the idea you confused it with (topics, plan nodes, propositions). It never blocks: Enter and → still move on, and **Not now** hides it. Saving re-records the answer's evidence with the autopsy (same dedupe key; the grade is unchanged). In teaching, the tutor asks which rule was used and records the same fields with `record_check_verdict`; without a bug slug, the check's gap slug stands in. The teaching audit counts confident misses and autopsies (L6, [rigor.md](rigor.md)).

**Reconsolidation.** A confident miss opens a two-window task on its first topic:

1. **Window 1:** from 15 minutes after the miss (best within 6 hours).
2. **Window 2:** from 24 hours after window 1 passes (best within 72 hours).

A window passes on a correct answer to an unseen twin: no help, not given away, not "I don't know", stated as unsure or certain (not a guess), not a triage item, not a flashcard. A new confident miss on the topic restarts the task; the items already used stay excluded. Each task is `scheduled`, `ready` or `overdue`. A banner over the bank (and on the Mastery map) lists the due ones: **Start reconsolidation** builds a check with one unseen twin per task (never answered in the last 24 hours, preferring never-answered items, then the bug's tag, then a link to the confused idea), with confidence required. A task with no twin in the bank offers **Generate twin**: a job of 2 structural twins of the missed question, of its format and rung, tagged `reconsolidation-twin`.

**Personal Bug Library.** The autopsies grouped by bug: how often it happened, how many were confident, the topics it touched and the last rules assumed. A bug is resolved when every topic it touched has a resolved reconsolidation after its last occurrence there and no open task; a new occurrence reactivates it.

**Confusable pairs.** Each "confused with" is an A↔B edge (`A|B`, sorted). From 2 confusions a pair is due a **discrimination vaccine**: with 2+ items of each idea in the bank, an alternating run of up to 8, as a mixed context; otherwise two jobs of 3 contrastive multiple-choice items, one per idea, tagged `discrimination-vaccine`. A finished vaccine run marks the pair vaccinated until it is confused again.

The `<learner_mastery>` digest lists the recurring bugs and the confusable pairs relevant to the session, so the tutor names the bug and contrasts the pair before it bites again.

## Sources of evidence

**Teaching.** Every answered teach check tagged with a plan node:

- quiz checks, explain checks and teach-variant plugin questions;
- a quiz answer is graded by its option; "I don't know" is a miss; an explain answer the tutor grades only in prose is `ungraded` (it counts but moves nothing until M5's explain verdict);
- the check's intent (`review` and `exam` are a mixed context), rung, gap, opened hints and stated confidence are kept.

Predictions are left out (they come before the step is taught), and so are dismissed, unanswered and failed checks.

**Practice.** Every concluded practice problem with targets:

- solved (with or without hints) is correct; moved on or surrendered is incorrect;
- the hint rung and the type of miss are kept;
- when the session was started from the target alone, the target was given away: the answer is not independent and not a mixed context.

Dismissed problems are no practice.

**Question bank.** Every graded answer to a question with a topic or links ([below](#answers-as-evidence)).

**Flashcards.** Every review of a card made from a graph proposition ([below](#flashcards)). A correct review moves a new topic to familiar and refreshes freshness; a miss resets the half-life.

## Backfill and sync

The first read of `/api/mastery/*` folds every existing session into the ledger, so old work counts from day one. After that, a light trigger (started in `instrumentation.ts`) listens for settled turns, record writes, session-list changes and changes in the Flashcards plugin, and syncs 1.5 seconds after the last one. Each sync folds only the session files whose signature (modification time and size) changed, and the flashcards file when its signature changed.

The ledger is **independent of the sessions**:

- deleting a session keeps its evidence (its touched topics stay, marked `chat-deleted`; untouched ones go);
- a node removed from a plan keeps its history (`node-removed`);
- a deleted proposition keeps its history (`proposition-deleted`).

Evidence is final once stored, with one exception: an `ungraded` answer graded later replaces its earlier record.

**Turning it off** (`PATCH /api/mastery/settings {"enabled": false}`) stops recording; the ledger is kept and stays readable.

**Reset** (`DELETE /api/mastery/reset`) clears the ledger and records only work done from then on. **Rebuild** (`POST /api/mastery/backfill {"rebuild": true}`) clears it and re-imports every live session; the history of deleted sessions is lost.

## Storage

Everything lives under `<data>/mastery/`:

| File | Content |
|---|---|
| `events.jsonl` | Append-only evidence, one event per line. A later line with the same dedupe key replaces an earlier one (regrades). A torn line is skipped. |
| `entities.json` | Entity snapshots (titles survive deletion), each teaching session's plan edges, and the [linked concepts](#linked-concepts). |
| `sync.json` | Each session file's last folded signature, the flashcards file's, the reset cutoff, backfill and sync dates. |
| `snapshot.json` | The last replay and the FSRS calibration (a cache, rebuilt freely, written off the request path; [performance.md](performance.md)). |
| `settings.json` | On/off and the [exam deadlines](#exam-deadlines). |

## API

Reads follow the same-origin rule. Writes also need the header `x-learnharness-mastery: 1`. Errors carry `{ error }`.

| Route | Purpose |
|---|---|
| `GET /api/mastery/overview[?kind=&chatId=]` | Every entity with its stage and freshness, counts per kind and freshness, the root-cause radar, the exam deadlines' projections (`deadlines`) and the [Personal Bug Library](#confident-misses) (`bugLibrary`). |
| `GET /api/mastery/entity/<key>[?limit=]` | One entity: its events and transitions (newest first), prerequisites, dependents, root cause. |
| `GET /api/mastery/timeline[?days=&direction=&overconfident=1&kind=&chatId=&limit=&weeks=]` | Transitions, weekly stage distribution, calibration, miss profile, retention. |
| `POST /api/mastery/backfill` | `{ force?, rebuild? }`: fold now (refused with 409 while off). |
| `GET`/`PATCH /api/mastery/settings` | `{ enabled?, deadlines? }`. `deadlines` replaces the list (`[]` clears it); each is `{ id, scopeKind: "chat" \| "topic", scopeId, title, targetDate: "YYYY-MM-DD", targetR? }`. |
| `DELETE /api/mastery/reset` | Clear the ledger; record only new work. |

Every change is announced on the server event bus as `mastery-changed`.

## Question bank (M2)

The **Questions** door in the sidebar opens `/questions`. Study time counts the time spent there under its own kind, `questions` ("Question bank"), and starts the timer on the first answer when auto-start is on.

### Questions

A question is one of three kinds:

- **Multiple choice:** 2 to 6 options, exactly one right. Each option may explain why it is right, or why it tempts and fails, and a wrong option may name the miss it usually reveals.
- **True or false:** the verdict, its explanation and the miss a wrong verdict usually reveals.
- **Open-ended:** a reference to compare against: a final answer, solution steps (up to 20, revealed one at a time) or a commented solution.

Every question may also have:

- up to 3 hints, least revealing first;
- a commentary, shown after answering;
- a topic and up to 12 links to plan nodes or propositions;
- a rung (1 Recognize to 6 Construct; new questions start at 3);
- a difficulty, tags and a source (book, exam, board, year, page);
- a personal note and a flag for review.

Statements, options and solutions are Markdown with math and code. The Living Glossary works on them, but it does not give away what is being asked before the answer.

The editor creates and changes questions by hand. Questions from material, generation and sessions come with M3.

### Topics and notebooks

**Topics** are a tree of subjects and subtopics. Each topic is a mastery entity (`topic:<id>`), so every answer moves its stage. Deleting a topic moves its subtopics and questions up a level; its mastery history is kept (`topic-deleted`).

**Notebooks** are lists of questions:

- A notebook you make is a fixed list. "Save as notebook" keeps what the filter matches at that moment; questions are added or removed from their menu.
- A **smart notebook** is recomputed on every read:

| Smart notebook | A question belongs when |
|---|---|
| Misses to recover | Its last answer was wrong or partly right. |
| Sure and wrong | It was missed while certain and not answered right since. |
| Right by guessing | Its last answer was right, but a guess. |
| Ready to consolidate | A topic of it is proficient and spaced: one more strong answer in a mixed context can make it mastered. |
| Fading | A topic of it is aging or due. |

### Finding questions

The filter bar combines a search over statements, options, commentary and tags with chips for topics (each includes its subtopics), status, kind, difficulty, rung range, origin and tags. Counts update as you filter. Sorting is by newest, oldest, most missed, longest unseen or rung.

From what matches, you can:

- **practice these** (all of them, in order);
- **start an exam** (a random sample of a chosen size, mixed across topics, with an optional time limit);
- **save it as a notebook**;
- start practice from one question ("Practice from here").

The panel on the left lists all questions, the smart notebooks, your notebooks, the topic tree and the last 10 runs. Its settings box turns on **Ask how sure I am before every answer**.

### Runs

Each practice session is a **run**, with one of five modes:

| Mode | Questions | Feedback |
|---|---|---|
| Practice (`drill`) | What you chose, in order | After each answer |
| Exam | A seeded random sample, topics interleaved | At the end |
| Mastery challenge | One question per topic, by priority (below) | After each answer |
| Prerequisite check (`root_cause`) | Two questions per prerequisite the radar suspects behind a topic's misses, nearest first | After each answer |
| Triage sprint (`triage`) | [Triage items](#triage-sprints), concepts and subtypes interleaved | After each answer |

A **mastery challenge** takes 8 topics by default, in this order:

1. topics that regressed;
2. [flashcard leeches](#flashcards);
3. topics missed in a [linked concept](#linked-concepts);
4. topics whose prerequisite was [knocked out](#implicit-repetition-and-centrality);
5. fragile ones (attempted or familiar);
6. proficient ones ready to become mastered;
7. mastered or proficient ones that are aging or due by their own R target (lowest R first; under an [exam deadline](#exam-deadlines), the ones reaching the exam below target first).

**Gate-aware selection.** For each topic it picks the question whose correct, independent, confident answer can move the topic through its next gate (`computeNextGate`). The gate becomes a spec (`deriveGateSpec`, `src/core/questions/challenge.ts`):

- toward familiar: open or multiple choice, rung 1–3, over true/false;
- toward proficient: transfer (not true/false, rung 3+), a plan's challenge (rung 4+, or open from rung 3), and items not yet credited;
- toward mastered: strong out-of-context items (not true/false, rung 3+), a day-strong one (open, or rung 4+) once a day has passed since proficient, and items not yet credited for mastered;
- mastered, or proficient waiting for spacing: a reaffirmation (not true/false, rung 3+), the only success that grows its stability.

Candidates are questions never answered, and repeats answered more than a day ago that the ledger would credit again. Each is scored: matches the gate +100, never answered +40, not yet credited +25, rung on target (no extreme jump above the highest rung shown) +20, a preferred format +15, the topic is its primary one +10. Ties go to the oldest unanswered question, then the one answered longest ago.

When no question matches, the best one is still picked, and the topic is reported as a **gap** with what its gate needs. One gap per topic: `no-questions`, then `no-gate-matching-questions`, then `no-unseen-questions` (only repeats left). The gaps show in the run, the report and the Mastery map, each with **Generate gate items**, which writes 3 questions that match the spec (tagged `gate-target`).

The **prerequisite check** probes each suspect with two diagnostic questions, rung 2–3, never true/false.

A run holds up to 500 questions. A run is a **mixed context** when its questions span more than one topic.

### Answering

| Key | Action |
|---|---|
| A–F or 1–6 | Pick an option (Shift+click or right-click strikes one out) |
| C / T, E / F | True (Certo) or false (Errado) |
| 7 / 8 / 9 | Confidence: guess, unsure, certain |
| 0 | I don't know |
| H | Next hint |
| Enter | Confirm (on an open-ended question, first show the solution), or go to the next question once answered |
| Ctrl+Enter | Confirm from the open answer box |
| ← / P, → / N | Previous or next question |

An open-ended question has a draft box (dictation and the shared notebook can send text to it). **Compare with the solution** shows the reference and the solution steps one at a time. You then grade yourself as right, partly right or wrong, and name what went wrong when you missed.

After answering you see:

- whether you were right;
- every option's explanation, with your choice and the right one marked;
- a warning after a confident miss or a lucky guess;
- the commentary;
- how your mastery changed.

You can name or change the type of miss, write a note and flag the question. After a confident miss, an optional [autopsy](#confident-misses) card asks for the rule you assumed.

In an exam, answers are saved as drafts you can change until you finish. The timer is calm and can be hidden; when time runs out the exam finishes on its own (the server accepts answers for 30 more seconds). Open-ended answers are graded by you after the exam, from the report.

The **report** shows accuracy, answered and skipped, mean and total time, the stage changes, accuracy by topic, the topics left without questions and every question with its outcome. From it you can practice the misses again or start a new mastery challenge.

The notebook shared by the bank's runs is the pseudo-session `question-bank`.

### Answers as evidence

Each graded answer is one ledger event (`source: "questions"`) for the question's topic and links:

- **Outcome:** right, partly right or wrong as graded. "I don't know" is a miss.
- **Context:** mixed when the run spans more than one topic.
- **Rung:** the question's.
- **Help:** the hints opened, out of the question's hints.
- **Confidence:** guess, unsure or certain, when given.
- **Miss type:** the option's or verdict's own, or the one you named.

Changing a self-grade or the type of miss replaces the event (same dedupe key). Skipped questions record nothing. Glossary lookups are kept with the answer but do not count toward mastery. With mastery recording off, answers are kept in the bank but no evidence is recorded.

Time on a question counts while you are on it, up to 30 minutes per visit. It is also recorded on the evidence (`elapsedMs`) for fluency; answers recorded before that are amended once, on the first mastery sync, from the bank's own times.

### Storage

Everything lives under `<data>/questions/`:

| File | Content |
|---|---|
| `store.json` | Questions, topics, notebooks and runs (the last 200 finished runs; unfinished ones are always kept). |
| `attempts.jsonl` | Append-only answers, one per line. A later line with the same id is a regrade. A torn line is skipped. |
| `settings.json` | `requireConfidence`, `autoCaptureMistakes`, optional `model` and `thinkingLevel`. |
| `jobs.json` | Extraction and generation batch jobs (last 40 finished jobs + all running). |
| `sources/<id>.json` | Converted Markdown of uploaded PDFs/text files kept out of `store.json`. |
| `side-chats/<questionId>.json` | Persisted side-chat thread for a question. |

Deleting a question removes it from notebooks; its answers and its ledger evidence stay.

### API

Reads follow the same-origin rule. Writes also need the header `x-learnharness-questions: 1`. Errors carry `{ error }`.

| Route | Purpose |
|---|---|
| `GET /api/questions` | The bank: settings, totals, topics with counts, notebooks, smart notebook counts, tags, recent runs. |
| `POST /api/questions` | Create a question. |
| `POST /api/questions/query` | `{ filter, sort, offset, limit }`: matching questions with their stats, topic path and link titles; total and counts. |
| `GET`/`PATCH`/`DELETE /api/questions/item/<id>` | One question with its answers; change it (sent fields replace, `null` clears); delete it. |
| `POST /api/questions/topics`, `PATCH`/`DELETE /api/questions/topics/<id>` | `{ name, parentId? }`. A topic cannot move under itself. |
| `POST /api/questions/notebooks` | `{ name, questionIds? }` or `{ name, filter, sort? }` (what matches now). |
| `PATCH`/`DELETE /api/questions/notebooks/<id>` | `{ name?, questionIds?, add?, remove? }`. |
| `POST /api/questions/runs` | Start a run: `{ mode: "drill" \| "exam", questionIds? \| filter, sort?, startAt?, size?, timeLimitMinutes? }`, `{ mode: "challenge", size? }` or `{ mode: "root_cause", entityKey }`. Returns `{ run, gaps }`; `run` is null when nothing fits. |
| `GET /api/questions/runs/<id>` | The run, its questions and answers, the report, topic paths and titles. |
| `POST /api/questions/runs/<id>/answer` | `{ questionId, answer, confidence?, hintsRevealed, glossaryReveals, elapsedMs, selfGrade? }`. |
| `POST /api/questions/runs/<id>/finish` | Finish; an exam is graded now. |
| `POST /api/questions/runs/<id>/grade` | `{ questionId, selfGrade }`: an open-ended exam answer. |
| `PATCH /api/questions/attempts/<id>` | `{ selfGrade }`, `{ missClass }` or, on a miss, `{ autopsy: { assumedRule?, bugSlug?, confusedWithKey? } \| null }` ([confident misses](#confident-misses)). |
| `GET`/`PATCH /api/questions/settings` | `{ requireConfidence }`. |
| `GET /api/questions/links?q=[&topics=1]` | Plan nodes and propositions to link (and bank topics, with `topics=1`). |
| `POST /api/questions/gate-generate` | `{ entityKey, title?, gateSpec?, count? }`: a Commit & Check job of 3 items (up to 10) able to close the topic's next gate; without `gateSpec` it is derived from the ledger. Returns `{ job }`. |
| `POST /api/questions/triage-sprint` | `{ entityKeys?, topicIds?, chatId?, subtypes?, size?, forceGenerate?, title? }`: a [triage sprint](#triage-sprints). With 6+ triage items in scope it starts at once (`201 { kind: "run" }`); otherwise it writes `size` (15) triage items about the scope (`202 { kind: "job" }`). |
| `POST /api/questions/reconsolidation-run` | `{ taskIds? }`: a check with an unseen twin per due [reconsolidation](#confident-misses) task, confidence required. `201 { run, missingTwins }`, or `200 { run: null, missingTwins }` when no due task has a twin. |
| `POST /api/questions/reconsolidation-twin` | `{ taskId }`: a job of 2 structural twins of the missed question. `202 { job }`. |
| `POST /api/questions/discrimination-vaccine` | `{ pairId }` or `{ entityA, entityB }`, `forceGenerate?`: with 2+ items of each idea it starts an alternating run (`201 { kind: "run" }`); otherwise two contrastive jobs of 3 (`202 { kind: "job", job, jobs }`). |
| `POST /api/questions/fluency-drill` | `{ entityKey, title?, forceGenerate? }`: a 5-item fluency drill. With 3+ quick questions about the topic in the bank (rung ≤ 2, or tagged `fluency-drill`) it starts at once (`201 { kind: "run" }`); otherwise it generates 5 atomic rung 1–2 multiple-choice items (`202 { kind: "job" }`). |

Every change is announced on the server event bus as `questions-changed`.

## Acquisition and AI escalation (M3)

Solving questions in the bank stays local and costs zero model tokens. Model work runs only when you explicitly request it (or when you opt into auto-capture, which itself is deterministic and makes no model calls).

### Import PDF / text extraction
- Click **Import PDF** in `/questions` and choose a PDF (up to 25 MiB / 1,000 pages) or UTF-8 text/Markdown file. The host's shared `pdf-ops` / `pdf-markdown` converter extracts text pages and reports notices for image-only pages.
- Choose an optional page range (`Start page`–`End page`), source label, exam board, year, topic, notebook, and whether to generate commented solutions/hints when the file lacks them.
- **Preflight** shows the exact chunk count and estimated input tokens before any model call begins.
- Extraction runs in background chunks (concurrency 2); accepted chunks save immediately so partial progress survives cancellation or errors. Failed/cancelled chunks can be retried individually without re-running completed chunks.

### Commit & Check generation
- Click **Generate** in `/questions` (or **Generate missing questions** on a Mastery Challenge gap) and pick one of three grounding sources:
  1. **By study request** (free prompt + optional exam board/style);
  2. **From Atlas / course** (select crystallized plan nodes, inheriting plan goals, dependencies and course symbols);
  3. **From Knowledge Graph** (select propositions, preserving direct reasoning chains and joint premises).
- Every generated question passes the **Commit & Check** worker (`src/agent/subagents/question-worker.ts`): the model must commit a full worked verification (`commitProof`), run a `shortcutCheck` and `uniquenessCheck`, attach diagnostic `missClass` + explanations to every MCQ distractor, include progressive hints, and pass `parseQuestionDraft` + duplicate-stem checks at the submit seam (repairing in the same turn on rejection).
- Batches run sequentially (up to 6 questions per call) so later batches never repeat earlier stems, with preflight token estimation before starting.

### Capturing from sessions
- **1-click capture:** every answered `quiz` / `explain` card in Teaching and every concluded (non-dismissed) practice problem has a **Save to bank** button. Capture is deterministic (zero model calls) and idempotent by `(chatId, callId)`, preserving plan/graph links, rung, hints, options, and solutions.
- **Optional auto-capture:** turning on **Auto-capture mistakes from lessons and practice** (in the bank panel or **Settings → Agent → Question bank**) listens to `turn-settled` and automatically saves missed teach checks and struggled practice problems into the **Session mistakes** notebook.

### Surgical AI escalation
- **Open-ended AI grading:** open-ended questions accept optional photos of handwritten/notebook work (uploaded via `/api/attachments`) alongside typed text. Click **Grade with AI** to get a structured verdict (`correct | partial | incorrect`), `missClass`, localized `firstBreak`, and a minimal next `hint`, recorded in the Mastery Ledger (`gradedBy: "ai"`). You can override the grade manually at any time.
- **Question side-chat:** click **Ask for a nudge** (spoiler-guarded before answering) or **Ask about this question** (after answering) to open a persisted streaming side-chat grounded on the question, options/solution, your attempt, and linked graph/plan concepts.
- **Send to Anki:** when Anki is enabled, 1 click queues a retrieval card (`question:<id>`) carrying the question stem, answer key, commentary, and missed distractor pitfall.
- **Practice this gap:** 1 click creates a focused Practice session pre-loaded with the question's linked graph propositions and an opening prompt describing what broke.

### Model override & Settings
Under **Settings → Agent → Models → Question bank**, you can optionally pick a dedicated model and thinking level for extraction, generation, AI grading and question side-chat; unset follows the **Strong** slot.

### M3 API routes
| Route | Purpose |
|---|---|
| `POST /api/questions/sources` | Multipart upload and PDF/text-to-Markdown conversion. |
| `POST /api/questions/extract/preflight` | Page-range chunk & token estimate before extraction. |
| `POST /api/questions/extract` | Start background extraction job. |
| `GET /api/questions/generate/sources` | Courses/plans/nodes and graph propositions available for generation. |
| `POST /api/questions/generate/preflight` | Batch & token estimate before generation. |
| `POST /api/questions/generate` | Start background Commit & Check generation job. |
| `GET /api/questions/jobs`, `DELETE /api/questions/jobs/<id>` | List or dismiss jobs. |
| `POST /api/questions/jobs/<id>/cancel`, `POST /api/questions/jobs/<id>/retry` | Cancel a running job or retry only failed/cancelled chunks. |
| `GET`/`POST /api/questions/capture` | List saved session call IDs or 1-click capture a teach/practice call. |
| `POST /api/questions/runs/<id>/ai-grade` | Optional AI grading for an open-ended answer (text + optional images). |
| `GET`/`POST`/`DELETE /api/questions/item/<id>/side-chat` | Persisted streaming NDJSON side-chat for a question. |
| `POST /api/questions/item/<id>/anki` | 1-click Send to Anki. |
| `POST /api/questions/item/<id>/practice` | Prepare focused Practice session escalation payload. |

## Mastery and evolution screen (M4)

The **Mastery** door in the sidebar opens `/mastery` (sibling to `/questions`), backed by the persistent mastery ledger with live `mastery-changed` and `questions-changed` updates.

### Three views
1. **Mastery map (`?tab=map`):**
   - **Mastery challenge banner:** summarizes today's actionable topics (slipped, fragile, ready to master after 12h+ spacing, fading) with a 1-click **Start mastery challenge** button that launches a mixed run in `/questions`.
   - **Root-cause radar:** highlights topics failing recently alongside their suspected DAG prerequisites (`unverified`, `fragile`, `familiar-only`, `due`, `open-gap`) with a 1-click **Check prerequisites** button (`mode: "root_cause"`).
   - **Khan-inspired Mastery Strips:** compact stage blocks (`not_started` → `attempted` → `familiar` → `proficient` → `mastered` with crown), orthogonal freshness dots (`aging`/`due`), a thin retention bar colored by R(t), and regression/overconfidence markers, grouped by **Courses / Atlas → Plans**, **Bank topics**, or **Knowledge Graph propositions**, with instant search, quick filters (including **Slow fundamentals**), and a **Strips / Labels** toggle. Tooltips and labels show R(t), the stability and the fluency.
   - **Exam deadlines:** each exam's countdown, the mean expected R on the day, the reviews worth the most and **Review for exam**, with an inline editor ([Exam deadlines](#exam-deadlines)).
   - **Reconsolidation and vaccine banners:** the reconsolidation checks due with **Start reconsolidation**, and the confusable pairs due a **Vaccine** ([Confident misses](#confident-misses)).
   - **Topics that need better questions:** the gaps of the last challenge or prerequisite check, with what each gate needs and **Generate gate items**.
   - **Entity detail drawer (`?entity=<key>`):** clicking any block opens its full stage/freshness/gap summary, a **Retrievability** meter (`86% · S = 14d · D = 4.6`, the recheck date and whether the curve is calibrated), a **Fluency** card (ratio, median time, dependents in the DAG), navigable DAG prerequisites & dependents, suspected root causes, direct links to **Practice in bank** (`/questions?topic=` or `?link=`), **Fluency drill (5)** (labored, or a fundamental not yet automatic), **Generate for next gate** (in the progress card), **Generate questions** (`/questions?generate=`), **Check prerequisites**, **Open course**, and full chronological transitions and evidence events (with each answer's time).
2. **Evolution (`?tab=evolution`):**
   - Chronological feed grouped by day showing every stage transition (`Moved up`, `Slipped back`, `Recovered`, `Reaffirmed`) with reason, source, rung, miss class, and `Sure and wrong` markers, filterable by direction and window (`14d` / `30d` / `90d` / `1y`).
3. **Diagnosis & trends (`?tab=diagnosis`):**
   - Weekly stacked SVG progression chart across the 5 stages.
   - **Confidence calibration** (Guess / Unsure / Certain bands + Teaching slider bins) comparing stated certainty against actual accuracy.
   - **Why mistakes happen** breakdown by `missClass`, `"I don't know"`, and `Sure and wrong`.
   - **Personal Bug Library:** recurring bugs (count, confident misses, the rules assumed, resolved or active) and confusable pairs with **Vaccine**.
   - **Spaced retention & study effort:** retest hold rates across elapsed buckets (`≤3d`, `4–7d`, `8–30d`, `>30d`) paired with monthly study time from `/api/study-time/stats`, and the **R(t) curve**: the default curve, the fitted one once calibrated, and the hold rate of retests by `t / S`, with the calibration status (`Calibrated on N re-tests` or `Collecting re-tests: n/12`).

### Ledger controls
The top-bar settings strip toggles automatic mastery recording, triggers manual sync or full rebuild from live sessions, and offers a confirmed ledger reset.

## Deep ecosystem integration (M5)

### Silent verdict for free-response `explain` checks
- `src/agent/tools/check-verdict.ts` provides the silent `record_check_verdict` tool (`{ toolCallId, verdict: "correct" | "partial" | "incorrect", missClass?, note?, bugSlug?, assumedRule?, confusedWithKey? }`) in the teacher registry. The last three are the miss's [autopsy](#confident-misses), on misses only.
- It renders nothing in the chat transcript (`components/plugin-renderers.tsx`) and is omitted from session markdown exports (`src/core/session-markdown.ts`).
- `src/core/atlas.ts` (`collectTeachSignalsLh` and `collectTeachSignalsView`) reads the real verdict when present while preserving full backward compatibility with older chats that have no verdict call.
- `src/core/mastery/backfill.ts` (`teachMasteryEvents`) folds the verdict and optional `missClass` directly into the mastery ledger.

### Compaction-proof `<learner_mastery>` digest
- `src/core/mastery/context.ts` (`masteryContextNote`) builds a compact, bounded `<learner_mastery>` digest summarizing recently slipped topics, recent illusions of competence (sure and wrong), spaced proficient topics ready for `C3` consolidation, due mastered topics, suspected DAG root causes, and labored fundamentals (with a hint to offer quick fluency warmups).
- `src/server/mastery/store.ts` (`readMasteryContextNote`) computes it per Teaching or Practice turn and sends it as the turn's tutor state alongside `<course_atlas>` via `src/server/chat-handler.ts` and `src/agent/teacher-agent.ts` ([performance.md](performance.md#the-prompt-cache)). It covers the session's entities and the ones [linked](#linked-concepts) to them: what the same idea did in the bank, the graph or another course. It also lists linked concepts' misses, flashcard leeches and, in practice, the open gaps of the lesson nodes behind the practiced propositions.

### The prober reads the record
- With the map tools on, `list_sessions` adds each session's health (tracked, mastered, due, fragile) and `list_propositions` tags each proposition: `[stage · freshness and days since last shown · flags]`, the flags being slipped, confident miss, open gap, missed elsewhere and leech; `[not_started]` when nothing is recorded (`src/core/mastery/tags.ts`, `src/agent/tools/graph.ts`). Statements and session prose still never reach the prober.
- The prober's turn carries a global `<learner_mastery>` (mode `probe`): recent slips, confident misses, linked concepts' misses and leeches across everything studied.
- The probe doctrine (`src/agent/prompts/prober/10-probe-doctrine.md`) builds on prerequisites recorded as mastered and fresh and aims the bracket at the flagged ones.

### Atlas & Knowledge Graph integration
- **Macro Atlas (`components/atlas-view.tsx`)**: each plan card displays a compact `MasteryStrip` for its nodes plus review/gap counts.
- **Micro Plan (`components/atlas-view.tsx`, `components/atlas-mastery-tabs.tsx`)**: adds a `Graph | Mastery | Questions` switcher grouping nodes by mastery stage and listing linked bank questions with 1-click practice/generate links. The Mastery tab shows each node's R(t), a **Slow · 2.3×** badge on labored fundamentals and **Fluency drill (5)**.
- **Knowledge Graph (`components/graph-view.tsx`, `components/mastery/proposition-mastery-badge.tsx`)**: proposition cards show a discrete Stage + Freshness badge with R(t) and fluency, linked bank question count, and a direct **Practice in bank** / **Generate questions** action.
- **Memory heatmap:** a toggle on the Knowledge Graph's controls and in the Atlas header (each remembered for the tab's session) colors by R(t), from rose (forgotten) through amber (78%, due) to emerald (90%+ fresh), gray without evidence (`retrievabilityHeatHex`, `components/mastery/helpers.ts`; legend in `memory-heatmap-legend.tsx`). The graph's nodes get their colors through the canvas's own channel (`setNodeColors`), so the simulation and any drag survive. Atlas plan cards get a top band and a pill with the mean R(t) of their nodes with evidence; the micro DAG's boxes get a border, a translucent fill and an R% tab (`PlanDiagram`'s `nodeHeatmap`).

### Settings & global shortcuts
- **Settings → Agent → Questions & Mastery** (`components/questions/question-settings-rows.tsx`) adds the automatic mastery tracking toggle plus explicit **Resync history** and confirmed **Reset history** controls.
- Global shortcuts (`src/core/keyboard.ts`, `components/keyboard-shortcuts.tsx`): **Ctrl+Shift+Q** opens `/questions` and **Ctrl+Shift+M** opens `/mastery`.

## Architecture

- **Core (`src/core/mastery/`, browser-safe, pure):**
  - `contract.ts`: types, keys, parsers, settings;
  - `engine.ts`: the deterministic replay;
  - `fsrs.ts`: the FSRS-4.5 curve, stability and difficulty updates, the calibration;
  - `freshness.ts`: retrievability bands, spacing, study days;
  - `fluency.ts`: answer-time samples, fluency states, fundamentals;
  - `dag.ts`: prerequisite edges, ancestors, implicit refresh, root-cause radar;
  - `bridge.ts`: the links between plan nodes, propositions and bank topics;
  - `tags.ts`: the map tools' compact tags;
  - `backfill.ts`: the fold of a session record into evidence, entities and edges;
  - `analytics.ts`: timeline filter, stage series, calibration, miss profile, retention;
  - `views.ts`: the overview, entity detail and timeline payloads.
- **Server (`src/server/mastery/`):**
  - `store.ts`: the ledger files, sync, replay cache, reset, `recordMasteryEvents` for the bank;
  - `settings.ts`;
  - `trigger.ts`: the debounced event-bus trigger;
  - `flashcards-bridge.ts`: flashcard reviews as evidence, and the implicit credit sent back to the Flashcards plugin;
  - `http.ts`: the route handlers, wired under `app/api/mastery/`.
- **Bank core (`src/core/questions/`, browser-safe, pure):**
  - `contract.ts`: types, limits, keys, parsers, settings;
  - `grading.ts`: grading an answer and turning it into ledger evidence;
  - `filter.ts`: per-question stats, statuses, smart notebooks, filters, sorting, counts;
  - `challenge.ts`: mixed context, interleaving, the seeded exam, the gate-aware mastery challenge, the prerequisite check;
  - `report.ts`: a run's report.
- **Bank server (`src/server/questions/`):**
  - `store.ts`: the bank files, caches and `questions-changed`;
  - `bank.ts`: topics, questions, notebooks, queries, runs, answers and regrades, with the ledger behind injectable dependencies;
  - `http.ts`: the route handlers, wired under `app/api/questions/`.
- **Bank screen:** `app/questions/page.tsx` and `components/questions/`:
  - `questions-screen.tsx`: the page, its panel and the editor;
  - `question-browser.tsx`: filters, list and run bar;
  - `question-runner.tsx`: a run, its keys, timer and notebook;
  - `question-card.tsx`: one question before and after answering;
  - `run-report.tsx`, `question-editor.tsx`, `api.ts`, `labels.ts`, `topics.ts`.
- **Upstream hooks** (marked `Fork`):
  - the `mastery-changed` and `questions-changed` events in `src/core/events.ts`;
  - the core and server barrels, and `instrumentation.ts`;
  - the sidebar's Questions door (`components/sidebar.tsx`);
  - the `questions` study kind (`src/core/study-time/`, `components/study-time/`).
- **Tests:**
  - `tests/mastery-engine.test.ts`, `mastery-dag.test.ts`, `mastery-backfill.test.ts`, `mastery-analytics.test.ts`, `mastery-store.test.ts` (golden sessions, sync, reset, HTTP, trigger), `mastery-fsrs.test.ts` (curve, updates, calibration), `mastery-fluency.test.ts`;
  - `tests/questions-gate-cat.test.ts` (gate specs, scoring, gate-aware challenge and prerequisite check), `questions-generate.test.ts` (including the fluency drill and gate-targeted generation);
  - `tests/questions-filter.test.ts` (contract, grading, stats, filters, smart notebooks), `questions-challenge.test.ts` (runs), `questions-attempts.test.ts` (the bank against a temporary data folder, the ledger, HTTP), `questions-ui.test.tsx` (the card's states, page helpers).
