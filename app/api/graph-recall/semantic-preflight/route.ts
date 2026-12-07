import { graphRecallSemanticPreflightResponse } from "@/src/server";

// Fork, Wave 3: the token estimate of an optional semantic alignment.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = (request: Request) => graphRecallSemanticPreflightResponse(request);
