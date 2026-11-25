import { StudyInputError, studyCardArchive } from "@/src/server";

export const dynamic = "force-dynamic";

/** POST /api/study/archive { courseId, cardId, archived, step? } — put one card in the archive (or bring it back); returns the course state. */
export async function POST(req: Request) {
	const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
	if (!body || typeof body.courseId !== "string" || typeof body.cardId !== "string" || typeof body.archived !== "boolean") {
		return Response.json({ error: "courseId, cardId and archived (true or false) are required" }, { status: 400 });
	}
	try {
		return Response.json(
			studyCardArchive({
				courseId: body.courseId,
				cardId: body.cardId,
				archived: body.archived,
				step: typeof body.step === "number" ? body.step : undefined,
			}),
		);
	} catch (err) {
		if (err instanceof StudyInputError) return Response.json({ error: err.message }, { status: err.status });
		throw err;
	}
}
