import { explainersStateResponse } from "@/src/server";

export async function GET(request: Request, { params }: { params: Promise<{ chatId: string }> }) {
	const { chatId } = await params;
	return explainersStateResponse(request, chatId);
}
