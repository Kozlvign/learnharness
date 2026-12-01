# Multi-plan Atlas (fork)

When a course covers broad material — a full textbook, several papers, a large codebase, or a multi-week discipline — a single flat DAG either turns unreadable or loses surgical detail. The **Multi-plan Atlas** lets the tutor organize one course inside one chat as a **two-level living map**:

1. **Macro Atlas (course-level DAG):** 2–16 interconnected, polymorphic plans (`spine`, `bridge`, `lens`, `satellite`, `synthesis`) linked by typed dependencies (`requires`, `bridges`, `enriches`, `synthesizes`).
2. **Micro Plan (active plan DAG):** only the plan currently in focus is crystallized via `plan_init` into a detailed reasoning-dependency map. Future plans remain lightweight **seed blueprints** until reached, so each plan is shaped by everything learned in earlier plans.

## Rules (A1–A7)

The doctrine lives in `src/agent/prompts/teacher/11-atlas.md`.

| Code | Rule | Why |
|---|---|---|
| A1 | Propose multiple plans only when the material genuinely benefits from decomposition (whole book, multi-chapter source, multi-lens subject, recurring foundation gap, or a single map outgrowing ~18 nodes). | Short goals stay friction-free in a single plan. |
| A2 | Always present a concrete architecture and ask for approval via `ask_user_question` (`purpose: "atlas"`, values `accept` / `customize` / `single`) before `atlas_init`, `add_plan`, or `split_plan`. | The learner co-authors the structure; the server enforces consent. |
| A3 | Keep upcoming plans as `seed` blueprints; crystallize with `plan_init` only when a plan enters focus. | Avoids stale Day-1 micro plans; adapts to how the learner actually evolves. |
| A4 | Use polymorphic plan roles (`spine`, `bridge`, `lens`, `satellite`, `synthesis`) and honor each plan's `depth` (`fast`, `standard`, `rigorous`, `applied`, `exploratory`). | Not every chapter or perspective deserves the same cadence or rigor. |
| A5 | Never lock non-linear jumps: when jumping ahead over unconsolidated prerequisites, run a brief surgical boundary probe before assuming premises. | Freedom to navigate without compromising rigor. |
| A6 | On closing or pausing a plan, record a boundary balance (`record_handover`: `solid`, `fragileGaps`, `clicks`, `impactOnNext`) and adjust upcoming seeds. | Turns transitions into deliberate integration moments. |
| A7 | Maintain course-wide symbols (`set_symbols`, rule E9) and interleave cross-plan `review`/`exam` questions (accepted across any crystallized plan without moving the active cursor). | Plans are lenses on one course, never silos. |

## Compaction-proof course memory

Structural changes preserve completed study: splitting a plan keeps its existing micro map and handover in the first replacement while the other replacements start as seeds. Merging combines both micro maps and handovers under the surviving plan; conflicting micro node IDs are rejected before saving. Symbol origins follow the surviving plan, and transcript-derived progress continues to use the original node IDs.

Whenever a session carries an Atlas (`ChatRecord.atlas`), `atlasContextNote` (`src/core/atlas-context.ts`) injects a compact `<course_atlas>` digest into the teacher's system prompt tail (outside compacted message history). Across weeks and compactions, the tutor retains:

- the full macro architecture and active plan's depth, sources, boundaries, and valid `nodeId`s;
- course-wide symbol conventions (`E9`);
- open gaps across all plans (`L4`/`C3`);
- recent boundary handovers (`A6`).

## Two-level UI and direct controls

- **Top-bar chip:** shows `Atlas · N/M · <Active plan>` and opens the two-level overlay.
- **Level 1 (Macro Atlas):** pan/zoom DAG of rich plan cards with role, depth, honest status, node progress, max rung, and open-gap count, plus a **Course memory** drawer (symbols + open gaps).
- **Level 2 (Micro Plan):** manifesto bar, clickable neighbor chips, **direct depth selector** (`PATCH /api/chats/[id]/atlas` `set-depth`, persisted immediately without starting a turn), **"Study this plan" / "Crystallize & start"** button (`focus-plan` + `atlas-focus` transition), and the interactive `PlanDiagram` (or calm Seed blueprint).
- **Backwards compatibility:** `record.tree` always mirrors the active plan's crystallized `PlanTree`, so single-plan sessions, `PlanMarginalia`, plugins, and legacy fixtures keep working unchanged.
