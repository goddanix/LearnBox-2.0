import { TodayView } from "@/components/today/today-view";
import { readSettingsRecord } from "@/src/server";
import { resolveSettings } from "@/src/core";

// Dynamic: the graph field follows the "graph rendering" setting, re-read on every visit.
export const dynamic = "force-dynamic";

/** Today (Learnbox 2.0, 2026-11): the start page — the day's plan course by course, with the knowledge graph beside it. */
export default function TodayPage() {
	const rendering = resolveSettings(readSettingsRecord() ?? null).graph.rendering;
	return <TodayView rendering={rendering} />;
}
