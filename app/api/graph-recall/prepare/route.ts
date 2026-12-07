import { graphRecallPrepareResponse } from "@/src/server";

// Fork, Wave 3: prepare a blank-canvas recall challenge.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = (request: Request) => graphRecallPrepareResponse(request);
