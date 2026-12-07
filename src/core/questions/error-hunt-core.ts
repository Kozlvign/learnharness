/**
 * Error hunts, the dependency-free core (fork, Wave 2 — docs/deep-rigor.md,
 * EH1): the spec's shape, the learner's pick, and the zero-token grade of
 * Acts 1 and 2a. Kept apart from error-hunt.ts (which validates specs
 * against the ledger's vocabulary) so the teach answer pipeline
 * (question-core) can grade a hunt without importing the mastery modules.
 *
 * Browser-safe and pure; type-only imports.
 */
import type { MissClass } from "../evidence.ts";

export const ERROR_HUNT_TOOL = "error_hunt";

export const ERROR_HUNT_FAULT_CATEGORIES = [
	/** A domain violation or silent hypothesis (dividing by zero, unchecked continuity). */
	"silent-hypothesis",
	/** A flipped quantifier, a reversed implication, a causal fallacy. */
	"logic-quantifier-flip",
	/** An edge case, an extreme, an off-by-one, a boundary condition. */
	"boundary-edge-case",
	/** Selection bias, confounding, unwarranted extrapolation, a false empirical premise. */
	"bias-confounding",
	/** An invalid manipulation step, code semantics, units. */
	"algebraic-execution",
] as const;
export type ErrorHuntFaultCategory = (typeof ERROR_HUNT_FAULT_CATEGORIES)[number];

export const ERROR_HUNT_LINES_MIN = 3;
export const ERROR_HUNT_LINES_MAX = 10;
/** From this rung the hunt asks for a minimal counterexample and repair. */
export const ERROR_HUNT_OPEN_RUNG = 5;
/** Error hunts are a rung 4–6 activity. */
export const ERROR_HUNT_RUNG_MIN = 4;

export interface ErrorHuntLine {
	/** Stable id ("L1", "L2", …). */
	id: string;
	/** Optional short label ("Step 2 — substitution"). */
	label?: string;
	/** One atomic, checkable step (Markdown, math, code). */
	content: string;
}

export interface ErrorHuntSpec {
	/** The problem or the claim being proved or solved. */
	claim: string;
	lines: ErrorHuntLine[];
	/** True when the solution is fully valid. */
	isSolid: boolean;
	/** 0-based index of the FIRST line where validity breaks (flawed only). */
	firstBreakIndex?: number;
	/** The class of the fault (flawed only). */
	faultCategory?: ErrorHuntFaultCategory;
	/** Why that line breaks — or why the counterintuitive solution is valid. */
	breakExplanation: string;
	/** The reference minimal counterexample / violated hypothesis. */
	minimalCounterexample?: string;
	/** The reference minimal repair. */
	minimalRepair?: string;
	/** The thesis itself is false: no repair saves it. */
	irrecoverableThesis?: boolean;
	/** The complete clean (repaired) version, always shown at the close. */
	cleanVersion: string;
	/** A stable lowercase slug of the planted bug (the Bug Library). */
	bugSlug?: string;
	/** The miss class when the learner lets the bug through. */
	missClass?: MissClass;
}

/** What the learner decided in Acts 1 and 2a. */
export type ErrorHuntPick =
	| { kind: "solid" }
	| { kind: "line"; index: number; category?: ErrorHuntFaultCategory };

/** The learner's whole hunt: the pick plus the open acts (rung 5–6). */
export interface ErrorHuntAnswer {
	pick: ErrorHuntPick;
	counterexample?: string;
	repair?: string;
}

export interface ErrorHuntGrade {
	outcome: "correct" | "partial" | "incorrect";
	/** Act 1: the first break found (or "solid" correctly declared). */
	located: boolean;
	/** Act 2a: the fault class named right (flawed specs, a located break). */
	categoryCorrect?: boolean;
	/** Marked a solid solution as wrong. */
	falsePositive?: boolean;
	/** Declared a flawed solution solid. */
	falseNegative?: boolean;
	/** Pointed after the real first break by this many lines. */
	lateBy?: number;
	missClass?: MissClass;
	/** Acts 1–2a right on an open-rung flawed hunt: the counterexample and
	 *  repair still need comparing with the reference (self, tutor or AI). */
	needsOpenGrade?: boolean;
}

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);

export function isErrorHuntFaultCategory(value: unknown): value is ErrorHuntFaultCategory {
	return typeof value === "string" && (ERROR_HUNT_FAULT_CATEGORIES as readonly string[]).includes(value);
}

/** The learner's pick, parsed defensively against a spec's line count. */
export function parseErrorHuntPick(raw: unknown, lineCount: number): ErrorHuntPick | null {
	if (!isObj(raw)) return null;
	if (raw.kind === "solid") return { kind: "solid" };
	if (raw.kind !== "line" || typeof raw.index !== "number" || !Number.isInteger(raw.index) || raw.index < 0 || raw.index >= lineCount) return null;
	return { kind: "line", index: raw.index, ...(isErrorHuntFaultCategory(raw.category) ? { category: raw.category } : {}) };
}

/**
 * Grade the pick against the spec (Acts 1 and 2a, zero tokens). A flawed
 * hunt located and classified right is correct at rung 4; from rung 5 the
 * counterexample and the repair still need comparing (needsOpenGrade) —
 * until then it stands as correct.
 */
export function gradeErrorHuntAnswer(spec: ErrorHuntSpec, pick: ErrorHuntPick, rung?: number): ErrorHuntGrade {
	if (spec.isSolid) {
		if (pick.kind === "solid") return { outcome: "correct", located: true };
		return { outcome: "incorrect", located: false, falsePositive: true, missClass: "discrimination" };
	}
	const firstBreak = spec.firstBreakIndex ?? 0;
	if (pick.kind === "solid") {
		return { outcome: "incorrect", located: false, falseNegative: true, missClass: spec.missClass ?? "structural" };
	}
	if (pick.index !== firstBreak) {
		return {
			outcome: "incorrect",
			located: false,
			...(pick.index > firstBreak ? { lateBy: pick.index - firstBreak } : {}),
			missClass: spec.missClass ?? "structural",
		};
	}
	const categoryCorrect = pick.category === spec.faultCategory;
	if (!categoryCorrect) return { outcome: "partial", located: true, categoryCorrect: false, missClass: "discrimination" };
	const open = typeof rung === "number" && rung >= ERROR_HUNT_OPEN_RUNG && Boolean(spec.minimalCounterexample || spec.minimalRepair);
	return { outcome: "correct", located: true, categoryCorrect: true, ...(open ? { needsOpenGrade: true } : {}) };
}

/** Whether the hunt at this rung asks for a counterexample and a repair. */
export function errorHuntAsksOpenActs(rung: number | undefined): boolean {
	return typeof rung === "number" && rung >= ERROR_HUNT_OPEN_RUNG;
}

/** The feedback line under the verdict (learner-facing, English source). */
export function errorHuntFeedback(spec: ErrorHuntSpec, grade: ErrorHuntGrade): string {
	if (grade.falsePositive) return "This solution was solid — every line holds. Suspecting a valid step is the false positive to watch.";
	if (grade.falseNegative) return `The solution breaks at line ${(spec.firstBreakIndex ?? 0) + 1}, and the error let it through.`;
	if (grade.lateBy) return `The error started earlier, at line ${(spec.firstBreakIndex ?? 0) + 1} — the line you picked builds on a premise that was already broken.`;
	if (!grade.located) return `The first break is at line ${(spec.firstBreakIndex ?? 0) + 1}.`;
	if (grade.categoryCorrect === false) return "Right line — but the fault is of another kind.";
	return spec.isSolid ? "Right: the solution holds." : "Right line, right diagnosis.";
}

/** The pick as a short label: a line id, or "solid". */
export function errorHuntPickLabel(spec: Pick<ErrorHuntSpec, "lines">, pick: ErrorHuntPick): string {
	if (pick.kind === "solid") return "solid";
	return spec.lines[pick.index]?.id ?? `L${pick.index + 1}`;
}

/** The planted first break's line id (`L3`), absent on a solid hunt. */
export function errorHuntFirstBreakId(spec: Pick<ErrorHuntSpec, "isSolid" | "firstBreakIndex" | "lines">): string | undefined {
	return !spec.isSolid && spec.firstBreakIndex !== undefined ? spec.lines[spec.firstBreakIndex]?.id : undefined;
}

/** The flat shape a teach `error_hunt` call carries (question-core's
 *  display schema): the spec's fields with the lines as plain strings. */
export interface ErrorHuntCallInput {
	claim: string;
	lines: string[];
	isSolid: boolean;
	firstBreakIndex?: number;
	faultCategory?: string;
	breakExplanation: string;
	minimalCounterexample?: string;
	minimalRepair?: string;
	irrecoverableThesis?: boolean;
	cleanVersion: string;
	bugSlug?: string;
}

/** The spec a schema-valid teach call describes (ids by position), or
 *  null when its cross-field rules fail — the display mirror of the tool's
 *  execute check. The bug slug stays as authored (the ledger normalizes). */
export function errorHuntSpecOfCall(input: ErrorHuntCallInput): ErrorHuntSpec | null {
	const clean = (value: string | undefined) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
	const claim = clean(input.claim);
	const breakExplanation = clean(input.breakExplanation);
	const cleanVersion = clean(input.cleanVersion);
	const lines = input.lines.map((content, i) => ({ id: `L${i + 1}`, content: content.trim() }));
	if (!claim || !breakExplanation || !cleanVersion) return null;
	if (lines.length < ERROR_HUNT_LINES_MIN || lines.length > ERROR_HUNT_LINES_MAX || lines.some((line) => !line.content)) return null;
	const spec: ErrorHuntSpec = { claim, lines, isSolid: input.isSolid, breakExplanation, cleanVersion };
	if (!input.isSolid) {
		const index = input.firstBreakIndex;
		if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= lines.length) return null;
		if (!isErrorHuntFaultCategory(input.faultCategory)) return null;
		spec.firstBreakIndex = index;
		spec.faultCategory = input.faultCategory;
		if (input.irrecoverableThesis === true) spec.irrecoverableThesis = true;
		const bugSlug = clean(input.bugSlug);
		if (bugSlug) spec.bugSlug = bugSlug;
	}
	const counterexample = clean(input.minimalCounterexample);
	if (counterexample) spec.minimalCounterexample = counterexample;
	const repair = clean(input.minimalRepair);
	if (repair) spec.minimalRepair = repair;
	return spec;
}

/** The reference the tutor committed to, as the answered card and the
 *  model read it (the explain-shaped commitment of a teach hunt). */
export function errorHuntReferenceText(spec: ErrorHuntSpec): string {
	const broken = errorHuntFirstBreakId(spec);
	return [
		broken ? `First break: ${broken} (${spec.faultCategory}). ${spec.breakExplanation}` : `Solid. ${spec.breakExplanation}`,
		...(spec.minimalCounterexample ? [`Minimal counterexample: ${spec.minimalCounterexample}`] : []),
		...(spec.irrecoverableThesis ? ["The thesis itself is false: no repair saves it."] : []),
		...(spec.minimalRepair ? [`Minimal repair: ${spec.minimalRepair}`] : []),
		`Clean version:\n${spec.cleanVersion}`,
	].join("\n\n");
}
