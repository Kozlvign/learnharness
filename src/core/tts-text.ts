/**
 * Read aloud (fork feature, docs/reading-flow.md): the tutor's Markdown as
 * text a speech voice can say. Pure and browser-safe.
 *
 * - Markdown syntax goes; link texts, image descriptions and inline code stay.
 * - Code blocks become "code block" and Mermaid diagrams "diagram"; the
 *   collapsed `> [!DETAILS]` blocks are left out (the learner did not open them).
 * - LaTeX is read in words, in the tutor's language: `\frac{a}{b}` "a over b",
 *   `\sqrt{x}` "the square root of x", `x^2` "x squared", `s \in \mathbb{Q}`
 *   "s is in the rationals", `\neq` "is not equal to", and so on.
 */
import { transformMathDelimiters } from "./math-delims.ts";

export type SpeechLocale = "en" | "pt-BR";

interface Words {
	codeBlock: string;
	diagram: string;
	over: string;
	sqrt: (x: string) => string;
	root: (n: string, x: string) => string;
	squared: string;
	cubed: string;
	power: (x: string) => string;
	sub: (x: string) => string;
	setIn: (set: string) => string;
	setNotIn: (set: string) => string;
	set: (set: string) => string;
	sets: Record<string, string>;
	limit: (under: string) => string;
	sum: (from: string, to: string) => string;
	integral: (from: string, to: string) => string;
	symbols: Record<string, string>;
	operators: Record<string, string>;
}

const PT: Words = {
	codeBlock: "bloco de código",
	diagram: "diagrama",
	over: "sobre",
	sqrt: (x) => `raiz de ${x}`,
	root: (n, x) => `raiz de índice ${n} de ${x}`,
	squared: "ao quadrado",
	cubed: "ao cubo",
	power: (x) => `elevado a ${x}`,
	sub: (x) => `índice ${x}`,
	setIn: (set) => `pertence aos ${set}`,
	setNotIn: (set) => `não pertence aos ${set}`,
	set: (set) => `o conjunto dos ${set}`,
	sets: { N: "naturais", Z: "inteiros", Q: "racionais", R: "reais", C: "complexos", I: "irracionais" },
	limit: (under) => (under ? `o limite quando ${under} de` : "o limite de"),
	sum: (from, to) => (from || to ? `a soma${from ? ` de ${from}` : ""}${to ? ` até ${to}` : ""} de` : "a soma de"),
	integral: (from, to) => (from || to ? `a integral${from ? ` de ${from}` : ""}${to ? ` até ${to}` : ""} de` : "a integral de"),
	symbols: {
		neq: "diferente de", ne: "diferente de", le: "menor ou igual a", leq: "menor ou igual a", ge: "maior ou igual a", geq: "maior ou igual a",
		lt: "menor que", gt: "maior que", approx: "aproximadamente", equiv: "equivalente a", sim: "semelhante a",
		cdot: "vezes", times: "vezes", div: "dividido por", pm: "mais ou menos", mp: "menos ou mais",
		to: "tende a", rightarrow: "tende a", Rightarrow: "implica", implies: "implica", Leftarrow: "é implicado por",
		iff: "se e somente se", Leftrightarrow: "se e somente se", leftrightarrow: "equivale a", mapsto: "leva em",
		in: "pertence a", notin: "não pertence a", subset: "está contido em", subseteq: "está contido em", supset: "contém", supseteq: "contém",
		cup: "união", cap: "interseção", emptyset: "conjunto vazio", varnothing: "conjunto vazio", setminus: "menos",
		forall: "para todo", exists: "existe", nexists: "não existe", neg: "não", lnot: "não", land: "e", wedge: "e", lor: "ou", vee: "ou",
		infty: "infinito", partial: "derivada parcial de", nabla: "nabla", degree: "graus", circ: "composta com",
		ldots: ", ", cdots: ", ", dots: ", ", vdots: ", ", therefore: "portanto", because: "porque", perp: "perpendicular a", parallel: "paralelo a",
		angle: "ângulo", triangle: "triângulo", mid: "divide", nmid: "não divide", "%": "por cento", prime: "linha",
		sin: "seno de", cos: "cosseno de", tan: "tangente de", sen: "seno de", tg: "tangente de", cot: "cotangente de", sec: "secante de", csc: "cossecante de",
		log: "log de", ln: "logaritmo natural de", exp: "exponencial de", max: "máximo de", min: "mínimo de", det: "determinante de", gcd: "mdc de",
		alpha: "alfa", beta: "beta", gamma: "gama", Gamma: "gama", delta: "delta", Delta: "delta", epsilon: "épsilon", varepsilon: "épsilon",
		zeta: "zeta", eta: "eta", theta: "teta", Theta: "teta", vartheta: "teta", iota: "iota", kappa: "capa", lambda: "lambda", Lambda: "lambda",
		mu: "mi", nu: "ni", xi: "csi", Xi: "csi", pi: "pi", Pi: "pi", rho: "rô", sigma: "sigma", Sigma: "sigma", tau: "tau", upsilon: "úpsilon",
		phi: "fi", varphi: "fi", Phi: "fi", chi: "qui", psi: "psi", Psi: "psi", omega: "ômega", Omega: "ômega",
	},
	operators: { "=": "igual a", "+": "mais", "-": "menos", "<": "menor que", ">": "maior que", "/": "sobre", "*": "vezes", "!": " fatorial", "'": " linha" },
};

const EN: Words = {
	codeBlock: "code block",
	diagram: "diagram",
	over: "over",
	sqrt: (x) => `the square root of ${x}`,
	root: (n, x) => `the root of index ${n} of ${x}`,
	squared: "squared",
	cubed: "cubed",
	power: (x) => `to the power of ${x}`,
	sub: (x) => `sub ${x}`,
	setIn: (set) => `is in the ${set}`,
	setNotIn: (set) => `is not in the ${set}`,
	set: (set) => `the ${set}`,
	sets: { N: "natural numbers", Z: "integers", Q: "rationals", R: "real numbers", C: "complex numbers", I: "irrationals" },
	limit: (under) => (under ? `the limit as ${under} of` : "the limit of"),
	sum: (from, to) => (from || to ? `the sum${from ? ` from ${from}` : ""}${to ? ` to ${to}` : ""} of` : "the sum of"),
	integral: (from, to) => (from || to ? `the integral${from ? ` from ${from}` : ""}${to ? ` to ${to}` : ""} of` : "the integral of"),
	symbols: {
		neq: "is not equal to", ne: "is not equal to", le: "is less than or equal to", leq: "is less than or equal to",
		ge: "is greater than or equal to", geq: "is greater than or equal to", lt: "is less than", gt: "is greater than",
		approx: "is approximately", equiv: "is equivalent to", sim: "is similar to",
		cdot: "times", times: "times", div: "divided by", pm: "plus or minus", mp: "minus or plus",
		to: "goes to", rightarrow: "goes to", Rightarrow: "implies", implies: "implies", Leftarrow: "is implied by",
		iff: "if and only if", Leftrightarrow: "if and only if", leftrightarrow: "is equivalent to", mapsto: "maps to",
		in: "is in", notin: "is not in", subset: "is a subset of", subseteq: "is a subset of", supset: "contains", supseteq: "contains",
		cup: "union", cap: "intersection", emptyset: "the empty set", varnothing: "the empty set", setminus: "minus",
		forall: "for all", exists: "there exists", nexists: "there is no", neg: "not", lnot: "not", land: "and", wedge: "and", lor: "or", vee: "or",
		infty: "infinity", partial: "the partial derivative of", nabla: "nabla", degree: "degrees", circ: "composed with",
		ldots: ", ", cdots: ", ", dots: ", ", vdots: ", ", therefore: "therefore", because: "because", perp: "is perpendicular to", parallel: "is parallel to",
		angle: "angle", triangle: "triangle", mid: "divides", nmid: "does not divide", "%": "percent", prime: "prime",
		sin: "sine of", cos: "cosine of", tan: "tangent of", cot: "cotangent of", sec: "secant of", csc: "cosecant of",
		log: "log of", ln: "the natural log of", exp: "the exponential of", max: "the maximum of", min: "the minimum of", det: "the determinant of", gcd: "the gcd of",
		alpha: "alpha", beta: "beta", gamma: "gamma", Gamma: "gamma", delta: "delta", Delta: "delta", epsilon: "epsilon", varepsilon: "epsilon",
		zeta: "zeta", eta: "eta", theta: "theta", Theta: "theta", vartheta: "theta", iota: "iota", kappa: "kappa", lambda: "lambda", Lambda: "lambda",
		mu: "mu", nu: "nu", xi: "xi", Xi: "xi", pi: "pi", Pi: "pi", rho: "rho", sigma: "sigma", Sigma: "sigma", tau: "tau", upsilon: "upsilon",
		phi: "phi", varphi: "phi", Phi: "phi", chi: "chi", psi: "psi", Psi: "psi", omega: "omega", Omega: "omega",
	},
	operators: { "=": "equals", "+": "plus", "-": "minus", "<": "is less than", ">": "is greater than", "/": "over", "*": "times", "!": " factorial", "'": " prime" },
};

const WORDS: Record<SpeechLocale, Words> = { en: EN, "pt-BR": PT };

/** Commands whose argument is read as it is (text inside math). */
const TEXT_COMMANDS = new Set(["text", "textrm", "textit", "textbf", "mathrm", "mathit", "mathbf", "mathsf", "mathcal", "mathscr", "mathfrak", "operatorname", "boldsymbol", "bm", "vec", "hat", "bar", "overline", "underline", "widehat", "tilde", "dot", "ddot"]);
/** Commands that only size, space or style: said as nothing. */
const SILENT_COMMANDS = new Set(["left", "right", "big", "Big", "bigg", "Bigg", "bigl", "bigr", "Bigl", "Bigr", "middle", "displaystyle", "textstyle", "scriptstyle",
	"limits", "nolimits", "quad", "qquad", "displaylimits", "phantom", "label", "tag", "nonumber", "notag", "begin", "end", "cr", "hline"]);

/** Reads LaTeX in words. Unknown commands keep their name; braces vanish. */
export function latexToSpeech(tex: string, locale: SpeechLocale = "en"): string {
	const w = WORDS[locale];
	let i = 0;

	const skipSpaces = () => { while (i < tex.length && /\s/.test(tex[i]!)) i++; };
	/** A `{…}` group (balanced), one command, or one character. */
	const readGroupRaw = (): string => {
		skipSpaces();
		if (i >= tex.length) return "";
		if (tex[i] === "{") {
			let depth = 0;
			const start = i;
			for (; i < tex.length; i++) {
				if (tex[i] === "\\") { i++; continue; }
				if (tex[i] === "{") depth++;
				else if (tex[i] === "}" && --depth === 0) { i++; return tex.slice(start + 1, i - 1); }
			}
			return tex.slice(start + 1);
		}
		if (tex[i] === "\\") {
			const start = i++;
			if (/[A-Za-z]/.test(tex[i] ?? "")) while (i < tex.length && /[A-Za-z]/.test(tex[i]!)) i++;
			else i++;
			return tex.slice(start, i);
		}
		return tex[i++]!;
	};
	const readCommandName = (): string => {
		// i is just past the backslash.
		const start = i;
		if (/[A-Za-z]/.test(tex[i] ?? "")) while (i < tex.length && /[A-Za-z]/.test(tex[i]!)) i++;
		else i++;
		return tex.slice(start, i);
	};
	/** `\mathbb{X}` (or `\mathbb X`) next, without consuming anything else. */
	const peekSet = (): string | null => {
		const m = /^\s*\\mathbb\s*(?:\{\s*([A-Za-z])\s*\}|([A-Za-z]))/.exec(tex.slice(i));
		if (!m) return null;
		const letter = (m[1] ?? m[2])!.toUpperCase();
		if (!w.sets[letter]) return null;
		i += m[0].length;
		return w.sets[letter]!;
	};
	/** Optional `_{…}` and `^{…}` after a big operator, in either order. */
	const readLimits = (): { from: string; to: string } => {
		let from = "";
		let to = "";
		for (let k = 0; k < 2; k++) {
			skipSpaces();
			if (tex[i] === "_") { i++; from = speak(readGroupRaw()); }
			else if (tex[i] === "^") { i++; to = speak(readGroupRaw()); }
		}
		return { from, to };
	};
	const power = (raw: string): string => {
		const said = speak(raw).trim();
		if (said === "2") return w.squared;
		if (said === "3") return w.cubed;
		return w.power(said);
	};

	const speak = (source: string): string => {
		const saved = { tex, i };
		tex = source;
		i = 0;
		const out: string[] = [];
		while (i < tex.length) {
			const c = tex[i]!;
			if (c === "\\") {
				i++;
				const name = readCommandName();
				if (name === "\\") { out.push(", "); continue; }
				if (name === "frac" || name === "dfrac" || name === "tfrac" || name === "cfrac") {
					const a = speak(readGroupRaw());
					const b = speak(readGroupRaw());
					out.push(` ${a} ${w.over} ${b} `);
				} else if (name === "sqrt") {
					skipSpaces();
					let index = "";
					if (tex[i] === "[") {
						const close = tex.indexOf("]", i);
						index = speak(tex.slice(i + 1, close < 0 ? tex.length : close));
						i = close < 0 ? tex.length : close + 1;
					}
					const x = speak(readGroupRaw());
					out.push(` ${index ? w.root(index.trim(), x.trim()) : w.sqrt(x.trim())} `);
				} else if (name === "in" || name === "notin") {
					const set = peekSet();
					out.push(` ${set ? (name === "in" ? w.setIn(set) : w.setNotIn(set)) : w.symbols[name]} `);
				} else if (name === "mathbb") {
					const letter = readGroupRaw().trim().toUpperCase();
					out.push(` ${w.sets[letter] ? w.set(w.sets[letter]!) : letter} `);
				} else if (name === "lim" || name === "liminf" || name === "limsup") {
					skipSpaces();
					let under = "";
					if (tex[i] === "_") { i++; under = speak(readGroupRaw()).trim(); }
					out.push(` ${w.limit(under)} `);
				} else if (name === "sum" || name === "prod") {
					const { from, to } = readLimits();
					out.push(` ${w.sum(from.trim(), to.trim())} `);
				} else if (name === "int" || name === "iint" || name === "oint") {
					const { from, to } = readLimits();
					out.push(` ${w.integral(from.trim(), to.trim())} `);
				} else if (TEXT_COMMANDS.has(name)) {
					const arg = readGroupRaw();
					out.push(` ${name.startsWith("text") ? arg : speak(arg)} `);
				} else if (SILENT_COMMANDS.has(name)) {
					// \left( … \right): the delimiter after it is silent too.
					if ((name === "left" || name === "right" || name.startsWith("big") || name.startsWith("Big") || name === "middle") && i < tex.length) {
						if (tex[i] === "\\") { i++; readCommandName(); } else i++;
					}
					if (name === "begin" || name === "end") readGroupRaw();
					out.push(" ");
				} else if (name === "," || name === ";" || name === ":" || name === "!" || name === " ") {
					out.push(" ");
				} else if (name === "{" || name === "}" || name === "|" || name === "_" || name === "&" || name === "#" || name === "$") {
					out.push(name === "|" ? " " : ` ${name === "{" || name === "}" ? "" : name} `);
				} else if (name === "%") {
					out.push(` ${w.symbols["%"]} `);
				} else {
					out.push(` ${w.symbols[name] ?? name} `);
				}
				continue;
			}
			if (c === "^") {
				i++;
				out.push(` ${power(readGroupRaw())} `);
				continue;
			}
			if (c === "_") {
				i++;
				out.push(` ${w.sub(speak(readGroupRaw()).trim())} `);
				continue;
			}
			if (c === "{" || c === "}") { i++; out.push(" "); continue; }
			if (c === "&") { i++; out.push(" "); continue; }
			if (c === "|") { i++; out.push(" "); continue; }
			if (c === "~") { i++; out.push(" "); continue; }
			// `<=` / `>=` / `!=` typed plainly.
			const two = tex.slice(i, i + 2);
			if (two === "<=" || two === ">=" || two === "!=") {
				i += 2;
				out.push(` ${w.symbols[two === "<=" ? "le" : two === ">=" ? "ge" : "neq"]} `);
				continue;
			}
			if (w.operators[c] !== undefined) {
				i++;
				const word = w.operators[c]!;
				out.push(word.startsWith(" ") ? word : ` ${word} `);
				continue;
			}
			out.push(c);
			i++;
		}
		const said = out.join("").replace(/\s+/g, " ").replace(/\s+([,.;:])/g, "$1").trim();
		tex = saved.tex;
		i = saved.i;
		return said;
	};

	return speak(tex);
}

const DETAILS_OPEN = /^\s{0,3}>\s?\[!details\]/i;
const ALERT_MARKER = /^\[!(?:note|tip|important|warning|caution)\]\s*/i;

/** The Markdown of a tutor message as text to read aloud. */
export function speechTextFromMarkdown(markdown: string, locale: SpeechLocale = "en"): string {
	const w = WORDS[locale];
	let text = transformMathDelimiters(markdown.replace(/\r\n?/g, "\n"));

	// Fenced code: a word in its place (``` and ~~~ fences).
	text = text.replace(/^([ \t]*)(`{3,}|~{3,})([^\n]*)\n[\s\S]*?(?:\n\1?\2[ \t]*(?=\n|$)|(?![\s\S]))/gm, (_m, _indent, _fence, info: string) =>
		`\n${/^\s*mermaid\b/i.test(info) ? w.diagram : w.codeBlock}.\n`);

	// Collapsed depth: a `> [!DETAILS]` quote is left out, line by line until the quote ends.
	const kept: string[] = [];
	let skipping = false;
	for (const line of text.split("\n")) {
		if (DETAILS_OPEN.test(line)) { skipping = true; continue; }
		if (skipping && /^\s{0,3}>/.test(line)) continue;
		skipping = false;
		kept.push(line);
	}
	text = kept.join("\n");

	// Math in words: display first, then inline (escaped dollars stay text).
	const spoken: string[] = [];
	const hold = (said: string) => `\u0000${spoken.push(said) - 1}\u0000`;
	text = text.replace(/\$\$([\s\S]+?)\$\$/g, (_m, tex: string) => `\n${hold(latexToSpeech(tex, locale))}.\n`);
	text = text.replace(/(^|[^\\$])\$(?!\s)((?:\\\$|[^$\n])+?)\$(?!\d)/g, (_m, lead: string, tex: string) => `${lead}${hold(latexToSpeech(tex, locale))}`);

	const lines = text.split("\n").map((raw) => {
		let line = raw;
		line = line.replace(/^\s{0,3}(?:>\s?)+/, ""); // quotes
		line = line.replace(ALERT_MARKER, "");
		if (/^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line)) return ""; // table rules
		if (/^\s*(?:[-*_]\s*){3,}$/.test(line)) return ""; // thematic breaks
		line = line.replace(/^\s*#{1,6}\s+(.*?)\s*#*\s*$/, "$1.");
		line = line.replace(/^\s*[-*+]\s+\[[ xX]\]\s+/, "");
		line = line.replace(/^\s*[-*+]\s+/, "");
		line = line.replace(/^\s*(\d+)[.)]\s+/, "$1. ");
		if (line.includes("|")) line = line.replace(/^\s*\||\|\s*$/g, "").replace(/\s*\|\s*/g, ", ");
		line = line.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
		line = line.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
		line = line.replace(/<\/?[A-Za-z][^>]*>/g, " ");
		line = line.replace(/`+([^`]+)`+/g, "$1");
		line = line.replace(/(\*\*|__)(.+?)\1/g, "$2").replace(/(\*|_)(?=\S)(.+?)(?<=\S)\1/g, "$2").replace(/~~(.+?)~~/g, "$1");
		line = line.replace(/\\([\\`*_{}[\]()#+\-.!$|>~])/g, "$1");
		return line.trim();
	});

	// A line that ends without punctuation still ends a phrase: the voice pauses there.
	const joined = lines
		.filter((line) => line !== "")
		.map((line) => (/[.!?:;,…]$/.test(line) || /\u0000$/.test(line) ? line : `${line}.`))
		.join("\n");
	return joined
		.replace(/\u0000(\d+)\u0000/g, (_m, n: string) => spoken[Number(n)] ?? "")
		.replace(/[ \t]+/g, " ")
		.replace(/ ([,.;:!?])/g, "$1")
		.replace(/\.{2,}/g, ".")
		.replace(/([.!?:;])\./g, "$1")
		.trim();
}

/** Short pieces for the voice, cut at sentence ends (some voices stop
 *  partway through a long utterance); a long sentence is cut at commas,
 *  then between words. */
export function splitSpeechChunks(text: string, max = 220): string[] {
	const sentences = text
		.split(/\n+|(?<=[.!?;:])\s+/)
		.map((s) => s.trim())
		.filter(Boolean);
	const chunks: string[] = [];
	for (const sentence of sentences) {
		if (sentence.length <= max) { chunks.push(sentence); continue; }
		let current = "";
		for (const part of sentence.split(/(?<=,)\s+/)) {
			if (part.length > max) {
				if (current) { chunks.push(current); current = ""; }
				let piece = "";
				for (const word of part.split(/\s+/)) {
					if (piece && piece.length + word.length + 1 > max) { chunks.push(piece); piece = word; }
					else piece = piece ? `${piece} ${word}` : word;
				}
				if (piece) chunks.push(piece);
				continue;
			}
			if (current && current.length + part.length + 1 > max) { chunks.push(current); current = part; }
			else current = current ? `${current} ${part}` : part;
		}
		if (current) chunks.push(current);
	}
	return chunks;
}
