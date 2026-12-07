import { graphRecallSemanticGradeResponse } from "@/src/server";

// Fork, Wave 3: the optional semantic alignment of free nodes.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = (request: Request) => graphRecallSemanticGradeResponse(request);
