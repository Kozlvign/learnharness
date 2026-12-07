import { neuroPacingSettingsResponse } from "@/src/server";

// Fork, Wave 3: neuro-pacing settings (wakeful rest, fatigue detector, nightly replay).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = (request: Request) => neuroPacingSettingsResponse(request);
export const PATCH = (request: Request) => neuroPacingSettingsResponse(request);
