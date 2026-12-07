import { restorePreview } from "@/src/server";
import { bodyOf, respond } from "../../cards/respond";

export const dynamic = "force-dynamic";

/** POST /api/archive/restore-preview { cardIds } | { courseId } | { courseId, examId } — what bringing those back from the archive would do with their
 *  progress: { cards, withProgress, dueToday }. Reads only; the Archive screen asks before it shows "Keep progress / Start as new". */
export async function POST(req: Request) {
	return respond(async () => restorePreview(await bodyOf(req)));
}
