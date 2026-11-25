import { getChat, stores } from "@/src/server";

/**
 * PUT /api/chats/[id]/archive { archived: boolean } — put a lesson in the archive, or bring it back (Learnbox 2.0, 2026-11).
 * An archived lesson is out of the session list, the Today plan and the course pages; nothing of it is deleted, and it can
 * still be opened from the Archive screen. Like "done" it is not conversation activity: updatedAt stays put.
 */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	if (!getChat(id)) return Response.json({ error: "Not found" }, { status: 404 });
	const body = (await req.json().catch(() => null)) as { archived?: unknown } | null;
	if (typeof body?.archived !== "boolean") return Response.json({ error: "archived must be true or false" }, { status: 400 });
	const record = stores.chatStore.setChatArchived(id, body.archived);
	return Response.json({ archived: Boolean(record.archivedAt) });
}
