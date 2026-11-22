import { editCardGaps, gapEditorView } from "@/src/server";
import { bodyOf, respond } from "@/app/api/create/respond";

export const dynamic = "force-dynamic";

/** GET /api/create/jobs/:id/cards/:cid/gaps/edit — the gap editor's view of a whole-figure card: the figure's part of the page and every gap on it. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string; cid: string }> }) {
	const { id, cid } = await params;
	return respond(() => gapEditorView(id, cid));
}

/**
 * POST /api/create/jobs/:id/cards/:cid/gaps/edit { gaps: [{ n?, term, number?, kind: "cover" | "point", box }] } — save the gaps as the
 * learner left them (boxes figure-local [x0,y0,x1,y1]): the ones not listed go, the ones without `n` are new. The picture is drawn again.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string; cid: string }> }) {
	const { id, cid } = await params;
	return respond(async () => editCardGaps(id, cid, (await bodyOf(req)).gaps));
}
