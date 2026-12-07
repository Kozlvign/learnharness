import { problemPosingResponse } from "@/src/server";

// Fork, Wave 3: problem posing — history, targets, one challenge, a free challenge.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = (request: Request) => problemPosingResponse(request);
export const POST = (request: Request) => problemPosingResponse(request);
