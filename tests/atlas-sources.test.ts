import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { detectChatPdfPaths, parsePlanSourcePageRanges } from "../src/core/atlas-sources.ts";
import { masteryContextNote } from "../src/core/mastery/context.ts";
import { DEFAULT_FSRS_CALIBRATION } from "../src/core/mastery/fsrs.ts";
import type { LhMessage } from "../src/core/native-messages.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-atlas-src-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

describe("Atlas sources detection, page-range parsing, local source caching & glossary radar", () => {
	it("detects local PDF paths from pdf tool calls and user messages without duplicates", () => {
		const pdfPath = "D:\\Fixtures\\Vol 1\\Matemática.pdf";
		const messages: LhMessage[] = [
			{
				role: "user",
				content: [{ type: "text", text: `Quero estudar \`${pdfPath}\`.` }],
			} as unknown as LhMessage,
			{
				role: "assistant",
				content: [
					{
						type: "toolCall",
						id: "call_pdf_1",
						name: "pdf",
						arguments: { path: pdfPath, pages: "1-8" },
					},
				],
			} as unknown as LhMessage,
		];
		const paths = detectChatPdfPaths(messages);
		assert.deepEqual(paths, [pdfPath]);
	});

	it("parses Bernoulli plan.sources page ranges putting exercises before gabarito", () => {
		const ranges = parsePlanSourcePageRanges([
			"Mat. Básica Cap. 1: Operações em R (p. 27–44; gab. p. 167–172)",
			"Frente A Mód. 01: Conjuntos Numéricos (p. 1–8; Extra p. 194–195)",
		]);
		assert.equal(ranges.length, 4);
		assert.equal(ranges[0]?.pageFrom, 27);
		assert.equal(ranges[0]?.pageTo, 44);
		assert.equal(ranges[0]?.isAnswerKey, false);
		assert.equal(ranges[1]?.pageFrom, 1);
		assert.equal(ranges[1]?.pageTo, 8);
		assert.equal(ranges[2]?.pageFrom, 194);
		assert.equal(ranges[2]?.pageTo, 195);
		assert.equal(ranges[3]?.pageFrom, 167);
		assert.equal(ranges[3]?.pageTo, 172);
		assert.equal(ranges[3]?.isAnswerKey, true);
	});

	it("prepareLocalSource caches converted local files by path+mtime+size", async () => {
		const { prepareLocalSource } = await import("../src/server/questions/extract-pipeline.ts");
		const sampleTxt = path.join(scratch, "bernoulli-notes.txt");
		fs.writeFileSync(sampleTxt, "Exercício 1: Calcule 2 + 2.", "utf8");

		const first = await prepareLocalSource(sampleTxt, new AbortController().signal);
		const second = await prepareLocalSource(sampleTxt, new AbortController().signal);
		assert.equal(first.id, second.id);
		assert.equal(first.name, "bernoulli-notes.txt");
		assert.ok(first.id.startsWith("src_loc_"));
	});

	it("injects glossary lookups with count >= 3 into <learner_mastery> and omits < 3", () => {
		const emptyStages = { not_started: 0, attempted: 0, familiar: 0, proficient: 0, mastered: 0 };
		const note = masteryContextNote(
			{
				generatedAt: "2026-12-05T19:00:00.000Z",
				eventCount: 0,
				counts: { plan: emptyStages, graph: emptyStages, topic: emptyStages },
				freshness: { fresh: 0, aging: 0, due: 0 },
				calibration: DEFAULT_FSRS_CALIBRATION,
				entities: [],
				rootCauses: [],
			},
			{
				mode: "teach",
				chatId: "chat_1",
				frequentGlossaryLookups: [
					{ term: "fator", count: 11 },
					{ term: "denominador", count: 10 },
					{ term: "raro", count: 2 },
				],
			},
		);
		assert.ok(note);
		assert.ok(note.includes("fator (11×)"));
		assert.ok(note.includes("denominador (10×)"));
		assert.ok(!note.includes("raro"));
	});
});
