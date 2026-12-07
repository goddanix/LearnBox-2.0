import { archivedCourses } from "@/src/server";

export const dynamic = "force-dynamic";

/** GET /api/archive/courses — the courses in the archive, the newest first: { courses } (name, colour, when, and how many cards, lessons and PDFs each holds). */
export async function GET() {
	return Response.json(archivedCourses());
}
