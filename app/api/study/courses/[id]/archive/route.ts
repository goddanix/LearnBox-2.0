import { StudyInputError, archiveCourse, courseArchivePreview, restoreCourse } from "@/src/server";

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
 * PUT /api/study/courses/[id]/archive { archived: boolean } — put the course into the archive (a card run or quiz still running: 409), or
 * bring it back. Nothing is deleted. Returns { cards, lessons, pdfs, running } for archiving, { ok: true } for restoring.
 */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const body = (await req.json().catch(() => null)) as { archived?: unknown } | null;
	if (typeof body?.archived !== "boolean") return Response.json({ error: "archived must be true or false" }, { status: 400 });
	try {
		if (body.archived) return Response.json(archiveCourse(id));
		restoreCourse(id);
		return Response.json({ ok: true });
	} catch (err) {
		return fail(err);
	}
}
