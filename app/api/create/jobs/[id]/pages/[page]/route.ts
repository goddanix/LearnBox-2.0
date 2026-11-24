import { bodyOf, pageParam, respond } from "@/app/api/create/respond";
import { setPageExcluded } from "@/src/server";

export const dynamic = "force-dynamic";

/**
 * PATCH /api/create/jobs/:id/pages/:page { skip: boolean } — leave a page out of the job (it is not made and not counted, also while a
 * run is going) or take it back in. → { page, excluded }. 409 for a page Claude is working on or one that is made already.
 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string; page: string }> }) {
	const { id, page } = await params;
	return respond(async () => setPageExcluded(id, pageParam(page), (await bodyOf(req)).skip === true));
}
