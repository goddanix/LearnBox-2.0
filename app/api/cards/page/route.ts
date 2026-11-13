import { getCardPage } from "@/src/server";
import { respond } from "../respond";

export const dynamic = "force-dynamic";

/** GET /api/cards/page?job=<id>&page=<n> — a PDF page of a Create job with the boxes of its cards and the cards (mine, drafts, removed). Changes nothing. */
export async function GET(req: Request) {
	const params = new URL(req.url).searchParams;
	return respond(() => getCardPage({ job: params.get("job"), page: params.get("page") }));
}
