import { StudyInputError, setLectureArchived } from "@/src/server";

export const dynamic = "force-dynamic";

/**
 * PUT /api/library/:id/archive { archived: boolean } — put a PDF into the archive, or bring it back (2026-12). An archived PDF is out of the
 * library lists, the course page and the Today plan; nothing of it is deleted, and the cards made from it are learned on. → { source }.
 */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	if (!/^[A-Za-z0-9_-]+$/.test(id)) return Response.json({ error: "Not found" }, { status: 404 });
	const body = (await req.json().catch(() => null)) as { archived?: unknown } | null;
	if (typeof body?.archived !== "boolean") return Response.json({ error: "archived must be true or false" }, { status: 400 });
	try {
		return Response.json({ source: setLectureArchived(id, body.archived) });
	} catch (err) {
		if (err instanceof StudyInputError) return Response.json({ error: err.message }, { status: err.status });
		throw err;
	}
}
