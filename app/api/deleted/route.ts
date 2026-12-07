import { deletedList } from "@/src/server";
import { respond } from "../cards/respond";

export const dynamic = "force-dynamic";

/** GET /api/deleted — what waits in Deleted: { groups }, one per deletion and course, the newest first. */
export async function GET() {
	return respond(async () => deletedList());
}
