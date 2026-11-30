/**
 * Living glossary (fork feature, docs/glossary.md): core unit tests —
 * normalization (accents + LaTeX macros), longest-match across mixed text and
 * inline math units, two-level session+global resolution with shadowing/muting
 * and graph-node auto-linking, and the tutor lookup-signal watermarks.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	buildGlossaryMatcher,
	cleanGlossaryDraft,
	deliveredGlossaryLookups,
	GLOSSARY_REPEAT_SIGNAL_MIN,
	glossaryKey,
	glossaryLookupSignal,
	glossaryMentions,
	glossaryPlainText,
	listGlossaryVersions,
	markableGlossary,
	parseGlossarySettings,
	parseGlossaryStore,
	resolveGlossary,
	splitGlossaryUnits,
	texToPlain,
	type GlossaryEntry,
	type GlossaryLookup,
} from "../src/core/index.ts";

function entry(over: Partial<GlossaryEntry> & { id: string; term: string }): GlossaryEntry {
	return {
		aliases: [],
		intuition: "Short intuition.",
		definition: "Precise definition.",
		origin: "tutor",
		createdAt: "2026-11-30T10:00:00.000Z",
		updatedAt: "2026-11-30T10:00:00.000Z",
		...over,
	};
}

describe("glossary normalization and math matching", () => {
	it("normalizes accents, case, Unicode blackboard letters and LaTeX macros identically", () => {
		assert.equal(texToPlain("\\mathbb{Q}"), "Q");
		assert.equal(glossaryKey("Fechamento de $\\mathbb{Q}$"), "fechamento de q");
		assert.equal(glossaryKey("fechamento de ℚ"), "fechamento de q");
		assert.equal(glossaryKey("fechamento de Q"), "fechamento de q");
		assert.equal(glossaryKey("Função contínua em $\\mathbb{R}$"), "funcao continua em r");
		assert.equal(glossaryPlainText("Fechamento de $\\mathbb{Q}$"), "Fechamento de Q");
	});

	it("matches mixed text + inline math runs, prefers longest match, and respects word boundaries", () => {
		const matcher = buildGlossaryMatcher([
			{ id: "g_short", term: "fechamento" },
			{ id: "g_long", term: "fechamento de $\\mathbb{Q}$", aliases: ["fechamento de Q"] },
			{ id: "g_irr", term: "irracional", aliases: ["irracionais"] },
		]);

		const units = splitGlossaryUnits("Faltou a justificativa pelo fechamento de $\\mathbb{Q}$ (e não só fechamento).");
		const matches = matcher.match(units);
		assert.equal(matches.length, 2);
		assert.equal(matches[0]!.entryId, "g_long");
		// First match covers both the text unit ("fechamento de ") and the atomic math unit ("\mathbb{Q}").
		assert.equal(units[matches[0]!.end.unit]!.kind, "math");
		assert.equal(matches[0]!.end.offset, 1);
		assert.equal(matches[1]!.entryId, "g_short");

		// Never matches inside a larger word ("irracionalidade").
		assert.deepEqual(glossaryMentions(matcher, "A irracionalidade não dispara, mas números irracionais sim."), ["g_irr"]);
	});

	it("never splits an atomic math formula when matching", () => {
		const matcher = buildGlossaryMatcher([{ id: "g_q", term: "ab" }]);
		const matches = matcher.match([
			{ kind: "text", text: "Considere " },
			{ kind: "math", tex: "abc" },
		]);
		assert.equal(matches.length, 0);
	});
});

describe("glossary two-level resolution", () => {
	it("prioritizes session versions over global, respects muting, and links graph nodes", () => {
		const olderGlobal = entry({
			id: "g_old",
			term: "Fechamento de $\\mathbb{Q}$",
			chatId: "chat_old",
			chatTitle: "Aula antiga",
			updatedAt: "2026-11-01T10:00:00.000Z",
		});
		const sessionOverride = entry({
			id: "g_cur",
			term: "Fechamento de $\\mathbb{Q}$",
			chatId: "chat_now",
			chatTitle: "Aula atual",
			updatedAt: "2026-11-30T12:00:00.000Z",
		});
		const inherited = entry({
			id: "g_inh",
			term: "Anel",
			chatId: "chat_alg",
			chatTitle: "Álgebra",
			updatedAt: "2026-11-20T10:00:00.000Z",
		});
		const mutedTerm = entry({
			id: "g_muted",
			term: "Corpo",
			chatId: "chat_alg",
			updatedAt: "2026-11-21T10:00:00.000Z",
		});

		const resolved = resolveGlossary({
			entries: [olderGlobal, sessionOverride, inherited, mutedTerm],
			chatId: "chat_now",
			muted: ["g_muted"],
			nodes: [{ id: "n_fech", name: "Fechamento de Q" }],
		});

		assert.deepEqual(
			resolved.map((item) => ({ id: item.id, scope: item.scope, muted: item.muted, linked: item.linkedNodeId })),
			[
				{ id: "g_cur", scope: "session", muted: false, linked: "n_fech" },
				{ id: "g_muted", scope: "global", muted: true, linked: undefined },
				{ id: "g_inh", scope: "global", muted: false, linked: undefined },
			],
		);
		assert.deepEqual(
			markableGlossary(resolved).map((item) => item.id),
			["g_cur", "g_inh"],
		);

		// Home global view keeps every version unshadowed.
		assert.equal(listGlossaryVersions([olderGlobal, sessionOverride, inherited]).length, 3);
	});
});

describe("glossary tutor lookup signals", () => {
	it("triggers on practice/probe reveals immediately and on repeated teaching lookups, once per watermark", () => {
		const lookups: GlossaryLookup[] = [
			{ id: "l1", entryId: "g_1", term: "Fechamento de $\\mathbb{Q}$", phase: "teach", revealed: false, at: "2026-11-30T10:00:00Z" },
		];
		assert.equal(glossaryLookupSignal(lookups, new Set()), null);

		// Second teaching lookup hits GLOSSARY_REPEAT_SIGNAL_MIN.
		assert.equal(GLOSSARY_REPEAT_SIGNAL_MIN, 2);
		lookups.push({ id: "l2", entryId: "g_1", term: "Fechamento de $\\mathbb{Q}$", phase: "teach", revealed: false, at: "2026-11-30T10:02:00Z" });
		lookups.push({ id: "l3", entryId: "g_2", term: "Irracional", phase: "practice", revealed: true, at: "2026-11-30T10:03:00Z" });

		const signal = glossaryLookupSignal(lookups, new Set());
		assert.ok(signal);
		assert.match(signal.text, /Fechamento de Q/);
		assert.match(signal.text, /Irracional/);
		assert.match(signal.text, /practice/);
		assert.deepEqual(signal.details.lookupIds, ["l1", "l2", "l3"]);

		// Once delivered in a marker, the same lookups are not emitted again.
		const delivered = deliveredGlossaryLookups([
			{ role: "custom", customType: "glossary-lookup", details: signal.details },
		]);
		assert.equal(glossaryLookupSignal(lookups, delivered), null);
	});
});

describe("glossary parsers", () => {
	it("parses settings with safe defaults and validates drafts", () => {
		assert.deepEqual(parseGlossarySettings(undefined), { enabled: true, backgroundExtractor: true });
		assert.deepEqual(parseGlossarySettings({ enabled: false, backgroundExtractor: false, model: { provider: "openai", id: "gpt-4o" }, thinkingLevel: "low" }), {
			enabled: false,
			backgroundExtractor: false,
			model: { provider: "openai", id: "gpt-4o" },
			thinkingLevel: "low",
		});
		assert.equal(cleanGlossaryDraft({ term: "Only term" }), null);
		assert.ok(cleanGlossaryDraft({ term: "Anel", intuition: "A", definition: "B", aliases: ["Anel", "aneis"] }));
		assert.deepEqual(parseGlossaryStore({ entries: [{ id: "bad", term: "x", definition: "y" }] }).entries, []);
	});
});
