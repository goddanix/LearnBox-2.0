import { StudyInputError, assignLecture, getLecture, removeLecture } from "@/src/server";

export const dynamic = "force-dynamic";

/** Ids are minted by the store; anything else cannot exist (and must never reach the fs). */
const validId = (id: string) => /^[A-Za-z0-9_-]+$/.test(id);

/** GET /api/library/:id — one lecture's record (status, progress, outline). */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const source = validId(id) ? getLecture(id) : null;
	if (!source) return Response.json({ error: "Not found" }, { status: 404 });
	return Response.json({ source });
}

/** DELETE /api/library/:id — remove a lecture's PDF and record (aborts a running outline). */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	if (!validId(id) || !removeLecture(id)) {
		return Response.json({ error: "Not found" }, { status: 404 });
	}
	return new Response(null, { status: 204 });
}

/**
 * PATCH /api/library/:id — put the PDF into a course and optionally one of its subdecks, and say which exams of the course it is for:
 * { courseId?: string | null, subdeck?: string | null, exams?: string[] | null }. `courseId: null` takes it out of any course (and clears
 * the subdeck and the exams). A subdeck must be one the course has, an exam one of its exams; the PDF's cards follow its exams. → { source }.
 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	if (!validId(id)) return Response.json({ error: "Not found" }, { status: 404 });
	const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
	if (!body || typeof body !== "object") return Response.json({ error: "A JSON body is required" }, { status: 400 });
	try {
		return Response.json({ source: assignLecture(id, body) });
	} catch (err) {
		if (err instanceof StudyInputError) return Response.json({ error: err.message }, { status: err.status });
		throw err;
	}
}
