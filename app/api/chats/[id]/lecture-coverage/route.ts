import { coverageView, lectureCoverage } from "@/src/core";
import { getChat, stores } from "@/src/server";

/** GET /api/chats/[id]/lecture-coverage — which pages and topics of a lecture session are covered; `coverage: null` for any other session. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const chat = getChat(id);
	if (!chat) return Response.json({ error: "Not found" }, { status: 404 });
	const coverage = lectureCoverage(chat.messages, stores.jobStore.listJobs(id));
	return Response.json({ coverage: coverage ? coverageView(coverage) : null });
}
