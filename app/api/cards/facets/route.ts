import { cardCounters } from "@/src/server";
import { respond } from "../respond";

export const dynamic = "force-dynamic";

/** GET /api/cards/facets — the counters of the left pane (courses and subdecks, status, tags, source, importance, kind), over all cards. */
export async function GET() {
	return respond(() => cardCounters());
}
