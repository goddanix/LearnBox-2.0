import { CreateInputError } from "@/src/core";
import { quizStartInfo, startQuiz } from "@/src/server";
import { bodyOf, respond } from "@/app/api/create/respond";

export const dynamic = "force-dynamic";

/** GET /api/study/quiz?course=<id> — what the practice-quiz start panel offers for a course (its weak spots, subdecks) and the runs so far. */
export async function GET(req: Request) {
	const course = new URL(req.url).searchParams.get("course") ?? "";
	return respond(() => {
		if (!course) throw new CreateInputError("course is required", 400);
		return quizStartInfo(course);
	});
}

/**
 * POST /api/study/quiz { courseId, scope: {kind: "weak"|"course"} | {kind: "subdeck", subdeck}, length?: 10|20|30, leaveOut?: string } — plan a run and start writing
 * its questions in the background; answers { id } — poll GET /api/study/quiz/:id. A scope with no cards is a 400 with the reason.
 */
export async function POST(req: Request) {
	return respond(async () => {
		const body = await bodyOf(req);
		if (typeof body.courseId !== "string" || !body.courseId) throw new CreateInputError("courseId is required", 400);
		const { run } = startQuiz({ courseId: body.courseId, scope: body.scope, length: body.length, leaveOut: body.leaveOut });
		return { id: run.id };
	});
}
