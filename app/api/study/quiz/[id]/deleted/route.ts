import { setQuizDeleted } from "@/src/server";
import { bodyOf, respond } from "@/app/api/create/respond";
import { CreateInputError } from "@/src/core";

export const dynamic = "force-dynamic";

/**
 * PUT /api/study/quiz/[id]/deleted { deleted: boolean } — move a practice quiz to Deleted in the Archive, or bring it back. A deleted run is out of every
 * list; nothing is removed until it is deleted for good (POST /api/deleted/purge { quizzes }). The cards adopted from it stay. 409 while its questions
 * are still being written.
 */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	return respond(async () => {
		const body = await bodyOf(req);
		if (typeof body.deleted !== "boolean") throw new CreateInputError("deleted must be true or false", 400);
		return setQuizDeleted(id, body.deleted);
	});
}
