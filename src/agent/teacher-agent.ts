import { Agent } from "@earendil-works/pi-agent-core";
import type { AgentEvent, AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import { invalidInputResult, questionResult } from "./tool-execute.ts";
import { providerEventObserver } from "./provider-events.ts";
import {
	createAssistantMessageEventStream,
	type Api,
	type AssistantMessage,
	type Model,
	type StreamFunction,
	type Usage,
} from "@earendil-works/pi-ai";
import { CUSTOM_PROVIDER } from "../core/auth-keys.ts";
import { PATHS } from "../../config.ts";
import { APP_IDENTITY, piEngineFor, type PiEngine } from "./models.ts";
import { effectivePromptSegments } from "./prompt-segments.ts";
import {
	askUserQuestionTool,
	createProberTools,
	createTeacherTools,
	type ProbeDoneContext,
	type ProberToolContext,
	type TeacherToolContext,
} from "./tools.ts";
import { practiceTools, createPracticeGate, type PracticeGate, type PracticeToolContext } from "./tools/practice.ts";
import { pluginProblemTools, isPluginProblemPoseAcknowledgment, type NativePluginProblemContribution } from "./plugin-problem-tools.ts";
import { healToolRecord, withArgumentHeal } from "./tools/heal.ts";
import { sendToUserApplies, sendToUserTool } from "./tools/send-to-user.ts";
import { makeNarrationGuard, narrationGuardApplies, SEND_TO_USER_DELIVERY_RULE } from "./narration-guard.ts";
import { makeQuestionNudge, questionNudgeApplies } from "./question-nudge.ts";
import { makeVerdictGuard, verdictGuardApplies } from "./verdict-guard.ts";
import { makePedagogicalGuard, pedagogicalSupervisorNote } from "./pedagogical-guard.ts";
import type { PedagogicalSupervisorReport } from "../core/pedagogical-supervisor.ts";
import { createReadTool, readTool } from "./tools/read.ts";
import { ANKI_CARD_TOOL } from "../core/anki/contract.ts";
import { GLOSSARY_TOOL } from "../core/glossary/contract.ts";
import { CHECK_VERDICT_TOOL } from "../core/mastery/contract.ts";
import { CREATE_COURSE_TOOL } from "../core/course.ts";
import { ATLAS_INIT_TOOL, ATLAS_MUTATE_TOOL, atlasNodeIndex } from "../core/atlas.ts";
import { atlasContextNote } from "../core/atlas-context.ts";
import { RENAME_SESSION_TOOL, sessionTitleContextNote } from "../core/session-title.ts";
// Fork: worked examples (docs/worked-examples.md).
import { WORKED_EXAMPLE_TOOL } from "../core/worked-example.ts";
// Fork: adaptive multimodal explainers (docs/multimodal-explainers.md).
import { EXPLAINER_TOOL } from "../core/explainer/contract.ts";
// Fork, Wave 2: Protégé & Viva Voce invitation tool.
import { PROTEGE_INVITE_TOOL } from "../core/protege/contract.ts";
// Fork, Wave 3: the problem-posing card (docs/wave3-synthesis-and-transfer.md).
import { PROBLEM_POSING_TOOL } from "../core/problem-posing/contract.ts";
import { KST_INIT_TOOL, KST_UPDATE_TOOL, kstFrontierNote, kstFrontierOfMessages } from "../core/prober/kst-context.ts";
// Fork: reading flow (docs/reading-flow.md).
import { teachingPaceContextNote } from "./reading-prefs.ts";
import { quizInputObject, quizInputProblems, quizOptionExplanationProblems } from "../core/question-core.ts";
import { QUESTION_TOOLS, TOGGLEABLE_TOOLS, type EnabledTools } from "../core/pending.ts";
import type { PluginToolContext } from "../core/plugins.ts";
import type { ChatStore } from "../core/ports.ts";
import { toLlmMessages, nativeInputCause, PRACTICE_PROBLEM_TOOL } from "../core/native-messages.ts";
import { withTutorState } from "../core/tutor-state.ts";
import type { ChatGPTRequestCycle } from "./chatgpt-request-cycle.ts";
import { usageWasAdmitted } from "./subscription-request-cycle.ts";
import { PluginQuestionLedger, type NativePluginQuestionContribution } from "./plugin-question-tools.ts";

/**
 * The two teaching-side agents (docs/archive/probe-teach-split.md): the PROBER and
 * the TEACHER. Same transcript, different prompts and tool sets; the
 * chat-handler constructs ONE per request off the transcript's seam
 * (probe_done = teacher) — the STATELESS per-turn engine (docs/
 * docs/archive/pi-engine-swap.md §2): the persisted record is the source of truth, the
 * agent is rebuilt from it every POST and discarded at turn end.
 *
 * Engines are injectable so tests can pass a scripted faux engine and drive
 * deterministic lessons (see tests/chat-flow.test.ts).
 *
 * System prompts are COMPOSED per agent: system-prompt.md (the shared base:
 * agent, voice, philosophy, accuracy) + every numeric-prefix fragment in
 * that agent's directory (src/agent/prompts/prober/ or
 * src/agent/prompts/teacher/), in sorted filename order, then the shared/
 * fragments as a trailing appendix (question tools, learner files,
 * formatting) — the 2026-09-27 reorder: the agent's job and method lead,
 * the mechanics trail. Joined with `---` separators.
 *
 * ONLY numeric-prefix files load — the loader enforces the convention, so
 * non-fragment documentation (README.md, …) can live in the directories
 * without ever leaking into the model's prompt.
 */

/** Which agent's prompt directory to compose. Practice (2026-10-04)
 *  composes ONLY its own directory — see prompt-segments.ts. */
export type AgentKind = "prober" | "teacher" | "practice";

/** Reserve conversation builtins even when role/mechanics/settings gates hide them.
 * New builtin names must join this catalog; actual turn tools are reserved too. */
export const CONVERSATION_TOOL_NAMES = Object.freeze([
	...QUESTION_TOOLS, ...TOGGLEABLE_TOOLS, "probe_done", "read", "ls", "find", "grep",
	"plan_init", ATLAS_INIT_TOOL, ATLAS_MUTATE_TOOL, "list_sessions", "list_propositions", "problem", "conclude", sendToUserTool.name,
	ANKI_CARD_TOOL, CREATE_COURSE_TOOL, RENAME_SESSION_TOOL, WORKED_EXAMPLE_TOOL, EXPLAINER_TOOL,
	// Fork: living glossary (docs/glossary.md).
	GLOSSARY_TOOL,
	// Fork: silent explain verdict recorder (docs/questions-and-mastery.md — M5).
	CHECK_VERDICT_TOOL,
	// Fork, Wave 2: the prober's adaptive KST pair (docs/deep-rigor.md).
	KST_INIT_TOOL, KST_UPDATE_TOOL,
	// Fork, Wave 2: Protégé & Viva Voce invitation card.
	PROTEGE_INVITE_TOOL,
	// Fork, Wave 3: the problem-posing card.
	PROBLEM_POSING_TOOL,
] as const);

// P2 (2026-09-19): segment discovery + override resolution live in ONE
// canonical place now — src/store/prompt-overrides.ts (listSourceSegments
// mirrors this loader's rules, shared/ included). The agent imports it for
// the static-file seam; the local fragment discovery helpers are retired.

/** Exported for tests: assert what composes into the model's prompt.
 *  Composition order: shared base → shared/ fragments (both agents, the
 *  sources-v1 seam for cross-agent doctrine) → the agent's own fragments.
 *
 *  P2 reconciliation (2026-09-19): composition is DELEGATED to the store
 *  module's effectivePromptSegments — one canonical segment-discovery
 *  rule (its listSourceSegments mirrors this loader's, now including
 *  shared/) — so per-segment OVERRIDES ride the same path: a segment
 *  whose switch is ON and whose override file exists composes the
 *  override text instead of the source. `switches` is the settings
 *  record's agent.prompts map (absent key = off), threaded per turn via
 *  AgentBuildOptions.promptSwitches; a switches-less call composes pure
 *  source (byte-identical to the pre-refactor loader — pinned in
 *  tests/prompt-overrides.test.ts). Overrides are a static-file read
 *  through config paths, not request state — the store import carries no
 *  chat/job machinery. */
export function composeInstructions(kind: AgentKind, switches?: Record<string, boolean>): string {
	const segments = effectivePromptSegments(kind, switches ?? {});
	return segments
		.map((s) => (s.enabled ? s.overrideText! : s.sourceText))
		.map((t) => t.trim())
		.filter(Boolean)
		.join("\n\n---\n\n");
}

// The switch-free source composition, cached per kind (module-load once).
// With promptSwitches provided, baseAgentOptions composes FRESH per turn —
// an override file written while its switch is ON must flip the next
// turn's composition; the cache serves only the switches-less path.
const composedInstructions: Record<AgentKind, string> = {
	prober: composeInstructions("prober"),
	teacher: composeInstructions("teacher"),
	practice: composeInstructions("practice"),
};

// Money channel (wave 4): the chat-handler passes a per-turn collector;
// every model call's usage lands in the chat record's turns log
// (ChatStore.appendTurnUsage). The narrow param keeps the seam honest.
export type StepUsageCollector = (usage: Usage) => void;

/** Per-request construction options (the handler wires all of these). */
export interface AgentBuildOptions {
	/** Model + stream function — tests inject a scripted faux engine. */
	engine?: PiEngine;
	callPurpose?: { background: boolean };
	requestCycle?: ChatGPTRequestCycle;
	/** The initial transcript, as pi messages (the record IS agent state). */
	messages?: AgentMessage[];
	/** Money channel: one call per model request. */
	onUsage?: StepUsageCollector;
	/** Append-only reference updates before each already-scheduled internal
	 * model call. Does not schedule an extra call or interrupt live output. */
	contextUpdates?: (messages: readonly AgentMessage[]) => AgentMessage[];
	/** Validate the actual selected context after prepared/queued messages
	 * join, before dispatch. Throws through the SDK's normal failed-response
	 * lifecycle, never through the conversion seam. */
	validateContext?: (messages: readonly AgentMessage[]) => void;
	/** Tests may pass a bare tool registry to drive deterministic flows.
	 *  An explicit registry is NEVER toggle-filtered — the caller owns it. */
	tools?: Record<string, AgentTool<any>>;
	/** Server-owned per-turn resolver. Additive only; explicit tools test overrides
	 * bypass contributions entirely. No conversation identity means no factory call. */
	pluginContributions?: (context: PluginToolContext, reservedToolNames: readonly string[]) => {
		instructions: readonly string[];
		tools: readonly AgentTool<any>[];
		questionTypes?: readonly NativePluginQuestionContribution[];
		problemTypes?: readonly NativePluginProblemContribution[];
	};
	// Fork: Anki cards (docs/anki.md).
	/** Tools added to the teacher's and the practice agent's registry (never
	 *  the prober's), on top of the default or explicit registry, with the
	 *  standard argument heal. The chat handler passes anki_card here while
	 *  the feature is on. */
	extraTools?: Record<string, AgentTool<any>>;
	/** The resolved per-user tool toggles (core/pending EnabledTools — the
	 *  2026-09-19 P2 bridge: Platform's chat-handler passes
	 *  effective.agent.tools; the factories drop any tool explicitly false.
	 *  THE DEFINITIVE toggleable set is TOGGLEABLE_TOOLS (job tools only);
	 *  the filtering is generic, but writes validate against the list). */
	toolToggles?: EnabledTools;
	/** Per-segment system-prompt override SWITCHES (the settings record's
	 *  agent.prompts map, absent key = off — same keys the settings routes
	 *  and effectivePromptSegments use). Provided → the prompt composes
	 *  fresh per turn, honoring enabled overrides (switch on + file
	 *  exists); absent → the cached pure-source composition. */
	promptSwitches?: Record<string, boolean>;
	/** Native conversation identity: the existing persisted chat id, reused
	 * across reconstructed prober, teacher, and practice Agents.
	 * Debug: when set AND LH_PROVIDER_EVENTS=1, raw provider stream events
	 *  (pre-normalization) append to data/debug/provider-events/
	 *  <chatId>.jsonl via providerEventObserver — the GLM-truncation /
	 *  DeepSeek-id incident layer. Absent or env-off → no observer. */
	chatId?: string;
	// Fork (docs/questions-and-mastery.md — M5): compaction-proof `<learner_mastery>`
	// digest for the Teacher and Practice agents. It rides the turn's tutor
	// state (docs/performance.md), never the system prompt.
	masteryNote?: string;
	/** Fork (docs/performance.md): the turn's live tutor state — the notes
	 *  that change from turn to turn (`<course_atlas>`, `<learner_mastery>`,
	 *  the supervisor's directive). Model-facing only: inserted once after
	 *  the turn's starting transcript on every request of the run, never
	 *  saved and never in the system prompt, so the cached prefix holds.
	 *  The factories fill it; an explicit value wins. */
	tutorState?: string;
	/** Fork (docs/rigor.md, "The supervisor"): the supervisor's read of the
	 *  current class. The teacher (builtin registry only) adds its
	 *  `<pedagogical_supervisor>` note to the tutor state and guards its
	 *  teach questions with it (pedagogical-guard.ts). Absent = off. */
	pedagogicalSupervisor?: PedagogicalSupervisorReport;
}

/**
 * The turn's question-stop rule (docs/archive/pi-engine-swap.md §2; Wave A
 * 2026-09-26, owner Option A): a question tool call (quiz /
 * ask_user_question) that RESOLVED — its synthetic "question posed" result
 * is not an error — ends the run: the learner's answer arrives as the next
 * POST. A call that FAILED authoring validation (error result) must NOT
 * stop the run — the model retries within the same turn, exactly the old
 * InvalidToolInputError semantics.
 *
 * Question results also carry terminate: true (tool-execute's
 * questionResult), so single-question batches stop natively at the pi
 * loop's own batch check; this finishTurn hook (0.87.1 rename of
 * shouldStopAfterTurn) is the
 * belt-and-suspenders HALF for the mixed batch (a question + other calls
 * in one message) that terminate-only semantics would let run on — the
 * learner cannot answer while a turn is in flight (per-chat 409), so a
 * cleanly-posed question MUST always end the turn. Practice's problem pose
 * has the same wait-for-the-learner contract, including mixed output/problem
 * batches; failed poses must still retry. Prober's `probe_done` has the same
 * clean-stop contract: once `probe_done` concludes cleanly (`!isError` and
 * `details.ok !== false`), the turn ends immediately so the queued handoff
 * steer wakes the teacher without a redundant closing turn. A batch with
 * only refused or errored `probe_done` calls can still retry; any matching
 * clean result has already concluded the probe. maxTurns is gone
 * (owner ruling 2026-09-25: no maximum-agent-turns net on the teaching
 * turn).
 */
function makeQuestionStopper(kind: AgentKind) {
	return (context: {
		message: { content: Array<{ type: string; id?: string; name?: string }> };
		toolResults: Array<{ toolCallId: string; isError?: boolean; details?: unknown }>;
	}): boolean => {
		const questionCalled = new Set<string>();
		const probeDoneCalled = new Set<string>();
		for (const c of context.message.content) {
			if (c.type !== "toolCall" || c.name === undefined || c.id === undefined) continue;
			if ((QUESTION_TOOLS as readonly string[]).includes(c.name) || (kind === "practice" && c.name === PRACTICE_PROBLEM_TOOL)) {
				questionCalled.add(c.id);
			} else if (kind === "prober" && c.name === "probe_done") {
				probeDoneCalled.add(c.id);
			}
		}
		if (questionCalled.size === 0 && probeDoneCalled.size === 0) return false;
		const resultsById = new Map(context.toolResults.map((result) => [result.toolCallId, result]));
		const allQuestionsClean = questionCalled.size > 0 && [...questionCalled].every((id) => {
			const result = resultsById.get(id);
			return result !== undefined && !result.isError;
		});
		const anyProbeDoneClean = [...probeDoneCalled].some((id) => {
			const result = resultsById.get(id);
			return result !== undefined && !result.isError && (result.details as { ok?: unknown } | null | undefined)?.ok !== false;
		});
		return allQuestionsClean || anyProbeDoneClean;
	};
}

function isEmptyLengthResponse(message: AssistantMessage): boolean {
	if (message.stopReason !== "length") return false;
	return !message.content.some(
		(block) =>
			block.type === "toolCall" ||
			(block.type === "text" && block.text.trim().length > 0),
	);
}

function emptyLengthErrorMessage(model: Model<Api>): string {
	// The engine's model metadata is not necessarily the limit used by the
	// provider for this call (custom endpoint pins can change mid-run).
	const customGuidance = model.provider === CUSTOM_PROVIDER.id
		? " Check the model's maximum output in Settings → Providers → Custom endpoint."
		: "";
	return `The model hit an output limit before this response produced a reply. Lower the thinking level if supported.${customGuidance} If Retry isn't available, send a new message to continue.`;
}

function normalizeEmptyLengthResponse(message: AssistantMessage, model: Model<Api>): AssistantMessage {
	if (!isEmptyLengthResponse(message)) return message;
	return {
		...message,
		stopReason: "error",
		errorMessage: emptyLengthErrorMessage(model),
	};
}

/**
 * Guard foreground turns against silent empty length-truncated responses
 * (issue #642): when a model spends its entire output budget on thinking
 * (or emits no visible text and no tool calls) and stops with `length`,
 * surface it as a retryable provider error instead of ending the turn
 * silently. Partial visible text and truncated tool calls pass through
 * untouched (pi-agent-core handles truncated tool calls via error results).
 */
function guardEmptyLengthStream(streamFn: StreamFunction): StreamFunction {
	return (model, context, options) => {
		const source = streamFn(model, context, options);
		const output = createAssistantMessageEventStream();
		void (async () => {
			let terminal = false;
			try {
				for await (const event of source) {
					if (event.type === "done") {
						terminal = true;
						const normalized = normalizeEmptyLengthResponse(event.message, model);
						output.push(
							normalized === event.message
								? event
								: { type: "error", reason: "error", error: normalized },
						);
					} else {
						if (event.type === "error") terminal = true;
						output.push(event);
					}
				}
				if (!terminal) {
					const final = await source.result();
					output.end(normalizeEmptyLengthResponse(final, model));
					return;
				}
			} catch (err) {
				if (!terminal) {
					const reason = options?.signal?.aborted ? "aborted" : "error";
					output.push({
						type: "error",
						reason,
						error: {
							role: "assistant",
							api: model.api,
							provider: model.provider,
							model: model.id,
							content: [],
							usage: {
								input: 0,
								output: 0,
								cacheRead: 0,
								cacheWrite: 0,
								totalTokens: 0,
								cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
							},
							stopReason: reason,
							errorMessage: err instanceof Error ? err.message : String(err),
							timestamp: Date.now(),
						},
					});
				}
			} finally {
				output.end();
			}
		})();
		return output;
	};
}

function baseAgentOptions(kind: AgentKind, opts: AgentBuildOptions, tools: AgentTool<any, any>[], nodeExists?: (nodeId: string) => boolean,
	practice?: { gate: PracticeGate; graphNodes: PracticeToolContext["graphNodes"] },
	/** Fork (docs/session-titles.md): the `<session_title>` note, last in the prompt. */
	sessionNote?: string) {
	// Practice never reaches the role fallback (the handler ALWAYS injects
	// the session's conversation engine — practice rides the same
	// conversation-spec resolution as teaching); the cast keeps AgentKind
	// ("practice" is not a ModelRole) honest about that.
	const engine = opts.engine ?? piEngineFor(kind as "prober" | "teacher");
	const stopper = makeQuestionStopper(kind);
	const narrationGuard = narrationGuardApplies(kind, engine.model, opts.tools !== undefined);
	const narrationHooks = narrationGuard ? makeNarrationGuard() : undefined;
	const composedPrompt = opts.promptSwitches
		? composeInstructions(kind, opts.promptSwitches)
		: composedInstructions[kind]!;
	const builtinPrompt = narrationGuard ? `${composedPrompt}\n\n---\n\n${SEND_TO_USER_DELIVERY_RULE}` : composedPrompt;
	// Bind native read and preserve the kind/model-aware Claude output gate
	// before resolving additive plugins. Explicit registries remain caller-owned.
	const builtinTools = [
		...tools.map((tool) => tool.name === "read" && tool.execute === readTool.execute
			? { ...tool, execute: createReadTool(engine.model).execute as AgentTool<any>["execute"] }
			: tool),
		...(sendToUserApplies(kind, engine.model, opts.tools !== undefined)
			? [withArgumentHeal(sendToUserTool)]
			: []),
	];
	const contributions = opts.tools === undefined && opts.chatId && opts.pluginContributions
		? opts.pluginContributions({ chatId: opts.chatId, agent: kind }, [...CONVERSATION_TOOL_NAMES, ...builtinTools.map(tool => tool.name)])
		: undefined;
	const questionLedger = contributions?.questionTypes?.length && opts.chatId
		? new PluginQuestionLedger(contributions.questionTypes, opts.chatId, nodeExists) : undefined;
	const problemTools = kind === "practice" && practice && opts.chatId
		? pluginProblemTools(contributions?.problemTypes ?? [], opts.chatId, practice.gate, practice.graphNodes) : [];
	// Never replace the builtin prompt or tools, or mutate an already-running Agent.
	// Fork (docs/session-titles.md): the per-session title note goes last, after
	// the stable builtin and plugin text, so only it changes on a rename.
	const promptTail = [...(contributions?.instructions ?? []), ...(sessionNote ? [sessionNote] : [])];
	const systemPrompt = promptTail.length
		? [builtinPrompt, ...promptTail].join("\n\n---\n\n")
		: builtinPrompt;
	// Debug recorder (owner, 2026-10-04): raw provider events when
	// LH_PROVIDER_EVENTS=1 and the caller handed a chatId; undefined is
	// the normal no-observer path (tests, env-off).
	const providerEvents = opts.chatId ? providerEventObserver(opts.chatId, kind) : undefined;
	const seenInputs = new Set((opts.messages ?? []).map((m) => (m as { id?: string }).id).filter(Boolean));
	const tutorState = opts.tutorState?.trim() ? withTutorState(opts.messages ?? [], opts.tutorState) : undefined;
	const agentTools = contributions ? [...builtinTools, ...contributions.tools, ...(questionLedger?.tools ?? []), ...problemTools] : builtinTools;
	// Fork (question-nudge.ts): a turn that owes a question card (it answers
	// a posed question, or its text introduces one) and stops without the
	// card continues once to ask for it.
	const questionNudge = (kind === "teacher" || kind === "prober") && questionNudgeApplies(kind, opts.tools !== undefined, agentTools.map((tool) => tool.name))
		? makeQuestionNudge(kind) : undefined;
	const verdictGuard = kind === "teacher" && verdictGuardApplies(kind, opts.tools !== undefined, agentTools.map((tool) => tool.name))
		? makeVerdictGuard(opts.messages ?? []) : undefined;
	const pedagogicalGuard = kind === "teacher" && opts.tools === undefined && opts.pedagogicalSupervisor
		? makePedagogicalGuard(opts.pedagogicalSupervisor) : undefined;
	const agent = new Agent({
		identity: APP_IDENTITY,
		sessionId: opts.chatId,
		initialState: {
			systemPrompt,
			model: engine.model,
			thinkingLevel: engine.level,
			tools: agentTools,
			messages: opts.messages ?? [],
		},
		streamFn: guardEmptyLengthStream(engine.streamFn),
		...(providerEvents ? { onProviderStreamEvent: providerEvents } : {}),
		// Both policies share the SDK hook: preserve delivered-prose tracking
		// and exact plugin occurrence binding rather than overwriting either.
		...(questionLedger || narrationHooks || verdictGuard || pedagogicalGuard ? {
			beforeToolCall: async (context: import("@earendil-works/pi-agent-core").BeforeToolCallContext) => {
				const guarded = await narrationHooks?.beforeToolCall?.(context);
				if (guarded?.block) return guarded;
				const verdictBlocked = await verdictGuard?.beforeToolCall?.(context);
				if (verdictBlocked?.block) return verdictBlocked;
				const pedagogyBlocked = await pedagogicalGuard?.beforeToolCall(context);
				if (pedagogyBlocked?.block) return pedagogyBlocked;
				questionLedger?.validatedCall(context);
				return undefined;
			},
			afterToolCall: async (context: import("@earendil-works/pi-agent-core").AfterToolCallContext) => {
				await narrationHooks?.afterToolCall?.(context);
				await verdictGuard?.afterToolCall?.(context);
				return undefined;
			},
		} : {}),
		// 0.87.1: shouldStopAfterTurn → finishTurn. Same call point (after
		// tool results attach, before turn_end) and `{ action: "end" }` still
		// exits BEFORE the steering poll — the parked-marker stranding our
		// Wave C registerLiveAgent-before-runPiTurn design depends on.
		// undefined preserves normal scheduling (the old boolean false).
		// The question nudge asks for one more request only when nothing is
		// queued: queued input already continues the run, and comes first.
		finishTurn: (turn) => {
			if (turn.toolResults.some(result => questionLedger?.isAcknowledgment(result) || (kind === "practice" && isPluginProblemPoseAcknowledgment(result))) || stopper(turn)) return { action: "end" };
			if (verdictGuard?.checkFinish(turn, agent.hasQueuedMessages())) return { action: "continue" };
			if (questionNudge?.check(turn, agent.hasQueuedMessages())) return { action: "continue" };
			return undefined;
		},
		// Wave C (2026-09-26, owner correction same day): markers handed to a
		// live run drain from pi's STEERING queue — the lesson loop is one
		// continuous teach→quiz→teach run, so delivery must inject at turn
		// boundaries INSIDE the run, not wait for it to stop (follow-ups).
		// "all" joins every handed marker at one boundary, matching the idle
		// wake's carry-everything semantics (the default "one-at-a-time"
		// would spend one teacher turn per marker).
		steeringMode: "all",
		// Wave B (owner-approved 2026-09-26): the model-facing conversion is
		// THE app seam — markers flatten to their canonical user text
		// (HANDOFF_TEXT / steer text, all single-sourced),
		// UI-only markers (plan-block) drop, the app's id fields strip, and
		// an abort's dangling question call gets its INTERRUPTED result. It
		// must never throw (pi's convertToLlm contract).
		// Fork (docs/performance.md): the turn's tutor state joins at one
		// fixed point (after the starting transcript) on every request of
		// the run, so each request extends the last one's prefix.
		convertToLlm: tutorState ? (messages: AgentMessage[]) => toLlmMessages(tutorState(messages)) : toLlmMessages,
		// The nudge goes last: the instruction the next response answers.
		...(opts.contextUpdates || questionNudge || verdictGuard ? { prepareNextTurnWithContext: ({ context }: { context: { messages: AgentMessage[] } }) => {
			const messages = [
				...(opts.contextUpdates?.(context.messages) ?? []),
				...(verdictGuard?.takeNudge() ?? []),
				...(questionNudge?.take() ?? []),
			];
			return messages.length ? { messages } : undefined;
		} } : {}),
		prepareRequest: (request) => {
			if (opts.callPurpose) {
				let learner = false, automatic = false;
				const messages = request.context.messages;
				for (const message of messages) {
					const id = (message as { id?: string }).id;
					const cause = nativeInputCause(message, messages.slice(0, messages.indexOf(message)));
					if (cause === "neutral") continue;
					if (id && seenInputs.has(id)) continue;
					if (id) seenInputs.add(id);
					if (cause === "learner" && id) learner = true;
					else automatic = true; // missing/unrecognized identity never grants foreground
				}
				if (automatic) opts.callPurpose.background = true;
				else if (learner) opts.callPurpose.background = false;
			}
			opts.requestCycle?.prepare(request);
			try { opts.validateContext?.(request.context.messages); }
			catch (error) {
				opts.requestCycle?.rejectLocalRequest();
				throw error;
			}
		},
	});
	questionLedger?.bind(agent);
	if (opts.onUsage) {
		agent.subscribe((event: AgentEvent) => {
			if (event.type === "message_end" && event.message.role === "assistant" && "usage" in event.message) {
				// A cancelled call is not a billed step (partial/estimated
				// usage on an aborted message is not money spent).
				if (event.message.stopReason === "aborted" || !usageWasAdmitted(event.message.usage) || (opts.requestCycle && !opts.requestCycle.acceptsUsage(event.message))) return;
				opts.onUsage!(event.message.usage);
			}
		});
	}
	return agent;
}

/**
 * The PROBER (agent A): the quizzing tool (quiz, or explain under free
 * recall — no nodeId either way) + ask + probe_done, lean on
 * probing doctrine. Its whole job is bracketing the learner's edge and
 * concluding with the assessment (probe_done) — which also queues the
 * handoff wake (see tools/probe.ts) and is the transcript seam the
 * handler keys teacher construction on.
 */
export function createProberAgent(ctx: ProberToolContext, opts: AgentBuildOptions = {}) {
	// Fork (docs/performance.md): the global mastery digest is the turn's
	// tutor state, never part of the system prompt.
	const withState = opts.tutorState !== undefined ? opts : { ...opts, tutorState: opts.masteryNote };
	return baseAgentOptions("prober", withState, Object.values(createProberTools(ctx, opts.toolToggles)), undefined, undefined, sessionNoteOf(ctx));
}

/** Fork (docs/session-titles.md): the title note for a registry that carries
 *  rename_session, read from the record when the turn's agent is built. The
 *  read is defensive: tests construct agents over partial contexts. */
function sessionNoteOf(ctx: { chatId?: string; chatStore?: Pick<ChatStore, "getChat"> } | undefined): string | undefined {
	if (!ctx?.chatId || typeof ctx.chatStore?.getChat !== "function") return undefined;
	const record = ctx.chatStore.getChat(ctx.chatId);
	return record ? sessionTitleContextNote(record) : undefined;
}

/**
 * The TEACHER (agent B): enters at planning (the probe is already
 * concluded — its assessment is in the transcript), owns plan_init and the
 * full toolset (teach questions with validated nodeId, the map, research,
 * demos).
 */
export function createTeacherAgent(
	// Optional so tests can construct a bare mock-driven agent (no storage
	// wiring): without ctx the tools fall back to the validation-free
	// question set. The handler ALWAYS passes ctx (the composition root).
	ctx?: TeacherToolContext,
	opts: AgentBuildOptions = {},
) {
	const tools = opts.tools ?? (ctx ? createTeacherTools(ctx, opts.toolToggles) : bareQuestionTools());
	const withState = opts.tutorState !== undefined || opts.tools !== undefined
		? opts
		: { ...opts, tutorState: teacherTutorState(ctx, opts.masteryNote, opts.pedagogicalSupervisor ? pedagogicalSupervisorNote(opts.pedagogicalSupervisor) : undefined) };
	// Fork: Anki cards (docs/anki.md).
	return baseAgentOptions("teacher", withState, withExtraTools(tools, opts), ctx
		? (nodeId) => {
			const record = ctx.chatStore.getChat(ctx.chatId);
			if (record?.tree?.nodes.some((node) => node.id === nodeId)) return true;
			return record?.atlas ? atlasNodeIndex(record.atlas).has(nodeId) : false;
		}
		: undefined, undefined, opts.tools === undefined ? teacherSessionNote(ctx) : undefined);
}

/** Fork (docs/reading-flow.md, docs/session-titles.md): the teacher's
 *  system prompt tail — `<teaching_pace>`, then the title note (last). Both
 *  change only when the learner changes them, so the prompt stays stable
 *  turn after turn (docs/performance.md). */
function teacherSessionNote(ctx: TeacherToolContext | undefined): string | undefined {
	const title = sessionNoteOf(ctx);
	if (!ctx?.chatId || typeof ctx.chatStore?.getChat !== "function") return title;
	return [teachingPaceContextNote(ctx.chatId), ...(title ? [title] : [])].join("\n\n---\n\n");
}

/** Fork (docs/atlas.md, docs/questions-and-mastery.md, docs/performance.md,
 *  docs/rigor.md): the teacher's live tutor state — the compaction-proof
 *  `<course_atlas>` and `<learner_mastery>` notes, then the supervisor's
 *  `<pedagogical_supervisor>` directive, which change from turn to turn. */
export function teacherTutorState(
	ctx: Pick<TeacherToolContext, "chatId" | "chatStore"> | undefined,
	masteryNote?: string,
	supervisorNote?: string,
): string | undefined {
	const record = ctx?.chatId && typeof ctx.chatStore?.getChat === "function" ? ctx.chatStore.getChat(ctx.chatId) : null;
	const atlasNote = record ? atlasContextNote(record) : undefined;
	// Fork, Wave 2 (docs/deep-rigor.md, KST): the probe's frontier map —
	// whole before the first plan, then only what it left unverified (L2).
	const kstNote = record ? kstFrontierNote(kstFrontierOfMessages(record.messages), Boolean(record.tree || record.atlas)) : undefined;
	return [atlasNote, kstNote, masteryNote, supervisorNote].filter(Boolean).join("\n\n") || undefined;
}

/** The bare teach question set (tests, bare agents): quiz with the shared
 *  authoring refinement (quizInputProblems, run in execute — returns an
 *  invalidInputResult isError result the model retries on, pi 1.0
 *  convention) but NO per-session nodeId check (no record to read),
 *  plus ask. */
export function bareQuestionTools(): Record<string, AgentTool<any>> {
	// A typed const (not an inline literal): the specific AgentTool typing
	// gives execute its precise Static input; heterogeneous records take
	// AgentTool<any>, whose loose Static would smudge it to unknown.
	const quiz: AgentTool<typeof quizInputObject> = {
		name: "quiz",
		label: "quiz",
		description: "Ask the learner a graded question.",
		parameters: quizInputObject,
		executionMode: "sequential",
		execute: async (_toolCallId, input) => {
			const problems = [...quizInputProblems(input), ...quizOptionExplanationProblems(input.options)];
			if (problems.length > 0) return invalidInputResult("quiz", problems);
			return questionResult();
		},
	};
	// healToolRecord (owner, 2026-10-09 — the whitehead generalization):
	// the bare quiz carried NO prepareArguments at all — not even the
	// options-unwrap; now it gets the full standard heal like every tool.
	return healToolRecord({
		quiz,
		ask_user_question: askUserQuestionTool,
	});
}

/**
 * The PRACTITIONER (practice sessions, owner design 2026-10-04): built
 * from turn 1 of a kind:"practice" session — no prober→teacher split,
 * no plan tools, no question tools. Its registry is problem + conclude
 * alongside file, image-display, research/PDF and gated graph-reader tools
 * (tools/practice.ts); the doctrine prompt (prompts/practice/) carries the
 * method. A successful problem pose ends
 * the run, natively for a problem-only batch and via the shared stop hook
 * for a mixed batch (including caller-injected legacy output tools).
 * Practice uses ordinary final prose, not the explicit output tool.
 */
export function createPracticeAgent(ctx: PracticeToolContext, opts: AgentBuildOptions = {}) {
	// Explicit test registries bypass all builtin construction and contributions.
	// Fork: Anki cards (docs/anki.md) ride on top of either registry.
	if (opts.tools !== undefined) return baseAgentOptions("practice", opts, withExtraTools(opts.tools, opts));
	const gate = createPracticeGate(ctx);
	const titleNote = sessionNoteOf(ctx);
	// Fork (docs/performance.md): the mastery digest rides the tutor state;
	// the system prompt keeps only the title note.
	const withState = opts.tutorState !== undefined ? opts : { ...opts, tutorState: opts.masteryNote };
	return baseAgentOptions("practice", withState, withExtraTools(practiceTools(ctx, gate), opts), undefined, { gate, graphNodes: ctx.graphNodes }, titleNote);
}

// Fork: Anki cards (docs/anki.md).
/** A registry with `opts.extraTools` on top, healed like the builtins. */
function withExtraTools(tools: Record<string, AgentTool<any>>, opts: AgentBuildOptions): AgentTool<any>[] {
	return Object.values({ ...tools, ...healToolRecord(opts.extraTools ?? {}) });
}

export type ProberAgent = ReturnType<typeof createProberAgent>;
export type TeacherAgent = ReturnType<typeof createTeacherAgent>;
export type PracticeAgent = ReturnType<typeof createPracticeAgent>;
export type TeachingAgent = ProberAgent | TeacherAgent | PracticeAgent;

