"use client";

import { useState } from "react";
import { patchJson, studyApi as api } from "@/components/study/api";
import { ExamPicks } from "@/components/study/exam-picks";
import type { CreateCourse, LectureSource } from "@/src/core";

/**
 * The course (and optionally the subdeck) a library PDF belongs to (Learnbox 2.0, 2026-11): two small selects under the
 * PDF's title. A PDF with no course stays in the library only; with one, it shows on that course's page and in its Today plan
 * until flashcards were made from it. `courses` is the list view (each course carries its subdecks and exams); `allCourses` also has the courses in the archive, so a PDF of an
 * archived course shows that course's name, not its id (2026-12). With a course that has
 * exams, a checkbox per exam says which ones the PDF is for (2026-12): the cards made from it belong to them too.
 */
export function LectureCourse({ lecture, courses, allCourses, onChanged }: { lecture: LectureSource; courses: readonly CreateCourse[]; allCourses?: readonly CreateCourse[]; onChanged: () => void }) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const course = courses.find((c) => c.id === lecture.courseId);
	const subdecks = course?.subdecks ?? [];

	async function save(body: { courseId?: string | null; subdeck?: string | null; exams?: string[] }) {
		setBusy(true);
		setError(null);
		try {
			await api(`/api/library/${encodeURIComponent(lecture.id)}`, patchJson(body));
			onChanged();
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	}

	const select = "max-w-[11rem] cursor-pointer truncate rounded-md border bg-transparent px-1.5 py-0.5 text-xs text-muted-foreground outline-none transition-colors hover:text-foreground disabled:opacity-50";
	return (
		<span className="flex flex-wrap items-center gap-1.5" data-testid="lecture-course-controls">
			<select aria-label="Course" data-testid="lecture-course" value={course?.id ?? (lecture.courseId || "")} disabled={busy} onChange={(e) => void save({ courseId: e.target.value === "" ? null : e.target.value })} className={select}>
				<option value="">No course</option>
				{courses.map((c) => (
					<option key={c.id} value={c.id}>
						{c.name}
					</option>
				))}
				{/* a PDF whose course is not in the pickers' list (it is in the archive) still shows it */}
				{lecture.courseId && !course && <option value={lecture.courseId}>{allCourses?.find((c) => c.id === lecture.courseId)?.name ?? lecture.courseId}</option>}
			</select>
			{course && subdecks.length > 0 && (
				<select aria-label="Subdeck" data-testid="lecture-subdeck" value={lecture.subdeck ?? ""} disabled={busy} onChange={(e) => void save({ subdeck: e.target.value === "" ? null : e.target.value })} className={select}>
					<option value="">No subdeck</option>
					{subdecks.map((s) => (
						<option key={s.name} value={s.name}>
							{s.name}
						</option>
					))}
				</select>
			)}
			{course && <ExamPicks choices={course.exams ?? []} value={lecture.exams ?? []} disabled={busy} onChange={(exams) => void save({ exams })} testid="lecture-exams" />}
			{error && (
				<span className="text-xs text-red-400" role="alert" data-testid="lecture-course-error">
					{error}
				</span>
			)}
		</span>
	);
}
