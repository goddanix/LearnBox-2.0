import { StudyInputError, setLectureDeleted } from "@/src/server";

export const dynamic = "force-dynamic";

/**
 * PUT /api/library/:id/deleted { deleted: boolean } — move a PDF to Deleted in the Archive, or bring it back (2026-12). A deleted PDF is hidden
 * everywhere like an archived one; nothing of it is removed and the cards made from it are learned on. Delete it for good with
 * DELETE /api/library/:id. → { source }.
 */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	if (!/^[A-Za-z0-9_-]+$/.test(id)) return Response.json({ error: "Not found" }, { status: 404 });
	const body = (await req.json().catch(() => null)) as { deleted?: unknown } | null;
	if (typeof body?.deleted !== "boolean") return Response.json({ error: "deleted must be true or false" }, { status: 400 });
	try {
		return Response.json({ source: setLectureDeleted(id, body.deleted) });
	} catch (err) {
		if (err instanceof StudyInputError) return Response.json({ error: err.message }, { status: err.status });
		throw err;
	}
}
