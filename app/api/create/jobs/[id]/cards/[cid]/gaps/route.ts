import { restoreCardGaps } from "@/src/server";
import { bodyOf, respond } from "@/app/api/create/respond";

export const dynamic = "force-dynamic";

/** POST /api/create/jobs/:id/cards/:cid/gaps { numbers? } — bring the gaps the duplicate check removed back into the card (all, or only these numbers); its picture follows. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string; cid: string }> }) {
	const { id, cid } = await params;
	return respond(async () => {
		const body = await bodyOf(req);
		const numbers = Array.isArray(body.numbers) ? body.numbers.filter((n): n is number => typeof n === "number" && Number.isInteger(n)) : undefined;
		return { card: await restoreCardGaps(id, cid, numbers) };
	});
}
