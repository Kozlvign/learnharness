/**
 * Protégé ("Skeptical Learner with Causal Bugs") & Timed Oral Defense
 * (Viva Voce) model runtime (fork, Wave 2 — Pillar 2.2).
 *
 * - `streamProtegeTurn`: lightweight streamed turn (no tools, zero chat-history
 *   pollution, following the exact `streamSideAnswer` discipline) that speaks
 *   as either a sharp Skeptical Learner applying the learner's explanation
 *   literally to a concrete case, or a dry 3-minute Viva Voce examiner.
 * - `evaluateProtegeRubric`: structured single-call rubric grading via
 *   `runSubmitAgent`, producing `ProtegeRubric` (4 scores + verdict + solid
 *   points + exposed gaps + credited Rung 4–6).
 */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Type, type Static } from "typebox";
import { normalizeContext, type AssistantMessage, type Message, type Usage } from "@earendil-works/pi-ai";
import { PATHS } from "../../config.ts";
import { MISS_CLASSES } from "../core/evidence.ts";
import {
	PROTEGE_VERDICTS,
	countSessionTabooViolations,
	parseProtegeRubric,
	type ProtegePhase,
	type ProtegeRubric,
	type ProtegeSessionRecord,
} from "../core/protege/contract.ts";
import { ModelsNotConfiguredError } from "../core/settings.ts";
import { backgroundCaptureStream, createBackgroundCapture } from "./background-capture.ts";
import { CLAUDE_CODE_PROVIDER } from "./claude-code/constants.ts";
import type { PiEngine } from "./models.ts";
import { providerEventObserver } from "./provider-events.ts";
import { runSubmitAgent } from "./subagents/submit-agent.ts";

const PROTEGE_PROMPT_PATH = path.join(PATHS.root, "src", "agent", "prompts", "protege", "skeptical-learner.md");
export const PROTEGE_RUBRIC_TOOL = "submit_protege_rubric";

function readPrompt(): string {
	try {
		return fs.readFileSync(PROTEGE_PROMPT_PATH, "utf-8").trim();
	} catch {
		return "You are a sharp, skeptical learner or oral examiner. Keep replies to 2–4 spoken sentences.";
	}
}

function targetContextLines(session: ProtegeSessionRecord): string[] {
	const t = session.target;
	if (t.kind === "plan-node") {
		return [`Target concept (plan node): ${t.title}`, ...(t.summary ? [`Summary: ${t.summary}`] : [])];
	}
	if (t.kind === "atlas-plan") {
		return [`Target plan (Atlas): ${t.title}`, `Plan goal: ${t.goal}`];
	}
	if (t.kind === "graph-proposition") {
		return [`Target proposition: ${t.title}`, `Statement: ${t.statement}`];
	}
	return [`Target capstone: ${t.title}`, `Capstone rubric context: ${t.rubricContext}`];
}

export function composeProtegeInstructions(
	session: ProtegeSessionRecord,
	opts: { nextPhase?: ProtegePhase; elapsedSec?: number; languageNote?: string } = {},
): string {
	const base = readPrompt();
	const tabooList = session.tabooEnabled && session.tabooTerms.length > 0
		? session.tabooTerms.map((t) => `"${t.term}"`).join(", ")
		: "none (Taboo mode disabled)";
	const learnerTurns = session.turns.filter((t) => t.role === "learner").length;
	const contextLines = [
		"<protege_context>",
		`Active mode: ${session.mode}`,
		`Current phase: ${opts.nextPhase ?? (session.mode === "viva-voce" ? (learnerTurns <= 1 ? "free-explanation" : "cross-exam") : "causal-probe")}`,
		...(opts.elapsedSec !== undefined && session.durationTargetSec
			? [`Elapsed time: ${Math.round(opts.elapsedSec)}s of ${session.durationTargetSec}s`]
			: []),
		...targetContextLines(session),
		`Taboo terms (forbidden crutches): ${tabooList}`,
		...(session.initialBug ? [`Seed misconception to explore if relevant: ${session.initialBug}`] : []),
		...(opts.languageNote ? [opts.languageNote] : []),
		"</protege_context>",
	];
	return `${base}\n\n---\n\n${contextLines.join("\n")}`;
}

export interface ProtegeTurnStreamResult {
	text: string;
	usage?: Usage;
	outcome: "done" | "aborted" | "error";
	errorMessage?: string;
}

function textOf(message: AssistantMessage): string {
	return message.content
		.filter((c): c is { type: "text"; text: string } => c.type === "text")
		.map((c) => c.text)
		.join("");
}

/** Stream one reply from the Skeptical Learner / Oral Examiner. */
export async function streamProtegeTurn(opts: {
	session: ProtegeSessionRecord;
	engine: PiEngine | undefined;
	nextPhase?: ProtegePhase;
	elapsedSec?: number;
	languageNote?: string;
	signal?: AbortSignal;
	onText?: (text: string) => void;
	runId?: string;
}): Promise<ProtegeTurnStreamResult> {
	if (!opts.engine) throw new ModelsNotConfiguredError(["strong"]);
	const instructions = composeProtegeInstructions(opts.session, {
		nextPhase: opts.nextPhase,
		elapsedSec: opts.elapsedSec,
		languageNote: opts.languageNote,
	});
	const now = Date.now();
	const messages: Message[] = opts.session.turns.map((turn) => {
		if (turn.role === "learner") {
			const tabooTag = turn.tabooViolations && turn.tabooViolations.length > 0
				? `\n[Taboo terms used in this turn: ${turn.tabooViolations.map((v) => `${v.term} (${v.count}x)`).join(", ")}]`
				: "";
			return { role: "user", content: `${turn.text}${tabooTag}`, timestamp: Date.parse(turn.at) || now };
		}
		return {
			role: "assistant",
			content: [{ type: "text", text: turn.text }],
			api: opts.engine!.model.api,
			provider: opts.engine!.model.provider,
			model: opts.engine!.model.id,
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "stop",
			timestamp: Date.parse(turn.at) || now,
		} as AssistantMessage;
	});

	// If no learner turn yet (opening prompt for skeptical-learner), provide a concise kickoff
	if (messages.length === 0) {
		messages.push({
			role: "user",
			content: opts.session.mode === "viva-voce"
				? "Begin the 3-minute oral defense. Invite me in one crisp sentence to deliver my 1-minute unassisted explanation."
				: "Start as the skeptical learner: state one plausible misconception or naive rule about this topic in 1–2 sentences and ask me to explain why it breaks.",
			timestamp: now,
		});
	}

	let text = "";
	let failure: unknown;
	const capture = createBackgroundCapture({ role: "sideQuestion", runId: opts.runId ?? randomUUID(), sourceId: opts.session.id });
	const providerEvents = providerEventObserver(opts.session.id, "protege");
	const sessionId = opts.engine.model.provider !== CLAUDE_CODE_PROVIDER ? opts.session.id : undefined;

	try {
		const stream = backgroundCaptureStream(opts.engine.streamFn, capture)(
			opts.engine.model,
			normalizeContext({ systemPrompt: instructions, messages, tools: [] }),
			{
				signal: opts.signal,
				reasoning: opts.engine.level === "off" ? undefined : opts.engine.level,
				...(sessionId ? { sessionId } : {}),
				...(providerEvents ? { onProviderStreamEvent: providerEvents } : {}),
			},
		);
		for await (const event of stream) {
			if (event.type === "text_delta" || event.type === "text_end") {
				const next = textOf(event.partial);
				if (next !== text) {
					text = next;
					opts.onText?.(text);
				}
			} else if (event.type === "done") {
				capture?.reply(event.message);
				return { text: textOf(event.message) || text, usage: event.message.usage, outcome: "done" };
			} else if (event.type === "error") {
				capture?.reply(event.error);
				failure = new Error(event.error.errorMessage ?? event.reason);
				const partial = textOf(event.error) || text;
				if (event.reason === "aborted") return { text: partial, usage: event.error.usage, outcome: "aborted" };
				return { text: partial, usage: event.error.usage, outcome: "error", errorMessage: event.error.errorMessage ?? "The model call failed." };
			}
		}
		failure = new Error("The model stream ended without a result.");
		return { text, outcome: "error", errorMessage: (failure as Error).message };
	} catch (err) {
		failure = err;
		if (opts.signal?.aborted) return { text, outcome: "aborted" };
		return { text, outcome: "error", errorMessage: err instanceof Error ? err.message : String(err) };
	} finally {
		capture?.finish(failure);
	}
}

// ─── Structured Rubric Grader ────────────────────────────────────────────────

const scoreSchema = Type.Union([Type.Literal(1), Type.Literal(2), Type.Literal(3), Type.Literal(4)]);

const rubricSubmitSchema = Type.Object({
	verdict: Type.Union(PROTEGE_VERDICTS.map((v) => Type.Literal(v)), {
		description: "passed = defended causal mechanism, patched gaps and stood up to cross-exam; partial = right core intuition but missed an edge/hypothesis or leaned heavily on jargon; needs-repair = fundamental causal gap or circular reasoning.",
	}),
	creditedRung: Type.Union([Type.Literal(4), Type.Literal(5), Type.Literal(6)], {
		description: "6 = exceptional defense with original counterexample/example and full hypothesis armor; 5 = solid justification; 4 = partial/assisted.",
	}),
	scores: Type.Object({
		causalClarity: scoreSchema,
		hypothesisArmor: scoreSchema,
		originalExample: scoreSchema,
		jargonIndependence: scoreSchema,
	}),
	solidPoints: Type.Array(Type.String(), { maxItems: 8, description: "Ideas the learner defended solidly (1 short phrase each)." }),
	exposedGaps: Type.Array(Type.String(), { maxItems: 8, description: "Missing hypotheses, edge cases, or conceptual gaps exposed (empty if none)." }),
	summary: Type.String({ minLength: 10, description: "Honest 2–3 sentence closing verdict in the learner's language." }),
	missClass: Type.Optional(Type.Union(MISS_CLASSES.map((m) => Type.Literal(m)))),
});

type RawRubricPayload = Static<typeof rubricSubmitSchema>;

const RUBRIC_SYSTEM_PROMPT = `You grade a completed Protégé ("Teach a Skeptical Learner") or 3-minute Viva Voce oral defense honestly against a 4-dimension mastery rubric (1–4 each):
1. causalClarity: Did the learner explain WHY and HOW the mechanism works causally, rather than reciting surface slogans?
2. hypothesisArmor: Did the learner catch missing hypotheses, boundary conditions, and counterexamples when pressed?
3. originalExample: Did the learner produce a fresh, concrete example or counterexample of their own?
4. jargonIndependence: Did the learner reason cleanly outside Taboo buzzwords? (Apply a mild penalty if several Taboo terms were used repeatedly.)

Rules:
- Never inflate grades to be polite. A brief or superficial explanation without causal grounding is partial or needs-repair.
- Keep solidPoints and exposedGaps crisp so they can flow directly into an Atlas PlanHandover.
- Match the language of the learner's transcript.
- Submit once via ${PROTEGE_RUBRIC_TOOL}.`;

export async function evaluateProtegeRubric(opts: {
	session: ProtegeSessionRecord;
	engine: PiEngine | undefined;
	signal?: AbortSignal;
	onStep?: (usage: Usage, model: string) => void;
}): Promise<ProtegeRubric> {
	if (!opts.engine) throw new ModelsNotConfiguredError(["strong"]);
	const { session } = opts;
	const totalTaboo = countSessionTabooViolations(session);
	const transcript = session.turns.length > 0
		? session.turns.map((t, i) => {
			const who = t.role === "learner" ? "LEARNER" : (session.mode === "viva-voce" ? "EXAMINER" : "SKEPTICAL LEARNER");
			const taboo = t.tabooViolations && t.tabooViolations.length > 0
				? ` [taboo used: ${t.tabooViolations.map((v) => `${v.term}×${v.count}`).join(", ")}]`
				: "";
			return `${i + 1}. ${who} (${t.phase})${taboo}:\n${t.text}`;
		}).join("\n\n")
		: "(no turns recorded)";

	const prompt = [
		`MODE: ${session.mode}`,
		...targetContextLines(session),
		`TABOO MODE: ${session.tabooEnabled ? `ON (${session.tabooTerms.map((t) => t.term).join(", ") || "none"})` : "OFF"}`,
		`TOTAL TABOO VIOLATIONS: ${totalTaboo}`,
		"",
		"DEFENSE TRANSCRIPT:",
		"<transcript>",
		transcript,
		"</transcript>",
		"",
		`Evaluate honestly and submit the structured rubric via ${PROTEGE_RUBRIC_TOOL}.`,
	].join("\n");

	let validated: ProtegeRubric | null = null;
	await runSubmitAgent<RawRubricPayload>({
		role: "extractor",
		toolName: PROTEGE_RUBRIC_TOOL,
		toolDescription: "Submit the structured 4-dimension rubric for this Protégé / Viva Voce session.",
		parameters: rubricSubmitSchema,
		fill: (raw) => raw,
		validate: (value) => {
			const parsed = parseProtegeRubric(value);
			if (!parsed) return "Rubric failed validation: ensure verdict, creditedRung (4–6), 1–4 scores, and a clear summary are provided.";
			validated = parsed;
			return null;
		},
		systemPrompt: RUBRIC_SYSTEM_PROMPT,
		prompt,
		engine: opts.engine,
		signal: opts.signal,
		maxTurns: 3,
		onStep: (usage, model) => opts.onStep?.(usage, model),
		neverSubmitted: "The rubric evaluator ended without submitting a verdict.",
	});

	if (!validated) throw new Error("The rubric evaluator produced no valid rubric.");
	return validated;
}
