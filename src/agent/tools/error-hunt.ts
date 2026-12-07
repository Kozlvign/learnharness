/**
 * error_hunt: the teacher's adversarial error hunt (fork, Wave 2 —
 * docs/deep-rigor.md, EH1). A client-answered question tool, explain-shaped:
 * the learner sees the claim and 3–10 numbered lines, points at the FIRST
 * broken line and names the class of its fault (or declares the solution
 * solid), and at rung 5–6 writes a minimal counterexample and repair. The
 * dock grades the pick with zero tokens (question-core `buildAnswer`); the
 * tutor grades the prose and records the verdict with record_check_verdict,
 * exactly as for explain.
 *
 * The negative-suggestion gate (EH1) is soft: a hunt on a node with no
 * teaching yet in this session (no earlier check or worked example on it)
 * and no familiar+ mastery is refused ONCE per turn with an actionable
 * reason; a retry passes (the learner asked for it, or it was taught in an
 * earlier session).
 */
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { MasteryStage } from "../../core/mastery/contract.ts";
import type { LhMessage } from "../../core/native-messages.ts";
import type { ChatStore } from "../../core/ports.ts";
import { errorHuntInputObject, teachTagProblems } from "../../core/question-core.ts";
import { ERROR_HUNT_TOOL, errorHuntSpecProblems, isEligibleForErrorHunt } from "../../core/questions/error-hunt.ts";
import { WORKED_EXAMPLE_TOOL } from "../../core/worked-example.ts";
import { invalidInputResult, questionResult } from "../tool-execute.ts";

export interface ErrorHuntToolContext {
	chatId: string;
	chatStore: Pick<ChatStore, "getChat">;
	/** The plan-map check every teach question runs (tools.ts). */
	nodeIdProblem: (nodeId: string, intent?: string) => string | null;
	/** The node's mastery stage, when the ledger knows it (absent in tests). */
	stageOf?: (nodeId: string) => MasteryStage | undefined;
}

/** The teach calls that count as exposure to a node before a hunt. */
const EXPOSURE_TOOLS = new Set(["quiz", "explain", ERROR_HUNT_TOOL, WORKED_EXAMPLE_TOOL]);

/** Whether the session already taught `nodeId`: an earlier, accepted teach
 *  check, worked example or hunt on it. */
export function errorHuntNodeExposed(messages: readonly LhMessage[], nodeId: string): boolean {
	const rejected = new Set<string>();
	for (const message of messages) {
		if (message.role === "toolResult" && message.isError) rejected.add(message.toolCallId);
	}
	for (const message of messages) {
		if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
		for (const block of message.content) {
			if (block.type !== "toolCall" || !EXPOSURE_TOOLS.has(block.name) || rejected.has(block.id)) continue;
			const args = block.arguments as { nodeId?: unknown } | undefined;
			if (typeof args?.nodeId === "string" && args.nodeId.trim() === nodeId) return true;
		}
	}
	return false;
}

export function errorHuntToolFor(ctx: ErrorHuntToolContext): AgentTool<typeof errorHuntInputObject> {
	// The registry is built per request, so this counts per turn.
	let eh1Refusals = 0;
	return {
		name: ERROR_HUNT_TOOL,
		label: ERROR_HUNT_TOOL,
		description:
			"Pose an ERROR HUNT — a graded check on a worked solution: the learner sees the claim and your 3–10 numbered " +
			"lines, points at the FIRST line where validity breaks and names the class of the fault, or declares the solution " +
			"solid; at rung 5–6 they also write a minimal counterexample and a minimal repair. Their pick is graded on submit " +
			"against your key (isSolid, firstBreakIndex, faultCategory); the answer brings you the pick, its grade and their " +
			"prose. Grade the prose against your reference and record the verdict with record_check_verdict, as for explain. " +
			"Every close shows cleanVersion. Rung 4–6 only, on a node the learner already holds (familiar or above) — never as " +
			"a first exposure.",
		parameters: errorHuntInputObject,
		executionMode: "sequential",
		execute: async (_toolCallId, input) => {
			const problems = [
				...teachTagProblems({ ...input, type: "check" }),
				...errorHuntSpecProblems(input, input.rung),
			];
			const nodeIdProblemText = ctx.nodeIdProblem(input.nodeId, input.intent);
			if (nodeIdProblemText) problems.push(nodeIdProblemText);
			if (problems.length > 0) return invalidInputResult(ERROR_HUNT_TOOL, problems);
			const record = ctx.chatStore.getChat(ctx.chatId);
			const exposed = record ? errorHuntNodeExposed(record.messages, input.nodeId) : false;
			if (!exposed && !isEligibleForErrorHunt(ctx.stageOf?.(input.nodeId)) && eh1Refusals === 0) {
				eh1Refusals++;
				return invalidInputResult(ERROR_HUNT_TOOL, [
					`EH1: nodeId "${input.nodeId}" has had no teaching in this session (no earlier check or worked example on it) and is not yet familiar to the learner. ` +
						"An error hunt before the idea is held risks fixing the wrong line (negative suggestion): teach and check it first. " +
						"If the learner asked for this hunt, or the node was taught in an earlier session, retry this call.",
				]);
			}
			return questionResult();
		},
	};
}
