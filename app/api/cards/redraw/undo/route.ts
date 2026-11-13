import { undoRedraw } from "@/src/server";
import { bodyOf, respond } from "../../respond";

export const dynamic = "force-dynamic";

/** POST /api/cards/redraw/undo — { cards }: the `undo` list a redraw answered with; the cards show their old pictures again. */
export async function POST(req: Request) {
	return respond(async () => undoRedraw(await bodyOf(req)));
}
