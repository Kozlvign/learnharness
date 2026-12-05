import { detectChatPdfPaths, parsePlanSourcePageRanges, planEntityKey } from "@/src/core";
import { stores } from "@/src/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const record = stores.chatStore.getChat(id);
	if (!record) return Response.json({ error: "Session not found." }, { status: 404 });
	if (!record.atlas) return Response.json({ error: "This session does not have a Course Atlas." }, { status: 404 });

	const url = new URL(req.url);
	const planId = url.searchParams.get("planId") ?? record.atlas.activePlanId;
	const plan = record.atlas.plans.find((p) => p.id === planId) ?? record.atlas.plans[0];
	if (!plan) return Response.json({ error: "Plan not found." }, { status: 404 });

	const pdfPaths = detectChatPdfPaths(record.messages);
	const ranges = parsePlanSourcePageRanges(plan.sources);
	const links = (plan.tree?.nodes ?? []).map((n) => planEntityKey(record.id, n.id));

	return Response.json(
		{
			planId: plan.id,
			planTitle: plan.title,
			pdfPaths,
			ranges,
			links,
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
}
