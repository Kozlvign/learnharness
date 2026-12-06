# Adaptive multimodal explainers & Chalkboard Audio (fork)

Reading flow ([reading-flow.md](reading-flow.md)) shortened tutor prose and hid details on demand, but the default unit of explanation was still passive text. Adaptive multimodal explainers turn explanations into instant, concept-matched interactive instruments with zero sub-agent wait, 1-click in-place recasting, offline neural Chalkboard Audio, and Play-First discovery loops.

## Unified `explainer` tool (0s server-side)

One polymorphic teacher tool (`explainer`, `src/agent/tools/explainer.ts`) renders seven structured formats inline, in the Side Panel, and in Knowledge Graph Study Sheets:

| `kind` | Purpose | Key learning mechanism |
|---|---|---|
| `storyboard` | 2–6 progressive micro-slides | Signaling + Chalkboard Audio playback with frame-synced highlights |
| `anatomy` | Clickable `[[id:text]]` formula, code, or concept | Role + concrete example + causal **"What if it changes?"** perturbation + clickable part check |
| `contrast` | Side-by-side aligned rows (`right-vs-trap`, `intuition-vs-formal`, `before-vs-after`, `compare`) | Direct discrimination + **"Test recall"** mask mode |
| `stepper` | State timeline slider | Highlights `changed: true` diffs at each step |
| `analogy` | 1-to-1 clickable Concrete ↔ Formal bridge | Mandatory **"Where this analogy breaks"** armor against misconceptions |
| `puzzle` | Order 3–6 steps or fill 1–2 slots | Non-blocking active assembly with "Show order / Reveal" escape hatch |
| `sandbox` | Instant 1–3 slider plot, proportion bars, reactive table, or 2D vector | Zero-`eval` safe-math AST (`src/core/explainer/safe-math.ts`) + 10s discovery `mission` |

Every explainer carries a required `core` anchor (satisfying P1/V1), an optional non-blocking `microCheck`, and 1-click **Send to Anki** export (`POST /api/explainers/<chatId>/anki`).

## Unified Energy / Explanation Mode & Hybrid Transmutation

- **Top-bar popover (`TeachingPaceChip`):** chooses one of 6 delivery modes (`auto`, `concise-text`, `visual`, `hands-on`, `chalkboard`, `micro-chat`) stored in `<data>/reading.json` alongside an orthogonal **Question first** toggle and an opt-in **Voice conversation** toggle in Chalkboard mode.
- **1-click transmutation (`Explain differently`):**
  - *In-place recasts* (`Slides`, `Chalkboard`, `Anatomy`, `Analogy`, `Contrast`, `Step trace`, `Sandbox`) run `src/agent/subagents/explainer-recast.ts`, persist under `<data>/explainers/recasts/<chatId>.json`, and appear as switchable tabs (`Original` · `Slides` · …) on that exact tutor block (one explanation up to its answered check, the same block *Listen* reads) without polluting chat history or cancelling a waiting check.
  - *Pedagogical actions* (`Let me play with a demo`, `Test me now`) trigger the tutor or immediately open the waiting check invitation.
  - The menu closes on a press outside it or **Esc** (which then does nothing else), as well as on its trigger.

## Chalkboard Audio & Local Neural TTS

- Uses the Piper phonemizer in WebAssembly and `sherpa-onnx-node` for offline speech synthesis in Brazilian Portuguese and English. Both run in a worker thread (`src/server/tts/engine.ts`) with a 10-minute idle unload and a 100 MB disk WAV cache (`<data>/tts/cache/`). See the [Piper phonemizer source](https://github.com/csukuangfj/piper-phonemize/tree/v1.6.1).
- Downloads on demand in **Settings → Reading → Voice engine** (`GET/PUT /api/tts`, `POST/DELETE /api/tts/model`, `POST /api/tts/synthesize`), transparently falling back to Web Speech API when no voice is downloaded.
- `ChalkboardAudioController` prefetches `frame[i + 1]` in parallel while `frame[i]` plays so beat transitions are gapless.

## Quiet Signals, Demo Bridge & Audit (`M1`–`M3`)

- **Quiet signals:** recasts, repeated anatomy clicks, micro-check results, sandbox missions, puzzle outcomes, and full-HTML demo discoveries (`window.lhReportDiscovery({ summary, completed })` via `DEMO_BRIDGE_SCRIPT`) are recorded under `<data>/explainers/events/<chatId>.json` and delivered once via a hidden, cache-safe `explainer-signal` marker in `contextUpdates` (`src/server/explainers/tutor.ts`).
- **Audit (`npm run audit:session`):** valid `explainer` cards satisfy P1; `M1` flags >700 chars of redundant prose alongside an `explainer`; `M2` flags `intent: repair` turns that repeat the same modality as the preceding failed step.
