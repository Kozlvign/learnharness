import { graphRecallTargetsResponse } from "@/src/server";

// Fork, Wave 3: blank-canvas recall targets (clusters, plans, cold checkpoints).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = (request: Request) => graphRecallTargetsResponse(request);
