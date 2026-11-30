/**
 * Math and statement type in app/globals.css: display math keeps room for
 * tall glyphs inside its scroller, the study sheet takes the session page's
 * no-wrap rules for inline math, its header follows the reading size, and
 * proposition statements show their formulas in the full foreground.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const rule = (selector: string) => {
	const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const match = new RegExp(`(?:^|\\n|,\\s*)${escaped}(?:,[^{]*)?\\s*\\{([^}]*)\\}`).exec(css);
	assert.ok(match, `globals.css has a rule for ${selector}`);
	return match[1]!;
};

describe("math and statement type", () => {
	it("pads display math inside its scroller, keeping KaTeX's 1em of room around it", () => {
		const display = rule(".katex-display");
		assert.match(display, /overflow-x: auto;/);
		assert.match(display, /margin: 0\.75em 0;/);
		assert.match(display, /padding: 0\.25em 0;/);
	});

	it("keeps inline math and inline code whole on the study sheet, the node card and the chains table's statements, as on the session page", () => {
		const surfaces = ":is([data-study-sheet-surface], [data-graph-node-card], [data-chain-statement])";
		for (const selector of [
			`${surfaces} [data-streamdown="inline-code"]`,
			`${surfaces} :not(.katex-display) > .katex`,
			`${surfaces} .lh-nobreak`,
		]) {
			const body = rule(selector);
			assert.match(body, /display: inline-block;/, selector);
			assert.match(body, /white-space: nowrap;/, selector);
			assert.match(body, /overflow-x: auto;/, selector);
		}
		assert.match(rule(`${surfaces} .lh-nobreak:has(.katex)`), /padding: 0\.5em 0\.2em;\s*margin: -0\.5em -0\.2em;/, "formulas keep their glyph room");
		assert.match(rule(`${surfaces} [data-testid="md-table"] > .overflow-x-auto`), /overflow-y: hidden;/);
	});

	it("sizes the sheet's title from the reading size and shows header formulas in the full foreground", () => {
		const title = rule(".lh-prose.lh-sheet-title");
		assert.match(title, /font-size: calc\(var\(--lh-prose-size\) \* 1\.25\);/);
		assert.match(title, /line-height: 1\.3;/);
		assert.match(rule(".lh-sheet-statement .katex"), /color: var\(--foreground\);/);
	});

	it("shows proposition statements' formulas in the full foreground, a little larger than KaTeX's default", () => {
		const katex = rule(".lh-proposition-prose .katex");
		assert.match(katex, /font-size: 1\.25em;/);
		assert.match(katex, /color: var\(--foreground\);/);
	});
});
