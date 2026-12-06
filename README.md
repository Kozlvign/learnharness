<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/lh_banner_dark.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/lh_banner_light.png">
    <img src="docs/assets/lh_banner_light.png" alt="LearnHarness" width="640">
  </picture>
</p>

<p align="center"><strong>An agent harness for learning.</strong></p>

<p align="center">
  <a href="https://learnharness.ai">Download</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="docs/README.md">Documentation</a> ·
  <a href="https://github.com/amosblomqvist/learnharness/issues">Issues</a> ·
  <a href="https://discord.gg/5tCHHQEB2e">Discord</a>
</p>

> **This fork** adds a **Claude** connection: use Claude models with your Claude Pro or Max plan through your own, unmodified [Claude Code](https://code.claude.com), the way [T3 Code](https://github.com/pingdotgg/t3code) does. Claude Code handles sign-in and keeps the credentials; LearnHarness never sees them. Windows installers are on [this fork's releases](https://github.com/Kozlvign/learnharness/releases) and update from there. See [docs/claude.md](docs/claude.md).
>
> It also adds an **Antigravity** connection: use the models of your Google Antigravity plan (Gemini, and the Claude and GPT models it includes) with your Google account, through Google's official, unmodified Antigravity CLI, which LearnHarness can download for you. See [docs/antigravity.md](docs/antigravity.md).
>
> It also adds a **Brazilian Portuguese** interface and tutor: **Settings → General → Language**. See [docs/language.md](docs/language.md).
>
> And **images in messages**: paste a screenshot, drop a photo of your handwritten work or pick files, and the tutor reads them. See [docs/images.md](docs/images.md).
>
> And **local dictation**: speak Portuguese or English (or both) and an open model transcribes it on your computer, with no key or subscription. See [docs/dictation.md](docs/dictation.md).
>
> And **practice evidence**: each proposition's card in the knowledge graph lists what happened when practice exercised it, as dated events rather than a grade. See [docs/evidence.md](docs/evidence.md).
>
> And **Anki cards from mistakes**: each mistake, in any phase, becomes a flashcard in your own Anki, written after the tutor explains the right idea. **Settings → Anki**. See [docs/anki.md](docs/anki.md).
>
> And a **side panel** in each session: the tutor's demos, figures, images, diagrams and readings open beside the conversation, so you can work a demo while its question stays open. **Ctrl+E**. See [docs/side-panel.md](docs/side-panel.md).
>
> And **study sheets** in the knowledge graph: each node opens a longer page on the right of the graph, written from its session, with the explanation in detail, a worked example step by step, the session's demos and figures, the pitfalls, its reasoning chains, your practice and your notes. See [docs/study-sheets.md](docs/study-sheets.md).
>
> And **study time tracking**: a calm top-bar timer with desktop focus guard, silent notifications, and Day/Week/Month/Year statistics (**Ctrl+Shift+T** / **Ctrl+Shift+E**, **Settings → Study time**). See [docs/study-time.md](docs/study-time.md).
>
> And a **notebook** in each session: notes, sketches with pen pressure and grid paper, and pages, in a drawer you pull up from the bottom dock beside Dictate. Private until you send it to the field below. **Ctrl+.**. See [docs/notebook.md](docs/notebook.md).
>
> And a **reading flow** for when long explanations get skipped: the tutor writes the core first with the details collapsed and examples step by step, at a concise or question-first pace per session; the waiting check shows what it asks; block focus mode (**Ctrl+Shift+O**), read aloud, display math on the left and a Focused reading preset. **Settings → Reading**. See [docs/reading-flow.md](docs/reading-flow.md).
>
> And **adaptive multimodal explainers & Chalkboard Audio**: an instant `explainer` tool with 7 interactive formats (Slides/Storyboard, Interactive Anatomy with *"what if?"* perturbations, Contrast with recall masking, State Stepper, Analogy Bridge with *"where it breaks"*, Assembly Micro-Puzzles, and 0s safe-math Mini-Sandboxes), a unified Energy/Explanation Mode popover + 1-click in-place recasting tabs (without cancelling a waiting check), offline neural Piper voices via `sherpa-onnx-node` for synced Chalkboard Audio, bidirectional `window.lhReportDiscovery` demo telemetry, quiet engagement signals to the tutor, Side Panel + Study Sheets + 1-click Anki integration, and `M1`–`M3` multimodal auditing. See [docs/multimodal-explainers.md](docs/multimodal-explainers.md).
>
> And a **living glossary**: key terms (including inline LaTeX) are softly underlined across tutor prose, worked examples, side-chat and study sheets with hover/click intuition cards, spoiler-guarded reveals in Practice/Probing, quiet lookup signals to the tutor, a **Glossary** tab in the side panel, a global glossary beside the graph, and 1-click Anki export. See [docs/glossary.md](docs/glossary.md).
>
> And a **multi-plan Atlas**: for a whole book or broad subject, the tutor can propose dividing the course into multiple interconnected, polymorphic plans (`spine`, `bridge`, `lens`, `satellite`, `synthesis`) inside the same chat, with just-in-time seed crystallization, per-plan depth controls, compaction-proof course memory (symbols, open gaps, handovers), and a two-level Atlas ↔ Plan viewer. See [docs/atlas.md](docs/atlas.md).
>
> And a **Question Bank & Mastery system** (`/questions`, `/mastery`, **Ctrl+Shift+Q** / **Ctrl+Shift+M**): fast practice drills, timed exams, spaced Mastery Challenges, and root-cause diagnostic batteries with PDF/book extraction, Commit & Check AI generation, optional AI grading for open-ended answers (with handwritten photos), a question side-chat, 1-click capture from lessons, Khan-style Mastery Strips with orthogonal freshness across courses, knowledge-graph propositions and bank topics, silent structured grading for free-response checks, and a compaction-proof `<learner_mastery>` digest for the tutor. See [docs/questions-and-mastery.md](docs/questions-and-mastery.md).

LearnHarness uses AI agents to plan and teach lessons from your current understanding to your goal. It builds a detailed picture of what you understand and how you reason. That picture is updated as you learn.

Instead of just giving you an explanation, it uses your answers and thinking to decide what you need next. Teaching builds understanding one reasoning step at a time. Practice makes it usable. A persistent knowledge graph carries it across sessions.

![LearnHarness teaching session](docs/assets/teaching-session.png)

## How it works

1. **Measure.** Before teaching, the agent finds where your understanding ends on each part the lesson depends on. Your answers, confidence, and thinking show it where to start.
2. **Plan.** It works out a dependency map from that starting point to your goal. You can see the plan, and the lesson adapts when your understanding turns out different.
3. **Teach.** Each step builds on something you already understand. You predict, get an explanation, and check your understanding. Confusions are repaired before anything is built on them. The aim is for the goal to feel obviously true, not merely familiar.
4. **Practice.** Separate sessions pose varied problems that require the right knowledge to come to mind without being named first. Problems and hints adapt to your reasoning.

**Think out loud.** The thinking fields let you explain your reasoning, uncertainties, and reactions in your own words. This is how the agent gets a detailed picture rather than just a record of right and wrong answers. You can type or use dictation.

**Bring your files.** In the desktop app, attach PDFs, photos, or any other file with the paperclip, or drag them in. The file stays where it is: the message carries its path, and the agent reads it from there.

The agent can also research questions in the background, create visual explanations, show your own images in the lesson and mark them up with arrows and labels (including figures it crops straight out of your PDFs, such as lecture slides), and build interactive demonstrations.

## Knowledge that carries forward

What you are taught accumulates as propositions and reasoning chains: individual claims and the premises that lead to them. The graph shows this structure, with links back to the source sessions. You can also import notes.

Future teaching sessions can read the graph instead of starting from scratch. Practice sessions can draw their material from it. It stores the ideas and their connections, not ratings of your ability.

![LearnHarness knowledge graph](docs/assets/knowledge-graph.png)

## Download and get started

**[Download from learnharness.ai](https://learnharness.ai)** · [GitHub Releases](https://github.com/amosblomqvist/learnharness/releases)

- **macOS (Apple Silicon):** signed and notarized DMG. Drag the app to Applications.
- **Windows (x64):** run the installer. It is currently unsigned; Windows may show an “unknown publisher” or SmartScreen warning.
- **Linux (x64):** make the AppImage executable and open it, or install the Debian/Ubuntu `.deb`.

Choose your models, then start a session with what you want to understand. You can use provider API keys, supported subscription connections in the desktop app, an installed [Claude Code CLI](docs/claude-code.md), or a [custom OpenAI-compatible endpoint](docs/custom-providers.md), including a local model server. Optional dictation and web search use separate service keys. Web research can use a Tavily, Brave, Exa, Firecrawl, or Ollama key in Settings → Providers → Search. Ollama search uses its hosted service, not a local model server.

See [Getting started](docs/getting-started.md) for model setup, dictation, files, and notes imports, and [context, caching, and costs](docs/compaction-accounting.md) for advanced cache preferences.

All three platforms support in-app updates.

## Your keys, your data

- **Your keys and models.** No LearnHarness subscription or markup. Billing depends on your provider, CLI configuration, subscription, or local setup. The live cost meter estimates known API costs, not subscription, CLI, or custom-endpoint charges.
- **Local storage.** Your chats, graph, settings, and API keys live on your machine. Learning records are plain files you can inspect.
- **External services.** Models run through your configured providers. Model requests send the context needed for the task; web research and dictation also contact external services. Local storage does not mean offline processing.
- **Inspectable behavior.** System prompts are visible and editable. The app is open source under the AGPL-3.0 license.

## Development and support

```bash
npm ci
npm run plugins:setup
npm run dev        # http://localhost:3000
npm test           # fixtures and fake providers
```

See the [documentation index](docs/README.md) for all guides, [development](docs/development.md) for setup and checks, [architecture](docs/architecture.md) for the runtime, [keyboard shortcuts](docs/keyboard.md), [themes](docs/themes.md) for the theme file format, and [desktop builds and releases](docs/desktop-release.md).

For trusted local plugins, start with the [authoring guide and capability map](docs/plugin-authoring.md). It links the question, practice-problem, submission, view-context and UI contracts. Use [`examples/plugins/`](examples/plugins/) for small runnable templates, [`plugins/`](plugins/) for feature source projects, and the [host architecture](docs/plugin-architecture.md) for internals.

Questions, bug reports, and feature requests: [GitHub Issues](https://github.com/amosblomqvist/learnharness/issues).

Security vulnerabilities: report privately as described in [SECURITY.md](SECURITY.md), not in public issues.

## License

[AGPL-3.0](LICENSE)

The app is free and open forever. If we ever charge for anything, it will be for convenience — managed keys, hosting — never for features you can run locally.
