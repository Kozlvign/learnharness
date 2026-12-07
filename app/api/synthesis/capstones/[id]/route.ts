import { capstoneResponse } from "@/src/server";

// Fork, Wave 3: start, draft or submit a capstone.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
	const { id } = await context.params;
	return capstoneResponse(request, id);
}
