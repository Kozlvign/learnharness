import { isomorphismPreflightResponse } from "@/src/server";

// Fork, Wave 3: an isomorphism scan's token estimate.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
	return isomorphismPreflightResponse(request);
}
