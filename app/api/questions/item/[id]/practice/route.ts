import { questionsItemPracticeResponse } from "@/src/server";

// Fork: question bank (docs/questions-and-mastery.md).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

async function handle(request: Request, ctx: Context): Promise<Response> {
	return questionsItemPracticeResponse(request, (await ctx.params).id);
}

export const POST = handle;
