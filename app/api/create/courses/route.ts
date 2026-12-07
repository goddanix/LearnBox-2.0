import { listCourseViews } from "@/src/server";
import { respond } from "@/app/api/create/respond";

export const dynamic = "force-dynamic";

/** GET /api/create/courses — every subject with its topics and how many PDFs and drafts were made for it. Courses in the archive are left out; `?archived=include` keeps them. (A subject is added with POST /api/study/courses.) */
export async function GET(req?: Request) {
	const includeArchived = new URL(req?.url ?? "http://x").searchParams.get("archived") === "include";
	return respond(() => ({ courses: listCourseViews(undefined, { includeArchived }) }));
}
