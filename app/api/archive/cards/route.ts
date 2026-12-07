import { archivedCards } from "@/src/server";
import { respond } from "../../cards/respond";

export const dynamic = "force-dynamic";

/** GET /api/archive/cards — the cards in the archive, the newest first; `?match=<text>` adds the ids of those that hold the text. */
export async function GET(req?: Request) {
	const match = req ? (new URL(req.url).searchParams.get("match") ?? "") : "";
	return respond(async () => archivedCards(new Date(), undefined, match));
}
