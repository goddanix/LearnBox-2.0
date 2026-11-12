import { editCard } from "@/src/server";
import { bodyOf, respond } from "../respond";

export const dynamic = "force-dynamic";

/** POST /api/cards/edit — change one card: { id, fields?, tags?, course?, subdeck?, importance? }. Answers with the card as it is now. */
export async function POST(req: Request) {
	return respond(async () => editCard(await bodyOf(req)));
}
