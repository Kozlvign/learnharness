import { questionsItemResponse } from "@/src/server";

// Fork: question bank (docs/questions-and-mastery.md).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

async function handle(request: Request, ctx: Context): Promise<Response> {
	return questionsItemResponse(request, (await ctx.params).id);
}

export const GET = handle;
export const PATCH = handle;
export const DELETE = handle;
