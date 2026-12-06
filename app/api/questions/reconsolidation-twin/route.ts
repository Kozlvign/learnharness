import { questionsReconsolidationTwinResponse } from "@/src/server";

// Fork: two structural twins of a confidently missed question (a Commit & Check job, only on the learner's click).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = questionsReconsolidationTwinResponse;
