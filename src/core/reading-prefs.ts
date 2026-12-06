/**
 * Reading flow preferences (fork feature, docs/reading-flow.md): the
 * teaching pace (concise, or question first; one default and per-session
 * overrides), display math aligned left, block focus mode at session start,
 * and the read-aloud voice.
 *
 * Pure and browser-safe. The file lives at `<data>/reading.json`, beside
 * upstream's settings record, so upstream's settings schema stays as it is
 * (src/agent/reading-prefs.ts reads and writes it; the tutor reads the pace).
 */

export const TEACHING_PACES = ["concise", "question-first"] as const;
export type TeachingPace = (typeof TEACHING_PACES)[number];

/** Delivery / energy modes (fork feature, docs/multimodal-explainers.md). */
export const DELIVERY_MODES = [
	"auto",
	"concise-text",
	"visual",
	"hands-on",
	"chalkboard",
	"micro-chat",
] as const;
export type DeliveryMode = (typeof DELIVERY_MODES)[number];

/** The read-aloud voice (Web Speech API). An empty voiceURI picks a voice
 *  automatically for the tutor's language. */
export interface ReadAloudPrefs {
	voiceURI: string;
	rate: number;
	pitch: number;
}

export interface ReadingPrefs {
	/** The pace every session uses unless it has its own. */
	defaultPace: TeachingPace;
	/** Per-session overrides, by chat id. */
	sessionPaces: Record<string, TeachingPace>;
	/** Default explanation delivery / energy mode across sessions. */
	defaultDeliveryMode: DeliveryMode;
	/** Per-session delivery mode overrides, by chat id. */
	sessionDeliveryModes: Record<string, DeliveryMode>;
	/** Display math (`$$`) starts at the text's left edge instead of centered. */
	leftAlignMath: boolean;
	/** Sessions open in block focus mode. */
	focusMode: boolean;
	tts: ReadAloudPrefs;
	/** A quiet hint invitation after a while on an open check (no visible timer). */
	stuckNudge: StuckNudgePrefs;
	/** Non-blocking 3-item self-check strip above Submit on rung 3+ open checks and practice problems. */
	preSubmitChecklist: boolean;
	/** Enables the "Calculation blocks" paper layout and "New page for this question" quick button in the Notebook. */
	calcBlocksGuide: boolean;
}

/** The stuck nudge (fork, docs/reading-flow.md): after `minutes` of the tab
 *  visible with a teach check open and unanswered, the check offers its
 *  next hint or a hint on the notebook's working. */
export interface StuckNudgePrefs {
	enabled: boolean;
	minutes: number;
}

export const STUCK_NUDGE_MIN_MINUTES = 1;
export const STUCK_NUDGE_MAX_MINUTES = 30;
export const DEFAULT_STUCK_NUDGE: Readonly<StuckNudgePrefs> = Object.freeze({ enabled: true, minutes: 4 });

export const TTS_RATE_MIN = 0.8;
export const TTS_RATE_MAX = 1.75;
export const TTS_PITCH_MIN = 0.75;
export const TTS_PITCH_MAX = 1.1;

export const DEFAULT_READ_ALOUD: Readonly<ReadAloudPrefs> = Object.freeze({ voiceURI: "", rate: 1.2, pitch: 0.92 });

export const DEFAULT_READING_PREFS: Readonly<ReadingPrefs> = Object.freeze({
	defaultPace: "concise",
	sessionPaces: Object.freeze({}) as Record<string, TeachingPace>,
	defaultDeliveryMode: "auto",
	sessionDeliveryModes: Object.freeze({}) as Record<string, DeliveryMode>,
	leftAlignMath: true,
	focusMode: false,
	tts: DEFAULT_READ_ALOUD,
	stuckNudge: DEFAULT_STUCK_NUDGE,
	preSubmitChecklist: true,
	calcBlocksGuide: true,
});

/** Writes need this header and a same-origin request, like the other fork controls. */
export const READING_HEADER = "x-learnharness-reading";
/** The oldest session overrides are dropped past this many. */
export const READING_MAX_SESSION_PACES = 500;
const MAX_VOICE_URI = 512;
const CHAT_ID = /^[A-Za-z0-9_-]{1,128}$/;

export function isTeachingPace(value: unknown): value is TeachingPace {
	return typeof value === "string" && (TEACHING_PACES as readonly string[]).includes(value);
}

export function isDeliveryMode(value: unknown): value is DeliveryMode {
	return typeof value === "string" && (DELIVERY_MODES as readonly string[]).includes(value);
}

export function isReadingChatId(value: unknown): value is string {
	return typeof value === "string" && CHAT_ID.test(value);
}

function isObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
	return Math.round(Math.min(max, Math.max(min, value)) * 100) / 100;
}

function sanitizeTts(raw: unknown, base: ReadAloudPrefs): ReadAloudPrefs {
	const r = isObject(raw) ? raw : {};
	return {
		voiceURI: typeof r.voiceURI === "string" && r.voiceURI.length <= MAX_VOICE_URI ? r.voiceURI : base.voiceURI,
		rate: clampNumber(r.rate, TTS_RATE_MIN, TTS_RATE_MAX, base.rate),
		pitch: clampNumber(r.pitch, TTS_PITCH_MIN, TTS_PITCH_MAX, base.pitch),
	};
}

/** Whole minutes within the bounds; anything else keeps `base`. */
function sanitizeStuckNudge(raw: unknown, base: StuckNudgePrefs): StuckNudgePrefs {
	const r = isObject(raw) ? raw : {};
	const minutes = typeof r.minutes === "number" && Number.isFinite(r.minutes)
		? Math.round(Math.min(STUCK_NUDGE_MAX_MINUTES, Math.max(STUCK_NUDGE_MIN_MINUTES, r.minutes)))
		: base.minutes;
	return { enabled: typeof r.enabled === "boolean" ? r.enabled : base.enabled, minutes };
}

/** Keeps only valid entries, the newest last, at most READING_MAX_SESSION_PACES. */
function sanitizeSessionPaces(raw: unknown): Record<string, TeachingPace> {
	if (!isObject(raw)) return {};
	const entries = Object.entries(raw).filter(([id, pace]) => isReadingChatId(id) && isTeachingPace(pace)) as [string, TeachingPace][];
	return Object.fromEntries(entries.slice(-READING_MAX_SESSION_PACES));
}

function sanitizeSessionDeliveryModes(raw: unknown): Record<string, DeliveryMode> {
	if (!isObject(raw)) return {};
	const entries = Object.entries(raw).filter(([id, mode]) => isReadingChatId(id) && isDeliveryMode(mode)) as [string, DeliveryMode][];
	return Object.fromEntries(entries.slice(-READING_MAX_SESSION_PACES));
}

/** A stored or received record: unknown or invalid fields fall back to the defaults. */
export function sanitizeReadingPrefs(raw: unknown): ReadingPrefs {
	const r = isObject(raw) ? raw : {};
	return {
		defaultPace: isTeachingPace(r.defaultPace) ? r.defaultPace : DEFAULT_READING_PREFS.defaultPace,
		sessionPaces: sanitizeSessionPaces(r.sessionPaces),
		defaultDeliveryMode: isDeliveryMode(r.defaultDeliveryMode) ? r.defaultDeliveryMode : DEFAULT_READING_PREFS.defaultDeliveryMode,
		sessionDeliveryModes: sanitizeSessionDeliveryModes(r.sessionDeliveryModes),
		leftAlignMath: typeof r.leftAlignMath === "boolean" ? r.leftAlignMath : DEFAULT_READING_PREFS.leftAlignMath,
		focusMode: typeof r.focusMode === "boolean" ? r.focusMode : DEFAULT_READING_PREFS.focusMode,
		tts: sanitizeTts(r.tts, DEFAULT_READ_ALOUD),
		stuckNudge: sanitizeStuckNudge(r.stuckNudge, DEFAULT_STUCK_NUDGE),
		preSubmitChecklist: typeof r.preSubmitChecklist === "boolean" ? r.preSubmitChecklist : DEFAULT_READING_PREFS.preSubmitChecklist,
		calcBlocksGuide: typeof r.calcBlocksGuide === "boolean" ? r.calcBlocksGuide : DEFAULT_READING_PREFS.calcBlocksGuide,
	};
}

/** What a PUT may change. `session` sets one session's pace; `pace: null`
 *  removes its override, so it follows the default again. */
export interface ReadingPrefsPatch {
	defaultPace?: TeachingPace;
	defaultDeliveryMode?: DeliveryMode;
	leftAlignMath?: boolean;
	focusMode?: boolean;
	tts?: Partial<ReadAloudPrefs>;
	stuckNudge?: Partial<StuckNudgePrefs>;
	preSubmitChecklist?: boolean;
	calcBlocksGuide?: boolean;
	session?: { chatId: string; pace?: TeachingPace | null; deliveryMode?: DeliveryMode | null };
}

/** Applies a patch, or answers null when any field it carries is invalid. */
export function applyReadingPrefsPatch(prefs: ReadingPrefs, raw: unknown): ReadingPrefs | null {
	if (!isObject(raw)) return null;
	const next: ReadingPrefs = {
		...prefs,
		sessionPaces: { ...prefs.sessionPaces },
		sessionDeliveryModes: { ...prefs.sessionDeliveryModes },
		tts: { ...prefs.tts },
		stuckNudge: { ...prefs.stuckNudge },
	};
	if (raw.defaultPace !== undefined) {
		if (!isTeachingPace(raw.defaultPace)) return null;
		next.defaultPace = raw.defaultPace;
	}
	if (raw.defaultDeliveryMode !== undefined) {
		if (!isDeliveryMode(raw.defaultDeliveryMode)) return null;
		next.defaultDeliveryMode = raw.defaultDeliveryMode;
	}
	if (raw.leftAlignMath !== undefined) {
		if (typeof raw.leftAlignMath !== "boolean") return null;
		next.leftAlignMath = raw.leftAlignMath;
	}
	if (raw.focusMode !== undefined) {
		if (typeof raw.focusMode !== "boolean") return null;
		next.focusMode = raw.focusMode;
	}
	if (raw.tts !== undefined) {
		if (!isObject(raw.tts)) return null;
		next.tts = sanitizeTts({ ...next.tts, ...raw.tts }, next.tts);
	}
	if (raw.stuckNudge !== undefined) {
		const nudge = raw.stuckNudge;
		if (!isObject(nudge)) return null;
		if (nudge.enabled !== undefined && typeof nudge.enabled !== "boolean") return null;
		if (nudge.minutes !== undefined && (typeof nudge.minutes !== "number" || !Number.isFinite(nudge.minutes))) return null;
		next.stuckNudge = sanitizeStuckNudge({ ...next.stuckNudge, ...nudge }, next.stuckNudge);
	}
	if (raw.preSubmitChecklist !== undefined) {
		if (typeof raw.preSubmitChecklist !== "boolean") return null;
		next.preSubmitChecklist = raw.preSubmitChecklist;
	}
	if (raw.calcBlocksGuide !== undefined) {
		if (typeof raw.calcBlocksGuide !== "boolean") return null;
		next.calcBlocksGuide = raw.calcBlocksGuide;
	}
	if (raw.session !== undefined) {
		const session = raw.session;
		if (!isObject(session) || !isReadingChatId(session.chatId)) return null;
		if (session.pace === undefined && session.deliveryMode === undefined) return null;
		if (session.pace !== undefined) {
			if (session.pace !== null && !isTeachingPace(session.pace)) return null;
			// Re-inserting moves the session to the newest end, so the cap drops the oldest.
			delete next.sessionPaces[session.chatId];
			if (session.pace !== null) next.sessionPaces[session.chatId] = session.pace;
			next.sessionPaces = sanitizeSessionPaces(next.sessionPaces);
		}
		if (session.deliveryMode !== undefined) {
			if (session.deliveryMode !== null && !isDeliveryMode(session.deliveryMode)) return null;
			delete next.sessionDeliveryModes[session.chatId];
			if (session.deliveryMode !== null) next.sessionDeliveryModes[session.chatId] = session.deliveryMode;
			next.sessionDeliveryModes = sanitizeSessionDeliveryModes(next.sessionDeliveryModes);
		}
	}
	return next;
}

/** The pace a session teaches at: its own, or the default. */
export function effectiveTeachingPace(prefs: Pick<ReadingPrefs, "defaultPace" | "sessionPaces">, chatId?: string | null): TeachingPace {
	return (chatId ? prefs.sessionPaces[chatId] : undefined) ?? prefs.defaultPace;
}

/** The explanation delivery/energy mode for a session: its own, or the default. */
export function effectiveDeliveryMode(
	prefs: Pick<ReadingPrefs, "defaultDeliveryMode" | "sessionDeliveryModes">,
	chatId?: string | null,
): DeliveryMode {
	return (chatId ? prefs.sessionDeliveryModes[chatId] : undefined) ?? prefs.defaultDeliveryMode;
}

function deliveryModeDirective(mode: DeliveryMode): string | null {
	switch (mode) {
		case "auto":
			return "Delivery mode: auto — match each concept to its native representation (`explainer` for visual/structural/causal/dynamic steps, short P1–P4 prose when a single sentence lands best).";
		case "concise-text":
			return "Delivery mode: direct reading — prefer tight P1–P4 prose + `worked_example`, using `explainer` only when structure or a repair genuinely calls for it.";
		case "visual":
			return "Delivery mode: visual / slides — open every new step with an `explainer` card (`storyboard`, `anatomy`, `contrast`, `stepper`, or `analogy`) and keep prose outside the card to 1 framing line (M1).";
		case "hands-on":
			return "Delivery mode: hands-on (play first) — open new steps with an interactive `explainer` (`sandbox` with a 10s mission, `puzzle`, or `anatomy` with a part microCheck) or a `demo` before naming the formal rule.";
		case "chalkboard":
			return "Delivery mode: Chalkboard Audio — deliver each new step as `explainer(kind:'storyboard')` with a natural, conversational `spoken` script on EVERY frame (20–45s total, written for the ear, zero raw markdown/LaTeX symbols in `spoken`) and minimal prose outside the card.";
		case "micro-chat":
			return "Delivery mode: micro-chat (low reading energy) — deliver tiny 2–3 line conversational turns, one micro-idea at a time, no long blocks; use compact `explainer` cards only when strictly helpful.";
	}
}

/** The `<teaching_pace>` note at the end of the teacher's prompt (the
 *  delivery rules P1–P4 and M1–M3 live in src/agent/prompts/teacher/19-delivery.md). */
export function teachingPaceNote(pace: TeachingPace, deliveryMode: DeliveryMode = "auto"): string {
	const modeLine = deliveryModeDirective(deliveryMode);
	if (pace === "question-first") {
		return [
			"<teaching_pace>",
			"Pace: question first (the learner's choice for this session). The learner learns best by attempting before reading:",
			"- Open every new step with its question, before any explanation: a `predict` question (it arrives open), framed by one sentence at most. Do not skip the prediction on a new step.",
			"- Explain only after the attempt, aimed at what the attempt showed, in the delivery format (P1–P4, M1–M3); then the check, as usual.",
			"- When the learner explicitly asks for the explanation or an example first, give it first.",
			...(modeLine ? [`- ${modeLine}`] : []),
			"</teaching_pace>",
		].join("\n");
	}
	return [
		"<teaching_pace>",
		"Pace: concise (the learner's choice). Deliver each step in the delivery format (P1–P4, M1–M3): the core in a `> [!IMPORTANT]` callout (or inside an `explainer` card's `core`), a multi-step example or derivation as `worked_example`, short prose, side reasoning in `> [!DETAILS]`, then the check.",
		...(modeLine ? [`- ${modeLine}`] : []),
		"</teaching_pace>",
	].join("\n");
}
