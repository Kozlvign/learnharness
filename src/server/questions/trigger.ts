/**
 * Light trigger for optional auto-capture of session mistakes into the
 * question bank (fork feature, docs/questions-and-mastery.md — M3).
 *
 * Started from instrumentation.ts; listens for `turn-settled` and runs only
 * when `settings.autoCaptureMistakes` is turned on.
 */

import { subscribe as subscribeToBus, type ServerEventListener } from "../../core/events.ts";
import { readQuestionBankSettings } from "./store.ts";

export interface QuestionCaptureTriggerDeps {
	subscribe(listener: ServerEventListener): () => void;
	enabled(): boolean;
	capture(chatId: string): void;
}

export function startQuestionCaptureTrigger(deps: QuestionCaptureTriggerDeps): () => void {
	return deps.subscribe((event) => {
		if (event.type !== "turn-settled" || !event.chatId) return;
		try {
			if (!deps.enabled()) return;
			deps.capture(event.chatId);
		} catch (err) {
			console.error(`[questions/capture ${event.chatId}] auto-capture failed:`, err);
		}
	});
}

const STOP = Symbol.for("lh.questions.captureTrigger");
const globalState = globalThis as typeof globalThis & { [STOP]?: () => void };

export function registerQuestionCaptureTrigger(): void {
	if (process.env.NODE_ENV === "test" || globalState[STOP]) return;
	globalState[STOP] = startQuestionCaptureTrigger({
		subscribe: subscribeToBus,
		enabled: () => readQuestionBankSettings().autoCaptureMistakes,
		capture: (chatId) => {
			void import("./capture.ts")
				.then(({ autoCaptureSessionMistakes }) => autoCaptureSessionMistakes(chatId))
				.catch((err) => console.error(`[questions/capture ${chatId}] could not capture:`, err));
		},
	});
}
