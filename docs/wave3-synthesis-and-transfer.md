# Wave 3 — Systemic Consolidation, Far Transfer & Real World (Rung 6+)

Wave 3 adds four mutually reinforcing consolidation and transfer pillars to LearnHarness while preserving prompt-cache stability, strict token preflight budgets, and clean isolation from Wave 1 and Wave 2 modules.

## Architecture & Invariants

- **Additive Mastery Ledger (`src/core/mastery/contract.ts`, `engine.ts`):** adds `MASTERY_SOURCES` values `"graph_recall"`, `"synthesis"`, `"problem_posing"`, and `"capstone"`, plus optional `MasteryEventRef` fields (`recallSessionId`, `bridgeId`, `posingId`, `capstoneId`). Forgotten causal links record `missClass: "cue"`; inverted causal links record `missClass: "structural"`.
- **Cache-Safe Dynamic State (`src/server/wave3/tutor-notes.ts`):** all per-turn dynamic notes (`<neuro_pacing_state>`, `<cross_course_context>`, `<wild_mode>`) ride `withTutorState` (`src/core/tutor-state.ts`) and never mutate the static system prompt prefix.
- **Explicit Token Discipline:** every AI worker call requires an explicit token preflight (`estimateFullRequestTokens`) and respects configurable caps. Passive eligibility detection, Level 1 concept-map diffing, Neuro-Pacing, and Anti-Rote saturation detection run deterministically at **0 tokens**.
- **Navigation:** one new sidebar door (`Synthesis` → `/synthesis` with tabs `bridges` | `capstones` | `recall`), direct deep-link `/recall`, plus contextual shortcuts in Graph (`GraphChromeRow`), Atlas, and `/mastery`.

---

## Pillar 3.1 — Blank-Canvas Concept Mapping & Visual Diff Causal

- **Core:** `src/core/graph-recall/{contract,diff,index}.ts`
- **Server & API:** `src/server/graph-recall/{store,service,http}.ts`, `/api/graph-recall/*`
- **UI:** `app/recall/page.tsx`, `components/graph-recall/*` (uses `@xyflow/react`, isolated from `components/graph-canvas.ts`)
- **Mechanics:**
  - Supports both Knowledge Graph clusters (preserving joint premises `A + B ⇒ C` via explicit `joint` connectors) and Atlas plans.
  - Three structural fading levels: Level 1 (nodes provided, 100% deterministic, 0 tokens), Level 2 (ghost anchors), Level 3 (blank canvas). Levels 2–3 match locally first with optional on-demand AI semantic grading after preflight.
  - Three-color causal visual diff (green = solid, amber = missing / `cue`, red = inverted or spurious / `structural`), emitting `source: "graph_recall"` mastery evidence.

## Pillar 3.2 — Cross-Course Synthesis (Isomorphisms, Chimeras & Capstones Rung 6+)

- **Core:** `src/core/cross-course/{contract,eligibility,mapping-grader,index}.ts`
- **Worker:** `src/agent/subagents/cross-course-worker.ts`
- **Server & API:** `src/server/cross-course/{store,oral-hook,service,http}.ts`, `/api/synthesis/**`
- **UI:** `app/synthesis/page.tsx`, `components/cross-course/{synthesis-screen,isomorphism-card,chimera-panel,capstone-panel}.tsx`
- **Mechanics:**
  - **Passive 0-token eligibility alert** detects unscanned pairs of courses with ≥ 2 proficient/mastered concepts each and Atlases with ≥ 80% spine completion.
  - **On-demand Isomorphism Scan** trims context deterministically to `scanTokenCap` (default `12_000`, configurable in `/synthesis`). Every proposed `CrossCourseBridge` MUST include ≥ 1 `knownBreaks` item naming where the analogy fails.
  - **Inverted Mapping Card:** hides target pairings and `knownBreaks` until the learner maps elements 1-to-1 and states a break condition; records `source: "synthesis"` mastery evidence.
  - **Chimera Problems:** transfer problems framed strictly in Domain B's vocabulary with deterministic leak detection (`chimeraLeaks`) against Domain A vocabulary, self-grading, and 1-click idempotent save to the Question Bank.
  - **Capstones (Rung 6+):** two proposed options per eligible Atlas (or bridged pair), Markdown + image submission, 4-criterion weighted rubric (`structural_transfer` 35%, `constraint_handling` 25%, `error_boundary_analysis` 20%, `justification_rigor` 20%, pass requires weighted ≥ 75 and no criterion < 60), emitting Rung 6 `source: "capstone"` evidence.
  - **Wave 2 Soft Hook (`src/server/cross-course/oral-hook.ts`):** integrates cleanly with `ProtegeTarget` (`kind: "capstone"`) to offer an optional 3-minute Viva Voce oral defense without touching any Wave 2 file.

## Pillar 3.3 — Problem Posing & Adversarial Authoring (`PP1`)

- **Core:** `src/core/problem-posing/{contract,index}.ts`
- **Worker & Tool:** `src/agent/subagents/problem-posing-worker.ts`, `src/agent/tools/problem-posing.ts` (`problem_posing_challenge`)
- **Server & API:** `src/server/problem-posing/{store,service,http,tutor}.ts`, `/api/problem-posing/*`
- **UI:** `components/problem-posing/*`, integrated in `/questions` ("Pose a problem" lab) and Teaching/Practice chat cards.
- **Mechanics:**
  - Three authoring formats (`counterexample`, `distractor`, `break_system`) gated on `proficient`+ targets.
  - Adversarial refuter worker tests the learner's creation honestly (`survived` | `partial` | `refuted`) before any praise (`PP1` audit rule in `src/core/teaching-audit.ts`).
  - Surviving creations record `source: "problem_posing"` mastery evidence and save in 1 click to the Question Bank with `origin: "authored"` (filterable via the `"My creations"` smart notebook).

## Pillar 3.4a — Wild Mode (`W1`)

- **Core:** `src/core/wild-mode/{contract,context,index}.ts`
- **Server:** `src/server/wild-mode/service.ts`, `src/server/questions/generate-pipeline.ts`, `src/agent/subagents/question-worker.ts`, `app/api/chats/[id]/settings/route.ts` (`PATCH` + `PUT` preservation)
- **Surfaces:** `/questions` generator dialog, Home session creation, and active Teaching/Practice sessions.
- **Mechanics:**
  - Strictly post-`proficient` and explicit opt-in (`chat.settings.wildMode` / `wildMode` generation parameter).
  - Three subtypes: `distractors`, `missing_premise`, and `rival_tradeoffs`.
  - **Audit rule `W1`** (`src/core/teaching-audit.ts` + Commit & Check validation) guarantees `missing_premise` checks demand identifying the omitted condition rather than silently assuming it.

## Pillar 3.4b — Neuro-Pacing (`NP1`)

- **Core:** `src/core/neuro-pacing/{contract,fatigue,nightly,index}.ts`
- **Server & API:** `src/server/neuro-pacing/{store,service,http}.ts`, `/api/neuro-pacing/*`
- **UI:** `components/neuro-pacing/{neuro-pacing-provider,boundary,wakeful-rest-overlay,nightly-replay-dialog}.tsx`, `components/study-time/{timer-pill,study-time-settings}.tsx`
- **Mechanics (0 tokens, calm by default):**
  - **Wakeful Rest:** brief 15/20/30s (default 20s) invitation offered ONLY at natural study boundaries (`questions-run`, `practice-problem`, `soft-goal`, `recall`, `capstone`), never mid-thought.
  - **Fatigue Detector:** passive indicator in `StudyTimerPill` + compact `<neuro_pacing_state>` note in `tutorState` when cognitive fatigue rises.
  - **Nightly 3-Minute Replay:** deterministic 3–5 item review package from today's study activity with optional silent reminder (21:00, off by default).

## Pillar 3.4c — Anti-Rote Morphing

- **Core:** `src/core/anti-rote/{detector,index}.ts`
- **Question Bank:** `src/server/anti-rote/morph.ts`, `app/api/questions/morph/route.ts`, `src/server/questions/bank.ts`, `components/questions/question-browser.tsx`
- **Flashcards Plugin:** `plugins/flashcards/src/{generation-prompts,backend}.cjs`, `plugins/flashcards/src/main.js`
- **Mechanics:**
  - Zero-token saturation detection at stability milestones $S \ge 14\text{d}$ and $S \ge 45\text{d}$.
  - **Question Bank:** flags mature questions answered right ≥ 2× without an unanswered child variant; on-demand preflight → Commit & Check creates a new isomorphic variant (`variantOf: parent.id`, tags `anti-rote-variant`, `morph-14d`/`morph-45d`), flipping direction or probing boundaries at 45d.
  - **Flashcards:** flags mature Review propositions ($S \ge 14\text{d}/45\text{d}$, ≥ 3 Good/Easy reviews, cue saturation); on-demand preflight appends fresh distinct cues via `generate-cues-v1` (`mode: "anti-rote"`) without mutating existing cards or resetting FSRS-6 scheduling.
