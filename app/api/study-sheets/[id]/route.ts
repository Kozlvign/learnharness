import { studySheetResponse } from "@/src/server";

// Fork: study sheets (docs/study-sheets.md).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, ctx: Context): Promise<Response> {
	return studySheetResponse(request, (await ctx.params).id);
}
