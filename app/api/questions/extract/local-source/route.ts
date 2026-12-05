import { questionsLocalSourceResponse } from "@/src/server";

// Fork: load/convert a local PDF referenced in a chat for plan-source extraction.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = questionsLocalSourceResponse;
