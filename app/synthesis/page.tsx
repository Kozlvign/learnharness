import "@xyflow/react/dist/style.css";
import { isSynthesisTab, type SynthesisTab } from "@/src/core";
import { SynthesisScreen } from "@/components/cross-course/synthesis-screen";
import { parseRecallDeepLink } from "@/components/graph-recall/deep-link";

// Fork, Wave 3 (docs/wave3-synthesis-and-transfer.md): Synthesis hub
// (`?tab=bridges|capstones|recall`, `?chatId=` for Atlas deep-links).
export const dynamic = "force-dynamic";

export default async function SynthesisPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
	const params = await searchParams;
	const rawTab = typeof params.tab === "string" ? params.tab : "";
	const initialTab: SynthesisTab = isSynthesisTab(rawTab) ? rawTab : "bridges";
	const initialChatId = typeof params.chatId === "string" && params.chatId ? params.chatId : null;
	const recallProps = initialTab === "recall" ? parseRecallDeepLink(params) : undefined;
	return <SynthesisScreen initialTab={initialTab} initialChatId={initialChatId} recallProps={recallProps} />;
}
