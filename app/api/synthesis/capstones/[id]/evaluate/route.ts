import { capstoneEvaluateResponse } from "@/src/server";

// Fork, Wave 3: evaluate a submitted capstone against its rubric.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
	const { id } = await context.params;
	return capstoneEvaluateResponse(request, id);
}
