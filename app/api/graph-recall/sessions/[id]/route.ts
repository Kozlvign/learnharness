import { graphRecallSessionResponse } from "@/src/server";

// Fork, Wave 3: one blank-canvas recall session.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
	const { id } = await context.params;
	return graphRecallSessionResponse(request, id);
}
