import { computeAtlasPacing } from "@/src/core";
import { readStudyBlocks, readStudyTimeSettings, stores } from "@/src/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const record = stores.chatStore.getChat(id);
	if (!record) return Response.json({ error: "Session not found." }, { status: 404 });
	if (!record.atlas) return Response.json({ error: "This session does not have a Course Atlas." }, { status: 404 });

	const blocks = readStudyBlocks();
	const settings = readStudyTimeSettings();
	const pacing = computeAtlasPacing({
		chatId: record.id,
		atlas: record.atlas,
		messages: record.messages,
		turns: record.turns,
		blocks,
		dayStartHour: settings.dayStartHour,
	});
	return Response.json({ pacing }, { headers: { "Cache-Control": "no-store" } });
}
