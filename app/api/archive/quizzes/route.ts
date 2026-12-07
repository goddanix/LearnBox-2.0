import { archivedQuizzes } from "@/src/server";

export const dynamic = "force-dynamic";

/** GET /api/archive/quizzes — the practice quizzes in the archive, the one put away last first: { quizzes }. */
export async function GET() {
	return Response.json({ quizzes: archivedQuizzes() });
}
