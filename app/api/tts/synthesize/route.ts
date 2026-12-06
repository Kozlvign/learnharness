import { ttsSynthesizeResponse } from "@/src/server";

export async function POST(request: Request) {
	return ttsSynthesizeResponse(request);
}
