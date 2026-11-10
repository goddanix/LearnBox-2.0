import { getQuiz } from "@/src/server";
import { respond } from "@/app/api/create/respond";

export const dynamic = "force-dynamic";

/** GET /api/study/quiz/:id — a run as the quiz screen reads it: the questions so far, the answers, the score, whether the writing still goes on. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	return respond(() => getQuiz(id));
}
