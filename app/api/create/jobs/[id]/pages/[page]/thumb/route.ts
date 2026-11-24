import * as fs from "node:fs";
import { CreateInputError } from "@/src/core";
import { pageImage } from "@/src/server";
import { pageParam } from "@/app/api/create/respond";

export const dynamic = "force-dynamic";

/** GET /api/create/jobs/:id/pages/:page/thumb — a small picture of the page for the page list. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string; page: string }> }) {
	const { id, page } = await params;
	try {
		const file = await pageImage(id, pageParam(page), "thumb");
		return new Response(new Uint8Array(fs.readFileSync(file)), { headers: { "content-type": "image/png", "cache-control": "private, max-age=86400" } });
	} catch (err) {
		if (err instanceof CreateInputError) return Response.json({ error: err.message }, { status: err.status });
		throw err;
	}
}
