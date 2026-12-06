import { questionsReconsolidationRunResponse } from "@/src/server";

// Fork: reconsolidation check (one unseen twin per due task, confidence required; the tasks without one come back).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = questionsReconsolidationRunResponse;
