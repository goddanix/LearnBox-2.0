import { StudyInputError, updateCourseSubdecks } from "@/src/server";

export const dynamic = "force-dynamic";

/**
 * PATCH /api/study/courses/[id] { inactiveTopics?: string[]; addSubdeck?: string } — switch the course's subdecks on or off
 * (`inactiveTopics` lists the ones that are OFF; every other subdeck is on) and/or create a subdeck ahead of its first card.
 * Returns { subdecks }: the course's subdecks as they stand now.
 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
	if (!body || typeof body !== "object") return Response.json({ error: "A JSON body is required" }, { status: 400 });
	try {
		return Response.json({ subdecks: updateCourseSubdecks(id, body) });
	} catch (err) {
		if (err instanceof StudyInputError) return Response.json({ error: err.message }, { status: err.status });
		throw err;
	}
}
