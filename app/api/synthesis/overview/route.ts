import { synthesisOverviewResponse } from "@/src/server";

// Fork, Wave 3: the synthesis hub (courses, eligibility, bridges, chimeras, capstones).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
	return synthesisOverviewResponse(request);
}
