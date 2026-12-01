/**
 * Compaction-proof living course memory (`<course_atlas>`).
 *
 * Injected into the teacher's system prompt tail (outside compacted message
 * history), so across weeks and multiple compactions the tutor never forgets
 * the macro Atlas, the active plan's depth/sources/nodeIds, agreed symbol
 * conventions (E9), open gaps across plans (L4/C3), or recent handovers (A6).
 */
import type { ChatRecord } from "./contracts/chat.ts";
import type { PlanDepth } from "./contracts/atlas.ts";
import { activeAtlasPlan, deriveAtlasProgressLh, unmetPrerequisitesOf } from "./atlas.ts";

const DEPTH_GUIDANCE: Record<PlanDepth, string> = {
	fast: "Fast / compression mode (E5): diagnose quickly, skip routine steps the learner clears, jump straight to rung 4+ checks.",
	standard: "Standard rigor: full step-by-step mastery, rung progression (E2–E7), exercises and cumulative check.",
	rigorous: "Maximum rigor: proofs, derivations, boundary counterexamples (E4), hard source exercises (S3), and rung 5–6 challenges.",
	applied: "Applied / hands-on: modeling, code/problem construction, transfer to real scenarios, question-first where useful.",
	exploratory: "Exploratory / light: conceptual intuition and connections without heavy exams or exhaustive drills.",
};

/** Compact, compaction-proof Atlas summary for the teacher's prompt tail.
 *  Returns undefined when the session has no Atlas (single-plan sessions stay untouched). */
export function atlasContextNote(record: Pick<ChatRecord, "atlas" | "messages">): string | undefined {
	const atlas = record.atlas;
	if (!atlas || atlas.plans.length === 0) return undefined;

	const progress = deriveAtlasProgressLh(atlas, record.messages);
	const active = activeAtlasPlan(atlas);
	const lines: string[] = [
		"<course_atlas>",
		`Atlas: ${atlas.title} (v${atlas.version}, ${atlas.plans.length} plans)`,
		`Strategy: ${atlas.overview}`,
		"",
		"Plans:",
	];

	for (const plan of atlas.plans) {
		const p = progress.get(plan.id);
		const marker = plan.id === atlas.activePlanId ? "* [ACTIVE]" : "-";
		const nodesInfo = p?.crystallized
			? `${p.visitedNodes}/${p.totalNodes} nodes${p.highestRung ? `, max rung ${p.highestRung}` : ""}`
			: "seed (not crystallized)";
		const gapsInfo = p && p.openGaps.length > 0 ? ` | open gaps: ${p.openGaps.join(", ")}` : "";
		const sourcesInfo = plan.sources?.length ? ` | sources: ${plan.sources.join("; ")}` : "";
		lines.push(
			`${marker} ${plan.id} — "${plan.title}" (${plan.kind}, depth=${plan.depth}, status=${plan.status}, ${nodesInfo}${gapsInfo}${sourcesInfo})`,
		);
	}

	if (atlas.edges.length > 0) {
		lines.push("", "Macro dependencies:");
		for (const edge of atlas.edges) {
			lines.push(`- ${edge.from} --${edge.relation}--> ${edge.to}`);
		}
	}

	if (active) {
		const activeProgress = progress.get(active.id);
		const unmet = unmetPrerequisitesOf(atlas, active.id);
		lines.push(
			"",
			`Active plan: ${active.id} — "${active.title}"`,
			`Goal (self-evidence target): ${active.goal}`,
			`Depth setting: ${active.depth} — ${DEPTH_GUIDANCE[active.depth]}`,
		);
		if (active.lens) lines.push(`Lens: ${active.lens}`);
		if (active.sources?.length) lines.push(`Sources: ${active.sources.join("; ")}`);
		if (active.prerequisites?.length) lines.push(`Assumed entry boundaries: ${active.prerequisites.join("; ")}`);
		if (active.unlocks?.length) lines.push(`Unlocks: ${active.unlocks.join("; ")}`);
		if (active.closingCriteria) lines.push(`Closing criteria: ${active.closingCriteria}`);
		if (unmet.length > 0) {
			lines.push(
				`Non-linear jump notice: prerequisites not yet consolidated: ${unmet.map((u) => `${u.id} (${u.status})`).join(", ")}. Run a brief boundary probe on needed premises before assuming them (A5).`,
			);
		}
		if (active.tree && active.tree.nodes.length > 0) {
			lines.push(
				`Active plan nodeIds (${active.tree.nodes.length}): ${active.tree.nodes.map((n) => n.id).join(", ")}`,
			);
			if (activeProgress?.currentNodeId) {
				lines.push(`Current cursor in active plan: ${activeProgress.currentNodeId}`);
			}
		} else {
			lines.push(
				`Active plan is still a SEED — check boundary assumptions if needed, then crystallize its micro DAG with plan_init (planId: "${active.id}") before posing teach quizzes (A3).`,
			);
		}
	}

	if (atlas.symbols && atlas.symbols.length > 0) {
		lines.push("", "Agreed course symbols (E9 — keep consistent across all plans):");
		for (const sym of atlas.symbols) {
			lines.push(`- ${sym.symbol} = ${sym.meaning}${sym.introducedInPlanId ? ` (from ${sym.introducedInPlanId})` : ""}`);
		}
	}

	const allOpenGaps = new Set<string>();
	for (const p of progress.values()) {
		for (const g of p.openGaps) allOpenGaps.add(g);
	}
	if (allOpenGaps.size > 0) {
		lines.push("", `Open / unverified gaps across plans (eligible for C3/L4 cross-plan review): ${[...allOpenGaps].join(", ")}`);
	}

	const handovers = atlas.plans.filter((p) => p.handover);
	if (handovers.length > 0) {
		lines.push("", "Recorded plan handovers (A6):");
		for (const plan of handovers.slice(-4)) {
			const h = plan.handover!;
			const parts: string[] = [];
			if (h.solid.length > 0) parts.push(`solid: ${h.solid.join("; ")}`);
			if (h.fragileGaps.length > 0) parts.push(`fragile: ${h.fragileGaps.join(", ")}`);
			if (h.clicks.length > 0) parts.push(`clicks: ${h.clicks.join("; ")}`);
			if (h.impactOnNext) parts.push(`next impact: ${h.impactOnNext}`);
			lines.push(`- ${plan.id} (${plan.status}): ${parts.join(" | ")}`);
		}
	}

	lines.push("</course_atlas>");
	return lines.join("\n");
}
