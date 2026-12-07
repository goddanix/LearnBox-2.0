import { StudyInputError, addExam } from "@/src/server";

export const dynamic = "force-dynamic";

/** POST /api/study/courses/[id]/exams { name, date: "YYYY-MM-DD", bufferDays? } — add an exam to the course; returns { exam }. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
	if (!body || typeof body !== "object") return Response.json({ error: "A JSON body is required" }, { status: 400 });
	try {
		return Response.json({ exam: addExam(id, body) });
	} catch (err) {
		if (err instanceof StudyInputError) return Response.json({ error: err.message }, { status: err.status });
		throw err;
	}
}
