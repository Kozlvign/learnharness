import { problemPosingSaveResponse } from "@/src/server";

// Fork, Wave 3: save a surviving creation to the question bank (idempotent).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
	const { id } = await context.params;
	return problemPosingSaveResponse(request, id);
}
