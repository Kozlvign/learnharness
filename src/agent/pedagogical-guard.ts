import type { BeforeToolCallContext, BeforeToolCallResult } from "@earendil-works/pi-agent-core";
import { formatResumeGap } from "../core/native-messages.ts";
import {
	C3_REVIEW_CHECKS,
	type C3Target,
	type DeliveryRule,
	type PedagogicalSupervisorReport,
} from "../core/pedagogical-supervisor.ts";
import { isTeachQuestionTool, normalizeQuizType } from "../core/question-core.ts";

/**
 * Fork (docs/rigor.md, "The supervisor"): what the teacher does with the
 * supervisor's report (`src/core/pedagogical-supervisor.ts`).
 *
 *  - `pedagogicalSupervisorNote`: the `<pedagogical_supervisor>` note in
 *    the turn's tutor state (C3 targets, E1, E3, the last turn's delivery
 *    misses). Absent when there is nothing to say.
 *  - `makePedagogicalGuard`: blocks a teach question once per rule per
 *    turn when it breaks a gate. C3: a new class's first questions are
 *    reviews. E7: a node taught with step or climb checks is not left
 *    before its challenge. The model reads the reason and retries; a
 *    second attempt passes, so the guard never traps a turn.
 *
 * The learner's explicit wish (skip the review, another node) turns the
 * gates off in the report itself.
 */

export const PEDAGOGICAL_GUARD_MAX_BLOCKS_PER_RULE = 1;

/** Intents that move teaching forward, which E7 holds back on another node. */
const E7_FORWARD_INTENTS = new Set(["step", "climb", "exercise", "challenge"]);

const TARGET_REASON: Record<C3Target["reason"], string> = {
	slipped: "slipped back below its best stage",
	"open-gap": "open gap",
	"confident-miss": "a confident miss not yet cleared",
	ready: "one strong spaced success from mastered",
	due: "due for review",
	leech: "a flashcard the learner keeps forgetting",
	recent: "taught last",
};

const DELIVERY_RULE: Record<DeliveryRule, string> = {
	P1: "P1: a new step or repair without its core in a `> [!IMPORTANT]` callout",
	P2: "P2: a solution written as a numbered list with math instead of a `worked_example` card",
	P3: "P3: more than 1800 characters of visible prose",
	V1: "V1: a diagram or image with no prose saying what to look at",
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function nodeLabel(nodeId: string, title?: string): string {
	return title ? `"${title}" (nodeId ${nodeId})` : `nodeId ${nodeId}`;
}

function targetLine(target: C3Target): string {
	return `${nodeLabel(target.nodeId, target.title)}: ${TARGET_REASON[target.reason]}${target.gap ? ` (${target.gap})` : ""}`;
}

/** The `<pedagogical_supervisor>` note for the turn's tutor state, or
 *  undefined when the class needs no correction. */
export function pedagogicalSupervisorNote(report: PedagogicalSupervisorReport): string | undefined {
	const lines: string[] = [];
	const c3 = report.c3ReviewGate;
	if (c3.active) {
		const away = c3.gapMs !== undefined ? ` after ${formatResumeGap(c3.gapMs)} away` : "";
		const left = C3_REVIEW_CHECKS - c3.reviewsPosed;
		lines.push(
			`- C3: this class opened${away} and still needs ${left} review check${left === 1 ? "" : "s"} (intent "review") before new teaching.` +
				(c3.targets.length > 0 ? ` Aim them at: ${c3.targets.map(targetLine).join("; ")}.` : " Aim them at what the learner missed or held weakly before."),
		);
	}
	const e1 = report.e1Calibration;
	if (e1.signal === "too-easy") {
		lines.push(`- E1: ${e1.correct} of the class's last ${e1.graded} graded checks were right on the first try. Too easy: climb a rung, ask for transfer, or pose the node's challenge.`);
	} else if (e1.signal === "too-hard") {
		lines.push(`- E1: only ${e1.correct} of the class's last ${e1.graded} graded checks were right on the first try. Too hard: find the missing piece, repair it (a worked example, then a rung-2 or 3 check with hints), then climb again.`);
	}
	const e3 = report.e3NoClimbAlert;
	if (e3) {
		lines.push(`- E3: the last check on ${nodeLabel(e3.nodeId, e3.title)} was a confident success at rung ${e3.rung}. The next check on it is rung ${e3.rung + 1} or above, never the same template.`);
	}
	if (report.deliveryDrift.length > 0) {
		lines.push(`- Delivery: your last teaching turn missed ${report.deliveryDrift.map((rule) => DELIVERY_RULE[rule]).join("; ")}. Keep to it in this turn.`);
	}
	// Fork, Wave 2 (docs/deep-rigor.md): productive failure's consolidation.
	const pf1 = report.pf1Consolidation;
	if (pf1) {
		const where = pf1.nodeId ? ` on ${nodeLabel(pf1.nodeId, pf1.title)}` : "";
		lines.push(
			`- PF1: the learner just made a productive-failure attempt${where}. Open this turn by crediting what their attempt got right, ` +
				"then show an `explainer` contrast (variant intuition-vs-formal or right-vs-trap) with their attempt beside the canonical model, isolating the one structural piece that was missing.",
		);
	}
	if (lines.length === 0) return undefined;
	return [
		"<pedagogical_supervisor>",
		"The app's read of this class against the rigor rules. Act on it in this turn without mentioning it or the codes to the learner. The learner's explicit wishes come first.",
		...lines,
		"</pedagogical_supervisor>",
	].join("\n");
}

export interface PedagogicalGuard {
	beforeToolCall(context: Pick<BeforeToolCallContext, "assistantMessage" | "toolCall" | "args">): Promise<BeforeToolCallResult | undefined>;
}

interface TeachCall {
	intent?: string;
	nodeId?: string;
	type: "predict" | "check";
}

function teachCallOf(name: string, args: unknown): TeachCall | null {
	if (!isTeachQuestionTool(name)) return null;
	const input = isRecord(args) ? args : {};
	return {
		type: normalizeQuizType(input.type) ?? "check",
		...(str(input.intent) ? { intent: str(input.intent) } : {}),
		...(str(input.nodeId) ? { nodeId: str(input.nodeId) } : {}),
	};
}

/** Blocks a teach question that breaks C3 or E7, once per rule per turn. */
export function makePedagogicalGuard(report: PedagogicalSupervisorReport): PedagogicalGuard {
	let c3Blocks = 0;
	let e7Blocks = 0;
	const c3 = report.c3ReviewGate;
	const e7 = report.e7ExitGate;
	return {
		async beforeToolCall({ assistantMessage, toolCall, args }) {
			const call = teachCallOf(toolCall.name, args ?? toolCall.arguments);
			if (!call) return undefined;
			if (c3.active && c3Blocks < PEDAGOGICAL_GUARD_MAX_BLOCKS_PER_RULE && call.intent !== "review") {
				// A review posed in the same batch opens the class already.
				const reviewInBatch = assistantMessage.content.some(
					(block) => block.type === "toolCall" && block.id !== toolCall.id && teachCallOf(block.name, block.arguments)?.intent === "review",
				);
				if (!reviewInBatch) {
					c3Blocks++;
					const aim = c3.targets.length > 0 ? ` Aim them at: ${c3.targets.map(targetLine).join("; ")}.` : "";
					return {
						block: true,
						reason:
							`Rule C3: this is a new class, and it opens with ${C3_REVIEW_CHECKS} review checks (intent "review", interleaved) before new teaching; ${c3.reviewsPosed} posed so far.${aim} ` +
							"Pose a review check now instead of this question. If the learner asked to skip the review, say so in one sentence and retry this question.",
					};
				}
			}
			if (
				e7.active &&
				e7.nodeId &&
				e7Blocks < PEDAGOGICAL_GUARD_MAX_BLOCKS_PER_RULE &&
				call.nodeId &&
				call.nodeId !== e7.nodeId &&
				E7_FORWARD_INTENTS.has(call.intent ?? "")
			) {
				e7Blocks++;
				return {
					block: true,
					reason:
						`Rule E7: ${nodeLabel(e7.nodeId, e7.title)} was taught with step or climb checks but has had no challenge yet. ` +
						`Before moving on to nodeId ${call.nodeId}, pose its challenge: intent "challenge", type "check", rung 4–6, nodeId "${e7.nodeId}". ` +
						"If the learner asked to move on, or the plan drops that node, retry this question.",
				};
			}
			return undefined;
		},
	};
}
