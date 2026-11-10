/**
 * Library PDFs per course and subdeck (Learnbox 2.0, 2026-11): which course a PDF belongs to and, optionally, which subdeck
 * of it. The listing carries a one-time migration — a PDF whose course was never decided takes the course of the
 * flashcard jobs made from it (newest first) and keeps it from then on; a PDF with no such job stays without a course.
 * The pure rules are core/library-course.ts and core/subdecks.ts.
 */

import { courseFromJobs } from "../core/library-course.ts";
import type { LectureSource } from "../core/contracts/library.ts";
import type { CreateStore, LibraryStore, StudyStore } from "../core/ports.ts";
import { cleanSubdeckName, courseSubdecks, findSubdeck } from "../core/subdecks.ts";
import { StudyInputError } from "./study.ts";
import { stores } from "./stores.ts";

export interface LibraryCourseDeps {
	library: LibraryStore;
	study: StudyStore;
	create: CreateStore;
}

const defaultDeps = (): LibraryCourseDeps => ({ library: stores.libraryStore, study: stores.studyStore, create: stores.createStore });

/** Every PDF, newest first, each with its course. PDFs whose course was never decided are settled from their cards jobs (and saved). */
export function listLecturesWithCourses(deps: LibraryCourseDeps = defaultDeps()): LectureSource[] {
	const sources = deps.library.list();
	if (!sources.some((s) => s.courseId === undefined)) return sources;
	const jobs = deps.create.list();
	const live = new Set(deps.study.readCourses().map((c) => c.id));
	return sources.map((s) => {
		if (s.courseId !== undefined) return s;
		const inherited = courseFromJobs(s.id, jobs);
		if (!inherited || !live.has(inherited)) return s;
		return deps.library.update(s.id, { courseId: inherited }) ?? s;
	});
}

/**
 * Put a PDF into a course (and optionally one of its subdecks), or out of any (`courseId: null`). A subdeck needs a course and
 * must be one the course has; changing the course without naming a subdeck clears the subdeck. Unknown PDF or course: 404;
 * an unknown subdeck or a bad shape: 400. Returns the saved record.
 */
export function assignLecture(lectureId: string, input: { courseId?: unknown; subdeck?: unknown }, deps: LibraryCourseDeps = defaultDeps()): LectureSource {
	const lecture = deps.library.get(lectureId);
	if (!lecture) throw new StudyInputError("Unknown PDF", 404);
	if (input.courseId === undefined && input.subdeck === undefined) throw new StudyInputError("Give a courseId and/or a subdeck", 400);

	let courseId: string | null;
	if (input.courseId === undefined) courseId = lecture.courseId ?? null;
	else if (input.courseId === null || input.courseId === "") courseId = null;
	else if (typeof input.courseId === "string") courseId = input.courseId;
	else throw new StudyInputError("courseId must be a course id or null", 400);

	const course = courseId === null ? undefined : deps.study.readCourses().find((c) => c.id === courseId);
	if (courseId !== null && !course) throw new StudyInputError("Unknown course", 404);

	let subdeck: string | undefined;
	if (input.subdeck !== undefined && input.subdeck !== null && input.subdeck !== "") {
		if (!course) throw new StudyInputError("A subdeck needs a course", 400);
		const name = cleanSubdeckName(input.subdeck);
		const found = name ? findSubdeck(courseSubdecks(course, deps.study.readCards(), new Map()), name) : undefined;
		if (!found) throw new StudyInputError(`Unknown subdeck: ${typeof input.subdeck === "string" ? input.subdeck : String(input.subdeck)}`, 400);
		subdeck = found;
	} else if (input.subdeck === undefined && course && course.id === lecture.courseId) {
		subdeck = lecture.subdeck; // the course stays: so does its subdeck, if it still exists
		if (subdeck && !findSubdeck(courseSubdecks(course, deps.study.readCards(), new Map()), subdeck)) subdeck = undefined;
	}

	const saved = deps.library.update(lectureId, { courseId, subdeck });
	if (!saved) throw new StudyInputError("Unknown PDF", 404);
	return saved;
}
