import { ttsResponse } from "@/src/server";

export async function GET(request: Request) {
	return ttsResponse(request);
}

export async function PUT(request: Request) {
	return ttsResponse(request);
}
