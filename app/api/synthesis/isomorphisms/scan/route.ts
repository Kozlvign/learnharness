import { isomorphismScanResponse } from "@/src/server";

// Fork, Wave 3: scan two courses for structural bridges.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
	return isomorphismScanResponse(request);
}
