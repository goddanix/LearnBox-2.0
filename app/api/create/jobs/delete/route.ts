import { CreateInputError } from "@/src/core";
import { deleteCreateJobs } from "@/src/server";

export const dynamic = "force-dynamic";

/**
 * POST /api/create/jobs/delete { ids } — delete whole jobs (their drafts and pictures) AND every card of the collection they made.
 * All or nothing: an unknown job (404) or one that is still running (409) refuses the request and nothing is touched.
 * Answers { jobs, cards }: how many jobs and cards went. The cards are deleted like on the Cards screen (reviews stay).
 */
export async function POST(req: Request) {
	const body = ((await req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
	try {
		return Response.json(deleteCreateJobs({ ids: body.ids }));
	} catch (err) {
		if (err instanceof CreateInputError) return Response.json({ error: err.message }, { status: err.status });
		throw err;
	}
}
