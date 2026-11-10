import { Home } from "@/components/home";
import { readSettingsRecord } from "@/src/server";
import { resolveSettings, slotsConfigured } from "@/src/core";

// Dynamic: the configured state is server-rendered into the page (the
// setup CTA's truth on the first frame), and every navigation re-reads
// the record (dynamic routes aren't cached client-side).
export const dynamic = "force-dynamic";

/**
 * The full knowledge graph (Learnbox 2.0, 2026-11): what used to be the home page. The Today page shows the graph as a
 * field next to the plan and links here; this page keeps the whole graph with its chrome and the composer for a free
 * lesson or practice session that belongs to no course.
 */
export default function GraphPage() {
	// First-run gate (model-slots wave): chats cannot start until the user
	// has picked all three slots — the dock shows the CTA while the raw
	// record's models section lacks any slot pin.
	const record = readSettingsRecord();
	// GRAPH RENDERING (owner, 2026-10-06): off = the page's main view is
	// the chains view. Resolved through the one core resolver (missing
	// section / absent key → factory default on); re-read per navigation.
	const rendering = resolveSettings(record ?? null).graph.rendering;
	return <Home initialConfigured={slotsConfigured(record?.models)} rendering={rendering} />;
}
