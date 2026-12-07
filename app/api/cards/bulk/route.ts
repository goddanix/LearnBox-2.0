import { bulkCards } from "@/src/server";
import { bodyOf, respond } from "../respond";

export const dynamic = "force-dynamic";

/** POST /api/cards/bulk — one action on many cards: { action, ids, course?, subdeck?, tags?, importance?, cause? }. Answers with how many changed.
 *  `cause` (delete only: cards-screen | duplicates) says a person deleted them — they wait in Deleted in the Archive; without it nothing is logged. */
export async function POST(req: Request) {
	return respond(async () => bulkCards(await bodyOf(req)));
}
