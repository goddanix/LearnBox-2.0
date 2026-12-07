import { StudyInputError, setLessonExams } from "@/src/server";

export const dynamic = "force-dynamic";

/**
 * PUT /api/chats/[id]/exams { exams: string[] } — the exams of its course the lesson is for (2026-12; [] = none). The cards made from
 * the lesson belong to them from then on. → { exams }.
 */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const body = (await req.json().catch(() => null)) as { exams?: unknown } | null;
	if (!body || typeof body !== "object") return Response.json({ error: "A JSON body is required" }, { status: 400 });
	try {
		return Response.json({ exams: setLessonExams(id, body.exams) });
	} catch (err) {
		if (err instanceof StudyInputError) return Response.json({ error: err.message }, { status: err.status });
		throw err;
	}
}
