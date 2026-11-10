import { getChat, stores } from "@/src/server";

/**
 * PUT /api/chats/[id]/done { done: boolean } — tick a lesson off (or take the tick back). A lesson that is done leaves the
 * Today plan; it stays in the course's lesson list and in the session list. Like a rename, updatedAt stays put.
 */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	if (!getChat(id)) return Response.json({ error: "Not found" }, { status: 404 });
	const body = (await req.json().catch(() => null)) as { done?: unknown } | null;
	if (typeof body?.done !== "boolean") return Response.json({ error: "done must be true or false" }, { status: 400 });
	const record = stores.chatStore.setChatDone(id, body.done);
	return Response.json({ done: Boolean(record.doneAt) });
}
