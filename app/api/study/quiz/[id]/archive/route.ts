import { setQuizArchived } from "@/src/server";
import { bodyOf, respond } from "@/app/api/create/respond";
import { CreateInputError } from "@/src/core";

export const dynamic = "force-dynamic";

/**
 * PUT /api/study/quiz/[id]/archive { archived: boolean } — put a practice quiz in the archive, or bring it back. An archived run is out of the
 * course page's list and the start panel's; nothing of it is deleted. 409 while its questions are still being written.
 */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	return respond(async () => {
		const body = await bodyOf(req);
		if (typeof body.archived !== "boolean") throw new CreateInputError("archived must be true or false", 400);
		return setQuizArchived(id, body.archived);
	});
}
