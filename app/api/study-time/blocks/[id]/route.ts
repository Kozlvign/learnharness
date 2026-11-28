import { studyTimeBlockByIdResponse } from "@/src/server";

// Fork: study time (docs/study-time.md).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function PUT(request: Request, ctx: Context): Promise<Response> {
	return studyTimeBlockByIdResponse(request, (await ctx.params).id);
}

export async function DELETE(request: Request, ctx: Context): Promise<Response> {
	return studyTimeBlockByIdResponse(request, (await ctx.params).id);
}
