import { adoptQuiz } from "@/src/server";
import { respond } from "@/app/api/create/respond";

export const dynamic = "force-dynamic";

/** POST /api/study/quiz/:id/adopt { questionIds? } — add the questions answered wrong (all, or just those) to the course as MC cards. Answers { adopted, skipped, view }. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	return respond(async () => {
		const body = await req.json().catch(() => ({}));
		const input = typeof body === "object" && body !== null && !Array.isArray(body) ? (body as { questionIds?: unknown }) : {};
		return adoptQuiz(id, { questionIds: input.questionIds });
	});
}
