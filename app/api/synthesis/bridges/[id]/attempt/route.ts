import { bridgeAttemptResponse } from "@/src/server";

// Fork, Wave 3: the inverted mapping card (map, then check the break).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
	const { id } = await context.params;
	return bridgeAttemptResponse(request, id);
}
