import { StudyInputError, archiveCourse, courseArchivePreview, restoreCourse, startCourseAsNew } from "@/src/server";

export const dynamic = "force-dynamic";

const fail = (err: unknown) => {
	if (err instanceof StudyInputError) return Response.json({ error: err.message }, { status: err.status });
	throw err;
};

/** GET /api/study/courses/[id]/archive — what archiving the course would put away now: { cards, lessons, pdfs, running }. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	try {
		return Response.json(courseArchivePreview(id));
	} catch (err) {
		return fail(err);
	}
}

/**
 * PUT /api/study/courses/[id]/archive { archived: boolean, progress?: "keep" | "reset" } — put the course into the archive (a card run or quiz
 * still running: 409), or bring it back; with `progress: "reset"` its cards start as new (the earlier answers stay in the ledger). Nothing is
 * deleted. Returns { cards, lessons, pdfs, running } for archiving, { ok: true } for restoring ({ ok: true, reset: [card ids] } when the cards
 * started as new: the Undo needs them).
 */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const body = (await req.json().catch(() => null)) as { archived?: unknown; progress?: unknown } | null;
	if (typeof body?.archived !== "boolean") return Response.json({ error: "archived must be true or false" }, { status: 400 });
	if (body.progress !== undefined && body.progress !== "keep" && body.progress !== "reset") return Response.json({ error: "progress must be keep or reset" }, { status: 400 });
	try {
		if (body.archived) return Response.json(archiveCourse(id));
		restoreCourse(id);
		const reset = body.progress === "reset" ? startCourseAsNew(id) : [];
		return Response.json(reset.length > 0 ? { ok: true, reset } : { ok: true });
	} catch (err) {
		return fail(err);
	}
}
