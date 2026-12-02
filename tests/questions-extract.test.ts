/**
 * Question bank M3 tests: document chunking, page slicing, PDF/text upload
 * preparation, preflight, chunked extraction, partial failure & selective retry.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { PiEngine } from "../src/agent/models.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-q-extract-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const jobsCore = await import("../src/core/questions/jobs.ts");
const store = await import("../src/server/questions/store.ts");
const extract = await import("../src/server/questions/extract-pipeline.ts");
const { parseQuestionDraft } = await import("../src/core/questions/contract.ts");

const DATA = process.env.LH_DATA_DIR!;
const FAKE_ENGINE = { model: { provider: "fake", id: "fake-strong" }, level: "medium" } as unknown as PiEngine;

function resetData(): void {
	store.clearQuestionsForTests();
	fs.rmSync(DATA, { recursive: true, force: true });
}

beforeEach(resetData);

function multipartFor(name: string, content: Uint8Array | string, type = "text/plain"): Request {
	const form = new FormData();
	const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
	const blob = new Blob([bytes as BlobPart], { type });
	form.append("file", new File([blob], name, { type }));
	return new Request("http://localhost:3000/api/questions/sources", { method: "POST", body: form });
}

describe("document page slicing and chunking", () => {
	it("parses and slices --- Page N --- markers inclusively", () => {
		const md = "--- Page 1 ---\n\nIntro\n\n--- Page 2 ---\n\nQ1. Compute 2+2\n\n--- Page 3 ---\n\nQ2. Compute 3+3";
		const pages = jobsCore.parseMarkdownPages(md);
		assert.equal(pages.length, 3);
		assert.deepEqual(pages.map((p) => p.number), [1, 2, 3]);

		const sliced = jobsCore.sliceMarkdownPages(md, 2, 3);
		assert.equal(sliced.pageFrom, 2);
		assert.equal(sliced.pageTo, 3);
		assert.equal(sliced.pageCount, 2);
		assert.ok(!sliced.text.includes("Intro"));
		assert.ok(sliced.text.includes("Q1. Compute 2+2"));
		assert.ok(sliced.text.includes("Q2. Compute 3+3"));
	});

	it("chunks paged markdown at page boundaries to the configured budget", () => {
		const p1 = `--- Page 1 ---\n\n${"A".repeat(3000)}`;
		const p2 = `--- Page 2 ---\n\n${"B".repeat(3000)}`;
		const p3 = `--- Page 3 ---\n\n${"C".repeat(3000)}`;
		const chunks = jobsCore.chunkSourceMarkdown(`${p1}\n\n${p2}\n\n${p3}`, 1000);
		assert.equal(chunks.length, 3);
		assert.equal(chunks[0]!.pageFrom, 1);
		assert.equal(chunks[1]!.pageFrom, 2);
		assert.equal(chunks[2]!.pageFrom, 3);
	});
});

describe("upload preparation, preflight, extraction and selective retry", () => {
	it("converts a UTF-8 text upload and refuses binary control content", async () => {
		const uploaded = await extract.prepareSourceUpload(
			multipartFor("exercises.txt", "1. What is the derivative of x^2?\n2. Prove that sqrt(2) is irrational."),
			new AbortController().signal,
		);
		assert.equal(uploaded.name, "exercises.txt");
		assert.equal(uploaded.isPdf, false);
		assert.ok(uploaded.estimatedSourceTokens > 0);
		assert.ok(store.readQuestionSource(uploaded.id));

		await assert.rejects(
			() => extract.prepareSourceUpload(multipartFor("bad.txt", "ok\x00binary"), new AbortController().signal),
			/binary or control/,
		);
	});

	it("converts a mocked PDF, reports image-only notices, and slices page ranges on preflight", async () => {
		const fakePdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]);
		const uploaded = await extract.prepareSourceUpload(
			multipartFor("stewart.pdf", fakePdfBytes, "application/pdf"),
			new AbortController().signal,
			{
				convertPdf: async () => ({
					kind: "converted" as const,
					pages: [
						{ kind: "text", number: 1, markdown: "Chapter 2 text" },
						{ kind: "image-only", number: 2 },
						{ kind: "text", number: 3, markdown: "Exercise 31: Find lim x->0 sin(x)/x" },
					],
				}),
			},
		);
		assert.equal(uploaded.isPdf, true);
		assert.equal(uploaded.totalPages, 3);
		assert.equal(uploaded.textPages, 2);
		assert.equal(uploaded.imageOnlyPages, 1);
		assert.ok(uploaded.notices.some((n) => n.includes("Skipped 1 image-only page")));

		const pre = extract.preflightExtract({ sourceId: uploaded.id, pageFrom: 3, pageTo: 3 });
		assert.equal(pre.chunkCount, 1);
		assert.equal(pre.pageFrom, 3);
		assert.equal(pre.pageTo, 3);
		assert.ok(pre.fullInputTokensEst > pre.sourceTokensEst);
	});

	it("persists completed chunks on partial failure and retries only failed chunks", async () => {
		const md = [
			`--- Page 1 ---\n\n${"Exercise 1 text. ".repeat(220)}`,
			`--- Page 2 ---\n\n${"Exercise 2 text. ".repeat(220)}`,
		].join("\n\n");
		const uploaded = await extract.prepareSourceUpload(multipartFor("set.md", md, "text/markdown"), new AbortController().signal);
		const pre = extract.preflightExtract({ sourceId: uploaded.id, chunkBudgetTokens: 1000 });
		assert.equal(pre.chunkCount, 2);

		let calls = 0;
		const draftFor = (stem: string) => {
			const parsed = parseQuestionDraft({
				kind: "tf",
				origin: "extracted",
				stem,
				tf: { answer: true, explanation: "Directly from definition." },
				rung: 3,
				source: { label: "set.md" },
			});
			assert.ok(parsed.ok);
			return parsed.value;
		};

		const firstRun = await extract.startExtractJob(
			{ sourceId: uploaded.id, chunkBudgetTokens: 1000 },
			{
				wait: true,
				resolveEngine: async () => ({ engine: FAKE_ENGINE }),
				extractChunk: async ({ input }) => {
					calls += 1;
					if (input.chunkText.includes("Page 2")) throw new Error("Simulated provider hiccup");
					return [draftFor("Page 1 statement is true.")];
				},
			},
		);
		assert.equal(firstRun.status, "partial");
		assert.equal(firstRun.totalCreated, 1);
		assert.equal(store.readBank().questions.length, 1);
		assert.equal(calls, 2);

		// Retry must ONLY execute chunk 1 (Page 2), leaving chunk 0 untouched!
		const retried = await extract.retryExtractJob(firstRun.id, {
			wait: true,
			resolveEngine: async () => ({ engine: FAKE_ENGINE }),
			extractChunk: async ({ input }) => {
				calls += 1;
				assert.ok(input.chunkText.includes("Page 2"));
				return [draftFor("Page 2 statement is true.")];
			},
		});
		assert.equal(retried.status, "done");
		assert.equal(retried.totalCreated, 2);
		assert.equal(store.readBank().questions.length, 2);
		assert.equal(calls, 3);
	});
});
