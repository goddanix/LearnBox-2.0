import { archivedExams } from "@/src/server";

export const dynamic = "force-dynamic";

/** GET /api/archive/exams — the exams in the archive, the newest first, each with what is still in the archive because of it. */
export async function GET() {
	return Response.json(archivedExams());
}
