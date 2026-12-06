import { ttsModelResponse } from "@/src/server";

export async function POST(request: Request) {
	return ttsModelResponse(request);
}

export async function DELETE(request: Request) {
	return ttsModelResponse(request);
}
