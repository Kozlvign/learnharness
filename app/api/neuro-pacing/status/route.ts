import { neuroPacingStatusResponse } from "@/src/server";

// Fork, Wave 3: the live neuro-pacing read (fatigue, rest eligibility, tonight's replay).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = (request: Request) => neuroPacingStatusResponse(request);
