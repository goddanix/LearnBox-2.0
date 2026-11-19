import { CreateInputError } from "@/src/core";
import { removeGapDuplicates } from "@/src/server";
import { bodyOf, respond } from "@/app/api/create/respond";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * POST /api/create/jobs/:id/duplicates/gaps { groups: [{ keep: "cardId#n", remove: ["cardId#n", …] }] } — take the other GAPS of the
 * groups out of their whole-figure cards (only the gap goes; a card left without a gap is thrown away, restorable). The pictures of
 * the cards that lose a covered label are drawn again.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	return respond(async () => {
		const body = await bodyOf(req);
		if (!Array.isArray(body.groups)) throw new CreateInputError("groups (list) is required", 400);
		const groups = body.groups.flatMap((g: unknown) => {
			const r = g as { keep?: unknown; remove?: unknown };
			return typeof r?.keep === "string" && Array.isArray(r.remove) ? [{ keep: r.keep, remove: r.remove.filter((x): x is string => typeof x === "string") }] : [];
		});
		return removeGapDuplicates(id, groups);
	});
}
