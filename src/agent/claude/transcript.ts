/** Transcript helpers for the Claude Code bridge: message identity,
 * conversions to Claude Code (Anthropic content blocks) and MCP tool results,
 * and the text replay used when a conversation cannot continue live. */
import { createHash } from "node:crypto";
import { getCurrentSystemPrompt, getCurrentTools, toToolDeclaration, type ImageContent, type Message, type TextContent, type Tool, type ToolResultMessage, type UserMessage } from "@earendil-works/pi-ai";
import { isTutorStateMessage } from "../../core/tutor-state.ts";

export type ConversationMessage = Exclude<Message, { role: "system" }>;
export type ContentBlock =
	| { type: "text"; text: string }
	| { type: "image"; source: { type: "base64"; media_type: string; data: string } };
export type McpContent = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

function hash(value: string): string { return createHash("sha256").update(value).digest("base64url").slice(0, 16); }

/** The prompt and tools in effect after replaying every system message. */
export function requestShape(messages: readonly Message[]): { systemPrompt: string; tools: Tool[]; systemKey: string; toolsKey: string } {
	const systemPrompt = getCurrentSystemPrompt(messages);
	const tools = getCurrentTools(messages).map(toToolDeclaration);
	return { systemPrompt, tools, systemKey: hash(systemPrompt), toolsKey: hash(JSON.stringify(tools)) };
}

/** System messages are request chrome: the agent re-seeds the leading one on
 * every run, so they are compared through requestShape, not here. */
export function conversation(messages: readonly Message[]): ConversationMessage[] {
	return messages.filter((message): message is ConversationMessage => message.role !== "system");
}

/** Identity of a message across agent runs. Timestamps come from the chat
 * record, so they are stable. A tool result is identified by its call alone:
 * a question's placeholder result is later replaced by the learner's answer. */
export function fingerprint(message: ConversationMessage): string {
	switch (message.role) {
		case "user": return `u:${message.timestamp}:${hash(JSON.stringify(message.content))}`;
		case "assistant": return `a:${message.timestamp}:${message.content.filter((block) => block.type === "toolCall").map((block) => block.id).join(",")}`;
		case "toolResult": return `t:${message.toolCallId}`;
	}
}

/** The identities a live session is matched on. The turn's tutor state
 * (core/tutor-state.ts) is left out: each run rebuilds it after its own
 * starting transcript and never saves it, so the next run's history no
 * longer holds it where the session saw it. */
export function stableFingerprints(messages: readonly ConversationMessage[]): string[] {
	return messages.filter((message) => !isTutorStateMessage(message)).map(fingerprint);
}

/** The messages after the last of the `known` ones, which must be a prefix
 * of `stableFingerprints(messages)`. Tutor-state blocks inside that prefix
 * were already delivered (or belong to an earlier run) and are skipped; one
 * after it is new and comes with the delta. */
export function deltaAfterKnown(known: readonly string[], messages: readonly ConversationMessage[]): ConversationMessage[] {
	if (known.length === 0) return [...messages];
	let seen = 0;
	for (let index = 0; index < messages.length; index++) {
		if (isTutorStateMessage(messages[index])) continue;
		if (++seen === known.length) return messages.slice(index + 1);
	}
	return [];
}

function blocks(content: string | readonly (TextContent | ImageContent)[]): ContentBlock[] {
	if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
	return content.flatMap((part): ContentBlock[] => part.type === "text"
		? (part.text ? [{ type: "text", text: part.text }] : [])
		: [{ type: "image", source: { type: "base64", media_type: part.mimeType, data: part.data } }]);
}

export function userBlocks(message: UserMessage): ContentBlock[] { return blocks(message.content); }

export function toMcp(block: ContentBlock): McpContent {
	return block.type === "text" ? block : { type: "image", data: block.source.data, mimeType: block.source.media_type };
}

export function toolResultContent(message: ToolResultMessage): McpContent[] {
	const content = blocks(message.content).map(toMcp);
	return content.length ? content : [{ type: "text", text: message.isError ? "The tool failed without a message." : "(no output)" }];
}

/** Text shown with the user messages that arrive together with tool results
 * (steering notes, rendered images), inside the last result. */
export function attachedUserContent(messages: readonly UserMessage[]): McpContent[] {
	return messages.flatMap((message) => [{ type: "text" as const, text: "<user_message>" }, ...blocks(message.content).map(toMcp), { type: "text" as const, text: "</user_message>" }]);
}

const REPLAY_HEADER = "This session continues an earlier conversation that could not be restored as live turns. It is reproduced below, oldest first; you were the assistant. The tool calls shown already ran and their results follow them. Do not repeat them, and never write tool calls as text or XML tags: invoke tools normally.";

/** Stands in for an image of the earlier conversation. The prompt carries
 * images as attachments of the whole turn, apart from where they appeared,
 * so an old image would read as part of the current request. */
export const EARLIER_IMAGE_TEXT = "(earlier image omitted)";

/** The whole history as one user turn, ending with the messages that need a
 * reply. Only those messages keep their images. Tool names carry the
 * bridge's `toolPrefix`, the exact names the session can call: a bare name
 * is copied by the model, rejected by the session ("No such tool"), and
 * retried — a wasted request (the 2026-12-09 compaction loop). */
export function replayBlocks(history: readonly ConversationMessage[], latest: readonly ConversationMessage[], toolPrefix: string): ContentBlock[] {
	const out: ContentBlock[] = [];
	const text = (value: string) => {
		const last = out.at(-1);
		if (last?.type === "text") last.text += value;
		else out.push({ type: "text", text: value });
	};
	const content = (value: string | readonly (TextContent | ImageContent)[], images: boolean) => {
		for (const block of blocks(value)) {
			if (block.type === "text") text(block.text);
			else if (images) out.push(block);
			else text(EARLIER_IMAGE_TEXT);
		}
	};
	const render = (message: ConversationMessage, images: boolean) => {
		if (message.role === "user") {
			text("<user>\n");
			content(message.content, images);
			text("\n</user>\n");
		} else if (message.role === "assistant") {
			text("<assistant>\n");
			for (const block of message.content) {
				if (block.type === "text") text(block.text + "\n");
				else if (block.type === "toolCall") text(`[Tool call already executed: ${toolPrefix}${block.name} (id: ${block.id}) — arguments: ${JSON.stringify(block.arguments)}]\n`);
			}
			text("</assistant>\n");
		} else {
			text(`[Tool result for ${toolPrefix}${message.toolName} (id: ${message.toolCallId})${message.isError ? ", error" : ""}]\n`);
			content(message.content, images);
			text("\n[/Tool result]\n");
		}
	};
	if (history.length) {
		text(`<earlier_conversation>\n${REPLAY_HEADER}\n\n`);
		for (const message of history) render(message, false);
		text("</earlier_conversation>\n\n");
	}
	const users = latest.filter((message): message is UserMessage => message.role === "user");
	if (users.length === latest.length) {
		for (const message of users) content(message.content, true);
	} else {
		for (const message of latest) render(message, true);
		text("\nContinue from the end of the conversation above, calling tools normally as needed.");
	}
	return out.length ? out : [{ type: "text", text: "Continue." }];
}

/** Results for calls that were pending when a session was paused, delivered
 * as text after resuming it. Names carry the bridge's `toolPrefix`, as in
 * the replay. */
export function pausedResultsBlocks(results: readonly ToolResultMessage[], users: readonly UserMessage[], toolPrefix: string): ContentBlock[] {
	const out: ContentBlock[] = [{ type: "text", text: "Your earlier tool calls were paused before their results arrived, so they show as interrupted above. These are their real results; continue from here. Never write tool calls as text: call tools normally.\n" }];
	for (const result of results) {
		out.push({ type: "text", text: `<tool_result id="${result.toolCallId}" name="${toolPrefix}${result.toolName}"${result.isError ? ' error="true"' : ""}>\n` });
		out.push(...blocks(result.content));
		out.push({ type: "text", text: "\n</tool_result>" });
	}
	for (const message of users) out.push(...blocks(message.content));
	return out;
}
