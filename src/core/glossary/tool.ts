/**
 * The tutor's `glossary_term` tool input (fork feature, docs/glossary.md):
 * the schema the model-facing boundary (src/agent/tools/glossary-term.ts)
 * validates. Mechanical field descriptions only; when to call it and how to
 * write an entry live in the tool's description.
 */
import { Type } from "typebox";
import {
	GLOSSARY_ALIAS_MAX,
	GLOSSARY_ALIASES_MAX,
	GLOSSARY_DEFINITION_MAX,
	GLOSSARY_DOMAIN_MAX,
	GLOSSARY_EXAMPLE_MAX,
	GLOSSARY_INTUITION_MAX,
	GLOSSARY_TERM_MAX,
} from "./contract.ts";

export const glossaryToolInputSchema = Type.Object({
	term: Type.String({
		maxLength: GLOSSARY_TERM_MAX,
		description: "The term exactly as you write it in your explanations (math in $…$), e.g. \"fechamento de $\\mathbb{Q}$\".",
	}),
	aliases: Type.Optional(Type.Array(Type.String({ maxLength: GLOSSARY_ALIAS_MAX }), {
		maxItems: GLOSSARY_ALIASES_MAX,
		description: "Other ways the text says it: plural, short form, synonyms, and a plain-text form when the term has math (\"fechamento de Q\").",
	})),
	intuition: Type.String({
		maxLength: GLOSSARY_INTUITION_MAX,
		description: "The idea in one plain sentence, for someone who forgot it.",
	}),
	definition: Type.String({
		maxLength: GLOSSARY_DEFINITION_MAX,
		description: "The precise definition, short (Markdown, math in $…$).",
	}),
	example: Type.Optional(Type.String({
		maxLength: GLOSSARY_EXAMPLE_MAX,
		description: "One short concrete example (math in $…$).",
	})),
	domain: Type.Optional(Type.String({
		maxLength: GLOSSARY_DOMAIN_MAX,
		description: "The subject, a word or two (\"Álgebra\"), to tell homonyms apart.",
	})),
	nodeId: Type.Optional(Type.String({
		description: "A knowledge-graph proposition id (\"n_…\") this term names, only when the session context lists it.",
	})),
});
