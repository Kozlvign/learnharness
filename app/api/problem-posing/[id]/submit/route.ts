import { problemPosingSubmitResponse } from "@/src/server";

// Fork, Wave 3: submit a creation to the refuter.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
	const { id } = await context.params;
	return problemPosingSubmitResponse(request, id);
}
