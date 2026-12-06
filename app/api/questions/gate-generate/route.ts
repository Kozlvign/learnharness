import { questionsGateGenerateResponse } from "@/src/server";

// Fork: one-click generation of items that can close a mastery gate.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = questionsGateGenerateResponse;
