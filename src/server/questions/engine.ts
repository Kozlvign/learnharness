/**
 * Model resolution for the question bank (fork feature,
 * docs/questions-and-mastery.md — M3).
 *
 * Follows the configured override in Settings → Agent → Question bank;
 * otherwise resolves the Strong slot. Never falls back silently to another
 * provider.
 */

import type { SubagentEngineChoice, SubagentEngineRefusal } from "../../agent/subagents/engine-choice.ts";
import { resolveSessionSubagentSpec } from "../../core/settings-resolution.ts";
import { stores } from "../stores.ts";
import { tierEngine } from "../subagent-engines.ts";
import { readQuestionBankSettings } from "./store.ts";

export async function resolveQuestionBankEngine(): Promise<SubagentEngineChoice> {
	const override = readQuestionBankSettings();
	const record = stores.settingsStore.readSettings();
	const strong = resolveSessionSubagentSpec("extractor", undefined, record).spec;

	if (!override.model && !override.thinkingLevel) {
		if (!strong) return { refusal: { kind: "models", tier: "strong" } };
		return tierEngine(strong, "strong");
	}
	const model = override.model ?? (strong ? { provider: strong.provider, id: strong.id } : undefined);
	if (!model) return { refusal: { kind: "models", tier: "strong" } };
	return tierEngine(
		{
			provider: model.provider,
			id: model.id,
			thinkingLevel: override.thinkingLevel ?? (override.model ? undefined : strong?.thinkingLevel),
		},
		"strong",
	);
}

export function questionBankRefusalMessage(refusal: SubagentEngineRefusal): string {
	switch (refusal.kind) {
		case "models":
			return "No model is set up for the question bank. Choose a Strong model in Settings → Agent.";
		case "key":
			return "The model's provider is not connected. Add its key or sign in again in Settings → Providers.";
		case "unavailable":
			return refusal.error || "The selected model is unavailable.";
	}
}
