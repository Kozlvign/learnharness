/**
 * Writing one study sheet (fork feature, docs/study-sheets.md): the job the
 * queue (./queue.ts) runs, loaded on its first job because it brings in the
 * model stack.
 *
 *   1. gather the writer's context (./context.ts); a node that is gone is
 *      skipped;
 *   2. resolve the model: the override in Settings → Agent → Study sheets,
 *      else the model the node's session runs on, exactly as the extractor
 *      resolves it (the session's teacher model, then Strong; Strong for
 *      nodes from imported notes). A connection without background use
 *      refuses;
 *   3. write the sheet (src/agent/subagents/study-sheet-writer.ts) and save
 *      it, unless the node was deleted meanwhile. A failure keeps an
 *      earlier ready sheet (with the error beside it) instead of replacing
 *      it; without one, the record says what went wrong;
 *   4. log the model usage (`usage.jsonl`), success or failure.
 */
import type { CallUsage } from "../../core/contracts/chat.ts";
import { CLAUDE_CODE_PROVIDER } from "../../core/contracts/claude-code.ts";
import { resolveSessionSubagentSpec } from "../../core/settings-resolution.ts";
import { STUDY_SHEET_VERSION, type StudySheetRecord } from "../../core/study-sheets/contract.ts";
import type { SubagentEngineChoice, SubagentEngineRefusal } from "../../agent/subagents/engine-choice.ts";
import { callUsage } from "../../agent/subagents/extraction.ts";
import { writeStudySheet } from "../../agent/subagents/study-sheet-writer.ts";
import { connectionBackgroundAllowed as subscriptionBackgroundAllowed } from "../../agent/subscription-connections.ts";
import { providerKeyPresent } from "../keys.ts";
import { getGraph } from "../../core/graph.ts";
import { stores } from "../stores.ts";
import { masterySnapshot } from "../mastery/store.ts";
import { readAttempts, readBank } from "../questions/store.ts";
import { sessionSubagentEngine, tierEngine } from "../subagent-engines.ts";
import { buildStudySheetContext } from "./context.ts";
import { buildStudySheetPersonalInsights, countWorkedExamplesForNode, formatPersonalPitfallForWriter } from "./insights.ts";
import type { StudySheetJob } from "./queue.ts";
import { appendStudySheetUsage, readStudySheet, readStudySheetSettings, writeStudySheet as saveStudySheet } from "./store.ts";

/** The anki pipeline's admission check: a subscription connection must
 *  allow background use, and the Claude Code connection needs its opt-in
 *  and installation. */
function connectionBackgroundAllowed(provider: string): boolean {
	return subscriptionBackgroundAllowed(provider) && (provider !== CLAUDE_CODE_PROVIDER || providerKeyPresent(provider));
}

type EngineChoice = SubagentEngineChoice | { refusal: { kind: "background"; provider: string } };

/** The writer's engine for a sheet written from `chatId` (none: notes). */
export async function resolveStudySheetEngine(chatId: string | undefined): Promise<EngineChoice> {
	const override = readStudySheetSettings();
	let choice: SubagentEngineChoice;
	if (!override.model && !override.thinkingLevel) {
		choice = await sessionSubagentEngine("extractor", chatId);
	} else {
		const record = stores.settingsStore.readSettings();
		const chat = chatId ? stores.chatStore.getChat(chatId)?.settings : undefined;
		const session = resolveSessionSubagentSpec("extractor", chat, record).spec;
		const model = override.model ?? (session ? { provider: session.provider, id: session.id } : undefined);
		choice = model
			? await tierEngine({
				provider: model.provider,
				id: model.id,
				thinkingLevel: override.thinkingLevel ?? (override.model ? undefined : session?.thinkingLevel),
			}, "strong")
			: { refusal: { kind: "models", tier: "strong" } };
	}
	if ("engine" in choice && !connectionBackgroundAllowed(choice.engine.model.provider)) {
		return { refusal: { kind: "background", provider: choice.engine.model.provider } };
	}
	return choice;
}

/** What the panel says when no model could run. */
export function refusalMessage(refusal: SubagentEngineRefusal | { kind: "background"; provider: string }): string {
	switch (refusal.kind) {
		case "models":
			return "No model is set up for study sheets. Choose a Strong model in Settings → Agent.";
		case "key":
			return "The model's provider is not connected. Add its key or sign in again in Settings → Providers.";
		case "unavailable":
			return refusal.error || "The selected model is unavailable.";
		case "background":
			return "The model's connection does not allow background use. Turn on background use for it in Settings → Agent.";
	}
}

function isAbort(err: unknown): boolean {
	return err instanceof Error && err.name === "AbortError";
}

function nodeExists(nodeId: string): boolean {
	return stores.graphStore.readNodes().some((node) => node.id === nodeId);
}

/** Save a failure without losing a sheet the learner already has. */
function saveFailure(job: StudySheetJob, base: Omit<StudySheetRecord, "status" | "content" | "error">, error: string): void {
	const previous = readStudySheet(job.nodeId);
	if (previous?.status === "ready" && previous.content) {
		saveStudySheet({ ...previous, error });
		return;
	}
	saveStudySheet({ ...base, status: "error", error });
}

export async function generateStudySheet(job: StudySheetJob, signal: AbortSignal): Promise<void> {
	let personalPitfalls: string[] = [];
	let totalExamples = 0;
	try {
		const graph = getGraph(stores.graphStore);
		const node = graph.nodes.find((n) => n.id === job.nodeId);
		if (node) {
			const insights = buildStudySheetPersonalInsights(node, readStudySheet(job.nodeId), {
				ledger: masterySnapshot(),
				attempts: readAttempts(),
				questions: readBank().questions,
				getChat: (chatId) => stores.chatStore.getChat(chatId),
			});
			personalPitfalls = insights.personalPitfalls.map(formatPersonalPitfallForWriter);
			totalExamples = countWorkedExamplesForNode(node, (chatId) => stores.chatStore.getChat(chatId));
		}
	} catch {
		// Best-effort personal insights: never block sheet generation.
	}

	const built = buildStudySheetContext(job.nodeId, {
		readNodes: () => stores.graphStore.readNodes(),
		readChains: () => stores.graphStore.readChains(),
		readSources: () => stores.graphStore.readSources(),
		getChat: (chatId) => stores.chatStore.getChat(chatId),
	}, job.instruction, personalPitfalls);
	if (!built) return; // the node is gone
	const base = {
		version: STUDY_SHEET_VERSION,
		nodeId: job.nodeId,
		generatedAt: new Date().toISOString(),
		model: "",
		...(built.sourceChatId ? { sourceChatId: built.sourceChatId } : {}),
		...(built.sourceMessageId ? { sourceMessageId: built.sourceMessageId } : {}),
		provenanceCountAtGeneration: built.provenanceCount,
		workedExamplesCountAtGeneration: Math.max(totalExamples, built.workedExamplesCount),
		pitfallsCountAtGeneration: built.pitfallsCount,
		...(job.instruction ? { instruction: job.instruction } : {}),
	} as const;

	const choice = await resolveStudySheetEngine(built.sourceChatId);
	if (signal.aborted) return;
	if ("refusal" in choice) {
		console.info(`[study-sheets ${job.nodeId}] no model: ${choice.refusal.kind}`);
		saveFailure(job, base, refusalMessage(choice.refusal));
		return;
	}

	const startedAt = Date.now();
	const steps: CallUsage[] = [];
	let model = `${choice.engine.model.provider}:${choice.engine.model.id}`;
	let ok = false;
	try {
		const content = await writeStudySheet({
			context: built.context,
			engine: choice.engine,
			chatId: built.sourceChatId,
			signal,
			onStep: (usage, stepModel) => {
				steps.push(callUsage(usage));
				model = stepModel;
			},
		});
		if (signal.aborted || !nodeExists(job.nodeId)) return;
		saveStudySheet({ ...base, generatedAt: new Date().toISOString(), model, status: "ready", content });
		ok = true;
	} catch (err) {
		if (signal.aborted || isAbort(err) || !nodeExists(job.nodeId)) return;
		console.error(`[study-sheets ${job.nodeId}] the writer failed:`, err);
		saveFailure(job, { ...base, model }, err instanceof Error && err.message ? `The study sheet could not be written: ${err.message}` : "The study sheet could not be written.");
	} finally {
		if (steps.length > 0) {
			appendStudySheetUsage({
				startedAt,
				at: new Date(startedAt).toISOString(),
				durationMs: Date.now() - startedAt,
				nodeId: job.nodeId,
				nodeName: built.context.idea.name,
				model,
				steps,
				ok,
			});
		}
	}
}
