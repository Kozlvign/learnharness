import { chimeraPreflightResponse } from "@/src/server";

// Fork, Wave 3: a chimera generation's token estimate.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
	return chimeraPreflightResponse(request);
}
