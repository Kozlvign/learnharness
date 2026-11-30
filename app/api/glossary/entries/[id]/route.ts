import { glossaryEntryResponse } from "@/src/server";

// Fork: living glossary (docs/glossary.md).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, ctx: Context): Promise<Response> {
	return glossaryEntryResponse(request, (await ctx.params).id);
}

export async function DELETE(request: Request, ctx: Context): Promise<Response> {
	return glossaryEntryResponse(request, (await ctx.params).id);
}
