import { lectureFigure } from "@/src/server";

export const dynamic = "force-dynamic";

/** GET /api/library/:id/figure/:page/:n — one figure cut out of a lecture page, for a lesson to show. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string; page: string; n: string }> }) {
	const { id, page, n } = await params;
	const png = lectureFigure(id, Number(page), Number(n));
	if (!png) return Response.json({ error: "No such figure." }, { status: 404 });
	return new Response(new Uint8Array(png), { headers: { "Content-Type": "image/png", "Cache-Control": "private, max-age=3600" } });
}
