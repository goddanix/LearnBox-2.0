import { StudyInputError, deleteExam, updateExam } from "@/src/server";

export const dynamic = "force-dynamic";

const fail = (err: unknown) => {
	if (err instanceof StudyInputError) return Response.json({ error: err.message }, { status: err.status });
	throw err;
};

/** PATCH /api/study/courses/[id]/exams/[examId] { name?, date?, bufferDays? } — change the exam; returns { exam }. */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string; examId: string }> }) {
	const { id, examId } = await params;
	const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
	if (!body || typeof body !== "object") return Response.json({ error: "A JSON body is required" }, { status: 400 });
	try {
		return Response.json({ exam: updateExam(id, examId, body) });
	} catch (err) {
		return fail(err);
	}
}

/** DELETE /api/study/courses/[id]/exams/[examId] — delete the exam: cards, PDFs and lessons stay, they just no longer belong to it. */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string; examId: string }> }) {
	const { id, examId } = await params;
	try {
		deleteExam(id, examId);
		return Response.json({ ok: true });
	} catch (err) {
		return fail(err);
	}
}
