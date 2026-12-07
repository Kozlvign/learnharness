/**
 * Cross-course eligibility, zero tokens (fork, Wave 3 — Pillar 3.2,
 * docs/wave3-synthesis-and-transfer.md): which course pairs are ready for
 * an isomorphism scan, which Atlases are ready for a Rung 6+ capstone, and
 * the compact material a scan reads (central propositions and goals,
 * never transcripts). Only a passive alert comes of it; nothing runs until
 * the learner asks.
 *
 * Pure; browser-safe.
 */
import type { CourseAtlas } from "../contracts/atlas.ts";
import type { GraphChain, GraphNode } from "../contracts/graph.ts";
import type { PlanTree } from "../contracts/plan.ts";
import { graphEntityKey, planEntityKey, stageRank, type MasteryStage } from "../mastery/contract.ts";
import { birthSessionOf } from "../session-clusters.ts";
import { coursePairKey, courseKindOf, type CourseRef, type CrossCourseBridge, type IsomorphismScanRecord } from "./contract.ts";

/** A course is ready for a scan with this many familiar-or-better entities. */
export const COURSE_ELIGIBLE_MIN_FAMILIAR = 4;
/** An Atlas is ready for a capstone when its spine plans average this. */
export const CAPSTONE_SPINE_PROGRESS_MIN = 0.8;
/** Items per course a scan reads before the token cap trims them. */
export const SCAN_ITEMS_MAX = 40;
/** Goals per course a scan reads. */
export const SCAN_GOALS_MAX = 8;

const FAMILIAR_RANK = stageRank("familiar");

export interface CourseMaterialItem {
	/** The mastery entity key (`graph:…` or `plan:…`). */
	key: string;
	name: string;
	statement: string;
	stage: MasteryStage;
	/** Links in the course's structure (chains, prerequisite edges). */
	centrality: number;
}

export interface CourseMaterial {
	course: CourseRef;
	/** The most advanced and central first. */
	items: CourseMaterialItem[];
	/** The Atlas plans' goals (chat courses). */
	goals: string[];
	familiarCount: number;
	/** Changes when the familiar-or-better entities change. */
	signature: string;
}

export interface CourseChatInput {
	id: string;
	title: string;
	atlas?: CourseAtlas;
	tree?: PlanTree;
}

export interface CourseMaterialInput {
	propositions: readonly GraphNode[];
	chains: readonly GraphChain[];
	/** chatId → title (the graph snapshot's). */
	sessions: Readonly<Record<string, string>>;
	/** srcId → file path (the graph snapshot's). */
	fileSources: Readonly<Record<string, string>>;
	/** Teaching sessions with their plans (practice sessions left out). */
	chats: readonly CourseChatInput[];
	stageOf(key: string): MasteryStage;
}

function fileTitle(filePath: string): string {
	const base = filePath.split(/[\\/]/).pop() ?? filePath;
	const dot = base.lastIndexOf(".");
	return (dot > 0 ? base.slice(0, dot) : base) || filePath;
}

/** A short stable hash (djb2, hex). */
export function materialHash(text: string): string {
	let hash = 5381;
	for (let i = 0; i < text.length; i++) hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
	return (hash >>> 0).toString(16);
}

function planTreesOf(chat: CourseChatInput): PlanTree[] {
	if (chat.atlas && chat.atlas.plans.length > 0) return chat.atlas.plans.flatMap((plan) => (plan.tree ? [plan.tree] : []));
	return chat.tree ? [chat.tree] : [];
}

/** Every birth source (a session or a notes file) and its material. */
export function buildCourseMaterials(input: CourseMaterialInput): CourseMaterial[] {
	const degree = new Map<string, number>();
	for (const chain of input.chains) {
		for (const id of [...chain.premises, chain.conclusion]) degree.set(id, (degree.get(id) ?? 0) + 1);
	}
	const itemsBySource = new Map<string, CourseMaterialItem[]>();
	const push = (source: string, item: CourseMaterialItem) => {
		const list = itemsBySource.get(source);
		if (list) list.push(item);
		else itemsBySource.set(source, [item]);
	};
	for (const node of input.propositions) {
		const source = birthSessionOf(node);
		if (!source) continue;
		const key = graphEntityKey(node.id);
		push(source, { key, name: node.name, statement: node.statement, stage: input.stageOf(key), centrality: degree.get(node.id) ?? 0 });
	}
	const chatById = new Map(input.chats.map((chat) => [chat.id, chat]));
	for (const chat of input.chats) {
		for (const tree of planTreesOf(chat)) {
			const links = new Map<string, number>();
			for (const edge of tree.edges) {
				links.set(edge.from, (links.get(edge.from) ?? 0) + 1);
				links.set(edge.to, (links.get(edge.to) ?? 0) + 1);
			}
			for (const node of tree.nodes) {
				const key = planEntityKey(chat.id, node.id);
				push(chat.id, { key, name: node.title, statement: node.summary ?? "", stage: input.stageOf(key), centrality: links.get(node.id) ?? 0 });
			}
		}
	}
	const materials: CourseMaterial[] = [];
	for (const [source, rawItems] of itemsBySource) {
		const seen = new Set<string>();
		const items = rawItems
			.filter((item) => (seen.has(item.key) ? false : (seen.add(item.key), true)))
			.sort((a, b) => stageRank(b.stage) - stageRank(a.stage) || b.centrality - a.centrality || a.name.localeCompare(b.name));
		const kind = courseKindOf(source);
		const chat = chatById.get(source);
		const title =
			kind === "file"
				? fileTitle(input.fileSources[source] ?? source)
				: chat?.atlas?.title || chat?.title || input.sessions[source] || "Untitled course";
		const goals = (chat?.atlas?.plans ?? []).map((plan) => plan.goal.trim()).filter(Boolean);
		const familiar = items.filter((item) => stageRank(item.stage) >= FAMILIAR_RANK).map((item) => item.key).sort();
		materials.push({
			course: { id: source, title, kind },
			items,
			goals,
			familiarCount: familiar.length,
			signature: `${familiar.length}:${materialHash(familiar.join("|"))}`,
		});
	}
	return materials.sort((a, b) => b.familiarCount - a.familiarCount || a.course.title.localeCompare(b.course.title));
}

export interface EligibleCoursePair {
	a: CourseRef;
	b: CourseRef;
	familiarA: number;
	familiarB: number;
}

/** Course pairs with enough familiar ground on both sides that were never
 *  scanned with their current material. */
export function eligibleCrossCoursePairs(materials: readonly CourseMaterial[], scans: readonly IsomorphismScanRecord[]): EligibleCoursePair[] {
	const scanned = new Set<string>();
	for (const scan of scans) {
		scanned.add(`${coursePairKey(scan.courseA.id, scan.courseB.id)}#${[scan.signatureA, scan.signatureB].sort().join("#")}`);
	}
	const ready = materials.filter((material) => material.familiarCount >= COURSE_ELIGIBLE_MIN_FAMILIAR);
	const pairs: EligibleCoursePair[] = [];
	for (let i = 0; i < ready.length; i++) {
		for (let j = i + 1; j < ready.length; j++) {
			const a = ready[i]!;
			const b = ready[j]!;
			const key = `${coursePairKey(a.course.id, b.course.id)}#${[a.signature, b.signature].sort().join("#")}`;
			if (scanned.has(key)) continue;
			pairs.push({ a: a.course, b: b.course, familiarA: a.familiarCount, familiarB: b.familiarCount });
		}
	}
	return pairs.sort((x, y) => Math.min(y.familiarA, y.familiarB) - Math.min(x.familiarA, x.familiarB));
}

/** A scan's material trimmed to fit the cap (the least central items go
 *  first, then the goals); null when even the floor does not fit. */
export function trimScanMaterial(
	a: CourseMaterial,
	b: CourseMaterial,
	fits: (a: CourseMaterial, b: CourseMaterial) => boolean,
): { a: CourseMaterial; b: CourseMaterial; dropped: number } | null {
	let left: CourseMaterial = { ...a, items: a.items.slice(0, SCAN_ITEMS_MAX), goals: a.goals.slice(0, SCAN_GOALS_MAX) };
	let right: CourseMaterial = { ...b, items: b.items.slice(0, SCAN_ITEMS_MAX), goals: b.goals.slice(0, SCAN_GOALS_MAX) };
	let dropped = 0;
	while (!fits(left, right)) {
		const leftCan = left.items.length > COURSE_ELIGIBLE_MIN_FAMILIAR;
		const rightCan = right.items.length > COURSE_ELIGIBLE_MIN_FAMILIAR;
		if (leftCan && (!rightCan || left.items.length >= right.items.length)) left = { ...left, items: left.items.slice(0, -1) };
		else if (rightCan) right = { ...right, items: right.items.slice(0, -1) };
		else if (left.goals.length > 0 || right.goals.length > 0) {
			left = { ...left, goals: left.goals.slice(0, Math.max(0, left.goals.length - 1)) };
			right = { ...right, goals: right.goals.slice(0, Math.max(0, right.goals.length - 1)) };
		} else return null;
		dropped += 1;
	}
	return { a: left, b: right, dropped };
}

// ─── capstones ──────────────────────────────────────────────────────────────

export interface AtlasProgressInput {
	chatId: string;
	title: string;
	atlas: CourseAtlas;
	/** Plan id → visited and total nodes (deriveAtlasProgressLh). */
	progress: ReadonlyMap<string, { visitedNodes: number; totalNodes: number }>;
}

/** The spine plans' mean progress (a consolidated plan counts whole, a
 *  seed counts zero); null when the Atlas has no spine plan. */
export function spineProgress(atlas: CourseAtlas, progress: AtlasProgressInput["progress"]): number | null {
	const spine = atlas.plans.filter((plan) => plan.kind === "spine");
	if (spine.length === 0) return null;
	let sum = 0;
	for (const plan of spine) {
		if (plan.status === "consolidated") sum += 1;
		else if (plan.status === "seed" || !plan.tree) sum += 0;
		else {
			const entry = progress.get(plan.id);
			sum += entry && entry.totalNodes > 0 ? Math.min(1, entry.visitedNodes / entry.totalNodes) : 0;
		}
	}
	return sum / spine.length;
}

export interface CapstoneEligibility {
	reason: "atlas_complete" | "bridged_atlases";
	courses: Array<{ chatId: string; title: string }>;
	/** The joining bridge (bridged Atlases). */
	bridgeId?: string;
	/** The spine progress, 0–1 (a completed Atlas). */
	progress?: number;
}

/** Atlases whose spine is done, and Atlas pairs joined by an accepted bridge. */
export function eligibleCapstoneCourses(atlases: readonly AtlasProgressInput[], bridges: readonly Pick<CrossCourseBridge, "id" | "status" | "courseA" | "courseB">[]): CapstoneEligibility[] {
	const out: CapstoneEligibility[] = [];
	const byChat = new Map(atlases.map((entry) => [entry.chatId, entry]));
	for (const entry of atlases) {
		const progress = spineProgress(entry.atlas, entry.progress);
		if (progress !== null && progress >= CAPSTONE_SPINE_PROGRESS_MIN) out.push({ reason: "atlas_complete", courses: [{ chatId: entry.chatId, title: entry.title }], progress });
	}
	const joined = new Set<string>();
	for (const bridge of bridges) {
		if (bridge.status !== "accepted" && bridge.status !== "completed") continue;
		const a = byChat.get(bridge.courseA.id);
		const b = byChat.get(bridge.courseB.id);
		if (!a || !b || a.chatId === b.chatId) continue;
		const key = coursePairKey(a.chatId, b.chatId);
		if (joined.has(key)) continue;
		joined.add(key);
		out.push({
			reason: "bridged_atlases",
			courses: [
				{ chatId: a.chatId, title: a.title },
				{ chatId: b.chatId, title: b.title },
			],
			bridgeId: bridge.id,
		});
	}
	return out;
}

/** The eligibility entry for a capstone proposal over these sessions. */
export function capstoneEligibilityFor(eligible: readonly CapstoneEligibility[], chatIds: readonly string[]): CapstoneEligibility | null {
	const wanted = [...new Set(chatIds)].sort().join("|");
	return eligible.find((entry) => entry.courses.map((course) => course.chatId).sort().join("|") === wanted) ?? null;
}
