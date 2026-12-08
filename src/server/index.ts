/**
 * THE SERVER-SIDE SURFACE — the only src module (besides the core barrel)
 * that app/ may import. Route handlers and server components come through
 * here; nothing under app/ touches src/store or src/agent directly.
 */

export * from "./chat-handler.ts";
export * from "./events-stream.ts";
export * from "./chats.ts";
export * from "./graph.ts";
// Fork: practice evidence (docs/evidence.md).
export { propositionEvidenceView, practicedPropositionEvidence } from "./evidence.ts";
export * from "./source-organization.ts";
export * from "./source-deletion.ts";
export { NotesImportError } from "../agent/subagents/extraction.ts";
export { convertPdf } from "../agent/subagents/pdf-ops.ts";
export { joinPages } from "../agent/subagents/pdf-markdown.ts";
export * from "./commit-positions.ts";
export * from "./jobs.ts";
export { prepareSubmissionImages, prepareSubmissionImageChannels } from "./submission-images.ts";
export * from "./stores.ts";
export { refreshWorkerRequestAdmission } from "../agent/worker-request-admission.ts";
export { readRenderSettings, writeRenderSettings } from "../store/render-settings.ts";
// The settings record + prompt overrides (settings-storage wave, 2026-09-19).
// The *Record aliases keep the app/api/settings routes explicit about which
// seam they touch (the raw record, not the chat-section convenience view).
export {
	readSettings as readSettingsRecord,
	writeSettings as writeSettingsRecord,
	settingsStore,
} from "../store/settings.ts";
export { promptOverrides } from "../store/prompt-overrides.ts";
export { themeStore } from "../store/themes.ts";
export { readThemeBoot, type ThemeBoot } from "./theme-boot.ts";
export { isValidSegmentPath } from "../core/prompt-segments.ts";
// The canonical segment discovery/resolution lives in the agent layer
// (composition is an agent concern); the barrel re-exports it for the
// routes — server→agent is the lawful direction (chat-handler precedent).
export { effectivePromptSegments, allSegmentPaths, readPromptOverride } from "../agent/prompt-segments.ts";

// The auth/keys composition (auth-keys wave, 2026-09-19): the curated
// key catalog + the env-reflecting store behind GET/PUT/DELETE /api/keys.
// Importing this module runs the idempotent boot fill-gap — every consumer
// keeps its plain process.env reads (that seam is the point).
export * from "./keys.ts";
export * from "./search.ts";
export { authStore, AuthStorageError } from "../store/auth.ts";
export * from "./settings-body.ts";
export { fileAccessConfigurationError } from "./file-access.ts";
export * from "./turn-liveness.ts";
export * from "./turn-runs.ts";
export * from "./dismissal-park.ts";
export * from "./compaction.ts";
export { sideChats, createSideChatService, type SideChatService, type SideChatDeps, type SideStreamEvent } from "./side-chat.ts";
export { runPiTurn, piTurnResponse, type PiTurnHandle, type PiTurnSpec } from "./pi/ui-stream.ts";
export * from "./observability.ts";
export { abortPluginWorkerActivity } from "./plugin-worker-activity.ts";
export * from "./model-catalog.ts";
export { refreshModelCatalog } from "./remote-model-catalog.ts";
export { subscriptionControlsResponse, subscriptionBrowserResponse } from "./web-subscription-http.ts";
export { claudeResponse } from "./claude-http.ts";
export { antigravityResponse } from "./antigravity-http.ts";
export { languageResponse } from "./language-http.ts";
export { attachmentResponse, uploadAttachmentResponse } from "./attachments-http.ts";
export { dictationModelResponse, dictationResponse, dictationSessionEndResponse, dictationSessionResponse, dictationSessionsResponse } from "./dictation-http.ts";
export { sessionCost } from "./pricing.ts";
export { initializePlugins, getPluginHost, getPluginAgentContributions, getPluginQuestionTypeResolver, pluginTransport } from "./plugins.ts";
export { createPluginDocumentRoute } from "./plugin-transport.ts";
export { pluginProblemAvailabilityOf, type ProblemTypeResolver } from "./plugin-problems.ts";
export { pluginQuestionAvailabilityOf, reconcilePluginQuestionCompatibility, preparePluginQuestionDismissal, type QuestionTypeResolver } from "./plugin-questions.ts";
export { claudeCodeInstallationResponse } from "./claude-code.ts";
// The custom endpoint module (registers into piModels() + probes for models).
// No import side effects; the boot sync lives in stores.ts.
export * from "./custom-provider.ts";
export { customProviderGet, customProviderMutation } from "./custom-provider-http.ts";
// Fork: Anki cards (docs/anki.md).
export { ankiCardResponse, ankiReorganizeResponse, ankiResponse, ankiStatus, ankiSyncResponse } from "./anki/http.ts";
export { readAnkiLedger } from "./anki/store.ts";
// Fork: study time (docs/study-time.md).
export {
	studyTimeActionResponse,
	studyTimeBlockByIdResponse,
	studyTimeBlocksResponse,
	studyTimeExportResponse,
	studyTimeResponse,
	studyTimeSettingsResponse,
	studyTimeStatsResponse,
} from "./study-time/http.ts";
export { readStudyBlocks, readStudyTimeSettings } from "./study-time/store.ts";
// Fork: notebook (docs/notebook.md).
export { notebookPrefsResponse, notebookResponse } from "./notebook/http.ts";
// Fork: reading flow (docs/reading-flow.md).
export { readingPrefsResponse } from "./reading-http.ts";
export { readReadingPrefs } from "../agent/reading-prefs.ts";
// Fork: adaptive multimodal explainers (docs/multimodal-explainers.md).
export {
	explainersAnkiResponse,
	explainersEventResponse,
	explainersRecastResponse,
	explainersStateResponse,
} from "./explainers/http.ts";
export {
	ttsModelResponse,
	ttsResponse,
	ttsSynthesizeResponse,
} from "./tts/http.ts";
// Fork: study sheets (docs/study-sheets.md).
export {
	studySheetGenerateResponse,
	studySheetNoteResponse,
	studySheetResponse,
	studySheetsGenerateMissingResponse,
	studySheetsOverviewResponse,
	studySheetsSettingsResponse,
} from "./study-sheets/http.ts";
// Fork: living glossary (docs/glossary.md).
export {
	glossaryAnkiResponse,
	glossaryCreateResponse,
	glossaryDefineResponse,
	glossaryEntryResponse,
	glossaryExtractResponse,
	glossaryLookupResponse,
	glossaryMuteResponse,
	glossarySettingsResponse,
	glossaryViewResponse,
	readGlossaryViewForChat,
} from "./glossary/http.ts";
// Fork: multi-plan Atlas (docs/atlas.md).
export { patchChatAtlas, type AtlasPatchResult } from "./atlas.ts";
// Fork: mastery ledger (docs/questions-and-mastery.md).
export {
	masteryBackfillResponse,
	masteryEntityResponse,
	masteryOverviewResponse,
	masteryResetResponse,
	masterySettingsResponse,
	masteryTimelineResponse,
} from "./mastery/http.ts";
// Fork: question bank (docs/questions-and-mastery.md).
export {
	questionsAiGradeResponse,
	questionsAnswerResponse,
	questionsAttemptResponse,
	questionsCaptureResponse,
	questionsExecutionDrillResponse,
	questionsExtractPreflightResponse,
	questionsExtractResponse,
	questionsFluencyDrillResponse,
	questionsGateGenerateResponse,
	questionsLocalSourceResponse,
	questionsFinishResponse,
	questionsGeneratePreflightResponse,
	questionsGenerateResponse,
	questionsGenerateSourcesResponse,
	questionsGradeResponse,
	questionsItemAnkiResponse,
	questionsItemPracticeResponse,
	questionsItemResponse,
	questionsItemSideChatResponse,
	questionsJobCancelResponse,
	questionsJobResponse,
	questionsJobRetryResponse,
	questionsJobsResponse,
	questionsLinksResponse,
	questionsNotebookResponse,
	questionsNotebooksResponse,
	questionsQueryResponse,
	questionsRootResponse,
	questionsRunResponse,
	questionsRunsResponse,
	questionsSettingsResponse,
	questionsSourcesResponse,
	questionsTopicResponse,
	questionsTopicsResponse,
	questionsTriageSprintResponse,
	questionsReconsolidationRunResponse,
	questionsReconsolidationTwinResponse,
	questionsDiscriminationVaccineResponse,
} from "./questions/http.ts";
// Fork, Wave 2: Protégé ("Skeptical Learner") + Viva Voce + Taboo Mode.
export {
	protegeApplyHandoverResponse,
	protegeFinishResponse,
	protegeSessionByIdResponse,
	protegeSessionsResponse,
	protegeTurnResponse,
} from "./protege/http.ts";
// Fork, Wave 3: blank-canvas recall (docs/wave3-synthesis-and-transfer.md).
export {
	graphRecallPrepareResponse,
	graphRecallSemanticGradeResponse,
	graphRecallSemanticPreflightResponse,
	graphRecallSessionResponse,
	graphRecallSubmitResponse,
	graphRecallTargetsResponse,
} from "./graph-recall/http.ts";
export type { RecallTargetOption, RecallTargetsView } from "./graph-recall/service.ts";
// Fork, Wave 3: neuro-pacing (docs/wave3-synthesis-and-transfer.md).
export {
	neuroPacingEventsResponse,
	neuroPacingNightlyResponse,
	neuroPacingSettingsResponse,
	neuroPacingStatusResponse,
} from "./neuro-pacing/http.ts";
// Fork, Wave 3: problem posing (docs/wave3-synthesis-and-transfer.md).
export {
	problemPosingGenerateResponse,
	problemPosingPreflightResponse,
	problemPosingResponse,
	problemPosingSaveResponse,
	problemPosingSubmitResponse,
} from "./problem-posing/http.ts";
// Fork, Wave 3: cross-course synthesis (docs/wave3-synthesis-and-transfer.md).
export {
	bridgeAttemptResponse,
	bridgeResponse,
	capstoneEvaluateResponse,
	capstonePreflightResponse,
	capstoneProposeResponse,
	capstoneResponse,
	chimeraAttemptResponse,
	chimeraGenerateResponse,
	chimeraPreflightResponse,
	chimeraSaveResponse,
	isomorphismPreflightResponse,
	isomorphismScanResponse,
	synthesisOverviewResponse,
	synthesisSettingsResponse,
} from "./cross-course/http.ts";
// Fork, Wave 3: anti-rote question morphing (docs/wave3-synthesis-and-transfer.md).
export { questionMorphResponse } from "./anti-rote/morph.ts";
export type { IsomorphismPreflight, SynthesisCourseSummary, SynthesisOverview } from "./cross-course/service.ts";
