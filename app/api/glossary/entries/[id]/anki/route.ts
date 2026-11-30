import { glossaryAnkiResponse } from "@/src/server";

// Fork: living glossary (docs/glossary.md).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function POST(request: Request, ctx: Context): Promise<Response> {
	return glossaryAnkiResponse(request, (await ctx.params).id);
}
