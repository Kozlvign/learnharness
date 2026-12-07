/**
 * The money channel of Wave 3's on-demand workers (fork,
 * docs/wave3-synthesis-and-transfer.md): every model step of a semantic
 * recall grade, an isomorphism scan, a chimera, a capstone, a posing
 * challenge or refutation, or an anti-rote morph is appended to
 * `<data>/synthesis/usage.jsonl` in the `CallUsage` capture shape, and
 * priced at read time from the model catalog (like every other usage log).
 */
import fs from "node:fs";
import path from "node:path";
import type { Usage } from "@earendil-works/pi-ai";
import { PATHS } from "../../../config.ts";
import type { CallUsage } from "../../core/contracts/chat.ts";
import { callCost } from "../pricing.ts";

export const WAVE3_FEATURES = [
	"graph-recall-semantic",
	"isomorphism-scan",
	"bridge-break-grade",
	"chimera",
	"capstone-propose",
	"capstone-evaluate",
	"posing-generate",
	"posing-refute",
] as const;
export type Wave3Feature = (typeof WAVE3_FEATURES)[number];

export interface Wave3UsageEntry {
	at: string;
	feature: Wave3Feature;
	/** Provider-qualified (`provider:id`). */
	model: string;
	usage: CallUsage;
}

function usageFile(dataDir: string = PATHS.data): string {
	return path.join(dataDir, "synthesis", "usage.jsonl");
}

/** pi's per-step usage, flattened to the persisted fields. */
export function wave3CallUsage(usage: Usage): CallUsage {
	return {
		inputTokens: usage.input,
		outputTokens: usage.output,
		cacheReadTokens: usage.cacheRead,
		cacheWriteTokens: usage.cacheWrite,
		cacheWrite1hTokens: usage.cacheWrite1h ?? 0,
		reasoningTokens: usage.reasoning ?? 0,
	};
}

/** Append one step; a failed write never fails the worker. */
export function recordWave3Usage(feature: Wave3Feature, model: string, usage: Usage, dataDir: string = PATHS.data): void {
	try {
		const file = usageFile(dataDir);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		const entry: Wave3UsageEntry = { at: new Date().toISOString(), feature, model, usage: wave3CallUsage(usage) };
		fs.appendFileSync(file, `${JSON.stringify(entry)}\n`, "utf-8");
	} catch (err) {
		console.error("[wave3] could not record usage:", err);
	}
}

/** A step recorder for a worker's `onStep`. */
export function wave3StepRecorder(feature: Wave3Feature, dataDir: string = PATHS.data): (usage: Usage, model: string) => void {
	return (usage, model) => recordWave3Usage(feature, model, usage, dataDir);
}

export interface Wave3UsageSummary {
	calls: number;
	inputTokens: number;
	outputTokens: number;
	/** Null when a model has no known price. */
	costUsd: number | null;
	byFeature: Partial<Record<Wave3Feature, { calls: number; inputTokens: number; outputTokens: number; costUsd: number | null }>>;
}

export function readWave3Usage(dataDir: string = PATHS.data): Wave3UsageEntry[] {
	let text: string;
	try {
		text = fs.readFileSync(usageFile(dataDir), "utf-8");
	} catch {
		return [];
	}
	const out: Wave3UsageEntry[] = [];
	for (const line of text.split("\n")) {
		if (!line.trim()) continue;
		try {
			const entry = JSON.parse(line) as Wave3UsageEntry;
			if (entry && typeof entry.model === "string" && (WAVE3_FEATURES as readonly string[]).includes(entry.feature) && entry.usage) out.push(entry);
		} catch {
			/* a torn line is skipped */
		}
	}
	return out;
}

export function wave3UsageSummary(dataDir: string = PATHS.data, price: (usage: CallUsage, model: string) => number | null = callCost): Wave3UsageSummary {
	const summary: Wave3UsageSummary = { calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, byFeature: {} };
	for (const entry of readWave3Usage(dataDir)) {
		const input = (entry.usage.inputTokens ?? 0) + (entry.usage.cacheReadTokens ?? 0) + (entry.usage.cacheWriteTokens ?? 0);
		const output = entry.usage.outputTokens ?? 0;
		const cost = price(entry.usage, entry.model);
		const bucket = (summary.byFeature[entry.feature] ??= { calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 });
		summary.calls += 1;
		summary.inputTokens += input;
		summary.outputTokens += output;
		bucket.calls += 1;
		bucket.inputTokens += input;
		bucket.outputTokens += output;
		if (cost === null) {
			summary.costUsd = null;
			bucket.costUsd = null;
		} else {
			if (summary.costUsd !== null) summary.costUsd += cost;
			if (bucket.costUsd !== null) bucket.costUsd += cost;
		}
	}
	return summary;
}
