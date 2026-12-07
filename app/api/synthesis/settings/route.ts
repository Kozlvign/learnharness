import { synthesisSettingsResponse } from "@/src/server";

// Fork, Wave 3: the synthesis settings (the scan token cap).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
	return synthesisSettingsResponse(request);
}

export async function PUT(request: Request) {
	return synthesisSettingsResponse(request);
}
