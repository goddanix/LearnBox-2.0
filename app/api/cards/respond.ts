import { StudyInputError } from "@/src/server";

/** Runs a Cards route's work: its result as JSON, a refused request as its status and message. */
export async function respond(work: () => unknown | Promise<unknown>): Promise<Response> {
	try {
		return Response.json(await work());
	} catch (err) {
		if (err instanceof StudyInputError) return Response.json({ error: err.message }, { status: err.status });
		throw err;
	}
}

/** The JSON object of a request body; a missing or odd body is a 400. */
export async function bodyOf(req: Request): Promise<Record<string, unknown>> {
	const body: unknown = await req.json().catch(() => null);
	if (typeof body !== "object" || body === null || Array.isArray(body)) throw new StudyInputError("A JSON object is required", 400);
	return body as Record<string, unknown>;
}
