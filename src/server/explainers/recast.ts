/**
 * Server orchestration for 1-click in-place explanation recasting (fork feature,
 * docs/multimodal-explainers.md).
 *
 * - Cache hit on disk -> returns immediately (0 tokens).
 * - Cache miss -> resolves the session's model via `sessionSubagentEngine`,
 *   runs `recastExplanation`, persists the result, and logs a quiet
 *   `recast_requested` event so the tutor adapts on its next turn.
 */
import type { RecastTargetKind, StoredRecast } from "../../core/explainer/contract.ts";
import { userFacingTextOf } from "../../core/native-messages.ts";
import { sideSegmentMap } from "../../core/side-chat.ts";
import type { PiEngine } from "../../agent/models.ts";
import { recastExplanation } from "../../agent/subagents/explainer-recast.ts";
import { sessionSubagentEngine } from "../subagent-engines.ts";
import { stores } from "../stores.ts";
import { appendExplainerEvent, readSessionExplainerState, saveSessionRecast } from "./store.ts";

export type RecastOutcome =
	| { ok: true; recast: StoredRecast; cached: boolean }
	| { ok: false; status: number; error: string };

export interface RecastDeps {
	resolveEngine?: (chatId: string) => Promise<{ engine: PiEngine } | { error: string; status: number }>;
}

async function defaultResolveEngine(chatId: string): Promise<{ engine: PiEngine } | { error: string; status: number }> {
	const choice = await sessionSubagentEngine("teacher", chatId);
	if ("refusal" in choice) {
		const msg = choice.refusal.kind === "unavailable"
			? choice.refusal.error
			: choice.refusal.kind === "key"
				? "The model provider is not configured for recasting."
				: "No model is configured for this session.";
		return { error: msg, status: 503 };
	}
	return { engine: choice.engine };
}

/** Extracts clean tutor prose for a target assistant message (or view-grouped turn). */
function extractMessageSourceText(chatId: string, messageId: string, fallbackText?: string): string | null {
	if (fallbackText?.trim()) return fallbackText.trim();
	const chat = stores.chatStore.getChat(chatId);
	if (!chat) return null;
	const exact = chat.messages.find((m) => m.id === messageId && m.role === "assistant");
	if (exact && exact.role === "assistant") {
		const txt = userFacingTextOf(exact.content).join("\n\n").trim();
		if (txt) return txt;
	}
	// Fallback: the rest of the tutor block that starts at this message. The
	// transcript splits blocks at side segment boundaries (an answered check
	// or a real learner input), so this stops at the same place.
	const idx = chat.messages.findIndex((m) => m.id === messageId);
	if (idx >= 0) {
		const segments = sideSegmentMap(chat.messages);
		const segment = segments.get(messageId) ?? null;
		const parts: string[] = [];
		for (let i = idx; i < chat.messages.length; i++) {
			const msg = chat.messages[i]!;
			if (msg.role === "user" || (segments.get(msg.id) ?? null) !== segment) break;
			if (msg.role === "assistant") {
				const txt = userFacingTextOf(msg.content).join("\n\n").trim();
				if (txt) parts.push(txt);
			}
		}
		if (parts.length > 0) return parts.join("\n\n");
	}
	return null;
}

export async function runExplainerRecast(
	chatId: string,
	messageId: string,
	targetKind: RecastTargetKind,
	opts: { sourceText?: string; force?: boolean; signal?: AbortSignal } = {},
	deps: RecastDeps = {},
): Promise<RecastOutcome> {
	const state = readSessionExplainerState(chatId);
	const cached = state.recasts[messageId]?.[targetKind];
	if (cached && !opts.force) {
		return { ok: true, recast: cached, cached: true };
	}

	const sourceText = extractMessageSourceText(chatId, messageId, opts.sourceText);
	if (!sourceText) {
		return { ok: false, status: 404, error: "Could not find the explanation text to recast." };
	}

	const resolver = deps.resolveEngine ?? defaultResolveEngine;
	const resolved = await resolver(chatId);
	if ("error" in resolved) return { ok: false, status: resolved.status, error: resolved.error };

	const sessionTitle = stores.chatStore.getChat(chatId)?.title;
	try {
		const { data, model } = await recastExplanation(
			{ sessionTitle, targetKind, sourceText },
			{ engine: resolved.engine, signal: opts.signal },
		);
		const recast: StoredRecast = {
			targetKind,
			data,
			createdAt: Date.now(),
			...(model ? { model } : {}),
		};
		saveSessionRecast(chatId, messageId, recast);
		appendExplainerEvent(chatId, {
			kind: "recast_requested",
			sourceId: messageId,
			explainerKind: targetKind,
			label: targetKind,
		});
		return { ok: true, recast, cached: false };
	} catch (err) {
		const message = err instanceof Error ? err.message : "Could not recast explanation.";
		console.error(`[explainers ${chatId}] recast failed:`, err);
		return { ok: false, status: 500, error: message };
	}
}
