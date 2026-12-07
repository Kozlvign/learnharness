import { problemPosingGenerateResponse } from "@/src/server";

// Fork, Wave 3: a generated problem-posing challenge.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = (request: Request) => problemPosingGenerateResponse(request);
