"use client";

import { useEffect, useState } from "react";
import { GraduationCapIcon } from "lucide-react";
import { ExamPicks } from "@/components/study/exam-picks";
import type { StudyExamChoice } from "@/src/core";

/**
 * The lesson's course (Learnbox 2.0, 2026-11, Slice 9): a quiet select in the session header that
 * assigns the lesson to a study course (Fach) or takes it out. It regroups the lesson (sidebar
 * mark, the course's lesson list, the graph filter); the teacher heard about the course through
 * the study-context marker at the session's birth, and a later change does not rewrite that — the
 * title says so. Renders nothing while there is no course to choose and none is set. Next to it, a checkbox per exam of the course
 * says which exams the lesson is for (2026-12): the cards made from it belong to them too. Another course clears them.
 */

interface CourseOption {
	id: string;
	name: string;
	exams: StudyExamChoice[];
	/** In the archive: not offered as a new choice, but still named when it is the lesson's own. */
	archived: boolean;
}

export function SessionCourseChip({ chatId, courseId, exams = [] }: { chatId: string; courseId: string | null; exams?: readonly string[] }) {
	const [courses, setCourses] = useState<CourseOption[]>([]);
	const [value, setValue] = useState<string>(courseId ?? "");
	const [examIds, setExamIds] = useState<string[]>([...exams]);
	const [failed, setFailed] = useState(false);
	const [examsFailed, setExamsFailed] = useState(false);

	useEffect(() => {
		let live = true;
		void fetch("/api/study/courses?archived=include")
			.then((r) => r.json() as Promise<{ courses?: Array<{ id: string; name: string; exams?: StudyExamChoice[]; archivedAt?: string }> }>)
			.then((j) => {
				if (live) setCourses((j.courses ?? []).map((c) => ({ id: c.id, name: c.name, exams: c.exams ?? [], archived: Boolean(c.archivedAt) })));
			})
			.catch(() => {
				/* no list: the chip stays out unless a course is set */
			});
		return () => {
			live = false;
		};
	}, []);

	if (courses.every((c) => c.archived) && !courseId) return null;

	const change = (next: string) => {
		const before = value;
		const beforeExams = examIds;
		setValue(next);
		setExamIds([]);
		setFailed(false);
		void fetch(`/api/chats/${encodeURIComponent(chatId)}/course`, {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ courseId: next === "" ? null : next }),
		})
			.then((r) => {
				if (!r.ok) throw new Error(String(r.status));
			})
			.catch(() => {
				setValue(before);
				setExamIds(beforeExams);
				setFailed(true);
			});
	};

	const changeExams = (next: string[]) => {
		const before = examIds;
		setExamIds(next);
		setExamsFailed(false);
		void fetch(`/api/chats/${encodeURIComponent(chatId)}/exams`, {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ exams: next }),
		})
			.then((r) => {
				if (!r.ok) throw new Error(String(r.status));
			})
			.catch(() => {
				setExamIds(before);
				setExamsFailed(true);
			});
	};
	const choices = courses.find((c) => c.id === value)?.exams ?? [];

	return (
		<span className="flex shrink-0 items-center gap-2">
		<label
			data-testid="course-chip"
			title={failed ? "Could not change the course" : "The course this lesson belongs to (the teacher heard about it when the lesson started)"}
			className={
				"lh-no-drag flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium tracking-wide transition-colors " +
				(failed ? "border-destructive/60 text-destructive" : value !== "" ? "border-border/80 text-foreground" : "border-dashed border-border/80 text-muted-foreground")
			}
		>
			<GraduationCapIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
			<select
				aria-label="Course"
				data-testid="course-chip-select"
				value={value}
				onChange={(e) => change(e.target.value)}
				className="max-w-[12rem] cursor-pointer truncate bg-transparent text-xs outline-none"
			>
				<option value="">No course</option>
				{courses.filter((c) => !c.archived || c.id === value).map((c) => (
					<option key={c.id} value={c.id}>
						{c.name}
					</option>
				))}
				{value !== "" && !courses.some((c) => c.id === value) && <option value={value}>{value}</option>}
			</select>
		</label>
		{value !== "" && (
			<span title={examsFailed ? "Could not change the exams" : "The exams this lesson is for: the cards made from it belong to them too"} className={examsFailed ? "text-destructive" : undefined}>
				<ExamPicks choices={choices} value={examIds} onChange={changeExams} testid="course-chip-exams" />
			</span>
		)}
		</span>
	);
}
