import { archivedLectures } from "@/src/server";

export const dynamic = "force-dynamic";

/** GET /api/archive/pdfs — the PDFs in the archive, the newest first: { sources }. */
export async function GET() {
	return Response.json({ sources: archivedLectures() });
}
