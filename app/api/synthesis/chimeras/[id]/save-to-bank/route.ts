import { chimeraSaveResponse } from "@/src/server";

// Fork, Wave 3: save a chimera to the question bank.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
	const { id } = await context.params;
	return chimeraSaveResponse(request, id);
}
