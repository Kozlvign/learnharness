/**
 * Compaction-proof learner mastery digest (`<learner_mastery>`), injected into
 * the Teacher and Practice system prompt tails alongside `<course_atlas>`
 * (fork feature, docs/questions-and-mastery.md — M5).
 *
 * Pure and browser-safe: takes a `MasteryOverview` and returns a concise,
 * bounded digest of actionable cross-ecosystem signals (lessons, practice,
 * question bank, flashcards), or `undefined` when nothing actionable exists.
 */
import { stageRank } from "./contract.ts";
import type { MasteryEntityView, MasteryOverview } from "./views.ts";

const SECTION_LIMIT = 5;

export interface FrequentGlossaryLookup {
	term: string;
	count: number;
}

export interface MasteryContextOptions {
	mode: "teach" | "practice";
	chatId?: string;
	propositionIds?: readonly string[];
	nowMs?: number;
	/** Terms the learner looked up repeatedly in the glossary (≥ 3×) in this session. */
	frequentGlossaryLookups?: readonly FrequentGlossaryLookup[];
}

function shortDay(iso: string | null): string {
	if (!iso) return "";
	return iso.slice(0, 10);
}

function entityLabel(e: MasteryEntityView): string {
	const id = e.nodeId ? ` [node: ${e.nodeId}]` : e.propositionId ? ` [prop: ${e.propositionId}]` : "";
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
		if (options.mode === "teach") {
			return options.chatId ? e.kind === "plan" && e.chatId === options.chatId : e.kind === "plan";
		}
		if (e.kind !== "graph") return false;
		if (propSet) return e.propositionId ? propSet.has(e.propositionId) : false;
		return true;
	});

	const frequentTerms = (options.frequentGlossaryLookups ?? [])
		.filter((item) => item.count >= 3 && item.term.trim().length > 0)
		.sort((a, b) => b.count - a.count || a.term.localeCompare(b.term))
		.slice(0, SECTION_LIMIT);

	if (relevant.length === 0 && frequentTerms.length === 0) return undefined;
	const relevantKeys = new Set(relevant.map((e) => e.key));
	const byKey = new Map(overview.entities.map((e) => [e.key, e]));

	const regressed = relevant
		.filter((e) => e.regressedAt !== null && stageRank(e.stage) < stageRank(e.peakStage))
		.sort((a, b) => (b.regressedAt ?? "").localeCompare(a.regressedAt ?? ""))
		.slice(0, SECTION_LIMIT);

	const overconfident = relevant
		.filter((e) => e.overconfidentMissAt !== null)
		.sort((a, b) => (b.overconfidentMissAt ?? "").localeCompare(a.overconfidentMissAt ?? ""))
		.slice(0, SECTION_LIMIT);

	const readyToMaster = relevant
		.filter((e) => e.nextGate.readyToMaster)
		.sort((a, b) => (a.proficientAt ?? a.stageSince ?? "").localeCompare(b.proficientAt ?? b.stageSince ?? ""))
		.slice(0, SECTION_LIMIT);

	const dueMastered = relevant
		.filter((e) => e.stage === "mastered" && e.freshness?.state === "due")
		.sort((a, b) => (b.freshness?.elapsedDays ?? 0) - (a.freshness?.elapsedDays ?? 0))
		.slice(0, SECTION_LIMIT);

	const rootCauses = overview.rootCauses
		.filter((r) => relevantKeys.has(r.entityKey) && r.suspects.length > 0)
		.slice(0, SECTION_LIMIT);

	const executiveOverload = relevant
		.filter(
			(e) =>
				(e.recentExecutiveSlips ?? 0) >= 2 &&
				(e.counts.correct >= 1 || e.counts.partial >= 2),
		)
		.sort((a, b) => (b.recentExecutiveSlips ?? 0) - (a.recentExecutiveSlips ?? 0))
		.slice(0, SECTION_LIMIT);

	const laboredFundamentals = relevant
		.filter((e) => e.fluency?.isFundamental === true && e.fluency.state === "labored" && stageRank(e.stage) >= stageRank("familiar"))
		.sort((a, b) => (b.fluency?.ratio ?? 0) - (a.fluency?.ratio ?? 0) || a.key.localeCompare(b.key))
		.slice(0, SECTION_LIMIT);

	if (
		regressed.length === 0 &&
		overconfident.length === 0 &&
		readyToMaster.length === 0 &&
		dueMastered.length === 0 &&
		rootCauses.length === 0 &&
		executiveOverload.length === 0 &&
		laboredFundamentals.length === 0 &&
		frequentTerms.length === 0
	) {
		return undefined;
	}

	const lines: string[] = [
		"<learner_mastery>",
		"Cross-ecosystem mastery digest (lessons, practice, question bank, flashcards). Use quietly to guide opening review (C3), repair, and problem selection — never quote internal stage names or scores to the learner.",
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
				.map((s) => `${byKey.get(s.key)?.title ?? s.key} (${s.reasons.join(", ")})`)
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

	lines.push("</learner_mastery>");
	return lines.join("\n");
}
