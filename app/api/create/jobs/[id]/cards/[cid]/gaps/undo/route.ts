import { undoGapEdit } from "@/src/server";
import { respond } from "@/app/api/create/respond";

export const dynamic = "force-dynamic";

/** POST /api/create/jobs/:id/cards/:cid/gaps/undo — put the card's last save in the gap editor back. */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string; cid: string }> }) {
	const { id, cid } = await params;
	return respond(async () => undoGapEdit(id, cid));
}
