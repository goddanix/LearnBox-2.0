import { StudyInputError, createStudyCourse, studyCourses } from "@/src/server";

export const dynamic = "force-dynamic";

/** GET /api/study/courses — every course with today's queue counts. Courses in the archive are left out; `?archived=include` keeps them (name lookups, the archive screen). */
export async function GET(req?: Request) {
	const includeArchived = new URL(req?.url ?? "http://x").searchParams.get("archived") === "include";
	return Response.json({ courses: studyCourses(new Date(), undefined, { includeArchived }) });
}

/** POST /api/study/courses { name } — add a course (Fach); returns it. Its exams are added on its page. */
export async function POST(req: Request) {
	const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
	if (!body) return Response.json({ error: "A JSON body is required" }, { status: 400 });
	try {
		return Response.json({ course: createStudyCourse(body) });
	} catch (err) {
		if (err instanceof StudyInputError) return Response.json({ error: err.message }, { status: err.status });
		throw err;
	}
}
