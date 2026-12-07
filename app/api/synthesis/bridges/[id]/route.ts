import { bridgeResponse } from "@/src/server";

// Fork, Wave 3: accept or dismiss a bridge.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
	const { id } = await context.params;
	return bridgeResponse(request, id);
}
