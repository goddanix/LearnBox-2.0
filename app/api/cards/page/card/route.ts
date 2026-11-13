import { addPageCard } from "@/src/server";
import { bodyOf, respond } from "../../respond";

export const dynamic = "force-dynamic";

/**
 * POST /api/cards/page/card — a card made by hand on a PDF page and taken into the collection:
 * { job, page, course, subdeck?, type: "basic" | "basic_reversed" | "image_occlusion", front?, back?, label?, bbox?, figure?, tier? }.
 * Answers with the new card's ids and the cards whose pictures changed with it.
 */
export async function POST(req: Request) {
	return respond(async () => addPageCard(await bodyOf(req)));
}
