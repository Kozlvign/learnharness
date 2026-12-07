import { graphRecallSubmitResponse } from "@/src/server";

// Fork, Wave 3: submit a reconstruction and get the causal diff.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = (request: Request) => graphRecallSubmitResponse(request);
