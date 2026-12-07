import { chimeraGenerateResponse } from "@/src/server";

// Fork, Wave 3: generate chimera problems from an accepted bridge.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
	return chimeraGenerateResponse(request);
}
