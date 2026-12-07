import "@xyflow/react/dist/style.css";
import { RecallScreen } from "@/components/graph-recall/recall-screen";
import { parseRecallDeepLink } from "@/components/graph-recall/deep-link";

// Fork, Wave 3 (docs/wave3-synthesis-and-transfer.md): blank-canvas recall.
// `?source=<clusterId>` or `?chatId=&planId=` preselect a piece, `?level=`
// a level, `?session=<id>` reopens a reconstruction.
export const dynamic = "force-dynamic";

export default async function RecallPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
	return <RecallScreen {...parseRecallDeepLink(await searchParams)} />;
}
