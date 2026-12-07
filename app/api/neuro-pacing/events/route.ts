import { neuroPacingEventsResponse } from "@/src/server";

// Fork, Wave 3: a wakeful rest taken or skipped, a nightly replay done.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = (request: Request) => neuroPacingEventsResponse(request);
