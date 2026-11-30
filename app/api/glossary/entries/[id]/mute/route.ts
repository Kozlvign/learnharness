import { glossaryMuteResponse } from "@/src/server";

// Fork: living glossary (docs/glossary.md).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function POST(request: Request, ctx: Context): Promise<Response> {
	return glossaryMuteResponse(request, (await ctx.params).id);
}
