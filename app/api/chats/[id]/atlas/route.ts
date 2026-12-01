import { patchChatAtlas } from "@/src/server";

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const body = await req.json().catch(() => null);
	const outcome = patchChatAtlas(id, body);
	if (!outcome.ok) {
		return Response.json({ error: outcome.error }, { status: outcome.status });
	}
	return Response.json(outcome.body, { status: outcome.status });
}
