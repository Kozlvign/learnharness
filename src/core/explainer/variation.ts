/**
 * Minimal-pair variation sets (fork, Wave 2 — docs/multimodal-explainers.md,
 * docs/deep-rigor.md): the `variation` kind of the `explainer` tool.
 *
 * Variation theory (Marton): discernment comes from varying ONE critical
 * dimension at a time while everything else stays frozen. A set shows one
 * frozen base case, then 3–5 micro-variants, each changing a single
 * ingredient. Before each reveal the learner predicts the effect with one
 * tap ("goes up, goes down, stays, flips, or the rule breaks?").
 *
 * Browser-safe and pure: types, the defensive parser, model-actionable
 * validation, default prediction chips and the Anki draft.
 */
import type { AnkiCardDraft } from "../anki/contract.ts";
import type { ExplainerBase } from "./contract.ts";

/** Marton's sequence: contrast (vary a critical dimension) → generalization
 *  (vary an irrelevant aspect, the rule holds) → fusion (vary two at once). */
export const VARIATION_STAGES = ["contrast", "generalization", "fusion"] as const;
export type VariationStage = (typeof VARIATION_STAGES)[number];

export const VARIATION_CHIPS_MIN = 2;
export const VARIATION_CHIPS_MAX = 5;
export const VARIATION_VARIANTS_MIN = 3;
export const VARIATION_VARIANTS_MAX = 5;

export interface VariationItem {
	id: string;
	/** Marton's stage this variant serves. */
	stage: VariationStage;
	/** The ONE ingredient changed against the base case. */
	changedIngredient: string;
	/** The micro-variant shown (Markdown/LaTeX/short code). */
	variant: string;
	/** 0-based index in `predictionChips` of the real effect. */
	correctChipIndex: number;
	/** 1–2 dry lines revealed right after the tap: why it moved that way. */
	reveal: string;
}

export interface VariationExplainer extends ExplainerBase {
	kind: "variation";
	/** The frozen base case every variant departs from. */
	baseCase: string;
	/** What stays fixed across the whole set. */
	invariantContext: string;
	/** 2–5 one-tap prediction chips, in the learner's language. */
	predictionChips: string[];
	/** 3–5 minimal variants, in order. */
	variants: VariationItem[];
}

/** The quantitative default set (English source text; the interface
 *  catalog translates it). Used when a call carries no chips. */
export const DEFAULT_VARIATION_CHIPS: readonly string[] = ["Goes up", "Goes down", "Stays the same", "Flips", "The rule breaks"];

const DEFAULT_CHIPS_BY_LOCALE: Record<string, readonly string[]> = {
	en: DEFAULT_VARIATION_CHIPS,
	"pt-BR": ["Sobe", "Desce", "Mantém", "Inverte", "A regra quebra"],
};

/** The default quantitative chips in a locale (English when unknown). */
export function defaultVariationChips(locale?: string): string[] {
	return [...(DEFAULT_CHIPS_BY_LOCALE[locale ?? "en"] ?? DEFAULT_VARIATION_CHIPS)];
}

export function variationStageLabel(stage: VariationStage): string {
	switch (stage) {
		case "contrast": return "Contrast";
		case "generalization": return "Generalization";
		case "fusion": return "Fusion";
	}
}

function isObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function isStage(value: unknown): value is VariationStage {
	return typeof value === "string" && (VARIATION_STAGES as readonly string[]).includes(value);
}

/** The chips a raw call declares (trimmed, empty dropped), or the default set when it declares none. */
function chipsOf(raw: Record<string, unknown>): string[] {
	const declared = Array.isArray(raw.predictionChips) ? raw.predictionChips.map(text).filter((c): c is string => Boolean(c)) : [];
	return declared.length > 0 ? declared : defaultVariationChips();
}

/** Parses the variation fields over an already-parsed explainer base.
 *  Null when the shape cannot be shown. */
export function parseVariationExplainer(raw: Record<string, unknown>, base: Omit<ExplainerBase, "kind">): VariationExplainer | null {
	const baseCase = text(raw.baseCase);
	const invariantContext = text(raw.invariantContext);
	if (!baseCase || !invariantContext || !Array.isArray(raw.variants)) return null;
	const predictionChips = chipsOf(raw);
	if (predictionChips.length < VARIATION_CHIPS_MIN || predictionChips.length > VARIATION_CHIPS_MAX) return null;
	const variants: VariationItem[] = [];
	for (let i = 0; i < raw.variants.length; i++) {
		const v = raw.variants[i];
		if (!isObject(v)) continue;
		const changedIngredient = text(v.changedIngredient);
		const variant = text(v.variant);
		const reveal = text(v.reveal);
		const index = v.correctChipIndex;
		if (!changedIngredient || !variant || !reveal) continue;
		if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= predictionChips.length) continue;
		variants.push({
			id: text(v.id) ?? `v${i + 1}`,
			stage: isStage(v.stage) ? v.stage : "contrast",
			changedIngredient,
			variant,
			correctChipIndex: index,
			reveal,
		});
	}
	if (variants.length < VARIATION_VARIANTS_MIN || variants.length > VARIATION_VARIANTS_MAX) return null;
	return { ...base, kind: "variation", baseCase, invariantContext, predictionChips, variants };
}

/** Model-actionable problems for a raw `variation` call (empty = clean). */
export function variationProblems(raw: Record<string, unknown>): string[] {
	const problems: string[] = [];
	if (!text(raw.baseCase)) problems.push("variation needs baseCase: the frozen base case every variant departs from.");
	if (!text(raw.invariantContext)) problems.push("variation needs invariantContext: what stays fixed across the whole set.");
	const chips = chipsOf(raw);
	if (chips.length < VARIATION_CHIPS_MIN || chips.length > VARIATION_CHIPS_MAX) {
		problems.push(`variation needs ${VARIATION_CHIPS_MIN}–${VARIATION_CHIPS_MAX} predictionChips (got ${chips.length}).`);
	}
	if (new Set(chips.map((c) => c.toLowerCase())).size !== chips.length) problems.push("predictionChips must be distinct.");
	const variants = Array.isArray(raw.variants) ? raw.variants : [];
	if (variants.length < VARIATION_VARIANTS_MIN || variants.length > VARIATION_VARIANTS_MAX) {
		problems.push(`variation needs ${VARIATION_VARIANTS_MIN}–${VARIATION_VARIANTS_MAX} variants (got ${variants.length}).`);
	}
	variants.forEach((v, i) => {
		if (!isObject(v)) {
			problems.push(`variants[${i}] must be an object.`);
			return;
		}
		const missing = ["changedIngredient", "variant", "reveal"].filter((key) => !text(v[key]));
		if (missing.length > 0) problems.push(`variants[${i}] needs ${missing.join(", ")}.`);
		const index = v.correctChipIndex;
		if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= chips.length) {
			problems.push(`variants[${i}].correctChipIndex must be a 0-based index into predictionChips (0–${chips.length - 1}).`);
		}
		if (v.stage !== undefined && !isStage(v.stage)) problems.push(`variants[${i}].stage must be one of: ${VARIATION_STAGES.join(", ")}.`);
	});
	const ingredients = variants.map((v) => (isObject(v) ? text(v.changedIngredient)?.toLowerCase() : undefined)).filter(Boolean);
	if (new Set(ingredients).size !== ingredients.length) {
		problems.push("each variant changes a different single ingredient — two variants repeat the same changedIngredient.");
	}
	return problems;
}

/** The Anki draft: the frozen base case on the front, the
 *  "what changes → what happens" table on the back. */
export function variationAnkiDraft(data: VariationExplainer): AnkiCardDraft {
	const cell = (value: string) => value.replace(/\|/g, "\\|").replace(/\n+/g, " ");
	const rows = data.variants.map((v) => `| ${cell(v.changedIngredient)} | ${cell(data.predictionChips[v.correctChipIndex] ?? "")} — ${cell(v.reveal)} |`);
	return {
		front: `**${data.title}** — o que acontece quando cada ingrediente muda?\n\n${data.baseCase}`,
		back: ["| O que muda | O que acontece |", "| --- | --- |", ...rows].join("\n"),
		why: data.takeaway ?? data.core,
		pitfall: `Mantido fixo: ${data.invariantContext}`,
	};
}

/** The learner's outcome over a finished set, for the quiet signal. */
export interface VariationOutcome {
	correct: number;
	total: number;
	/** The changed ingredients of the variants they missed. */
	missed: string[];
}

/** The short signal label of a finished set (clipped by the event store). */
export function variationOutcomeLabel(title: string, outcome: VariationOutcome): string {
	const missed = outcome.missed.length > 0 ? `; missed: ${outcome.missed.join("; ")}` : "";
	return `"${title}": ${outcome.correct}/${outcome.total} predictions right${missed}`;
}
