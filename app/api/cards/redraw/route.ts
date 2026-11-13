import { redrawMasks } from "@/src/server";
import { bodyOf, respond } from "../respond";

export const dynamic = "force-dynamic";

/**
 * POST /api/cards/redraw — { job, page? }: draw the picture masks of one page (or of every page) of a Create job again and point the
 * cards of the collection that were made from them at the new pictures. Answers with what was done and what it takes to put it back.
 */
export async function POST(req: Request) {
	return respond(async () => redrawMasks(await bodyOf(req)));
}
