import { capstoneProposeResponse } from "@/src/server";

// Fork, Wave 3: propose two Rung 6+ capstones.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
	return capstoneProposeResponse(request);
}
