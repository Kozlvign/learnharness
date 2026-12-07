/**
 * Adaptive multimodal explainers (fork feature, docs/multimodal-explainers.md):
 * shared pure types, defensive parsers, validation, deterministic shuffling,
 * Anki draft generation, and speech-frame extraction.
 *
 * Browser-safe: no Node imports. Used by the `explainer` teacher tool,
 * in-place recast sub-agent, chat cards, Side Panel, Study Sheets, Anki export,
 * and `audit:session`.
 */
import type { AnkiCardDraft } from "../anki/contract.ts";
import { speechTextFromMarkdown, type SpeechLocale } from "../tts-text.ts";
import { safeMathProblems } from "./safe-math.ts";
import { parseVariationExplainer, variationAnkiDraft, variationProblems, type VariationExplainer } from "./variation.ts";

export const EXPLAINER_TOOL = "explainer";
export const EXPLAINERS_HEADER = "x-learnharness-explainers";

export const EXPLAINER_KINDS = [
	"storyboard",
	"anatomy",
	"contrast",
	"stepper",
	"analogy",
	"puzzle",
	"sandbox",
	// Fork, Wave 2 (docs/deep-rigor.md): minimal-pair variation sets.
	"variation",
] as const;

export type ExplainerKind = (typeof EXPLAINER_KINDS)[number];

/** Recast targets available as 1-click in-place tabs on any tutor message. */
export const RECAST_KINDS = [
	"storyboard",
	"anatomy",
	"analogy",
	"contrast",
	"stepper",
	"chalkboard",
	"sandbox",
	"variation",
] as const;

export type RecastTargetKind = (typeof RECAST_KINDS)[number];

export interface ExplainerMicroCheck {
	prompt: string;
	kind: "choice" | "part" | "predict";
	options?: string[];
	answerIndex?: number;
	targetId?: string;
	feedback: string;
}

export interface ExplainerBase {
	kind: ExplainerKind;
	title: string;
	/** One-sentence verbal anchor (satisfies P1/V1). */
	core: string;
	takeaway?: string;
	microCheck?: ExplainerMicroCheck;
	source?: string;
}

// ─── 1. Storyboard (also the visual stage for Chalkboard Audio) ──────────────

export type StoryboardVisualType = "math" | "mermaid" | "code" | "diagram-text";

export interface StoryboardFrame {
	id: string;
	headline: string;
	visual: {
		type: StoryboardVisualType;
		content: string;
		/** Substring or token to spotlight inside `content` on this frame. */
		highlight?: string;
	};
	caption: string;
	/** Spoken conversational script for Chalkboard Audio (written for the ear). */
	spoken?: string;
}

export interface StoryboardExplainer extends ExplainerBase {
	kind: "storyboard";
	frames: StoryboardFrame[];
}

// ─── 2. Interactive Anatomy (Formula / Code / Structure + What-If) ───────────

export type AnatomySubjectKind = "formula" | "code" | "concept";

export interface AnatomyPart {
	id: string;
	label: string;
	role: string;
	concreteExample: string;
	/** Causal perturbation: what happens if this piece is doubled, zeroed, or flipped. */
	whatIf: string;
}

export interface AnatomyExplainer extends ExplainerBase {
	kind: "anatomy";
	subjectKind: AnatomySubjectKind;
	/** Expression/snippet containing clickable markers `[[id:text]]`. */
	display: string;
	parts: AnatomyPart[];
}

// ─── 3. Contrast Card (Side-by-Side Lens) ────────────────────────────────────

export type ContrastVariant = "right-vs-trap" | "intuition-vs-formal" | "before-vs-after" | "compare";

export interface ContrastRow {
	dimension: string;
	left: string;
	right: string;
	whyItMatters?: string;
}

export interface ContrastExplainer extends ExplainerBase {
	kind: "contrast";
	variant: ContrastVariant;
	leftLabel: string;
	rightLabel: string;
	rows: ContrastRow[];
}

// ─── 4. State Stepper / Visual Trace ─────────────────────────────────────────

export interface StepperStateEntry {
	key: string;
	value: string;
	changed?: boolean;
}

export interface StepperStep {
	label: string;
	action: string;
	state: StepperStateEntry[];
	note?: string;
}

export interface StepperExplainer extends ExplainerBase {
	kind: "stepper";
	steps: StepperStep[];
}

// ─── 5. Analogy Bridge (Concrete <-> Formal + Where It Breaks) ───────────────

export interface AnalogyMapping {
	id: string;
	concrete: string;
	formal: string;
	bridge: string;
}

export interface AnalogyExplainer extends ExplainerBase {
	kind: "analogy";
	concreteTitle: string;
	formalTitle: string;
	scenario: string;
	mappings: AnalogyMapping[];
	/** Required boundary armor against misconceptions. */
	whereItBreaks: string[];
}

// ─── 6. Assembly Micro-Puzzle (Play-First) ───────────────────────────────────

export interface OrderPuzzleExplainer extends ExplainerBase {
	kind: "puzzle";
	mode: "order";
	prompt: string;
	/** Items in their canonical correct order; UI shuffles deterministically. */
	items: Array<{ id: string; text: string }>;
}

export interface FillPuzzleExplainer extends ExplainerBase {
	kind: "puzzle";
	mode: "fill";
	prompt: string;
	/** Sentence/derivation with `{{0}}`, `{{1}}` slots. */
	template: string;
	/** Exact correct answer for each slot index. */
	answers: string[];
	/** Choices offered as chips (includes answers + distractors). */
	chips: string[];
}

export type PuzzleExplainer = OrderPuzzleExplainer | FillPuzzleExplainer;

// ─── 7. Declarative Mini-Sandbox (0s Interactive, Safe Math AST) ─────────────

export type SandboxPreset = "function-plot" | "proportion-bars" | "reactive-table" | "vector-2d";

export interface SandboxParam {
	id: string;
	label: string;
	min: number;
	max: number;
	step: number;
	initial: number;
	unit?: string;
}

export interface SandboxSeries {
	label: string;
	/** Expression in `x` + param ids (function-plot), or param ids (bars/table), or `vx,vy` for vector-2d. */
	expr: string;
	/** Second expression for vector-2d y-component. */
	exprY?: string;
	color?: "primary" | "amber" | "emerald" | "rose";
}

export interface SandboxMission {
	prompt: string;
	/** Boolean expression over param ids that evaluates to truthy (1) when goal is met. */
	goalExpr: string;
	insightOnComplete: string;
	/** Optional example parameter state shown when the learner clicks "Reveal / Skip". */
	revealParams?: Record<string, number>;
}

export interface SandboxExplainer extends ExplainerBase {
	kind: "sandbox";
	preset: SandboxPreset;
	params: SandboxParam[];
	series: SandboxSeries[];
	/** Domain for function-plot or vector-2d (`[-5, 5]` default). */
	xRange?: [number, number];
	yRange?: [number, number];
	/** Optional sample x-values for reactive-table. */
	sampleXs?: number[];
	/** Live plain-language readout supporting `{{expr}}` interpolation. */
	liveReadoutTemplate: string;
	mission?: SandboxMission;
}

export type ExplainerData =
	| StoryboardExplainer
	| AnatomyExplainer
	| ContrastExplainer
	| StepperExplainer
	| AnalogyExplainer
	| PuzzleExplainer
	| SandboxExplainer
	| VariationExplainer;

export interface StoredRecast {
	targetKind: RecastTargetKind;
	data: ExplainerData;
	createdAt: number;
	model?: string;
	ankiCardId?: string;
}

export interface SessionExplainerState {
	/** Map of assistant messageId -> targetKind -> stored recast. */
	recasts: Record<string, Partial<Record<RecastTargetKind, StoredRecast>>>;
	/** Map of explainer key (toolCallId or recast key) -> ankiCardId. */
	ankiCards: Record<string, string>;
}

// ─── Helpers & Guards ────────────────────────────────────────────────────────

export function isExplainerKind(value: unknown): value is ExplainerKind {
	return typeof value === "string" && (EXPLAINER_KINDS as readonly string[]).includes(value);
}

export function isRecastTargetKind(value: unknown): value is RecastTargetKind {
	return typeof value === "string" && (RECAST_KINDS as readonly string[]).includes(value);
}

export function explainerKindLabel(kind: ExplainerKind): string {
	switch (kind) {
		case "storyboard": return "Slides";
		case "anatomy": return "Anatomy";
		case "contrast": return "Contrast";
		case "stepper": return "Step trace";
		case "analogy": return "Analogy";
		case "puzzle": return "Build it";
		case "sandbox": return "Mini-sandbox";
		case "variation": return "Variations";
	}
}

function isObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function parseMicroCheck(raw: unknown): ExplainerMicroCheck | undefined {
	if (!isObject(raw)) return undefined;
	const prompt = text(raw.prompt);
	const feedback = text(raw.feedback);
	const kind = raw.kind;
	if (!prompt || !feedback) return undefined;
	if (kind !== "choice" && kind !== "part" && kind !== "predict") return undefined;
	if (kind === "part") {
		const targetId = text(raw.targetId);
		if (!targetId) return undefined;
		return { prompt, kind, targetId, feedback };
	}
	const options = Array.isArray(raw.options) ? raw.options.map(text).filter((o): o is string => Boolean(o)) : [];
	if (options.length < 2) return undefined;
	const answerIndex = typeof raw.answerIndex === "number" && Number.isInteger(raw.answerIndex) && raw.answerIndex >= 0 && raw.answerIndex < options.length
		? raw.answerIndex
		: undefined;
	if (answerIndex === undefined) return undefined;
	return { prompt, kind, options, answerIndex, feedback };
}

function parseBase(raw: Record<string, unknown>): Omit<ExplainerBase, "kind"> | null {
	const title = text(raw.title);
	const core = text(raw.core);
	if (!title || !core) return null;
	const takeaway = text(raw.takeaway);
	const source = text(raw.source);
	const microCheck = parseMicroCheck(raw.microCheck);
	return {
		title,
		core,
		...(takeaway ? { takeaway } : {}),
		...(source ? { source } : {}),
		...(microCheck ? { microCheck } : {}),
	};
}

/** Defensive parser for tool results, persisted recasts, and Study Sheets. */
export function parseExplainer(raw: unknown): ExplainerData | null {
	if (!isObject(raw) || !isExplainerKind(raw.kind)) return null;
	const base = parseBase(raw);
	if (!base) return null;

	switch (raw.kind) {
		case "storyboard": {
			if (!Array.isArray(raw.frames)) return null;
			const frames: StoryboardFrame[] = [];
			for (let i = 0; i < raw.frames.length; i++) {
				const f = raw.frames[i];
				if (!isObject(f)) continue;
				const headline = text(f.headline);
				const caption = text(f.caption);
				const vis = isObject(f.visual) ? f.visual : null;
				const visType = vis?.type;
				const visContent = text(vis?.content);
				if (!headline || !caption || !visContent) continue;
				if (visType !== "math" && visType !== "mermaid" && visType !== "code" && visType !== "diagram-text") continue;
				const highlight = text(vis?.highlight);
				const spoken = text(f.spoken);
				frames.push({
					id: text(f.id) ?? `f${i + 1}`,
					headline,
					visual: { type: visType, content: visContent, ...(highlight ? { highlight } : {}) },
					caption,
					...(spoken ? { spoken } : {}),
				});
			}
			if (frames.length < 2) return null;
			return { ...base, kind: "storyboard", frames };
		}
		case "anatomy": {
			const subjectKind = raw.subjectKind;
			if (subjectKind !== "formula" && subjectKind !== "code" && subjectKind !== "concept") return null;
			const display = text(raw.display);
			if (!display || !Array.isArray(raw.parts)) return null;
			const parts: AnatomyPart[] = [];
			for (const p of raw.parts) {
				if (!isObject(p)) continue;
				const id = text(p.id);
				const label = text(p.label);
				const role = text(p.role);
				const concreteExample = text(p.concreteExample);
				const whatIf = text(p.whatIf);
				if (!id || !label || !role || !concreteExample || !whatIf) continue;
				parts.push({ id, label, role, concreteExample, whatIf });
			}
			if (parts.length < 2) return null;
			return { ...base, kind: "anatomy", subjectKind, display, parts };
		}
		case "contrast": {
			const variant = raw.variant;
			if (variant !== "right-vs-trap" && variant !== "intuition-vs-formal" && variant !== "before-vs-after" && variant !== "compare") return null;
			const leftLabel = text(raw.leftLabel);
			const rightLabel = text(raw.rightLabel);
			if (!leftLabel || !rightLabel || !Array.isArray(raw.rows)) return null;
			const rows: ContrastRow[] = [];
			for (const r of raw.rows) {
				if (!isObject(r)) continue;
				const dimension = text(r.dimension);
				const left = text(r.left);
				const right = text(r.right);
				if (!dimension || !left || !right) continue;
				const whyItMatters = text(r.whyItMatters);
				rows.push({ dimension, left, right, ...(whyItMatters ? { whyItMatters } : {}) });
			}
			if (rows.length < 2) return null;
			return { ...base, kind: "contrast", variant, leftLabel, rightLabel, rows };
		}
		case "stepper": {
			if (!Array.isArray(raw.steps)) return null;
			const steps: StepperStep[] = [];
			for (const s of raw.steps) {
				if (!isObject(s)) continue;
				const label = text(s.label);
				const action = text(s.action);
				if (!label || !action || !Array.isArray(s.state)) continue;
				const state: StepperStateEntry[] = [];
				for (const entry of s.state) {
					if (!isObject(entry)) continue;
					const key = text(entry.key);
					const value = text(entry.value);
					if (!key || value === undefined) continue;
					state.push({ key, value, ...(entry.changed === true ? { changed: true } : {}) });
				}
				if (state.length === 0) continue;
				const note = text(s.note);
				steps.push({ label, action, state, ...(note ? { note } : {}) });
			}
			if (steps.length < 2) return null;
			return { ...base, kind: "stepper", steps };
		}
		case "analogy": {
			const concreteTitle = text(raw.concreteTitle);
			const formalTitle = text(raw.formalTitle);
			const scenario = text(raw.scenario);
			if (!concreteTitle || !formalTitle || !scenario || !Array.isArray(raw.mappings) || !Array.isArray(raw.whereItBreaks)) return null;
			const mappings: AnalogyMapping[] = [];
			for (let i = 0; i < raw.mappings.length; i++) {
				const m = raw.mappings[i];
				if (!isObject(m)) continue;
				const concrete = text(m.concrete);
				const formal = text(m.formal);
				const bridge = text(m.bridge);
				if (!concrete || !formal || !bridge) continue;
				mappings.push({ id: text(m.id) ?? `m${i + 1}`, concrete, formal, bridge });
			}
			const whereItBreaks = raw.whereItBreaks.map(text).filter((w): w is string => Boolean(w));
			if (mappings.length < 2 || whereItBreaks.length === 0) return null;
			return { ...base, kind: "analogy", concreteTitle, formalTitle, scenario, mappings, whereItBreaks };
		}
		case "puzzle": {
			const prompt = text(raw.prompt);
			if (!prompt) return null;
			if (raw.mode === "order") {
				if (!Array.isArray(raw.items)) return null;
				const items: Array<{ id: string; text: string }> = [];
				for (let i = 0; i < raw.items.length; i++) {
					const it = raw.items[i];
					if (!isObject(it)) continue;
					const t = text(it.text);
					if (!t) continue;
					items.push({ id: text(it.id) ?? `p${i + 1}`, text: t });
				}
				if (items.length < 3 || items.length > 6) return null;
				return { ...base, kind: "puzzle", mode: "order", prompt, items };
			}
			if (raw.mode === "fill") {
				const template = text(raw.template);
				if (!template || !Array.isArray(raw.answers) || !Array.isArray(raw.chips)) return null;
				const answers = raw.answers.map(text).filter((a): a is string => Boolean(a));
				const chips = raw.chips.map(text).filter((c): c is string => Boolean(c));
				if (answers.length === 0 || chips.length < answers.length) return null;
				return { ...base, kind: "puzzle", mode: "fill", prompt, template, answers, chips };
			}
			return null;
		}
		case "sandbox": {
			const preset = raw.preset;
			if (preset !== "function-plot" && preset !== "proportion-bars" && preset !== "reactive-table" && preset !== "vector-2d") return null;
			const liveReadoutTemplate = text(raw.liveReadoutTemplate);
			if (!liveReadoutTemplate || !Array.isArray(raw.params) || !Array.isArray(raw.series)) return null;
			const params: SandboxParam[] = [];
			for (const p of raw.params) {
				if (!isObject(p)) continue;
				const id = text(p.id);
				const label = text(p.label);
				if (!id || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(id) || !label) continue;
				if (typeof p.min !== "number" || typeof p.max !== "number" || typeof p.step !== "number" || typeof p.initial !== "number") continue;
				if (!Number.isFinite(p.min) || !Number.isFinite(p.max) || !Number.isFinite(p.step) || !Number.isFinite(p.initial)) continue;
				if (p.max <= p.min || p.step <= 0) continue;
				const unit = text(p.unit);
				const initial = Math.min(p.max, Math.max(p.min, p.initial));
				params.push({ id, label, min: p.min, max: p.max, step: p.step, initial, ...(unit ? { unit } : {}) });
			}
			if (params.length === 0 || params.length > 3) return null;
			const series: SandboxSeries[] = [];
			for (const s of raw.series) {
				if (!isObject(s)) continue;
				const label = text(s.label);
				const expr = text(s.expr);
				if (!label || !expr) continue;
				const exprY = text(s.exprY);
				const color = s.color === "primary" || s.color === "amber" || s.color === "emerald" || s.color === "rose" ? s.color : undefined;
				series.push({ label, expr, ...(exprY ? { exprY } : {}), ...(color ? { color } : {}) });
			}
			if (series.length === 0 || series.length > 4) return null;

			const parseRange = (r: unknown): [number, number] | undefined => {
				if (!Array.isArray(r) || r.length !== 2) return undefined;
				const [a, b] = r;
				if (typeof a !== "number" || typeof b !== "number" || !Number.isFinite(a) || !Number.isFinite(b) || b <= a) return undefined;
				return [a, b];
			};
			const xRange = parseRange(raw.xRange);
			const yRange = parseRange(raw.yRange);
			const sampleXs = Array.isArray(raw.sampleXs)
				? raw.sampleXs.filter((n): n is number => typeof n === "number" && Number.isFinite(n)).slice(0, 8)
				: undefined;

			let mission: SandboxMission | undefined;
			if (isObject(raw.mission)) {
				const mp = text(raw.mission.prompt);
				const ge = text(raw.mission.goalExpr);
				const ins = text(raw.mission.insightOnComplete);
				if (mp && ge && ins) {
					let revealParams: Record<string, number> | undefined;
					if (isObject(raw.mission.revealParams)) {
						const entries = Object.entries(raw.mission.revealParams).filter(([, v]) => typeof v === "number" && Number.isFinite(v)) as [string, number][];
						if (entries.length > 0) revealParams = Object.fromEntries(entries);
					}
					mission = { prompt: mp, goalExpr: ge, insightOnComplete: ins, ...(revealParams ? { revealParams } : {}) };
				}
			}

			return {
				...base,
				kind: "sandbox",
				preset,
				params,
				series,
				...(xRange ? { xRange } : {}),
				...(yRange ? { yRange } : {}),
				...(sampleXs && sampleXs.length > 0 ? { sampleXs } : {}),
				liveReadoutTemplate,
				...(mission ? { mission } : {}),
			};
		}
		case "variation":
			return parseVariationExplainer(raw, base);
	}
}

/** Structural validation with model-actionable error messages (used by the tool and recast sub-agent). */
export function explainerProblems(raw: unknown): string[] {
	const problems: string[] = [];
	if (!isObject(raw)) return ["Input must be an object."];
	if (!isExplainerKind(raw.kind)) return [`kind must be one of: ${EXPLAINER_KINDS.join(", ")}.`];
	if (!text(raw.title)) problems.push("title is required.");
	if (!text(raw.core)) problems.push("core is required (one-sentence verbal anchor of the idea).");

	const parsed = parseExplainer(raw);
	if (!parsed) {
		switch (raw.kind) {
			case "storyboard":
				problems.push("storyboard needs at least 2 frames, each with headline, visual { type, content }, and caption.");
				break;
			case "anatomy":
				problems.push("anatomy needs subjectKind, display with [[id:text]] markers, and at least 2 parts (each with id, label, role, concreteExample, whatIf).");
				break;
			case "contrast":
				problems.push("contrast needs variant, leftLabel, rightLabel, and at least 2 rows (dimension, left, right).");
				break;
			case "stepper":
				problems.push("stepper needs at least 2 steps, each with label, action, and non-empty state array.");
				break;
			case "analogy":
				problems.push("analogy needs concreteTitle, formalTitle, scenario, at least 2 mappings, and at least 1 item in whereItBreaks.");
				break;
			case "puzzle":
				problems.push("puzzle needs prompt and either mode:'order' (3–6 items) or mode:'fill' (template with {{0}} slots, answers, and chips).");
				break;
			case "sandbox":
				problems.push("sandbox needs preset, 1–3 params (id, label, min < max, step > 0, initial), 1–4 series, and liveReadoutTemplate.");
				break;
			case "variation":
				problems.push(...variationProblems(raw));
				if (problems.length === 0) problems.push("variation needs baseCase, invariantContext, 2–5 predictionChips, and 3–5 variants (changedIngredient, variant, correctChipIndex, reveal).");
				break;
		}
		return problems;
	}

	// Deeper cross-field checks
	if (parsed.kind === "anatomy") {
		const tokenIds = new Set<string>();
		const re = /\[\[([A-Za-z0-9_-]+):[^\]]+\]\]/g;
		let m: RegExpExecArray | null;
		while ((m = re.exec(parsed.display)) !== null) tokenIds.add(m[1]!);
		const missing = parsed.parts.filter((p) => !tokenIds.has(p.id)).map((p) => p.id);
		if (missing.length > 0) {
			problems.push(`anatomy display must contain [[id:text]] markers for every part id; missing: ${missing.join(", ")}.`);
		}
		if (parsed.microCheck?.kind === "part" && !parsed.parts.some((p) => p.id === parsed.microCheck!.targetId)) {
			problems.push(`microCheck.targetId "${parsed.microCheck.targetId}" does not match any anatomy part id.`);
		}
	}

	if (parsed.kind === "puzzle" && parsed.mode === "fill") {
		for (let i = 0; i < parsed.answers.length; i++) {
			if (!parsed.template.includes(`{{${i}}}`)) {
				problems.push(`puzzle template must include slot "{{${i}}}".`);
			}
			if (!parsed.chips.includes(parsed.answers[i]!)) {
				problems.push(`puzzle chips must contain answer "${parsed.answers[i]}".`);
			}
		}
	}

	if (parsed.kind === "variation") problems.push(...variationProblems(raw));

	if (parsed.kind === "sandbox") {
		const paramIds = new Set(parsed.params.map((p) => p.id));
		const seriesVars = new Set(paramIds);
		if (parsed.preset === "function-plot" || parsed.preset === "reactive-table") seriesVars.add("x");
		for (let i = 0; i < parsed.series.length; i++) {
			const s = parsed.series[i]!;
			const err = safeMathProblems(s.expr, seriesVars);
			if (err) problems.push(`series[${i}].expr invalid: ${err}`);
			if (parsed.preset === "vector-2d") {
				if (!s.exprY) problems.push(`series[${i}].exprY is required for vector-2d.`);
				else {
					const errY = safeMathProblems(s.exprY, seriesVars);
					if (errY) problems.push(`series[${i}].exprY invalid: ${errY}`);
				}
			}
		}
		if (parsed.mission) {
			const mErr = safeMathProblems(parsed.mission.goalExpr, paramIds);
			if (mErr) problems.push(`mission.goalExpr invalid: ${mErr}`);
		}
		const tplMatches = [...parsed.liveReadoutTemplate.matchAll(/\{\{([^}]+)\}\}/g)];
		for (const tm of tplMatches) {
			const tErr = safeMathProblems(tm[1]!, paramIds);
			if (tErr) problems.push(`liveReadoutTemplate "{{${tm[1]}}}" invalid: ${tErr}`);
		}
	}

	return problems;
}

/** Deterministic Fisher-Yates shuffle that never returns the identity order for n >= 2. */
export function deterministicShuffle<T>(items: readonly T[], seed: string): T[] {
	const out = [...items];
	if (out.length < 2) return out;
	let hash = 2166136261;
	for (let i = 0; i < seed.length; i++) {
		hash ^= seed.charCodeAt(i);
		hash = Math.imul(hash, 16777619);
	}
	const nextRand = () => {
		hash = (Math.imul(hash, 1664525) + 1013904223) >>> 0;
		return hash / 0x100000000;
	};
	for (let i = out.length - 1; i > 0; i--) {
		const j = Math.floor(nextRand() * (i + 1));
		[out[i], out[j]] = [out[j]!, out[i]!];
	}
	// Guarantee at least one position differs from original order
	const same = out.every((item, idx) => item === items[idx]);
	if (same) {
		[out[0], out[1]] = [out[1]!, out[0]!];
	}
	return out;
}

/** Builds a rich Anki flashcard draft tailored to each explainer kind. */
export function explainerAnkiDraft(data: ExplainerData): AnkiCardDraft {
	switch (data.kind) {
		case "contrast":
			return {
				front: `**${data.title}** — ${data.leftLabel} vs. ${data.rightLabel}`,
				back: data.rows.map((r) => `- **${r.dimension}**: ${r.left} (vs. ${r.right})`).join("\n"),
				why: data.takeaway ?? data.core,
				pitfall: data.variant === "right-vs-trap"
					? data.rows.map((r) => `${r.dimension}: ${r.right}`).join(" · ")
					: data.rows.find((r) => r.whyItMatters)?.whyItMatters ?? "",
			};
		case "anatomy":
			return {
				front: `**${data.title}** — papel e efeito de cada peça em:\n\n${data.display.replace(/\[\[[^:\]]+:([^\]]+)\]\]/g, "$1")}`,
				back: data.parts.map((p) => `- **${p.label}**: ${p.role} *(ex.: ${p.concreteExample})*`).join("\n"),
				why: data.parts.map((p) => `**${p.label}** — e se mudar? ${p.whatIf}`).join("\n"),
				pitfall: data.takeaway ?? "",
			};
		case "analogy":
			return {
				front: `**${data.title}** — como conectar *${data.concreteTitle}* a *${data.formalTitle}*?`,
				back: data.mappings.map((m) => `- **${m.concrete}** ↔ **${m.formal}**: ${m.bridge}`).join("\n"),
				why: data.core,
				pitfall: `Onde a analogia quebra: ${data.whereItBreaks.join(" · ")}`,
			};
		case "stepper":
			return {
				front: `**${data.title}** — qual a sequência de estados/passos?`,
				back: data.steps.map((s, i) => `${i + 1}. **${s.label}**: ${s.action}`).join("\n"),
				why: data.takeaway ?? data.core,
				pitfall: "",
			};
		case "storyboard":
			return {
				front: `**${data.title}** — qual a ideia central e o encadeamento?`,
				back: `${data.core}\n\n${data.frames.map((f, i) => `${i + 1}. **${f.headline}**: ${f.caption}`).join("\n")}`,
				why: data.takeaway ?? "",
				pitfall: "",
			};
		case "puzzle":
			return {
				front: `**${data.title}** — ${data.prompt}`,
				back: data.mode === "order"
					? data.items.map((it, i) => `${i + 1}. ${it.text}`).join("\n")
					: data.template.replace(/\{\{(\d+)\}\}/g, (_m, idx) => `**${data.answers[Number(idx)] ?? ""}**`),
				why: data.takeaway ?? data.core,
				pitfall: "",
			};
		case "sandbox":
			return {
				front: `**${data.title}** — ${data.mission?.prompt ?? data.core}`,
				back: data.mission?.insightOnComplete ?? data.takeaway ?? data.core,
				why: data.core,
				pitfall: "",
			};
		case "variation":
			return variationAnkiDraft(data);
	}
}

/** Extracts spoken frame texts for Chalkboard Audio playback (prefers `frame.spoken`, falls back to TTS-cleaned headline + caption). */
export function storyboardSpeechFrames(data: StoryboardExplainer, locale: SpeechLocale): Array<{ id: string; text: string }> {
	return data.frames.map((frame) => {
		const raw = frame.spoken?.trim() || `${frame.headline}. ${frame.caption}`;
		const cleaned = speechTextFromMarkdown(raw, locale);
		return { id: frame.id, text: cleaned || frame.headline };
	});
}
