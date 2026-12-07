/**
 * Error hunts (fork, Wave 2 — docs/deep-rigor.md, EH1): adversarial
 * error-hunting on a worked solution. The learner inspects 3–10 numbered
 * lines and either points at the FIRST line where validity breaks (and
 * names the class of the fault) or declares the solution solid. At rung
 * 5–6 the hunt goes on to a minimal counterexample and a minimal repair.
 *
 * One spec serves both surfaces: the teacher's `error_hunt` tool and the
 * bank's `error_hunt` question kind. Acts 1 and 2a are graded with zero
 * tokens (error-hunt-core.ts); the counterexample and the repair are
 * compared with the reference (self-grade, the tutor's verdict, or "Grade
 * with AI").
 *
 * Two scientific traps are designed out:
 *  - negative suggestion: hunts are gated to familiar+ (a learner who never
 *    held the idea learns the wrong line), and every close shows the clean
 *    version, more prominent than the struck line;
 *  - "there is always a bug": 20–25% of generated hunts are solid.
 *
 * Browser-safe and pure.
 */
import { MISS_CLASSES, type MissClass } from "../evidence.ts";
import { normalizeBugSlug, stageRank, type MasteryStage } from "../mastery/contract.ts";
import {
	ERROR_HUNT_FAULT_CATEGORIES,
	ERROR_HUNT_LINES_MAX,
	ERROR_HUNT_LINES_MIN,
	ERROR_HUNT_OPEN_RUNG,
	ERROR_HUNT_RUNG_MIN,
	ERROR_HUNT_TOOL,
	errorHuntFirstBreakId,
	isErrorHuntFaultCategory,
	parseErrorHuntPick,
	type ErrorHuntAnswer,
	type ErrorHuntFaultCategory,
	type ErrorHuntGrade,
	type ErrorHuntLine,
	type ErrorHuntSpec,
} from "./error-hunt-core.ts";

export * from "./error-hunt-core.ts";

/** In a batch of this many hunts or more… */
export const ERROR_HUNT_SOLID_BATCH = 4;
/** …at least this share must be solid. */
export const ERROR_HUNT_SOLID_SHARE_MIN = 0.2;
const TEXT_MAX = 20_000;

// ─── parsing ─────────────────────────────────────────────────────────────────

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
function text(value: unknown, max = TEXT_MAX): string | undefined {
	if (typeof value !== "string") return undefined;
	const clean = value.replace(/\r\n?/g, "\n").trim();
	return clean && clean.length <= max ? clean : undefined;
}

/** Model-actionable problems with a spec (empty when valid). `rung` makes
 *  the counterexample required on open-rung flawed hunts. */
export function errorHuntSpecProblems(raw: unknown, rung?: number): string[] {
	if (!isObj(raw)) return ["errorHunt must be an object."];
	const problems: string[] = [];
	if (!text(raw.claim)) problems.push("claim is required: the problem or the statement being proved.");
	const lines = Array.isArray(raw.lines) ? raw.lines : null;
	if (!lines || lines.length < ERROR_HUNT_LINES_MIN || lines.length > ERROR_HUNT_LINES_MAX) {
		problems.push(`lines must list ${ERROR_HUNT_LINES_MIN} to ${ERROR_HUNT_LINES_MAX} steps, one atomic checkable step each.`);
	} else if (lines.some((line) => !(typeof line === "string" ? text(line) : isObj(line) && text(line.content)))) {
		problems.push("every line needs its content.");
	}
	if (typeof raw.isSolid !== "boolean") problems.push("isSolid is required: true when the whole solution is valid.");
	if (!text(raw.breakExplanation)) problems.push("breakExplanation is required: why the first broken line breaks (or, for a solid solution, why it holds).");
	if (!text(raw.cleanVersion)) problems.push("cleanVersion is required: the complete valid (repaired) solution, always shown at the close.");
	if (raw.isSolid === false) {
		const count = lines?.length ?? 0;
		if (typeof raw.firstBreakIndex !== "number" || !Number.isInteger(raw.firstBreakIndex) || raw.firstBreakIndex < 0 || raw.firstBreakIndex >= count) {
			problems.push(`firstBreakIndex is required on a flawed solution: the 0-based index of the FIRST line where validity breaks (0–${Math.max(0, count - 1)}).`);
		}
		if (!isErrorHuntFaultCategory(raw.faultCategory)) {
			problems.push(`faultCategory is required on a flawed solution: one of ${ERROR_HUNT_FAULT_CATEGORIES.join(", ")}.`);
		}
		if (typeof rung === "number" && rung >= ERROR_HUNT_OPEN_RUNG && !text(raw.minimalCounterexample)) {
			problems.push(`minimalCounterexample is required on a flawed hunt at rung ${ERROR_HUNT_OPEN_RUNG}–6: the smallest case that breaks the first broken line.`);
		}
		if (typeof rung === "number" && rung >= ERROR_HUNT_OPEN_RUNG && !text(raw.minimalRepair) && raw.irrecoverableThesis !== true) {
			problems.push(`minimalRepair is required on a flawed hunt at rung ${ERROR_HUNT_OPEN_RUNG}–6 (or set irrecoverableThesis: true when the claim itself is false).`);
		}
	} else if (raw.isSolid === true && raw.firstBreakIndex !== undefined && raw.firstBreakIndex !== null) {
		problems.push("a solid solution has no firstBreakIndex.");
	}
	return problems;
}

/** The spec, normalized (line ids assigned by position), or null. */
export function parseErrorHuntSpec(raw: unknown): ErrorHuntSpec | null {
	if (errorHuntSpecProblems(raw).length > 0 || !isObj(raw)) return null;
	const lines = (raw.lines as unknown[]).map((line, i): ErrorHuntLine => {
		if (typeof line === "string") return { id: `L${i + 1}`, content: text(line)! };
		const l = line as Record<string, unknown>;
		const label = text(l.label, 200);
		return { id: `L${i + 1}`, ...(label ? { label } : {}), content: text(l.content)! };
	});
	const spec: ErrorHuntSpec = {
		claim: text(raw.claim)!,
		lines,
		isSolid: raw.isSolid === true,
		breakExplanation: text(raw.breakExplanation)!,
		cleanVersion: text(raw.cleanVersion)!,
	};
	if (!spec.isSolid) {
		spec.firstBreakIndex = raw.firstBreakIndex as number;
		spec.faultCategory = raw.faultCategory as ErrorHuntFaultCategory;
	}
	const counterexample = text(raw.minimalCounterexample);
	if (counterexample) spec.minimalCounterexample = counterexample;
	const repair = text(raw.minimalRepair);
	if (repair) spec.minimalRepair = repair;
	if (raw.irrecoverableThesis === true && !spec.isSolid) spec.irrecoverableThesis = true;
	const bugSlug = normalizeBugSlug(raw.bugSlug);
	if (bugSlug && !spec.isSolid) spec.bugSlug = bugSlug;
	if (typeof raw.missClass === "string" && (MISS_CLASSES as readonly string[]).includes(raw.missClass)) spec.missClass = raw.missClass as MissClass;
	return spec;
}

export function parseErrorHuntAnswer(raw: unknown, lineCount: number): ErrorHuntAnswer | null {
	if (!isObj(raw)) return null;
	const pick = parseErrorHuntPick(raw.pick, lineCount);
	if (!pick) return null;
	const counterexample = text(raw.counterexample);
	const repair = text(raw.repair);
	return { pick, ...(counterexample ? { counterexample } : {}), ...(repair ? { repair } : {}) };
}

// ─── the two traps ───────────────────────────────────────────────────────────

/** Negative-suggestion gate: hunts only once the idea is at least familiar. */
export function isEligibleForErrorHunt(stage: MasteryStage | undefined | null): boolean {
	return Boolean(stage) && stageRank(stage!) >= stageRank("familiar");
}

/** The mastery challenge's gate (challenge.ts): a hunt never moves an idea
 *  toward attempted or familiar… */
export function errorHuntBlockedByGate(kind: string, nextStage: MasteryStage | null): boolean {
	return kind === ERROR_HUNT_TOOL && (nextStage === "attempted" || nextStage === "familiar");
}

/** …and counts as a strong format, like an open question, for a familiar+
 *  idea whose gate asks rung 4+. */
export function errorHuntGateKinds(stage: MasteryStage, minRung: number | undefined): Array<typeof ERROR_HUNT_TOOL> {
	return isEligibleForErrorHunt(stage) && (minRung ?? 0) >= ERROR_HUNT_RUNG_MIN ? [ERROR_HUNT_TOOL] : [];
}

/** "Always a bug" bias: a batch of ERROR_HUNT_SOLID_BATCH+ hunts keeps at
 *  least ERROR_HUNT_SOLID_SHARE_MIN of them solid. */
export function errorHuntBatchProblems(specs: ReadonlyArray<Pick<ErrorHuntSpec, "isSolid">>): string[] {
	if (specs.length < ERROR_HUNT_SOLID_BATCH) return [];
	const solid = specs.filter((spec) => spec.isSolid).length;
	const needed = Math.ceil(specs.length * ERROR_HUNT_SOLID_SHARE_MIN);
	return solid >= needed
		? []
		: [`${solid} of ${specs.length} error hunts are solid — at least ${needed} must be fully valid solutions (isSolid: true), or the learner learns that there is always a bug.`];
}

// ─── the ledger's soft hooks ─────────────────────────────────────────────────

/** The mastery event fields an error-hunt attempt adds (activityTag, the
 *  first break, the false positive, and the planted bug for the Bug
 *  Library through the miss's autopsy). */
export function errorHuntMasteryFields(spec: ErrorHuntSpec, grade: Pick<ErrorHuntGrade, "outcome" | "falsePositive" | "missClass">): {
	activityTag: "error_hunt";
	firstBreak?: string;
	falsePositive?: true;
	missClass?: MissClass;
	bugSlug?: string;
} {
	const firstBreak = errorHuntFirstBreakId(spec);
	return {
		activityTag: "error_hunt",
		...(firstBreak ? { firstBreak } : {}),
		...(grade.falsePositive ? { falsePositive: true as const } : {}),
		...(grade.outcome !== "correct" && grade.missClass ? { missClass: grade.missClass } : {}),
		...(grade.outcome !== "correct" && spec.bugSlug ? { bugSlug: spec.bugSlug } : {}),
	};
}

/** The false-positive rate over solid hunts: wrong flags / solid attempts. */
export function errorHuntFalsePositiveRate(attempts: ReadonlyArray<{ isSolid: boolean; falsePositive?: boolean }>): { solid: number; falsePositives: number } | null {
	const solid = attempts.filter((attempt) => attempt.isSolid);
	if (solid.length === 0) return null;
	return { solid: solid.length, falsePositives: solid.filter((attempt) => attempt.falsePositive).length };
}
