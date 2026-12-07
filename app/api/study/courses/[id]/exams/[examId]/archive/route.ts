import { StudyInputError, archiveExam, examArchivePreview, restoreExam } from "@/src/server";

export const dynamic = "force-dynamic";

const fail = (err: unknown) => {
	if (err instanceof StudyInputError) return Response.json({ error: err.message }, { status: err.status });
	throw err;
};

/** GET /api/study/courses/[id]/exams/[examId]/archive — what would go into the archive with the exam now: { cards, lessons, pdfs }. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string; examId: string }> }) {
	const { id, examId } = await params;
	try {
		return Response.json(examArchivePreview(id, examId));
	} catch (err) {
		return fail(err);
	}
}

/**
 * PUT /api/study/courses/[id]/exams/[examId]/archive { archived: boolean, progress?: "keep" | "reset" } — put the exam into the archive (with the cards, lessons and
 * PDFs whose exams are then all archived), or bring it back (with exactly those that went with it; `progress: "reset"` starts its cards as
 * new). Returns { cards, lessons, pdfs }: how many went or came back (and `reset`: the ids of the cards that started as new, for the Undo).
 */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string; examId: string }> }) {
	const { id, examId } = await params;
	const body = (await req.json().catch(() => null)) as { archived?: unknown; progress?: unknown } | null;
	if (typeof body?.archived !== "boolean") return Response.json({ error: "archived must be true or false" }, { status: 400 });
	if (body.progress !== undefined && body.progress !== "keep" && body.progress !== "reset") return Response.json({ error: "progress must be keep or reset" }, { status: 400 });
	try {
		return Response.json(body.archived ? archiveExam(id, examId) : restoreExam(id, examId, new Date(), undefined, body.progress === "reset" ? "reset" : "keep"));
	} catch (err) {
		return fail(err);
	}
}
