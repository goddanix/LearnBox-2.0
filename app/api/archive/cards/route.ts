import { archivedCards } from "@/src/server";
import { respond } from "../../cards/respond";

export const dynamic = "force-dynamic";

/** GET /api/archive/cards — the cards in the archive, the newest first. */
export async function GET() {
	return respond(async () => archivedCards());
}
