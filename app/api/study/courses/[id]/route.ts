import { cleanSubdeckName } from "@/src/core";
import { StudyInputError, coursePage, dropSubdeckInCreate, hasCourseSettings, renameSubdeckInCreate, updateCourseSettings, updateCourseSubdecks } from "@/src/server";

export const dynamic = "force-dynamic";

const fail = (err: unknown) => {
	if (err instanceof StudyInputError) return Response.json({ error: err.message }, { status: err.status });
	throw err;
};

/** GET /api/study/courses/[id] — everything the course page shows (settings, today's tasks, subdecks, weak spots, lessons, jobs). */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	try {
		return Response.json(coursePage(id));
	} catch (err) {
		return fail(err);
	}
}

/**
 * PATCH /api/study/courses/[id] — change the course. The body may carry:
 *  - the course's own settings { name?, newPerDay?: number | null, mixNew?, mixLearning?, color?: string | null } (its exams: ./exams),
 *  - and/or subdeck changes { inactiveTopics?: string[]; addSubdeck?: string; renameSubdeck?: { from, to }; deleteSubdeck?: string }
 *    (`inactiveTopics` lists the ones that are OFF; every other subdeck is on; `addSubdeck` creates a subdeck ahead of its first
 *    card; `renameSubdeck` moves the cards, the switch and the PDF drafts with it and refuses a name another subdeck has;
 *    `deleteSubdeck` only removes an empty subdeck).
 * Returns { subdecks } as they stand now (and { course } when settings were given).
 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
	if (!body || typeof body !== "object") return Response.json({ error: "A JSON body is required" }, { status: 400 });
	try {
		const course = hasCourseSettings(body) ? updateCourseSettings(id, body) : undefined;
		const subdecks = updateCourseSubdecks(id, body);
		const rename = body.renameSubdeck as { from?: unknown; to?: unknown } | null | undefined;
		const to = rename ? cleanSubdeckName(rename.to) : null;
		if (rename && typeof rename.from === "string" && to && to !== rename.from) renameSubdeckInCreate(id, rename.from, to);
		if (typeof body.deleteSubdeck === "string") dropSubdeckInCreate(id, body.deleteSubdeck);
		return Response.json({ subdecks, ...(course ? { course } : {}) });
	} catch (err) {
		return fail(err);
	}
}
