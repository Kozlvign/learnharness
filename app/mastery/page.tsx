import { MasteryScreen, type MasteryTab } from "@/components/mastery/mastery-screen";
import { MASTERY_ENTITY_KINDS, type MasteryEntityKind } from "@/src/core";

// Fork: Mastery & Evolution screen (docs/questions-and-mastery.md — M4).
export const dynamic = "force-dynamic";

const TABS: readonly MasteryTab[] = ["map", "evolution", "diagnosis"];

export default async function MasteryPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
	const params = await searchParams;
	const rawTab = typeof params.tab === "string" ? params.tab : "";
	const tab: MasteryTab = (TABS as readonly string[]).includes(rawTab) ? (rawTab as MasteryTab) : "map";
	const entity = typeof params.entity === "string" && params.entity ? params.entity : null;
	const rawKind = typeof params.kind === "string" ? params.kind : "";
	const kind: MasteryEntityKind | "all" = (MASTERY_ENTITY_KINDS as readonly string[]).includes(rawKind)
		? (rawKind as MasteryEntityKind)
		: "all";
	return <MasteryScreen initialTab={tab} initialEntity={entity} initialKind={kind} />;
}
