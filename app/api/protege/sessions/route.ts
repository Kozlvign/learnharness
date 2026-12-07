import { protegeSessionsResponse } from "@/src/server";

// Fork, Wave 2: Protégé & Viva Voce sessions collection.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = (request: Request) => protegeSessionsResponse(request);
export const POST = (request: Request) => protegeSessionsResponse(request);
