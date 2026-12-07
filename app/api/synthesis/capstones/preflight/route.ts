import { capstonePreflightResponse } from "@/src/server";

// Fork, Wave 3: a capstone proposal's or evaluation's token estimate.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
	return capstonePreflightResponse(request);
}
