import { problemPosingPreflightResponse } from "@/src/server";

// Fork, Wave 3: the token estimate before a generation or a refutation.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = (request: Request) => problemPosingPreflightResponse(request);
