import {
	clampChatLevel,
	effectiveSettings,
	getChat,
	parseSettingsBody,
	stores,
	validateChatSettings,
} from "@/src/server";
import type { ChatSettings } from "@/src/core";

/**
 * The per-chat model control (model-control wave): replace-whole settings —
 * the picker sends the complete desired object ({} clears all overrides).
 * PER-SESSION MODELS (owner, 2026-09-28): this route is THE in-session
 * writer — the composer's control binds the session's own record; the
 * strong slot is only the birth default and never reaches an existing
 * session again.
 * Validation is the catalog gate (src/server/model-catalog.ts): unknown
 * provider/model is a 400. Thinking levels never reject (owner,
 * interlude 2026-09-22): a pinned level clamps to the named model's
 * nearest supported and the clamped value is stored. Effective next turn
 * by construction (agents are stateless per turn).
 *
 * The body parsing itself is shared with the draft route
 * (src/server/settings-body.ts, default-settings wave 2026-09-18).
 */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const existing = getChat(id);
	if (!existing) return Response.json({ error: "Not found" }, { status: 404 });

	const body = await req.json().catch(() => null);
	const parsed = parseSettingsBody(body);
	if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });

	const verdict = validateChatSettings(parsed.settings);
	if (!verdict.ok) {
		return Response.json({ error: verdict.error, supported: verdict.supported }, { status: 400 });
	}

	// Replace-whole persists the validated, level-clamped object — no
	// merges, so a stale client can never resurrect a cleared override.
	// Clamp-on-write (owner, interlude 2026-09-22): a pinned thinking
	// level never rejects — it clamps to the named model's nearest
	// supported (body model, else the record's strong slot).
	const settings = clampChatLevel(parsed.settings, effectiveSettings().models.strong);
	// Preserve per-session Wild Mode when the model picker sends model/thinkingLevel without mentioning wildMode.
	const rawObj = body as Record<string, unknown>;
	if (
		existing.settings?.wildMode &&
		rawObj.wildMode === undefined &&
		(rawObj.model !== undefined || rawObj.thinkingLevel !== undefined)
	) {
		settings.wildMode = true;
	}
	stores.chatStore.saveSettings(id, settings);
	return Response.json({ settings });
}

/** Partial toggle for non-model session flags (e.g. Wave 3 Wild Mode). */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const existing = getChat(id);
	if (!existing) return Response.json({ error: "Not found" }, { status: 404 });

	const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return Response.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	if (typeof body.wildMode !== "boolean") {
		return Response.json({ error: "wildMode must be a boolean" }, { status: 400 });
	}
	const next: ChatSettings = { ...(existing.settings ?? {}) };
	if (body.wildMode) next.wildMode = true;
	else delete next.wildMode;
	stores.chatStore.saveSettings(id, next);
	return Response.json({ settings: next });
}
