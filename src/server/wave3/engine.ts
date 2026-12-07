/**
 * The model of Wave 3's on-demand workers (fork,
 * docs/wave3-synthesis-and-transfer.md): the question bank's choice (its
 * override in Settings → Agent, else the Strong slot), never a silent
 * fallback to another provider.
 */
import type { PiEngine } from "../../agent/models.ts";
import { questionBankRefusalMessage, resolveQuestionBankEngine } from "../questions/engine.ts";
import { Wave3Error } from "./http-kit.ts";

export async function resolveWave3Engine(): Promise<PiEngine> {
	const choice = await resolveQuestionBankEngine();
	if ("refusal" in choice) throw new Wave3Error(questionBankRefusalMessage(choice.refusal), 409);
	return choice.engine;
}

/** Tests replace the engine with a fake. */
export type Wave3EngineResolver = () => Promise<PiEngine>;
