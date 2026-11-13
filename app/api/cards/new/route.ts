import { createCard } from "@/src/server";
import { bodyOf, respond } from "../respond";

export const dynamic = "force-dynamic";

/**
 * POST /api/cards/new — make a question/answer card by hand: { course, front, back, extra?, subdeck?, tags?, importance?, reverse? }.
 * `reverse` also makes the back → front card. Answers with the new cards' ids.
 */
export async function POST(req: Request) {
	return respond(async () => createCard(await bodyOf(req)));
}
