/**
 * The tutor's problem-posing tool, bound to a session (fork, Wave 3 —
 * Pillar 3.3): Teaching and Practice get `problem_posing_challenge` through
 * the chat handler's extra tools.
 */
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { problemPosingTools } from "../../agent/tools/problem-posing.ts";
import { createTutorPosingChallenge, DEFAULT_PROBLEM_POSING_DEPS, type ProblemPosingDeps } from "./service.ts";

export function problemPosingTutorTools(chatId: string, deps: ProblemPosingDeps = DEFAULT_PROBLEM_POSING_DEPS): Record<string, AgentTool<any>> {
	return problemPosingTools({
		create: (input, toolCallId) => {
			const record = createTutorPosingChallenge(
				{
					chatId,
					toolCallId,
					spec: { kind: input.kind, title: input.title, context: input.context, task: input.task, constraints: input.constraints },
					...(input.nodeId ? { nodeId: input.nodeId } : {}),
					...(input.propositionIds ? { propositionIds: input.propositionIds } : {}),
				},
				deps,
			);
			return { challengeId: record.id };
		},
	});
}
