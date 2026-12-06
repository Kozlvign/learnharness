/**
 * Compaction-proof learner mastery digest (`<learner_mastery>`), injected into
 * the Teacher and Practice system prompt tails alongside `<course_atlas>`
 * (fork feature, docs/questions-and-mastery.md — M5).
 *
 * Pure and browser-safe: takes a `MasteryOverview` and returns a concise,
 * bounded digest of actionable cross-ecosystem signals (lessons, practice,
 * question bank, flashcards), or `undefined` when nothing actionable exists.
 *
 * Fork (docs/questions-and-mastery.md, "Linked concepts"): the caller may
 * pass `keys`, the session's entities and the ones linked to them in the
 * other universes (bridge.ts), so a teach turn also sees what the bank and
 * the graph know about its nodes. `probe` is the prober's global digest:
 * only what should change where it probes.
 */
import { stageRank } from "./contract.ts";
import type { MasteryEntityView, MasteryOverview } from "./views.ts";
import { workedExampleScaffoldFor, workedExampleScaffoldLine } from "../worked-example-fading.ts";
import { bugLibraryContextLines, type BugLibraryView } from "./bugs.ts";

const SECTION_LIMIT = 5;

export interface FrequentGlossaryLookup {
	term: string;
	count: number;
}

export interface MasteryContextOptions {
	mode: "teach" | "practice" | "probe";
	chatId?: string;
	propositionIds?: readonly string[];
	nowMs?: number;
	/** Terms the learner looked up repeatedly in the glossary (≥ 3×) in this session. */
	frequentGlossaryLookups?: readonly FrequentGlossaryLookup[];
	/** The entities to read, when the caller chose them (the session's and
	 *  their linked ones); otherwise the mode decides. */
	keys?: ReadonlySet<string>;
	/** Titles of entities outside the overview (an alert's source). */
	titleOf?: (key: string) => string | undefined;
	/** Teach mode: the plan node the lesson is on (its cursor), for the
	 *  worked-example scaffold (worked-example-fading.ts). */
	activeNodeId?: string;
	/** The Personal Bug Library and the confusable pairs (bugs.ts): at most 3
	 *  of each, those touching the digest's entities first. */
	bugLibrary?: Pick<BugLibraryView, "bugs" | "pairs">;
}

function shortDay(iso: string | null): string {
	if (!iso) return "";
	return iso.slice(0, 10);
}

function entityLabel(e: MasteryEntityView): string {
	const id = e.nodeId ? ` [node: ${e.nodeId}]` : e.propositionId ? ` [prop: ${e.propositionId}]` : e.topicId ? ` [bank topic]` : "";
	return `${e.title}${id}`;
}

function topMissClasses(e: MasteryEntityView): string {
	const entries = Object.entries(e.missClasses)
		.filter(([, n]) => typeof n === "number" && n > 0)
		.sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0))
		.slice(0, 2);
	return entries.length > 0 ? entries.map(([k, n]) => `${k}×${n}`).join(", ") : "";
}

/** Build a compact `<learner_mastery>` tail note for Teacher or Practice. */
export function masteryContextNote(overview: MasteryOverview, options: MasteryContextOptions): string | undefined {
	const propSet = options.propositionIds && options.propositionIds.length > 0 ? new Set(options.propositionIds) : null;

	const relevant = overview.entities.filter((e) => {
		if (e.missing) return false;
		if (options.keys) return options.keys.has(e.key);
		if (options.mode === "probe") return true;
		if (options.mode === "teach") {
			return options.chatId ? e.kind === "plan" && e.chatId === options.chatId : e.kind === "plan";
		}
		if (e.kind !== "graph") return false;
		if (propSet) return e.propositionId ? propSet.has(e.propositionId) : false;
		return true;
	});

	const probing = options.mode === "probe";
	const frequentTerms = (probing ? [] : (options.frequentGlossaryLookups ?? []))
		.filter((item) => item.count >= 3 && item.term.trim().length > 0)
		.sort((a, b) => b.count - a.count || a.term.localeCompare(b.term))
		.slice(0, SECTION_LIMIT);

	const relevantKeys = new Set(relevant.map((e) => e.key));
	const byKey = new Map(overview.entities.map((e) => [e.key, e]));
	const titleOf = (key: string) => byKey.get(key)?.title ?? options.titleOf?.(key) ?? key;
	const bugLines = options.bugLibrary ? bugLibraryContextLines(options.bugLibrary, titleOf, { relevant: (key) => relevantKeys.has(key) }) : null;
	if (relevant.length === 0 && frequentTerms.length === 0 && !bugLines) return undefined;

	const regressed = relevant
		.filter((e) => e.regressedAt !== null && stageRank(e.stage) < stageRank(e.peakStage))
		.sort((a, b) => (b.regressedAt ?? "").localeCompare(a.regressedAt ?? ""))
		.slice(0, SECTION_LIMIT);

	const overconfident = relevant
		.filter((e) => e.overconfidentMissAt !== null)
		.sort((a, b) => (b.overconfidentMissAt ?? "").localeCompare(a.overconfidentMissAt ?? ""))
		.slice(0, SECTION_LIMIT);

	const linkedAlerts = relevant
		.filter((e) => e.bridgedAlertAt)
		.sort((a, b) => (b.bridgedAlertAt ?? "").localeCompare(a.bridgedAlertAt ?? ""))
		.slice(0, SECTION_LIMIT);

	const prereqAlerts = relevant
		.filter((e) => e.prereqAlert)
		.sort((a, b) => (b.prereqAlert?.at ?? "").localeCompare(a.prereqAlert?.at ?? "") || a.key.localeCompare(b.key))
		.slice(0, SECTION_LIMIT);

	const leeches = relevant
		.filter((e) => (e.leechCount ?? 0) > 0)
		.sort((a, b) => (b.leechCount ?? 0) - (a.leechCount ?? 0) || (b.leechAt ?? "").localeCompare(a.leechAt ?? ""))
		.slice(0, SECTION_LIMIT);

	// Practice: the lesson nodes behind the practiced propositions.
	const lessonGaps = options.mode === "practice"
		? relevant.filter((e) => e.kind === "plan" && e.openGaps.length > 0).slice(0, SECTION_LIMIT)
		: [];

	const readyToMaster = relevant
		.filter((e) => !probing && e.nextGate.readyToMaster)
		.sort((a, b) => (a.proficientAt ?? a.stageSince ?? "").localeCompare(b.proficientAt ?? b.stageSince ?? ""))
		.slice(0, SECTION_LIMIT);

	const dueMastered = relevant
		.filter((e) => !probing && e.stage === "mastered" && e.freshness?.state === "due")
		.sort((a, b) => (b.freshness?.elapsedDays ?? 0) - (a.freshness?.elapsedDays ?? 0))
		.slice(0, SECTION_LIMIT);

	const rootCauses = overview.rootCauses
		.filter((r) => !probing && relevantKeys.has(r.entityKey) && r.suspects.length > 0)
		.slice(0, SECTION_LIMIT);

	const executiveOverload = relevant
		.filter(
			(e) =>
				!probing &&
				(e.recentExecutiveSlips ?? 0) >= 2 &&
				(e.counts.correct >= 1 || e.counts.partial >= 2),
		)
		.sort((a, b) => (b.recentExecutiveSlips ?? 0) - (a.recentExecutiveSlips ?? 0))
		.slice(0, SECTION_LIMIT);

	const laboredFundamentals = relevant
		.filter((e) => e.fluency?.isFundamental === true && e.fluency.state === "labored" && stageRank(e.stage) >= stageRank("familiar"))
		.sort((a, b) => (b.fluency?.ratio ?? 0) - (a.fluency?.ratio ?? 0) || a.key.localeCompare(b.key))
		.slice(0, SECTION_LIMIT);

	// The active node's worked-example scaffold (expertise reversal), when it
	// is anything but the default full example.
	const activeNode =
		options.mode === "teach" && options.activeNodeId
			? overview.entities.find((e) => !e.missing && e.kind === "plan" && e.nodeId === options.activeNodeId && (!options.chatId || e.chatId === options.chatId))
			: undefined;
	const scaffoldLine = activeNode && workedExampleScaffoldFor(activeNode) !== "full" ? workedExampleScaffoldLine(options.activeNodeId!, activeNode) : null;

	if (
		!scaffoldLine &&
		regressed.length === 0 &&
		overconfident.length === 0 &&
		readyToMaster.length === 0 &&
		dueMastered.length === 0 &&
		rootCauses.length === 0 &&
		executiveOverload.length === 0 &&
		laboredFundamentals.length === 0 &&
		frequentTerms.length === 0 &&
		linkedAlerts.length === 0 &&
		prereqAlerts.length === 0 &&
		leeches.length === 0 &&
		lessonGaps.length === 0 &&
		!bugLines
	) {
		return undefined;
	}

	const lines: string[] = [
		"<learner_mastery>",
		probing
			? "What the learner's record says about ideas they have studied before (lessons, practice, question bank, flashcards). Aim the probe at these before trusting them; never quote internal stage names or scores to the learner."
			: "Cross-ecosystem mastery digest (lessons, practice, question bank, flashcards). Use quietly to guide opening review (C3), repair, and problem selection — never quote internal stage names or scores to the learner.",
	];

	if (regressed.length > 0) {
		lines.push("", "Recently slipped back (prioritize recovery):");
		for (const e of regressed) {
			const misses = topMissClasses(e);
			lines.push(
				`- ${entityLabel(e)}: ${e.stage} (peak ${e.peakStage}, slipped ${shortDay(e.regressedAt)}${misses ? `, misses: ${misses}` : ""})`,
			);
		}
	}

	if (overconfident.length > 0) {
		lines.push("", "Recent illusions of competence (sure and wrong — test with contrast/counterexample):");
		for (const e of overconfident) {
			const misses = topMissClasses(e);
			lines.push(`- ${entityLabel(e)}: confident miss ${shortDay(e.overconfidentMissAt)}${misses ? ` (${misses})` : ""}`);
		}
	}

	if (linkedAlerts.length > 0) {
		lines.push("", "The same idea failed elsewhere (a conceptual or confident miss in another course, the question bank or practice — check it before building on it):");
		for (const e of linkedAlerts) {
			lines.push(`- ${entityLabel(e)}: missed as ${e.bridgedAlertSource ? titleOf(e.bridgedAlertSource) : "a linked concept"} ${shortDay(e.bridgedAlertAt ?? null)}`);
		}
	}

	if (prereqAlerts.length > 0) {
		lines.push("", "A prerequisite they build on was knocked out (a structural miss, a regression or a new gap there — recheck these before building on them):");
		for (const e of prereqAlerts) {
			const alert = e.prereqAlert!;
			lines.push(`- ${entityLabel(e)}: rests on ${alert.source ? titleOf(alert.source) : "a prerequisite"}${alert.depth === 2 ? " (two levels up)" : ""}, knocked out ${shortDay(alert.at)}`);
		}
	}

	if (leeches.length > 0) {
		lines.push("", "Flashcard leeches (forgotten again and again — rebuild the idea with a contrast or an example; do not just drill the card):");
		for (const e of leeches) {
			lines.push(`- ${entityLabel(e)}: ${e.leechCount} lapses, last ${shortDay(e.leechAt ?? null)}`);
		}
	}

	if (lessonGaps.length > 0) {
		lines.push("", "Open gaps on the lesson nodes behind these propositions (target them):");
		for (const e of lessonGaps) {
			lines.push(`- ${entityLabel(e)}: ${e.openGaps.join(", ")}`);
		}
	}

	if (readyToMaster.length > 0) {
		lines.push("", "Proficient and spaced — eligible to consolidate via out-of-context review (C3):");
		for (const e of readyToMaster) {
			lines.push(`- ${entityLabel(e)}: proficient since ${shortDay(e.stageSince)}`);
		}
	}

	if (dueMastered.length > 0) {
		lines.push("", "Mastered but due for spaced recheck:");
		for (const e of dueMastered) {
			lines.push(`- ${entityLabel(e)}: ${Math.round(e.freshness!.elapsedDays)}d since last check`);
		}
	}

	if (rootCauses.length > 0) {
		lines.push("", "Suspected weak prerequisites in the DAG (probe before assuming):");
		for (const report of rootCauses) {
			const target = byKey.get(report.entityKey);
			const targetTitle = target ? entityLabel(target) : report.entityKey;
			const suspects = report.suspects
				.slice(0, 3)
				.map((s) => `${titleOf(s.key)} (${s.reasons.join(", ")})`)
				.join("; ");
			lines.push(`- ${targetTitle} ← ${suspects}`);
		}
	}

	if (executiveOverload.length > 0) {
		lines.push(
			"",
			"Repeated execution/careless slips while concept is active (do not stack another long multi-step retry — switch to explicit block separation, a short 1–2 step stitching check, or advance and schedule spaced review):",
		);
		for (const e of executiveOverload) {
			const misses = topMissClasses(e);
			lines.push(
				`- ${entityLabel(e)}: ${e.recentExecutiveSlips} recent slips${misses ? ` (${misses})` : ""}`,
			);
		}
	}

	if (laboredFundamentals.length > 0) {
		lines.push("", "Labored fundamentals (accurate but slow — offer quick 30s fluency warmups before heavy multi-step problems):");
		for (const e of laboredFundamentals) {
			const fluency = e.fluency!;
			lines.push(
				`- ${entityLabel(e)}: ${fluency.ratio.toFixed(1)}× the expected time (median ${Math.round(fluency.medianElapsedMs / 1000)}s over ${fluency.samples} answers; ${fluency.transitiveDependents} topics build on it)`,
			);
		}
	}

	if (frequentTerms.length > 0) {
		lines.push(
			"",
			"Frequently looked-up vocabulary in the glossary (offer a brief contrastive mini-guide or flashcard when helpful to remove reading friction):",
		);
		for (const item of frequentTerms) {
			lines.push(`- ${item.term} (${item.count}×)`);
		}
	}

	if (bugLines) lines.push(...bugLines);

	if (scaffoldLine) {
		lines.push("", "Active node scaffolding (expertise reversal — how much of a worked example to show on the node the lesson is on):", scaffoldLine);
	}

	lines.push("</learner_mastery>");
	return lines.join("\n");
}
