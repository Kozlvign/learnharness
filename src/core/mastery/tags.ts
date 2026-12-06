/**
 * Compact mastery tags for the map tools (fork feature,
 * docs/questions-and-mastery.md, "The prober reads the record"): what the
 * ledger says about a proposition, in a few words the prober can act on,
 * without the session's prose. Pure; browser-safe.
 *
 *   [mastered · fresh 2d]
 *   [familiar · due 21d · confident miss]
 *   [proficient · aging 9d · open gap: sign-flip]
 *   [attempted · leech ×3]
 *   [not_started]
 */

import type { MasteryEntityView } from "./views.ts";

export type MasteryTagView = Pick<
	MasteryEntityView,
	"stage" | "peakStage" | "freshness" | "openGaps" | "overconfidentMissAt" | "regressedAt" | "bridgedAlertAt" | "leechCount"
>;

/** The tag of a proposition; `[not_started]` when the ledger has nothing. */
export function masteryTagOf(view: MasteryTagView | undefined): string {
	if (!view) return "[not_started]";
	const parts: string[] = [view.stage];
	if (view.freshness) parts.push(`${view.freshness.state} ${Math.round(view.freshness.elapsedDays)}d`);
	if (view.regressedAt) parts.push(`slipped from ${view.peakStage}`);
	if (view.overconfidentMissAt) parts.push("confident miss");
	if (view.openGaps.length > 0) parts.push(`open gap: ${view.openGaps[0]}${view.openGaps.length > 1 ? ` +${view.openGaps.length - 1}` : ""}`);
	if (view.bridgedAlertAt) parts.push("missed elsewhere");
	if ((view.leechCount ?? 0) > 0) parts.push(`leech ×${view.leechCount}`);
	return `[${parts.join(" · ")}]`;
}

/** Whether the record says the idea is shaky: barely started, slipped,
 *  missed with confidence, with an open gap, missed elsewhere, or a leech. */
export function isFragileMastery(view: MasteryTagView): boolean {
	return (
		view.stage === "attempted" ||
		view.regressedAt !== null ||
		view.overconfidentMissAt !== null ||
		view.openGaps.length > 0 ||
		Boolean(view.bridgedAlertAt) ||
		(view.leechCount ?? 0) > 0
	);
}

/** A session's health from its propositions' views, e.g. `6 mastered, 3
 *  due, 2 fragile`; empty when none of them is tracked. */
export function masteryHealthOf(views: ReadonlyArray<MasteryTagView | undefined>): string {
	let mastered = 0;
	let due = 0;
	let fragile = 0;
	let tracked = 0;
	for (const view of views) {
		if (!view || view.stage === "not_started") continue;
		tracked += 1;
		if (view.stage === "mastered") mastered += 1;
		if (view.freshness?.state === "due") due += 1;
		if (isFragileMastery(view)) fragile += 1;
	}
	if (tracked === 0) return "";
	const parts = [`${tracked} tracked`];
	if (mastered > 0) parts.push(`${mastered} mastered`);
	if (due > 0) parts.push(`${due} due`);
	if (fragile > 0) parts.push(`${fragile} fragile`);
	return parts.join(", ");
}
