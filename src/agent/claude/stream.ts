/** The stream function for Claude models served through Claude Code.
 *
 * pi's agent loop asks for one assistant response per call and runs tools
 * itself; Claude Code runs a whole conversation and calls tools over MCP.
 * The bridge keeps one live Claude Code session per conversation: each call
 * delivers what is new since the last one (the learner's message, or the
 * results of the calls Claude is waiting on) and streams Claude's next
 * response back as pi events, ending at the first tool call. */
import type { Api, AssistantMessage, AssistantMessageEvent, Model, SimpleStreamOptions, StreamFunction, TextContent, ThinkingContent, ToolCall, ToolResultMessage, TranscriptContext, UserMessage } from "@earendil-works/pi-ai";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import type { EffortLevel, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { CLAUDE_LABEL } from "../../core/contracts/claude.ts";
import { SEND_TO_USER_TOOL, type LhMessage } from "../../core/native-messages.ts";
import { markRejectedSendToUser, type SendToUserRejection } from "../claude-code/rejected-output.ts";
import { markUnadmittedUsage, type NoDispatchKind, type SubscriptionDispatchLifecycle } from "../subscription-request-cycle.ts";
import { claudeModelValue } from "./catalog.ts";
import {
	claudeAbortController, claudeAdmissionScope, claudeBackgroundAllowed, claudeCodeExecutable,
	claudeStatus, ensureClaudeStatus, recordClaudeRateLimit, rememberClaudeContextWindow,
} from "./connection.ts";
import { claudeCodeEnv } from "./environment.ts";
import { dropSession, findLive, findRecord, openSession, rememberSession, TOOL_PREFIX, type LiveSession, type SessionConfig } from "./session.ts";
import { attachedUserContent, conversation, deltaAfterKnown, fingerprint, pausedResultsBlocks, replayBlocks, requestShape, stableFingerprints, toolResultContent, userBlocks, type ContentBlock, type ConversationMessage } from "./transcript.ts";

type ErrorKind = "missing" | "signed-out" | "background" | "limit" | "auth" | "cancelled" | "failed";
class BridgeError extends Error {
	constructor(readonly kind: ErrorKind, message: string) { super(message); }
}

const NO_FALLBACK = " No API-key fallback was used.";
export function claudeError(kind: ErrorKind | string, detail = ""): string {
	switch (kind) {
		case "missing": return `Claude Code is not installed on this computer. Install it, sign in, then select Check again in Providers → ${CLAUDE_LABEL}.${NO_FALLBACK}`;
		case "signed-out": return `Claude Code is not signed in. Open Providers → ${CLAUDE_LABEL} and select Sign in.${NO_FALLBACK}`;
		case "background": return `${CLAUDE_LABEL} background use is off in this app. Enable it in Providers to run this work.${NO_FALLBACK}`;
		case "limit": return `${CLAUDE_LABEL} plan usage limit reached${detail}. Try again after it resets, or choose another model.${NO_FALLBACK}`;
		case "auth": return `Claude Code's sign-in is no longer valid. Open Providers → ${CLAUDE_LABEL} and sign in again.${NO_FALLBACK}`;
		case "cancelled": return `${CLAUDE_LABEL} request cancelled.${NO_FALLBACK}`;
		default: return `${CLAUDE_LABEL} request failed${detail ? `: ${detail}` : ""}. Retry, or check Claude Code in Providers.${NO_FALLBACK}`;
	}
}

/** Why the model refused, as Claude Code reports it (stop_details on the
 * API response, or the api_refusal_* fields of a refusal notice). */
interface RefusalDetails { category?: string; explanation?: string }

const REFUSAL_MESSAGE = "The model refused to complete the request";
const NOT_STREAMED_MESSAGE = "Claude Code finished without streaming its response";

function refusalDetails(category: unknown, explanation: unknown): RefusalDetails | undefined {
	const cat = typeof category === "string" ? category.trim() : "";
	const why = typeof explanation === "string" ? explanation.trim() : "";
	if (!cat && !why) return undefined;
	return { ...(cat ? { category: cat } : {}), ...(why ? { explanation: why } : {}) };
}

function stopDetails(raw: unknown): RefusalDetails | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const details = raw as { category?: unknown; explanation?: unknown };
	return refusalDetails(details.category, details.explanation);
}

/** "The model refused to complete the request (category): explanation". */
function formatRefusal(details: RefusalDetails | undefined): string {
	const label = details?.category ? `${REFUSAL_MESSAGE} (${details.category})` : REFUSAL_MESSAGE;
	return details?.explanation ? `${label}: ${details.explanation}` : label;
}

function emptyMessage(model: Model<Api>): AssistantMessage {
	return {
		role: "assistant", api: model.api, provider: model.provider, model: model.id, content: [], stopReason: "stop", timestamp: Date.now(),
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
	};
}

export function claudeStream(background: () => boolean, lifecycle?: SubscriptionDispatchLifecycle): StreamFunction<Api, SimpleStreamOptions> {
	return (model, context, options) => {
		const output = new AssistantMessageEventStream();
		void runTurn(model, context, options, background(), lifecycle, output);
		return output;
	};
}

function effortFor(model: Model<Api>, reasoning: string | undefined): { effort?: EffortLevel; thinkingOff: boolean } {
	if (!reasoning) return { thinkingOff: model.thinkingLevelMap?.off === "off" };
	const mapped = model.thinkingLevelMap?.[reasoning as keyof NonNullable<Model<Api>["thinkingLevelMap"]>];
	// "default": thinking on, for models without effort levels.
	return { effort: (typeof mapped === "string" && mapped !== "off" && mapped !== "default" ? mapped : undefined) as EffortLevel | undefined, thinkingOff: false };
}

async function runTurn(model: Model<Api>, context: TranscriptContext, options: SimpleStreamOptions | undefined, purpose: boolean, lifecycle: SubscriptionDispatchLifecycle | undefined, output: AssistantMessageEventStream): Promise<void> {
	const { controller, release } = claudeAbortController(purpose);
	const signal = options?.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
	const message = emptyMessage(model);
	const progress = { started: false };
	let dispatched = false;
	let session: LiveSession | undefined;
	try {
		const status = await ensureClaudeStatus();
		if (status.state === "missing") throw new BridgeError("missing", "missing");
		if (!status.connected) throw new BridgeError("signed-out", "signed out");
		if (purpose && !claudeBackgroundAllowed()) throw new BridgeError("background", "background");
		const executable = claudeCodeExecutable();
		if (!executable) throw new BridgeError("missing", "missing");
		const scope = claudeAdmissionScope(model.id);
		lifecycle?.captured(scope);
		if (signal.aborted) throw new BridgeError("cancelled", "cancelled");

		const shape = requestShape(context.messages);
		const messages = conversation(context.messages);
		// The tutor state is left out: each run rebuilds it at a new place.
		const fingerprints = stableFingerprints(messages);
		const config: SessionConfig = {
			executable, env: claudeCodeEnv(), model: claudeModelValue(model.id), ...effortFor(model, options?.reasoning),
			systemPrompt: shape.systemPrompt, systemKey: shape.systemKey, tools: shape.tools, toolsKey: shape.toolsKey,
			persist: shape.tools.length > 0, tag: options?.sessionId,
		};
		const plan = await prepare(messages, fingerprints, config);
		session = plan.session;
		lifecycle?.beforeDispatch(scope);
		dispatched = true;
		plan.deliver();
		session.known = fingerprints;
		session.lastUsed = Date.now();
		await consume(session, message, output, signal, config.model, progress);
		// The agent loop appends this response to the transcript as-is.
		session.known = [...fingerprints, fingerprint(message)];
		session.busy = false;
		session.lastUsed = Date.now();
		rememberSession(session);
	} catch (error) {
		const kind: ErrorKind = signal.aborted ? (controller.signal.reason === "background" ? "background" : "cancelled") : error instanceof BridgeError ? error.kind : "failed";
		// The Claude transcript may now hold a partial turn: never resume it.
		if (session) void dropSession(session, true);
		if (!dispatched) {
			markUnadmittedUsage(message.usage);
			const denial: NoDispatchKind = kind === "cancelled" ? "all" : kind === "background" ? "background" : "other";
			try { lifecycle?.noDispatch(denial); } catch { /* the cycle already settled */ }
		}
		const detail = error instanceof BridgeError ? (error.kind === "failed" || error.kind === "limit" ? error.message : "") : error instanceof Error ? error.message : "";
		const failed: AssistantMessage = { ...message, stopReason: signal.aborted ? "aborted" : "error", errorMessage: claudeError(kind, kind === "failed" || kind === "limit" ? detail : "") };
		if (!progress.started) output.push({ type: "start", partial: failed });
		output.push({ type: "error", reason: failed.stopReason as "error" | "aborted", error: failed });
	} finally {
		release();
		output.end();
	}
}

interface Plan { session: LiveSession; deliver: () => void }

/** Splits the new messages into the leading tool results and what follows. */
function splitDelta(delta: readonly ConversationMessage[]): { results: ToolResultMessage[]; users: UserMessage[]; clean: boolean } {
	const results: ToolResultMessage[] = [], users: UserMessage[] = [];
	let clean = true;
	for (const message of delta) {
		if (message.role === "toolResult" && users.length === 0) results.push(message);
		else if (message.role === "user") users.push(message);
		else clean = false;
	}
	return { results, users, clean };
}

/** Finds or opens the session for this conversation and prepares what to send. */
async function prepare(messages: ConversationMessage[], fingerprints: string[], config: SessionConfig): Promise<Plan> {
	const live = findLive(fingerprints, config.tag);
	if (live) {
		const plan = await continueLive(live, deltaAfterKnown(live.known, messages), config);
		if (plan) return plan;
		await dropSession(live, true);
	}
	const record = findRecord(fingerprints, config.tag);
	if (record) {
		const delta = deltaAfterKnown(record.known, messages);
		const { results, users, clean } = splitDelta(delta);
		const covered = record.awaiting.every((id) => results.some((result) => result.toolCallId === id)) && results.every((result) => record.awaiting.includes(result.toolCallId));
		if (clean && covered && (results.length > 0 || users.length > 0)) {
			const session = await openSession({ ...config, resume: record.sessionId });
			session.busy = true;
			const content: ContentBlock[] = results.length ? pausedResultsBlocks(results, users, TOOL_PREFIX) : users.flatMap(userBlocks);
			return { session, deliver: () => session.send(content) };
		}
	}
	const session = await openSession({ ...config, resume: undefined });
	session.busy = true;
	let lastAssistant = -1;
	messages.forEach((message, index) => { if (message.role === "assistant") lastAssistant = index; });
	const content = replayBlocks(messages.slice(0, lastAssistant + 1), messages.slice(lastAssistant + 1), TOOL_PREFIX);
	return { session, deliver: () => session.send(content) };
}

/** Continues a live session, or returns undefined when the new messages do
 * not fit what it is waiting for. */
async function continueLive(session: LiveSession, delta: ConversationMessage[], config: SessionConfig): Promise<Plan | undefined> {
	const { results, users, clean } = splitDelta(delta);
	if (!clean) return undefined;
	const awaiting = [...session.awaiting];
	if (awaiting.length) {
		const ids = new Set(results.map((result) => result.toolCallId));
		if (awaiting.some((id) => !ids.has(id)) || results.some((result) => !session.awaiting.has(result.toolCallId))) return undefined;
	} else if (results.length || !users.length) return undefined;

	const optionsChanged = config.systemKey !== session.config.systemKey || config.effort !== session.config.effort || config.thinkingOff !== session.config.thinkingOff;
	if (optionsChanged) {
		// The prompt is fixed for a running process: resume the same Claude
		// session with the new options. Open calls become paused results.
		const known = session.known;
		session.busy = true; // nobody else may pick it while it restarts
		await dropSession(session);
		const next = await openSession({ ...config, resume: session.sessionId });
		next.known = known;
		next.busy = true;
		const content: ContentBlock[] = results.length ? pausedResultsBlocks(results, users, TOOL_PREFIX) : users.flatMap(userBlocks);
		return { session: next, deliver: () => next.send(content) };
	}
	session.busy = true;
	if (config.toolsKey !== session.config.toolsKey) session.setTools(config.tools, config.toolsKey);
	try { await session.setModel(config.model); } catch { session.busy = false; return undefined; }
	return {
		session,
		deliver: () => {
			if (!results.length) { session.send(users.flatMap(userBlocks)); return; }
			results.forEach((result, index) => {
				const extra = index === results.length - 1 ? attachedUserContent(users) : [];
				session.answer(result.toolCallId, [...toolResultContent(result), ...extra], result.isError);
			});
		},
	};
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
	if (signal.aborted) return Promise.reject(new BridgeError("cancelled", "cancelled"));
	return new Promise((resolve, reject) => {
		const onAbort = () => reject(new BridgeError("cancelled", "cancelled"));
		signal.addEventListener("abort", onAbort, { once: true });
		promise.then((value) => { signal.removeEventListener("abort", onAbort); resolve(value); }, (error) => { signal.removeEventListener("abort", onAbort); reject(error); });
	});
}

type StreamMessage = Extract<SDKMessage, { type: "stream_event" }>;
type StreamEvent = StreamMessage["event"];
type Usage = AssistantMessage["usage"];

function snapshotUsage(usage: Usage): Usage {
	return { ...usage, cost: { ...usage.cost } };
}

function restoreUsage(usage: Usage, snapshot: Usage): void {
	for (const key of Object.keys(usage)) if (!(key in snapshot)) delete (usage as unknown as Record<string, unknown>)[key];
	Object.assign(usage, snapshotUsage(snapshot));
}

/** Streams Claude's next response into pi events, up to its first tool call
 * or the end of its turn. */
async function consume(session: LiveSession, message: AssistantMessage, output: AssistantMessageEventStream, signal: AbortSignal, modelValue: string, progress: { started: boolean }): Promise<void> {
	const push = (event: AssistantMessageEvent) => output.push(event);
	const start = () => { if (!progress.started) { progress.started = true; push({ type: "start", partial: message }); } };
	/** Anthropic block index → pi content index, per API message. */
	let blocks = new Map<number, number>();
	const json = new Map<number, string>();
	let stopReason: string | null = null;
	let lastError: string | undefined;
	const usage = message.usage;
	const usageBase = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, reasoning: 0 };
	/** The current API request alone. One response can span several requests
	 * (Claude Code answers a call it rejected and the model retries): `usage`
	 * sums them for accounting, while `contextTokens` carries only the last
	 * one — the context the model actually held, which compaction and the
	 * context meter read (docs/compaction-accounting.md). */
	const request = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
	const measured = message as AssistantMessage & Pick<LhMessage, "contextTokens">;
	const settleUsage = () => {
		usage.totalTokens = usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
		measured.contextTokens = request.input + request.output + request.cacheRead + request.cacheWrite;
	};
	/** This response's learner-facing output that Claude Code rejected itself
	 * (a bare `send_to_user`, or one with invalid input); the narration guard
	 * holds a question from the same response until it is resent. */
	let rejectedSendToUser: SendToUserRejection | undefined;
	let refusal: RefusalDetails | undefined;
	/** The assistant message or a no-fallback notice said the model refused. */
	let refused = false;
	/** Where the current API message began, so an attempt Claude Code abandons
	 * (and retries whole) can be rolled back. */
	let attempt: {
		content: number; usage: Usage; request: typeof request; contextTokens: number | undefined;
		stopReason: string | null; rejectedSendToUser: SendToUserRejection | undefined; calls: string[];
	} | undefined;
	/** A message_start was seen and its message_delta was not. */
	let streaming = false;
	/** The last attempt was rolled back and its retry has not started yet. */
	let abandoned = false;

	const rollback = () => {
		if (!attempt) return;
		message.content.splice(attempt.content);
		blocks = new Map();
		json.clear();
		restoreUsage(usage, attempt.usage);
		Object.assign(request, attempt.request);
		if (attempt.contextTokens === undefined) delete measured.contextTokens;
		else measured.contextTokens = attempt.contextTokens;
		stopReason = attempt.stopReason;
		rejectedSendToUser = attempt.rejectedSendToUser;
		refusal = undefined;
		refused = false;
		for (const id of attempt.calls) session.forgetCall(id);
		attempt = undefined;
		streaming = false;
		abandoned = true;
	};

	const handle = (event: StreamEvent): "toolUse" | undefined => {
		switch (event.type) {
			case "message_start": {
				// A new message before the last one's message_delta: Claude Code
				// dropped that attempt and is retrying it.
				if (streaming) rollback();
				start();
				attempt = {
					content: message.content.length, usage: snapshotUsage(usage), request: { ...request }, contextTokens: measured.contextTokens,
					stopReason, rejectedSendToUser, calls: [],
				};
				streaming = true;
				abandoned = false;
				refusal = undefined;
				refused = false;
				blocks = new Map();
				message.responseId = event.message.id;
				message.responseModel = event.message.model;
				const u = event.message.usage as unknown as Record<string, number | Record<string, number> | undefined>;
				usageBase.input = usage.input; usageBase.cacheRead = usage.cacheRead; usageBase.cacheWrite = usage.cacheWrite; usageBase.output = usage.output;
				usage.input = usageBase.input + Number(u.input_tokens ?? 0);
				usage.cacheRead = usageBase.cacheRead + Number(u.cache_read_input_tokens ?? 0);
				usage.cacheWrite = usageBase.cacheWrite + Number(u.cache_creation_input_tokens ?? 0);
				request.input = Number(u.input_tokens ?? 0);
				request.cacheRead = Number(u.cache_read_input_tokens ?? 0);
				request.cacheWrite = Number(u.cache_creation_input_tokens ?? 0);
				request.output = 0;
				const creation = u.cache_creation as Record<string, number> | undefined;
				if (creation && typeof creation.ephemeral_1h_input_tokens === "number") usage.cacheWrite1h = (usage.cacheWrite1h ?? 0) + creation.ephemeral_1h_input_tokens;
				settleUsage();
				return;
			}
			case "content_block_start": {
				start();
				const block = event.content_block as { type: string; id?: string; name?: string; data?: string; text?: string; thinking?: string };
				if (block.type === "text") {
					// The block can open with text already in it.
					const initial = typeof block.text === "string" ? block.text : "";
					const index = message.content.push({ type: "text", text: initial }) - 1;
					blocks.set(event.index, index);
					push({ type: "text_start", contentIndex: index, partial: message });
					if (initial) push({ type: "text_delta", contentIndex: index, delta: initial, partial: message });
				} else if (block.type === "thinking") {
					const initial = typeof block.thinking === "string" ? block.thinking : "";
					const index = message.content.push({ type: "thinking", thinking: initial }) - 1;
					blocks.set(event.index, index);
					push({ type: "thinking_start", contentIndex: index, partial: message });
					if (initial) push({ type: "thinking_delta", contentIndex: index, delta: initial, partial: message });
				} else if (block.type === "redacted_thinking") {
					const index = message.content.push({ type: "thinking", thinking: "", redacted: true, thinkingSignature: block.data }) - 1;
					push({ type: "thinking_start", contentIndex: index, partial: message });
					push({ type: "thinking_end", contentIndex: index, content: "", partial: message });
				} else if (block.type === "tool_use" && block.name?.startsWith(TOOL_PREFIX) && block.id) {
					blocks.set(event.index, message.content.push({ type: "toolCall", id: block.id, name: block.name.slice(TOOL_PREFIX.length), arguments: {} }) - 1);
					json.set(event.index, "");
					push({ type: "toolcall_start", contentIndex: blocks.get(event.index)!, partial: message });
				} else if (block.type === "tool_use" && block.name === SEND_TO_USER_TOOL) {
					// The session has no tool by its bare name: Claude Code answers
					// the call with an error itself and the model resends it.
					rejectedSendToUser = "bare-name";
				}
				return;
			}
			case "content_block_delta": {
				const index = blocks.get(event.index);
				if (index === undefined) return;
				const delta = event.delta as { type: string; text?: string; thinking?: string; signature?: string; partial_json?: string };
				const target = message.content[index]!;
				if (delta.type === "text_delta" && target.type === "text") { target.text += delta.text ?? ""; push({ type: "text_delta", contentIndex: index, delta: delta.text ?? "", partial: message }); }
				else if (delta.type === "thinking_delta" && target.type === "thinking") { target.thinking += delta.thinking ?? ""; push({ type: "thinking_delta", contentIndex: index, delta: delta.thinking ?? "", partial: message }); }
				else if (delta.type === "signature_delta" && target.type === "thinking") target.thinkingSignature = delta.signature;
				else if (delta.type === "input_json_delta" && target.type === "toolCall") { json.set(event.index, (json.get(event.index) ?? "") + (delta.partial_json ?? "")); push({ type: "toolcall_delta", contentIndex: index, delta: delta.partial_json ?? "", partial: message }); }
				return;
			}
			case "content_block_stop": {
				const index = blocks.get(event.index);
				if (index === undefined) return;
				const target = message.content[index]!;
				if (target.type === "text") push({ type: "text_end", contentIndex: index, content: (target as TextContent).text, partial: message });
				else if (target.type === "thinking") push({ type: "thinking_end", contentIndex: index, content: (target as ThinkingContent).thinking, partial: message });
				else if (target.type === "toolCall") {
					const call = target as ToolCall;
					const text = json.get(event.index) ?? "";
					let parsed: unknown;
					try { parsed = text.trim() ? JSON.parse(text) : {}; } catch { parsed = undefined; }
					if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
						// Claude Code rejects this input itself, without calling the
						// MCP tool, and lets the model retry. Publishing the call
						// would leave the session waiting on a result nobody asks for.
						message.content.splice(index, 1);
						blocks.delete(event.index);
						for (const [key, value] of blocks) if (value > index) blocks.set(key, value - 1);
						if (call.name === SEND_TO_USER_TOOL) rejectedSendToUser ??= "invalid-json";
						return;
					}
					call.arguments = parsed as ToolCall["arguments"];
					session.noteCall(call.id, call.name, call.arguments);
					attempt?.calls.push(call.id);
					push({ type: "toolcall_end", contentIndex: index, toolCall: call, partial: message });
				}
				return;
			}
			case "message_delta": {
				streaming = false;
				const delta = event.delta as { stop_reason?: string | null; stop_details?: unknown };
				stopReason = delta.stop_reason ?? stopReason;
				const details = stopDetails(delta.stop_details);
				if (details) refusal = { ...refusal, ...details };
				const u = event.usage as unknown as Record<string, number | Record<string, number> | undefined>;
				if (typeof u.output_tokens === "number") { usage.output = usageBase.output + u.output_tokens; request.output = u.output_tokens; }
				const outputDetails = u.output_tokens_details as Record<string, number> | undefined;
				if (typeof outputDetails?.thinking_tokens === "number") usage.reasoning = (usage.reasoning ?? 0) + outputDetails.thinking_tokens;
				settleUsage();
				return;
			}
			case "message_stop": {
				streaming = false;
				// Only calls that reached the content end the response; a message
				// whose calls Claude Code rejected itself is followed by its retry.
				if (stopReason === "tool_use" && message.content.some((block) => block.type === "toolCall")) return "toolUse";
				return;
			}
		}
		return undefined;
	};

	for (;;) {
		const next = await abortable(session.events.next(), signal);
		if (next.done) {
			const tail = session.stderrTail.trim().split("\n").filter(Boolean).at(-1);
			throw new BridgeError("failed", session.failure ?? tail ?? "Claude Code stopped unexpectedly");
		}
		const event = next.value;
		if (event.type === "stream_event") {
			if (event.parent_tool_use_id) continue;
			// Claude Code closes a stream it is about to retry with a synthetic
			// message_stop that carries the blocks it abandoned.
			if (event.event.type === "message_stop" && (event as StreamMessage & { abandoned_blocks?: unknown }).abandoned_blocks) {
				rollback();
				continue;
			}
			if (handle(event.event) === "toolUse") {
				message.stopReason = "toolUse";
				if (rejectedSendToUser) markRejectedSendToUser(message, rejectedSendToUser);
				push({ type: "done", reason: "toolUse", message });
				return;
			}
		} else if (event.type === "assistant") {
			if (event.error) lastError = event.error;
			const reply = event.message as { stop_reason?: string | null; stop_details?: unknown } | undefined;
			if (reply?.stop_reason === "refusal") {
				refused = true;
				const details = stopDetails(reply.stop_details);
				if (details) refusal = { ...refusal, ...details };
			}
		} else if (event.type === "system" && event.subtype === "model_refusal_no_fallback") {
			refused = true;
			const details = refusalDetails(event.api_refusal_category, event.api_refusal_explanation);
			if (details) refusal = { ...refusal, ...details };
		} else if (event.type === "rate_limit_event") {
			recordClaudeRateLimit(event.rate_limit_info);
		} else if (event.type === "result") {
			for (const usageEntry of Object.values(event.modelUsage ?? {})) rememberClaudeContextWindow(modelValue, usageEntry.contextWindow);
			// A refusal is never an empty finished response.
			if (refused || stopReason === "refusal") throw new BridgeError("failed", formatRefusal(refusal));
			if (event.subtype === "success" && !event.is_error) {
				// The retry of an abandoned attempt never streamed: Claude Code
				// answered without streaming, which this bridge does not read.
				if (abandoned) throw new BridgeError("failed", NOT_STREAMED_MESSAGE);
				start();
				message.stopReason = stopReason === "max_tokens" ? "length" : "stop";
				push({ type: "done", reason: message.stopReason as "stop" | "length", message });
				return;
			}
			throw resultError(lastError, event);
		}
	}
}

function resultError(assistantError: string | undefined, result: Extract<SDKMessage, { type: "result" }>): BridgeError {
	const text = "errors" in result && Array.isArray(result.errors) ? result.errors.join("; ") : "result" in result ? String(result.result ?? "") : "";
	if (assistantError === "rate_limit" || /usage limit|rate.?limit/i.test(text)) {
		const reset = claudeStatus().usage.find((window) => window.status === "rejected")?.resetsAt;
		return new BridgeError("limit", reset ? ` (resets ${new Date(reset).toLocaleString()})` : "");
	}
	if (assistantError === "authentication_failed" || assistantError === "oauth_org_not_allowed" || /not logged in|authenticat|\/login/i.test(text)) return new BridgeError("auth", "auth");
	return new BridgeError("failed", (text || assistantError || "unknown error").slice(0, 300));
}
