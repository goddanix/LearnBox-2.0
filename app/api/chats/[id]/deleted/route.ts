import { setLessonDeleted } from "@/src/server";

/**
 * PUT /api/chats/[id]/deleted { deleted: boolean } — move a lesson to Deleted in the Archive, or bring it back (2026-12). A deleted lesson is out of
 * every list; nothing is removed, its knowledge stays in the graph until it is deleted for good (DELETE /api/chats/[id], which asks about the graph).
 * Same gate as that: 409 while a turn or a background job is running in the lesson (try again when it finishes).
 */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const body = (await req.json().catch(() => null)) as { deleted?: unknown } | null;
	if (typeof body?.deleted !== "boolean") return Response.json({ error: "deleted must be true or false" }, { status: 400 });
	const outcome = setLessonDeleted(id, body.deleted);
	if (!outcome.ok) {
		return Response.json({ error: outcome.error, code: outcome.code, ...("jobIds" in outcome ? { jobIds: outcome.jobIds } : {}) }, { status: outcome.status });
	}
	return Response.json({ deleted: outcome.deleted });
}
