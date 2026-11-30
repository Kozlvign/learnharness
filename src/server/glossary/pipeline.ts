/**
 * The glossary's model work (fork feature, docs/glossary.md), loaded on the
 * queue's first job because it brings in the model stack.
 *
 *  - runGlossaryJob (the queue's job, after each turn and on "Extract
 *    glossary"): links the turn's `glossary_term` calls to their messages,
 *    then, with the background extractor on (or for a manual job), reads the
 *    session's text not read yet and adds the terms the glossary lacks.
 *    After a turn it reads only when enough new tutor text has gathered; a
 *    session it never read starts from its last turn (older sessions are
 *    read whole only on "Extract glossary").
 *  - defineGlossaryTerm ("Add to glossary"): one entry for a selection.
 *
 * The model: the override in Settings → Agent → Glossary, else the model the
 * session runs on, exactly as the extractor resolves it. A connection
 * without background use refuses.
 */
import { CLAUDE_CODE_PROVIDER } from "../../core/contracts/claude-code.ts";
import { GLOSSARY_TOOL, type GlossaryEntry, type GlossaryToolInput } from "../../core/glossary/contract.ts";
import { glossaryKey, glossaryPlainText } from "../../core/glossary/normalize.ts";
import { glossaryEntryKeys, resolveGlossary } from "../../core/glossary/resolve.ts";
import type { LhMessage } from "../../core/native-messages.ts";
import { messageMarkdown, sessionMarkdown } from "../../core/session-markdown.ts";
import { resolveSessionSubagentSpec } from "../../core/settings-resolution.ts";
import type { SubagentEngineChoice, SubagentEngineRefusal } from "../../agent/subagents/engine-choice.ts";
import { defineGlossarySelection, extractGlossaryTerms } from "../../agent/subagents/glossary-writer.ts";
import { connectionBackgroundAllowed as subscriptionBackgroundAllowed } from "../../agent/subscription-connections.ts";
import { providerKeyPresent } from "../keys.ts";
import { stores } from "../stores.ts";
import { sessionSubagentEngine, tierEngine } from "../subagent-engines.ts";
import type { GlossaryJob } from "./queue.ts";
import {
	linkGlossarySources,
	readGlossarySettings,
	readGlossaryStore,
	readGlossaryWatermark,
	saveGlossaryWatermark,
	saveSessionTerm,
	type SessionTermOutcome,
} from "./store.ts";

/** After a turn, read only once this much new tutor text has gathered. */
export const GLOSSARY_EXTRACT_MIN_CHARS = 2_500;
/** One model call reads at most this much of the session. */
export const GLOSSARY_CHUNK_CHARS = 20_000;
/** Model calls per job: after a turn, and on "Extract glossary". */
export const GLOSSARY_BACKGROUND_MAX_CHUNKS = 2;
export const GLOSSARY_MANUAL_MAX_CHUNKS = 12;
/** At most this many known terms are listed for the writer. */
const KNOWN_TERMS_MAX = 300;

function connectionBackgroundAllowed(provider: string): boolean {
	return subscriptionBackgroundAllowed(provider) && (provider !== CLAUDE_CODE_PROVIDER || providerKeyPresent(provider));
}

type EngineChoice = SubagentEngineChoice | { refusal: { kind: "background"; provider: string } };

/** The writer's engine for a session. */
export async function resolveGlossaryEngine(chatId: string): Promise<EngineChoice> {
	const override = readGlossarySettings();
	let choice: SubagentEngineChoice;
	if (!override.model && !override.thinkingLevel) {
		choice = await sessionSubagentEngine("extractor", chatId);
	} else {
		const record = stores.settingsStore.readSettings();
		const chat = stores.chatStore.getChat(chatId)?.settings;
		const session = resolveSessionSubagentSpec("extractor", chat, record).spec;
		const model = override.model ?? (session ? { provider: session.provider, id: session.id } : undefined);
		choice = model
			? await tierEngine({
				provider: model.provider,
				id: model.id,
				thinkingLevel: override.thinkingLevel ?? (override.model ? undefined : session?.thinkingLevel),
			}, "strong")
			: { refusal: { kind: "models", tier: "strong" } };
	}
	if ("engine" in choice && !connectionBackgroundAllowed(choice.engine.model.provider)) {
		return { refusal: { kind: "background", provider: choice.engine.model.provider } };
	}
	return choice;
}

/** What the glossary says when no model could run. */
export function glossaryRefusalMessage(refusal: SubagentEngineRefusal | { kind: "background"; provider: string }): string {
	switch (refusal.kind) {
		case "models":
			return "No model is set up for the glossary. Choose a Strong model in Settings → Agent.";
		case "key":
			return "The model's provider is not connected. Add its key or sign in again in Settings → Providers.";
		case "unavailable":
			return refusal.error || "The selected model is unavailable.";
		case "background":
			return "The model's connection does not allow background use. Turn on background use for it in Settings → Agent.";
	}
}

function nodeExists(nodeId: string): boolean {
	try {
		return stores.graphStore.readNodes().some((node) => node.id === nodeId);
	} catch {
		return false;
	}
}

/** toolCallId → the tutor message holding the `glossary_term` call. */
export function glossaryCallMessages(messages: readonly LhMessage[]): Map<string, string> {
	const out = new Map<string, string>();
	for (const message of messages) {
		if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
		for (const block of message.content) {
			if (block.type === "toolCall" && block.name === GLOSSARY_TOOL && typeof block.id === "string") out.set(block.id, message.id);
		}
	}
	return out;
}

export interface GlossaryChunk {
	from: number;
	/** Exclusive: the watermark after this chunk. */
	to: number;
	markdown: string;
	messageIds: string[];
}

/** Where a session never read starts after a turn: its last learner input. */
export function lastTurnStart(messages: readonly LhMessage[]): number {
	for (let i = messages.length - 1; i >= 0; i--) if (messages[i]!.role === "user") return i;
	return 0;
}

/** The session's text from `from` on, cut into stretches the writer reads
 *  in one call; `teacherChars` counts the tutor's own text. */
export function glossaryChunks(messages: readonly LhMessage[], from: number): { chunks: GlossaryChunk[]; teacherChars: number } {
	const chunks: GlossaryChunk[] = [];
	let teacherChars = 0;
	let start = from;
	let size = 0;
	let ids: string[] = [];
	const close = (end: number) => {
		if (end <= start) return;
		const slice = messages.slice(start, end);
		const markdown = sessionMarkdown(slice, { anchors: true });
		if (markdown.trim()) chunks.push({ from: start, to: end, markdown, messageIds: ids });
		else if (chunks.length > 0) chunks[chunks.length - 1]!.to = end;
		else chunks.push({ from: start, to: end, markdown: "", messageIds: [] });
		start = end;
		size = 0;
		ids = [];
	};
	for (let i = from; i < messages.length; i++) {
		const message = messages[i]!;
		const block = messageMarkdown(message, message.id, true) ?? "";
		if (message.role === "assistant") teacherChars += block.length;
		if (size > 0 && size + block.length > GLOSSARY_CHUNK_CHARS) close(i);
		size += Math.min(block.length, GLOSSARY_CHUNK_CHARS);
		if (block) ids.push(message.id);
	}
	close(messages.length);
	return { chunks, teacherChars };
}

/** The session's terms as the writer is told about them (own, inherited,
 *  hidden), plus their normalized forms. */
function knownTerms(chatId: string): { list: string[]; keys: Set<string> } {
	const store = readGlossaryStore();
	const resolved = resolveGlossary({ entries: store.entries, chatId, muted: store.muted[chatId] ?? [] });
	const keys = new Set(resolved.flatMap((entry) => glossaryEntryKeys(entry)));
	const list = resolved.slice(0, KNOWN_TERMS_MAX).map((entry) => {
		const aliases = entry.aliases.map(glossaryPlainText).filter(Boolean);
		return `${glossaryPlainText(entry.term)}${aliases.length > 0 ? ` (also: ${aliases.join(", ")})` : ""}`;
	});
	return { list, keys };
}

/** The queue's job for one session. */
export async function runGlossaryJob(job: GlossaryJob, signal: AbortSignal): Promise<void> {
	const record = stores.chatStore.getChat(job.chatId);
	if (!record) return;
	const calls = glossaryCallMessages(record.messages);
	if (calls.size > 0) linkGlossarySources(job.chatId, (callId) => calls.get(callId));

	const settings = readGlossarySettings();
	if (!settings.enabled || (!job.manual && !settings.backgroundExtractor)) return;
	const total = record.messages.length;
	const stored = readGlossaryStore().extracted[job.chatId];
	const from = stored === undefined
		? (job.manual ? 0 : lastTurnStart(record.messages))
		: Math.min(stored, total);
	if (from >= total) return;
	const { chunks, teacherChars } = glossaryChunks(record.messages, from);
	if (!job.manual && teacherChars < GLOSSARY_EXTRACT_MIN_CHARS) {
		// Not enough new text yet: keep the place, read it with the next turns.
		if (stored === undefined) saveGlossaryWatermark(job.chatId, from);
		return;
	}
	const readable = chunks.filter((chunk) => chunk.markdown.trim());
	if (readable.length === 0) {
		saveGlossaryWatermark(job.chatId, total);
		return;
	}

	const choice = await resolveGlossaryEngine(job.chatId);
	if (signal.aborted) return;
	if ("refusal" in choice) throw new Error(glossaryRefusalMessage(choice.refusal));

	const limit = job.manual ? GLOSSARY_MANUAL_MAX_CHUNKS : GLOSSARY_BACKGROUND_MAX_CHUNKS;
	for (const chunk of chunks.slice(0, limit)) {
		if (signal.aborted) return;
		if (!chunk.markdown.trim()) {
			saveGlossaryWatermark(job.chatId, chunk.to);
			continue;
		}
		const known = knownTerms(job.chatId);
		const terms = await extractGlossaryTerms({
			context: { sessionTitle: record.title, excerpt: chunk.markdown, messageIds: chunk.messageIds, knownTerms: known.list },
			engine: choice.engine,
			chatId: job.chatId,
			signal,
		});
		if (signal.aborted || !stores.chatStore.getChat(job.chatId)) return;
		let added = 0;
		for (const term of terms) {
			// A term the session already has, in any version, stays as it is.
			if (glossaryEntryKeys({ term: term.term, aliases: term.aliases ?? [] }).some((key) => known.keys.has(key))) continue;
			const outcome = saveSessionTerm(job.chatId, term, {
				origin: "extractor",
				chatTitle: record.title,
				...(term.messageId ? { sourceMessageId: term.messageId } : {}),
				nodeExists,
			});
			if (outcome.action === "created") {
				added++;
				for (const key of glossaryEntryKeys(outcome.entry)) known.keys.add(key);
			}
		}
		saveGlossaryWatermark(job.chatId, chunk.to);
		console.info(`[glossary ${job.chatId}] read messages ${chunk.from}–${chunk.to}: ${added} new term${added === 1 ? "" : "s"}`);
	}
}

/** "Add to glossary": the entry for a selection, saved as this session's
 *  version. Throws with a message the learner can read. */
export async function defineGlossaryTerm(input: {
	chatId: string;
	selection: string;
	passage: string;
	sourceMessageId?: string;
	signal?: AbortSignal;
}): Promise<GlossaryEntry> {
	if (!readGlossarySettings().enabled) throw new Error("The glossary is turned off in Settings → Agent.");
	const record = stores.chatStore.getChat(input.chatId);
	if (!record) throw new Error("This session no longer exists.");
	const choice = await resolveGlossaryEngine(input.chatId);
	if ("refusal" in choice) throw new Error(glossaryRefusalMessage(choice.refusal));
	const draft: GlossaryToolInput = await defineGlossarySelection({
		context: { sessionTitle: record.title, selection: input.selection, passage: input.passage },
		engine: choice.engine,
		chatId: input.chatId,
		...(input.signal ? { signal: input.signal } : {}),
	});
	const outcome: SessionTermOutcome = saveSessionTerm(input.chatId, draft, {
		origin: "learner",
		chatTitle: record.title,
		...(input.sourceMessageId ? { sourceMessageId: input.sourceMessageId } : {}),
		nodeExists,
	});
	if (outcome.action === "refused") throw new Error(outcome.error);
	console.info(`[glossary ${input.chatId}] "Add to glossary" ${outcome.action} ${outcome.entry.id} (${glossaryKey(outcome.entry.term)})`);
	return outcome.entry;
}
