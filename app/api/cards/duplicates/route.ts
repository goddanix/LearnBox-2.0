import { findDuplicates } from "@/src/server";
import { respond } from "../respond";

export const dynamic = "force-dynamic";

/** GET /api/cards/duplicates?course=<id>&threshold=0.8 — groups of duplicate / similar cards in one course, with a keep suggestion. Changes nothing. */
export async function GET(req: Request) {
	const params = new URL(req.url).searchParams;
	return respond(() => findDuplicates({ course: params.get("course"), threshold: params.get("threshold") }));
}
