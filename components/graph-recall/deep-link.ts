/**
 * The deep-link parameters of the blank-canvas recall studio (fork, Wave 3
 * — Pillar 3.1): `?source=<clusterId>[&propositions=a,b]`,
 * `?chatId=<id>&planId=<id>`, `?level=1|2|3`, `?session=<id>`.
 */
import { isRecallLevel, isRecallSessionId, parseRecallTarget, type RecallLevel, type RecallTargetSpec } from "@/src/core";

export interface RecallDeepLink {
	initialTarget: RecallTargetSpec | null;
	initialLevel: RecallLevel | null;
	initialSessionId: string | null;
}

type Params = Record<string, string | string[] | undefined>;

function one(params: Params, key: string): string | null {
	const value = params[key];
	return typeof value === "string" && value ? value : null;
}

export function parseRecallDeepLink(params: Params): RecallDeepLink {
	const source = one(params, "source");
	const chatId = one(params, "chatId");
	const planId = one(params, "planId");
	const propositions = one(params, "propositions")?.split(",").filter(Boolean);
	const initialTarget = source
		? parseRecallTarget({ kind: "graph_cluster", sourceId: source, ...(propositions?.length ? { propositionIds: propositions } : {}) })
		: chatId && planId
			? parseRecallTarget({ kind: "atlas_plan", chatId, planId })
			: null;
	const level = Number(one(params, "level"));
	const session = one(params, "session");
	return {
		initialTarget,
		initialLevel: isRecallLevel(level) ? level : null,
		initialSessionId: isRecallSessionId(session) ? session : null,
	};
}
