import { CourseView } from "@/components/course/course-view";

export const dynamic = "force-dynamic";

/** One course (Learnbox 2.0, 2026-11): its settings, subdecks, material, lessons, weak spots, notes and audio in one place. */
export default async function CoursePage({ params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	return <CourseView courseId={id} />;
}
