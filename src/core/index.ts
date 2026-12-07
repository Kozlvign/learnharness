/**
 * THE CORE PUBLIC API — the only module the shell (app/, components/) may
 * import. Everything exported here is browser-safe: pure logic + types,
 * no node builtins, no fs, no network.
 *
 * Server-side surfaces (chat streaming, store reads) live behind
 * src/server's barrel instead — the import law (eslint.config.mjs):
 *
 *   components/**  →  "@/src/core"        (this barrel, ONLY)
 *   app/**         →  "@/src/core" + "@/src/server"
 *
 * Server-only core modules (core/graph.ts emission/derivation) are pure
 * but need storage ports passed in by a server caller, so they are
 * deliberately NOT re-exported here — the server imports them directly.
 * The storage PORT TYPES are types-only and browser-safe, hence re-exported.
 */

export * from "./contracts.ts";
export { embedLearnerImage } from "./learner-image-svg.ts";
export * from "./ports.ts";
export * from "./chains.ts";
export * from "./source-organization.ts";
export * from "./source-selection.ts";
export * from "./session-folders.ts";
export * from "./source-label.ts";
export * from "./render-settings.ts";

export * from "./question-core.ts";
export type { CourseSeedDetails, CreateCourseResult } from "./course.ts";
// Fork: session titles chosen by the tutor (docs/session-titles.md).
export * from "./session-title.ts";
// The event bus (push architecture, 2026-10-02): vocabulary + emit/subscribe
// for every layer; the browser shell consumes the types + the runtime names
// through this barrel (shell law: pure core via @/src/core only).
export * from "./events.ts";
// clusters.ts (Louvain) is deliberately NOT re-exported: nothing in the
// shell runs community detection — the snapshot carries the partition
// from the server. Keeping it out keeps the heavy clustering deps out of the
// client bundle (verified 2026-09-13: chunks contained it while this
// line existed). Same logic as layout-settle.ts below.
export * from "./layout.ts";
export * from "./plan-tree.ts";
// Fork (docs/atlas.md): multi-plan living curriculum Atlas.
export * from "./atlas.ts";
export * from "./atlas-context.ts";
export * from "./atlas-pacing.ts";
export * from "./atlas-sources.ts";
export * from "./phases.ts";
export * from "./pending.ts";
export * from "./prompt-segments.ts";
export * from "./math-delims.ts";
// Wave B (owner-approved 2026-09-26): the native record (LhMessage), the
// and the input-events contract — all
// pure logic, browser-safe.
export * from "./native-messages.ts";
export { copyImmutableData } from "./immutable-data.ts";
export * from "./compaction.ts";
export * from "./input-events.ts";
export { parseFilePaths, quoteFilePath, filePathLabel, isDirectoryReference, directoryReferencePath } from "./file-paths.ts";
export type { FilePathPart } from "./file-paths.ts";
export * from "./citations.ts";
export { parseComposerTokens } from "./composer-tokens.ts";
export type { ComposerToken } from "./composer-tokens.ts";
// Wave D (owner-approved 2026-09-26): the client view model — the grouping
// canon (one continuous assistant document, step separators) ported from
// the deleted server projection to the client side. Pure, browser-safe.
export * from "./view.ts";
export * from "./tool-parts.ts";
export * from "./answer-presentation.ts";
export * from "./prices.ts";
export * from "./context-usage.ts";
export type { ChatGPTStatus, ChatGPTControlBridge } from "./contracts/chatgpt.ts";
export { NATIVE_SUBSCRIPTIONS } from "./contracts/subscriptions.ts";
export { CLAUDE_API, CLAUDE_INSTALL_URL, CLAUDE_LABEL, CLAUDE_PROVIDER } from "./contracts/claude.ts";
export type { ClaudeAccount, ClaudeControl, ClaudeModelSummary, ClaudeState, ClaudeStatus, ClaudeUsageWindow } from "./contracts/claude.ts";
export { ANTIGRAVITY_API, ANTIGRAVITY_INSTALL_URL, ANTIGRAVITY_LABEL, ANTIGRAVITY_MINIMUM_VERSION, ANTIGRAVITY_PROVIDER } from "./contracts/antigravity.ts";
export type { AntigravityAccount, AntigravityControl, AntigravityExecutableSource, AntigravityInstall, AntigravityInstallPhase, AntigravityLogin, AntigravityLoginPhase, AntigravityManaged, AntigravityModelSummary, AntigravityState, AntigravityStatus } from "./contracts/antigravity.ts";
// Fork: interface and tutor language (docs/language.md).
export * from "./i18n/index.ts";
// Fork: images attached to messages (docs/images.md).
export * from "./attachments.ts";
export type { NativeSubscriptionProviderId, NativeSubscriptionLogicalId, NativeSubscriptionStatus, NativeSubscriptionSnapshot, NativeSubscriptionScope, NativeSubscriptionControlBridge, SubscriptionInteraction, SubscriptionPrompt } from "./contracts/subscriptions.ts";
export * from "./cost-summary.ts";
export { CLAUDE_CODE_PROVIDER, CLAUDE_CODE_MINIMUM_VERSION, type ClaudeCodeStatus } from "./contracts/claude-code.ts";
export * from "./fuzzy.ts";
// settings.ts + settings-resolution.ts (settings-storage wave, 2026-09-19):
// the user-settings record's shape/sanitizer (pure) and its fully-resolved
// view. Browser-safe — the Wave-4 panel imports these directly.
export * from "./settings.ts";
export * from "./file-access.ts";
// themes.ts (theme wave, 2026-11-04): the 12-color theme vocabulary, the
// presets and the theme → CSS-token adapter — pure, shared by the layout,
// the provider, Settings and the themes API.
export * from "./themes.ts";
export * from "./dictation.ts";
// graph-deletion.ts (wave 6): the whole module is PURE but storage-port
// driven — the deletion RUNS server-side only. The shell needs exactly one
// two type-only things from it: the ChatDeleteMode union (the delete
// dialog's two-option design + the DELETE query param) and the stats
// shape its success line describes, hence this type-only re-export.
export type { ChatDeleteMode, ChatDeletionStats } from "./graph-deletion.ts";
export * from "./settings-resolution.ts";
export * from "./search.ts"; // search port (search wave, 2026-09-20)
export * from "./session-find.ts";
export * from "./session-navigation.ts";
// Fork: practice evidence (docs/evidence.md).
export * from "./evidence.ts";
// auth-keys.ts (auth-keys wave, 2026-09-19): the curated key catalog +
// shape rules + masking — pure, browser-safe (the auth page binds to the
// /api/keys routes built on it).
export * from "./auth-keys.ts";
// keyboard.ts: the shortcut registry + binding normalization (pure, browser-safe).
export * from "./keyboard.ts";
export * from "./plugin-shortcuts.ts";
export * from "./coverage.ts";
// session-markdown.ts (2026-09-27 engine; first consumer 2026-10-06): the
// ONE session→markdown formatter — the extractor's view and the user-facing
// export share it. Pure, browser-safe.
export * from "./session-markdown.ts";
// side-chat.ts (shared side conversations): ask-input validation,
// thread lookup and the side model's lesson document. Pure, browser-safe.
export * from "./side-chat.ts";
export * from "./plugins.ts";
export * from "./plugin-questions.ts";
export * from "./plugin-problems.ts";
export * from "./plugin-view-context.ts";
export * from "./plugin-submissions.ts";
export type * from "./plugin-ui.ts";
export type * from "./plugin-tree.ts";
export * from "./plugin-agents.ts";
// Fork: local dictation (docs/dictation.md).
export * from "./dictation-local.ts";
// Fork: Anki cards (docs/anki.md).
export * from "./anki/contract.ts";
export { isLoopbackAnkiUrl, parseAnkiSettings } from "./anki/settings.ts";
export { ankiCardToolInputSchema, parseAnkiCardToolInput } from "./anki/tool.ts";
export { ankiCardId } from "./anki/id.ts";
// Fork: study sheets (docs/study-sheets.md).
export * from "./study-sheets/contract.ts";
// Fork: study time (docs/study-time.md).
export * from "./study-time/contract.ts";
export * from "./study-time/settings.ts";
export * from "./study-time/calendar.ts";
export * from "./study-time/analytics.ts";
export * from "./study-time/format.ts";
// Fork: notebook (docs/notebook.md).
export * from "./notebook.ts";
// Fork: worked examples (docs/worked-examples.md).
export * from "./worked-example.ts";
export * from "./worked-example-fading.ts";
// Fork: session materials shared by the browser shell and study sheets.
export * from "./session-materials.ts";
// Fork: reading flow (docs/reading-flow.md).
export * from "./reading-prefs.ts";
export * from "./tts-text.ts";
// Fork: adaptive multimodal explainers & local neural TTS (docs/multimodal-explainers.md).
export * from "./explainer/index.ts";
export * from "./tts-local.ts";
// Fork: living glossary (docs/glossary.md).
export * from "./glossary/contract.ts";
export * from "./glossary/normalize.ts";
export * from "./glossary/match.ts";
export * from "./glossary/resolve.ts";
// Fork: mastery ledger (docs/questions-and-mastery.md). The session folds
// (mastery/backfill.ts) stay server-side.
export * from "./mastery/contract.ts";
export * from "./mastery/fsrs.ts";
export * from "./mastery/fluency.ts";
export * from "./mastery/freshness.ts";
export * from "./mastery/engine.ts";
export * from "./mastery/dag.ts";
export * from "./mastery/fire.ts";
export * from "./mastery/deadline.ts";
export * from "./mastery/bridge.ts";
export * from "./mastery/analytics.ts";
export * from "./mastery/views.ts";
export * from "./mastery/bugs.ts";
export * from "./mastery/context.ts";
// Fork: question bank (docs/questions-and-mastery.md).
export * from "./questions/contract.ts";
export * from "./questions/grading.ts";
export * from "./questions/filter.ts";
export * from "./questions/challenge.ts";
export * from "./questions/report.ts";
export * from "./questions/jobs.ts";
export * from "./questions/triage.ts";
// Fork, Wave 2: adversarial error hunts (docs/deep-rigor.md, EH1).
export * from "./questions/error-hunt.ts";
export { isCapturedFromCall } from "./questions/capture.ts";
// Fork, Wave 2: the adaptive probe's knowledge-space map (docs/deep-rigor.md).
export { kstNodesWith, parseKstFrontier, type KstFrontierNode, type KstFrontierSummary } from "./prober/kst-context.ts";
export type { KstStatus } from "./prober/kst.ts";
// Fork, Wave 2: Protégé ("Skeptical Learner") + Viva Voce + Taboo Mode.
export * from "./protege/index.ts";
// Fork, Wave 3: blank-canvas recall (docs/wave3-synthesis-and-transfer.md).
export * from "./graph-recall/index.ts";
// Fork, Wave 3: neuro-pacing (docs/wave3-synthesis-and-transfer.md).
export * from "./neuro-pacing/index.ts";
// Fork, Wave 3: problem posing (docs/wave3-synthesis-and-transfer.md).
export * from "./problem-posing/index.ts";
// Fork, Wave 3: cross-course synthesis (docs/wave3-synthesis-and-transfer.md).
export * from "./cross-course/index.ts";
// Fork, Wave 3: wild mode (docs/wave3-synthesis-and-transfer.md).
export * from "./wild-mode/index.ts";
// Fork, Wave 3: anti-rote morphing (docs/wave3-synthesis-and-transfer.md).
export * from "./anti-rote/index.ts";
