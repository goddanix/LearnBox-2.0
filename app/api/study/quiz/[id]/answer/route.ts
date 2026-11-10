import { answerQuiz } from "@/src/server";
import { bodyOf, respond } from "@/app/api/create/respond";

export const dynamic = "force-dynamic";

/** POST /api/study/quiz/:id/answer { questionId, picked: ["A","C"] } — check one question; the answer is kept and final. Answers the run. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	return respond(async () => {
		const body = await bodyOf(req);
		return answerQuiz(id, { questionId: body.questionId, picked: body.picked });
	});
}
