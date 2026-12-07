import { neuroPacingNightlyResponse } from "@/src/server";

// Fork, Wave 3: the nightly 3-minute replay (zero tokens).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = (request: Request) => neuroPacingNightlyResponse(request);
