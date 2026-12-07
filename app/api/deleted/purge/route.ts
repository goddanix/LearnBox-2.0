import { purgeDeleted } from "@/src/server";
import { bodyOf, respond } from "../../cards/respond";

export const dynamic = "force-dynamic";

/** POST /api/deleted/purge { cards?, pdfs?, quizzes? } — delete those for good (lessons go through DELETE /api/chats/:id: 400 here). → how many of each went. */
export async function POST(req: Request) {
	return respond(async () => purgeDeleted(await bodyOf(req)));
}
