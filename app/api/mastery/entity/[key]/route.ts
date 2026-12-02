import { masteryEntityResponse } from "@/src/server";

// Fork: mastery ledger (docs/questions-and-mastery.md).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ key: string }> };

export async function GET(request: Request, ctx: Context): Promise<Response> {
	return masteryEntityResponse(request, (await ctx.params).key);
}
