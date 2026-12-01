import { phoneLessonFigure, phoneLessonGate } from "@/src/server";

export const dynamic = "force-dynamic";

/** GET /api/phone/lesson/<id>/figure/<lecture>.<page>.<n> — one figure of a lecture this study lesson is about. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string; name: string }> }) {
	const { id, name } = await params;
	const refused = phoneLessonGate(id);
	if (refused) return refused;
	const png = phoneLessonFigure(id, name);
	if (!png) return Response.json({ error: "No such figure." }, { status: 404 });
	return new Response(new Uint8Array(png), { headers: { "Content-Type": "image/png", "Cache-Control": "no-store" } });
}
