import { readCard } from "@/src/server";
import { respond } from "../respond";

export const dynamic = "force-dynamic";

/** GET /api/cards/:id — one card whole: raw fields, both faces rendered, schedule. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	return respond(() => readCard(id));
}
