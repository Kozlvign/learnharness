/**
 * The living glossary (fork feature, docs/glossary.md): how a term and the
 * tutor's text are compared.
 *
 * Both sides go through the same steps, so "**fechamento de $\mathbb{Q}$**",
 * "fechamento de $\mathbb{Q}$", "Fechamento de ℚ" and "fechamento de Q"
 * compare equal:
 *
 *  - text: compatibility-decomposed (NFKD: "ℚ" → "Q", "²" → "2"), accents
 *    and other marks removed, lower case;
 *  - math (`$…$`): a formula is ONE unit, read as plain text — font
 *    wrappers dropped (`\mathbb{Q}` → "Q"), symbols as their Unicode
 *    character (`\in` → "∈", `\pi` → "π"), `\frac{a}{b}` → "a/b",
 *    `\sqrt{x}` → "√x", braces and spacing commands removed;
 *  - spaces: runs collapse to one, and a space next to anything that is
 *    not a letter or a digit is dropped ("a + b" ≡ "a+b").
 *
 * Every normalized character remembers where it came from (its unit and
 * offset), so a match in the normalized text maps back to the original.
 *
 * Pure, browser-safe.
 */

/** One piece of the text being searched: plain text, or a formula (atomic:
 *  a match covers a formula whole or not at all). */
export type GlossaryUnit = { kind: "text"; text: string } | { kind: "math"; tex: string };

/** Where a normalized character came from. */
export interface GlossaryCharOrigin {
	unit: number;
	/** The character's offset in a text unit; 0 for a formula. */
	offset: number;
}

export interface NormalizedUnits {
	text: string;
	/** One per character of `text`. */
	origins: GlossaryCharOrigin[];
}

const GREEK: Record<string, string> = {
	alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", varepsilon: "ε", zeta: "ζ", eta: "η", theta: "θ",
	vartheta: "θ", iota: "ι", kappa: "κ", lambda: "λ", mu: "μ", nu: "ν", xi: "ξ", pi: "π", varpi: "π", rho: "ρ",
	varrho: "ρ", sigma: "σ", varsigma: "σ", tau: "τ", upsilon: "υ", phi: "φ", varphi: "φ", chi: "χ", psi: "ψ",
	omega: "ω", Gamma: "Γ", Delta: "Δ", Theta: "Θ", Lambda: "Λ", Xi: "Ξ", Pi: "Π", Sigma: "Σ", Upsilon: "Υ",
	Phi: "Φ", Psi: "Ψ", Omega: "Ω",
};

const SYMBOLS: Record<string, string> = {
	...GREEK,
	in: "∈", notin: "∉", ni: "∋", neq: "≠", ne: "≠", leq: "≤", le: "≤", leqslant: "≤", geq: "≥", ge: "≥", geqslant: "≥",
	lt: "<", gt: ">", cdot: "·", times: "×", div: "÷", pm: "±", mp: "∓", to: "→", rightarrow: "→", longrightarrow: "→",
	mapsto: "↦", Rightarrow: "⇒", implies: "⇒", Leftarrow: "⇐", iff: "⇔", Leftrightarrow: "⇔", infty: "∞",
	subset: "⊂", subseteq: "⊆", subsetneq: "⊊", supset: "⊃", supseteq: "⊇", cup: "∪", cap: "∩", setminus: "∖",
	emptyset: "∅", varnothing: "∅", forall: "∀", exists: "∃", nexists: "∄", neg: "¬", lnot: "¬", land: "∧", wedge: "∧",
	lor: "∨", vee: "∨", approx: "≈", equiv: "≡", cong: "≅", sim: "∼", simeq: "≃", propto: "∝", mid: "|", circ: "∘",
	partial: "∂", nabla: "∇", sum: "∑", prod: "∏", int: "∫", oint: "∮", angle: "∠", perp: "⊥", parallel: "∥",
	ldots: "…", cdots: "…", dots: "…", prime: "′", degree: "°", aleph: "ℵ", hbar: "ℏ", ell: "ℓ",
	lim: "lim", sup: "sup", inf: "inf", max: "max", min: "min", sin: "sin", cos: "cos", tan: "tan", log: "log",
	ln: "ln", exp: "exp", det: "det", deg: "deg", gcd: "gcd", mod: "mod", bmod: "mod",
	lbrace: "", rbrace: "", langle: "⟨", rangle: "⟩", lvert: "|", rvert: "|", vert: "|", lVert: "‖", rVert: "‖",
};

/** Font and text wrappers whose argument is the content. */
const WRAPPER = /\\(?:mathbb|mathbf|mathrm|mathcal|mathit|mathsf|mathfrak|mathscr|mathtt|boldsymbol|bm|operatorname\*?|text|textbf|textit|textrm|textsf|mbox|hbox|underline|overline|widehat|widetilde|hat|bar|vec|tilde|dot|ddot)\s*\{([^{}]*)\}/g;
const FRAC = /\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g;
const SQRT = /\\sqrt\s*(?:\[([^\]]*)\])?\s*\{([^{}]*)\}/g;
const SIZING = /\\(?:left|right|big|Big|bigg|Bigg|bigl|bigr|Bigl|Bigr|biggl|biggr|middle|displaystyle|textstyle|scriptstyle|limits|nolimits)\b/g;
const SPACING = /\\(?:quad|qquad|[,;:! ]|enspace|thinspace)/g;

/** A formula's TeX as plain text (not yet lower-cased or de-accented). */
export function texToPlain(tex: string): string {
	let out = tex.replace(SIZING, "").replace(SPACING, " ");
	// Innermost groups first; a few rounds cover realistic nesting.
	for (let round = 0; round < 4; round++) {
		const before = out;
		out = out
			.replace(WRAPPER, "$1")
			.replace(FRAC, "$1/$2")
			.replace(SQRT, (_match, index: string | undefined, body: string) => `${index ?? ""}√${body}`);
		if (out === before) break;
	}
	out = out.replace(/\\([A-Za-z]+)/g, (_match, name: string) => SYMBOLS[name] ?? name);
	out = out.replace(/\\(.)/g, "$1"); // \{ \} \% \$ …
	return out.replace(/[{}]/g, "");
}

/** Split text with `$…$` / `$$…$$` math into units. An unclosed `$` stays
 *  text. `\$` is a literal dollar. */
export function splitGlossaryUnits(value: string): GlossaryUnit[] {
	const units: GlossaryUnit[] = [];
	let textStart = 0;
	let i = 0;
	const pushText = (end: number) => {
		if (end > textStart) units.push({ kind: "text", text: value.slice(textStart, end) });
	};
	while (i < value.length) {
		if (value[i] === "\\" && value[i + 1] === "$") {
			i += 2;
			continue;
		}
		if (value[i] !== "$") {
			i++;
			continue;
		}
		const fence = value[i + 1] === "$" ? "$$" : "$";
		let close = value.indexOf(fence, i + fence.length);
		while (close !== -1 && value[close - 1] === "\\") close = value.indexOf(fence, close + 1);
		if (close === -1) break;
		const tex = value.slice(i + fence.length, close);
		if (!tex.trim()) {
			i = close + fence.length;
			continue;
		}
		pushText(i);
		units.push({ kind: "math", tex });
		i = close + fence.length;
		textStart = i;
	}
	pushText(value.length);
	return units;
}

const WORD = /[\p{L}\p{N}]/u;
const SPACE = /\s/u;

/** One character's normalized form (may be empty or longer). */
function normalizeChar(char: string): string {
	return char.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase();
}

/** Normalize units, keeping each character's origin. */
export function normalizeGlossaryUnits(units: readonly GlossaryUnit[]): NormalizedUnits {
	// 1. characters, spaces as " ".
	const chars: string[] = [];
	const origins: GlossaryCharOrigin[] = [];
	const push = (value: string, origin: GlossaryCharOrigin) => {
		for (const char of value) {
			if (SPACE.test(char)) {
				chars.push(" ");
				origins.push(origin);
				continue;
			}
			for (const piece of normalizeChar(char)) {
				chars.push(piece);
				origins.push(origin);
			}
		}
	};
	units.forEach((unit, index) => {
		if (unit.kind === "text") {
			let offset = 0;
			for (const char of unit.text) {
				push(char, { unit: index, offset });
				offset += char.length;
			}
		} else {
			// A formula is one unit; spaces around it come from the text.
			push(texToPlain(unit.tex).replace(/\s+/g, " ").trim(), { unit: index, offset: 0 });
		}
	});
	// 2. spaces: collapse, then drop next to anything not a letter or digit.
	const collapsed: number[] = [];
	for (let i = 0; i < chars.length; i++) {
		if (chars[i] === " " && (collapsed.length === 0 || chars[collapsed[collapsed.length - 1]!] === " ")) continue;
		collapsed.push(i);
	}
	const kept: number[] = [];
	for (let k = 0; k < collapsed.length; k++) {
		const i = collapsed[k]!;
		if (chars[i] === " ") {
			const prev = kept.length > 0 ? chars[kept[kept.length - 1]!]! : "";
			const next = k + 1 < collapsed.length ? chars[collapsed[k + 1]!]! : "";
			if (!WORD.test(prev) || !WORD.test(next)) continue;
		}
		kept.push(i);
	}
	return { text: kept.map((i) => chars[i]).join(""), origins: kept.map((i) => origins[i]!) };
}

/** A term (or alias) as the matcher compares it. */
export function glossaryKey(value: string): string {
	return normalizeGlossaryUnits(splitGlossaryUnits(value)).text;
}

/** Letters and digits in a key: shorter keys are not marked (noise). */
export function glossaryKeyWeight(key: string): number {
	let count = 0;
	for (const char of key) if (WORD.test(char)) count++;
	return count;
}

/** A term's plain-text reading, for search boxes and the tutor's signal:
 *  math read as text, spaces collapsed, accents kept. */
export function glossaryPlainText(value: string): string {
	return splitGlossaryUnits(value)
		.map((unit) => (unit.kind === "text" ? unit.text : texToPlain(unit.tex)))
		.join("")
		.replace(/\s+/g, " ")
		.trim();
}
