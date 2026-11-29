import { studySheetGenerateResponse } from "@/src/server";

// Fork: study sheets (docs/study-sheets.md).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function POST(request: Request, ctx: Context): Promise<Response> {
	return studySheetGenerateResponse(request, (await ctx.params).id);
}
