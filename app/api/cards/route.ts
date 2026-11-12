import { searchCards } from "@/src/server";
import { respond } from "./respond";

export const dynamic = "force-dynamic";

/** GET /api/cards?q=<search line>&sort=<column>&dir=asc|desc — the cards the search matches, as table rows. A bad search line is a 400 with the reason. */
export async function GET(req: Request) {
	const params = new URL(req.url).searchParams;
	return respond(() => searchCards({ q: params.get("q"), sort: params.get("sort"), dir: params.get("dir") }));
}
