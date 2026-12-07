import { restoreDeleted } from "@/src/server";
import { bodyOf, respond } from "../../cards/respond";

export const dynamic = "force-dynamic";

/** POST /api/deleted/restore { cards?, lessons?, pdfs?, quizzes? } — bring those back from Deleted. → how many of each came back. */
export async function POST(req: Request) {
	return respond(async () => restoreDeleted(await bodyOf(req)));
}
