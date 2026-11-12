import { bulkCards } from "@/src/server";
import { bodyOf, respond } from "../respond";

export const dynamic = "force-dynamic";

/** POST /api/cards/bulk — one action on many cards: { action, ids, course?, subdeck?, tags?, importance? }. Answers with how many changed. */
export async function POST(req: Request) {
	return respond(async () => bulkCards(await bodyOf(req)));
}
