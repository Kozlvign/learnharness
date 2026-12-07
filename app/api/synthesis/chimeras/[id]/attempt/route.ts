import { chimeraAttemptResponse } from "@/src/server";

// Fork, Wave 3: answer a chimera, then grade yourself.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
	const { id } = await context.params;
	return chimeraAttemptResponse(request, id);
}
