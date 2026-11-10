import { todayPlan } from "@/src/server";

export const dynamic = "force-dynamic";

/** GET /api/today — the Today plan: for each course (nearest exam first) its progress and what there is to do. */
export async function GET() {
	return Response.json(todayPlan());
}
