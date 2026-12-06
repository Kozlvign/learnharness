/**
 * Safe mathematical and boolean expression evaluator for declarative
 * mini-sandboxes (`explainer` kind "sandbox").
 *
 * Pure recursive-descent parser + AST evaluator: NO `eval`, NO `new Function`,
 * NO property access, NO prototype traversal. Bounded length, token count,
 * and recursion depth so untrusted model expressions can never hang or execute code.
 */

const MAX_EXPR_LENGTH = 512;
const MAX_TOKENS = 200;
const MAX_DEPTH = 32;

const CONSTANTS: Record<string, number> = Object.freeze({
	pi: Math.PI,
	PI: Math.PI,
	e: Math.E,
	E: Math.E,
	tau: Math.PI * 2,
});

const FUNCTIONS: Record<string, (...args: number[]) => number> = Object.freeze({
	sin: (x) => Math.sin(x),
	cos: (x) => Math.cos(x),
	tan: (x) => Math.tan(x),
	asin: (x) => Math.asin(x),
	acos: (x) => Math.acos(x),
	atan: (x) => Math.atan(x),
	atan2: (y, x) => Math.atan2(y, x),
	sqrt: (x) => Math.sqrt(x),
	abs: (x) => Math.abs(x),
	log: (x) => Math.log10(x),
	log10: (x) => Math.log10(x),
	log2: (x) => Math.log2(x),
	ln: (x) => Math.log(x),
	exp: (x) => Math.exp(x),
	floor: (x) => Math.floor(x),
	ceil: (x) => Math.ceil(x),
	round: (x) => Math.round(x),
	sign: (x) => Math.sign(x),
	min: (...args) => (args.length ? Math.min(...args) : Number.NaN),
	max: (...args) => (args.length ? Math.max(...args) : Number.NaN),
	pow: (a, b) => Math.pow(a, b),
	clamp: (v, lo, hi) => Math.min(Math.max(v, lo), hi),
});

type TokenType = "num" | "id" | "op" | "lparen" | "rparen" | "comma";
interface Token {
	type: TokenType;
	value: string;
}

export type MathAst =
	| { kind: "num"; value: number }
	| { kind: "var"; name: string }
	| { kind: "unary"; op: "+" | "-" | "!"; arg: MathAst }
	| { kind: "binary"; op: string; left: MathAst; right: MathAst }
	| { kind: "call"; name: string; args: MathAst[] };

function tokenize(source: string): Token[] {
	if (typeof source !== "string") throw new Error("Expression must be a string.");
	const trimmed = source.trim();
	if (!trimmed) throw new Error("Expression is empty.");
	if (trimmed.length > MAX_EXPR_LENGTH) throw new Error("Expression is too long.");

	const tokens: Token[] = [];
	let i = 0;
	while (i < trimmed.length) {
		const ch = trimmed[i]!;
		if (/\s/.test(ch)) {
			i++;
			continue;
		}
		if (tokens.length >= MAX_TOKENS) throw new Error("Expression has too many tokens.");

		if ((ch >= "0" && ch <= "9") || (ch === "." && i + 1 < trimmed.length && trimmed[i + 1]! >= "0" && trimmed[i + 1]! <= "9")) {
			const start = i;
			let sawDot = false;
			while (i < trimmed.length) {
				const c = trimmed[i]!;
				if (c >= "0" && c <= "9") {
					i++;
				} else if (c === "." && !sawDot) {
					sawDot = true;
					i++;
				} else {
					break;
				}
			}
			if (i < trimmed.length && (trimmed[i] === "e" || trimmed[i] === "E")) {
				const expStart = i;
				i++;
				if (i < trimmed.length && (trimmed[i] === "+" || trimmed[i] === "-")) i++;
				const digitStart = i;
				while (i < trimmed.length && trimmed[i]! >= "0" && trimmed[i]! <= "9") i++;
				if (i === digitStart) i = expStart;
			}
			tokens.push({ type: "num", value: trimmed.slice(start, i) });
			continue;
		}

		if ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_") {
			const start = i;
			while (i < trimmed.length && /[A-Za-z0-9_]/.test(trimmed[i]!)) i++;
			tokens.push({ type: "id", value: trimmed.slice(start, i) });
			continue;
		}

		const two = trimmed.slice(i, i + 2);
		if (two === "<=" || two === ">=" || two === "==" || two === "!=" || two === "&&" || two === "||" || two === "**") {
			tokens.push({ type: "op", value: two === "**" ? "^" : two });
			i += 2;
			continue;
		}

		if ("+-*/%^<>!".includes(ch)) {
			tokens.push({ type: "op", value: ch });
			i++;
			continue;
		}
		if (ch === "(") {
			tokens.push({ type: "lparen", value: "(" });
			i++;
			continue;
		}
		if (ch === ")") {
			tokens.push({ type: "rparen", value: ")" });
			i++;
			continue;
		}
		if (ch === ",") {
			tokens.push({ type: "comma", value: "," });
			i++;
			continue;
		}

		throw new Error(`Unexpected character "${ch}" in expression.`);
	}
	return tokens;
}

export function parseSafeMath(source: string): MathAst {
	const tokens = tokenize(source);
	let pos = 0;

	const peek = (): Token | undefined => tokens[pos];
	const next = (): Token => {
		const t = tokens[pos];
		if (!t) throw new Error("Unexpected end of expression.");
		pos++;
		return t;
	};

	function parseOr(depth: number): MathAst {
		if (depth > MAX_DEPTH) throw new Error("Expression is too deeply nested.");
		let left = parseAnd(depth + 1);
		while (peek()?.type === "op" && peek()?.value === "||") {
			next();
			left = { kind: "binary", op: "||", left, right: parseAnd(depth + 1) };
		}
		return left;
	}

	function parseAnd(depth: number): MathAst {
		let left = parseCompare(depth + 1);
		while (peek()?.type === "op" && peek()?.value === "&&") {
			next();
			left = { kind: "binary", op: "&&", left, right: parseCompare(depth + 1) };
		}
		return left;
	}

	function parseCompare(depth: number): MathAst {
		let left = parseAdd(depth + 1);
		while (peek()?.type === "op" && ["<", "<=", ">", ">=", "==", "!="].includes(peek()!.value)) {
			const op = next().value;
			left = { kind: "binary", op, left, right: parseAdd(depth + 1) };
		}
		return left;
	}

	function parseAdd(depth: number): MathAst {
		let left = parseMul(depth + 1);
		while (peek()?.type === "op" && (peek()!.value === "+" || peek()!.value === "-")) {
			const op = next().value;
			left = { kind: "binary", op, left, right: parseMul(depth + 1) };
		}
		return left;
	}

	function parseMul(depth: number): MathAst {
		let left = parseUnary(depth + 1);
		while (peek()?.type === "op" && (peek()!.value === "*" || peek()!.value === "/" || peek()!.value === "%")) {
			const op = next().value;
			left = { kind: "binary", op, left, right: parseUnary(depth + 1) };
		}
		return left;
	}

	function parseUnary(depth: number): MathAst {
		if (depth > MAX_DEPTH) throw new Error("Expression is too deeply nested.");
		const t = peek();
		if (t?.type === "op" && (t.value === "+" || t.value === "-" || t.value === "!")) {
			next();
			return { kind: "unary", op: t.value, arg: parseUnary(depth + 1) };
		}
		return parsePower(depth + 1);
	}

	function parsePower(depth: number): MathAst {
		const left = parsePrimary(depth + 1);
		if (peek()?.type === "op" && peek()!.value === "^") {
			next();
			return { kind: "binary", op: "^", left, right: parseUnary(depth + 1) };
		}
		return left;
	}

	function parsePrimary(depth: number): MathAst {
		if (depth > MAX_DEPTH) throw new Error("Expression is too deeply nested.");
		const t = next();
		if (t.type === "num") {
			const value = Number(t.value);
			if (!Number.isFinite(value)) throw new Error(`Invalid number "${t.value}".`);
			return { kind: "num", value };
		}
		if (t.type === "id") {
			if (peek()?.type === "lparen") {
				if (!Object.prototype.hasOwnProperty.call(FUNCTIONS, t.value)) {
					throw new Error(`Unknown function "${t.value}".`);
				}
				next(); // (
				const args: MathAst[] = [];
				if (peek()?.type !== "rparen") {
					args.push(parseOr(depth + 1));
					while (peek()?.type === "comma") {
						next();
						args.push(parseOr(depth + 1));
					}
				}
				if (next().type !== "rparen") throw new Error(`Missing closing ")" after ${t.value}(...).`);
				if (args.length === 0 || args.length > 4) throw new Error(`Function "${t.value}" expects 1–4 arguments.`);
				return { kind: "call", name: t.value, args };
			}
			return { kind: "var", name: t.value };
		}
		if (t.type === "lparen") {
			const inner = parseOr(depth + 1);
			if (next().type !== "rparen") throw new Error('Missing closing ")".');
			return inner;
		}
		throw new Error(`Unexpected token "${t.value}".`);
	}

	const ast = parseOr(0);
	if (pos < tokens.length) throw new Error(`Unexpected trailing token "${tokens[pos]!.value}".`);
	return ast;
}

export function evaluateSafeMathAst(ast: MathAst, env: Readonly<Record<string, number>>): number {
	switch (ast.kind) {
		case "num":
			return ast.value;
		case "var": {
			if (Object.prototype.hasOwnProperty.call(env, ast.name)) {
				const v = env[ast.name]!;
				return Number.isFinite(v) ? v : Number.NaN;
			}
			if (Object.prototype.hasOwnProperty.call(CONSTANTS, ast.name)) return CONSTANTS[ast.name]!;
			return Number.NaN;
		}
		case "unary": {
			const v = evaluateSafeMathAst(ast.arg, env);
			if (ast.op === "+") return +v;
			if (ast.op === "-") return -v;
			return v ? 0 : 1;
		}
		case "binary": {
			if (ast.op === "&&") return evaluateSafeMathAst(ast.left, env) && evaluateSafeMathAst(ast.right, env) ? 1 : 0;
			if (ast.op === "||") return evaluateSafeMathAst(ast.left, env) || evaluateSafeMathAst(ast.right, env) ? 1 : 0;
			const l = evaluateSafeMathAst(ast.left, env);
			const r = evaluateSafeMathAst(ast.right, env);
			switch (ast.op) {
				case "+": return l + r;
				case "-": return l - r;
				case "*": return l * r;
				case "/": return r === 0 ? Number.NaN : l / r;
				case "%": return r === 0 ? Number.NaN : l % r;
				case "^": return Math.pow(l, r);
				case "<": return l < r ? 1 : 0;
				case "<=": return l <= r ? 1 : 0;
				case ">": return l > r ? 1 : 0;
				case ">=": return l >= r ? 1 : 0;
				case "==": return Math.abs(l - r) <= 1e-9 ? 1 : 0;
				case "!=": return Math.abs(l - r) > 1e-9 ? 1 : 0;
				default: return Number.NaN;
			}
		}
		case "call": {
			const fn = FUNCTIONS[ast.name];
			if (!fn) return Number.NaN;
			const args = ast.args.map((arg) => evaluateSafeMathAst(arg, env));
			return fn(...args);
		}
	}
}

export function evaluateSafeMath(source: string, env: Readonly<Record<string, number>>): number {
	return evaluateSafeMathAst(parseSafeMath(source), env);
}

/** Validates an expression and checks that every variable name is allowed (or a built-in constant). */
export function safeMathProblems(source: string, allowedVars: ReadonlySet<string>): string | null {
	let ast: MathAst;
	try {
		ast = parseSafeMath(source);
	} catch (err) {
		return err instanceof Error ? err.message : "Invalid math expression.";
	}
	const unknown = new Set<string>();
	function walk(node: MathAst) {
		if (node.kind === "var") {
			if (!allowedVars.has(node.name) && !Object.prototype.hasOwnProperty.call(CONSTANTS, node.name)) {
				unknown.add(node.name);
			}
		} else if (node.kind === "unary") {
			walk(node.arg);
		} else if (node.kind === "binary") {
			walk(node.left);
			walk(node.right);
		} else if (node.kind === "call") {
			for (const arg of node.args) walk(arg);
		}
	}
	walk(ast);
	if (unknown.size > 0) return `Unknown variable(s): ${[...unknown].join(", ")}.`;
	return null;
}

/** Interpolates `{{expr}}` templates with formatted numeric values from `env`. */
export function formatSandboxTemplate(template: string, env: Readonly<Record<string, number>>): string {
	return template.replace(/\{\{([^}]+)\}\}/g, (_match, rawExpr: string) => {
		try {
			const v = evaluateSafeMath(rawExpr, env);
			if (!Number.isFinite(v)) return "—";
			const rounded = Math.abs(v) < 1e-9 ? 0 : Math.round(v * 100) / 100;
			return String(rounded);
		} catch {
			return "—";
		}
	});
}
