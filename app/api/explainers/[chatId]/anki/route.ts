import { explainersAnkiResponse } from "@/src/server";

export async function POST(request: Request, { params }: { params: Promise<{ chatId: string }> }) {
	const { chatId } = await params;
	return explainersAnkiResponse(request, chatId);
}
