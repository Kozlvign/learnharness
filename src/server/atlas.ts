/**
 * Server-side Atlas UI mutations (`PATCH /api/chats/[id]/atlas`):
 * - `set-depth`: persists a plan's depth/rigor level immediately without starting a turn.
 * - `focus-plan`: switches `atlas.activePlanId` (refused with 409 while a turn runs)
 *   and returns transition metadata so the client can dispatch `atlas-focus`.
 */
import type { CourseAtlas, PlanLifecycle } from "../core/contracts/atlas.ts";
import {
	AtlasError,
	activateAtlasPlan,
	getAtlasPlan,
	isPlanDepth,
	unmetPrerequisitesOf,
	updateAtlasPlan,
} from "../core/atlas.ts";
import { stores } from "./stores.ts";
import { isTurnRunning } from "./turn-liveness.ts";

export type AtlasPatchResult =
	| { ok: true; status: 200; body: Record<string, unknown> }
	| { ok: false; status: 400 | 404 | 409; error: string };

export function patchChatAtlas(chatId: string, body: unknown): AtlasPatchResult {
	const record = stores.chatStore.getChat(chatId);
	if (!record) return { ok: false, status: 404, error: "Chat not found" };
	const atlas = record.atlas;
	if (!atlas) return { ok: false, status: 400, error: "This session does not have a multi-plan Atlas" };
	if (!body || typeof body !== "object") return { ok: false, status: 400, error: "Invalid request body" };

	const req = body as Record<string, unknown>;
	const action = req.action;
	const planId = typeof req.planId === "string" ? req.planId.trim() : "";
	if (!planId) return { ok: false, status: 400, error: "planId is required" };

	if (action === "set-depth") {
		if (!isPlanDepth(req.depth)) {
			return { ok: false, status: 400, error: "Invalid depth value" };
		}
		try {
			const next: CourseAtlas = updateAtlasPlan(atlas, planId, { depth: req.depth });
			stores.chatStore.saveAtlas?.(chatId, next);
			return { ok: true, status: 200, body: { ok: true, atlas: next } };
		} catch (err) {
			if (err instanceof AtlasError) return { ok: false, status: 400, error: err.message };
			throw err;
		}
	}

	if (action === "focus-plan") {
		if (isTurnRunning(chatId)) {
			return { ok: false, status: 409, error: "A turn is currently running — wait for it to finish before switching plans." };
		}
		const previous = getAtlasPlan(atlas, atlas.activePlanId);
		try {
			const next = activateAtlasPlan(atlas, planId);
			stores.chatStore.saveAtlas?.(chatId, next);
			const plan = getAtlasPlan(next, planId)!;
			const unmetPrerequisites: Array<{ id: string; title: string; status: PlanLifecycle }> = unmetPrerequisitesOf(next, planId);
			return {
				ok: true,
				status: 200,
				body: {
					ok: true,
					atlas: next,
					planId: plan.id,
					planTitle: plan.title,
					previousPlanId: previous?.id,
					previousPlanTitle: previous?.title,
					isSeed: !(plan.tree && plan.tree.nodes.length > 0),
					depth: plan.depth,
					unmetPrerequisites,
				},
			};
		} catch (err) {
			if (err instanceof AtlasError) return { ok: false, status: 400, error: err.message };
			throw err;
		}
	}

	return { ok: false, status: 400, error: `Unknown atlas action: ${String(action)}` };
}
