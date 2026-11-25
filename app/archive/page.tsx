import { ArchiveView } from "@/components/archive/archive-view";

export const dynamic = "force-dynamic";

/**
 * Archive (Learnbox 2.0, 2026-11): the lessons and cards the learner put away instead of deleting them. Nothing here is studied or listed
 * elsewhere; "Restore" brings an item back, a lesson can also be opened from here.
 */
export default function ArchivePage() {
	return <ArchiveView />;
}
