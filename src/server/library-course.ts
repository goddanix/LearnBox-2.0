/**
 * Library PDFs per course and subdeck (Learnbox 2.0, 2026-11): which course a PDF belongs to and, optionally, which subdeck
 * of it. The listing carries a one-time migration — a PDF whose course was never decided takes the course of the
 * flashcard jobs made from it (newest first) and keeps it from then on; a PDF with no such job stays without a course.
 * A PDF in a course can be for some of the course's exams (2026-12): the cards made from it belong to them (exam-inheritance.ts).
 * The pure rules are core/library-course.ts and core/subdecks.ts.
 */

import { courseFromJobs } from "../core/library-course.ts";
import type { LectureSource } from "../core/contracts/library.ts";
import type { ChatStore, CreateStore, LibraryStore, StudyStore } from "../core/ports.ts";
import { cleanSubdeckName, courseSubdecks, findSubdeck } from "../core/subdecks.ts";
import { resyncInheritedExams, sourceJobId } from "./exam-inheritance.ts";
import { StudyInputError } from "./study.ts";
import { stores } from "./stores.ts";

export interface LibraryCourseDeps {
	library: LibraryStore;
	study: StudyStore;
	create: CreateStore;
	/** For the cards made from a lesson (the exams they inherit); absent = no lesson is asked. */
	chats?: Pick<ChatStore, "getChat">;
}

const defaultDeps = (): LibraryCourseDeps => ({ library: stores.libraryStore, study: stores.studyStore, create: stores.createStore, chats: stores.chatStore });

/** Bring the inherited exams of the cards made from this PDF in step with it (after its exams or its course changed). */
export function resyncLectureCards(lectureId: string, deps: LibraryCourseDeps): number {
	const jobs = new Set(deps.create.list().filter((j) => j.kind !== "lesson" && j.lectureId === lectureId).map((j) => j.id));
	if (jobs.size === 0) return 0;
	const chats = deps.chats ?? { getChat: () => null };
	return resyncInheritedExams(deps.study, { create: deps.create, library: deps.library, chats }, (c) => jobs.has(sourceJobId(c) ?? ""));
}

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
 * Put a PDF into a course (and optionally one of its subdecks), or out of any (`courseId: null`), and/or say which exams of its course
 * it is for (`exams`: the whole list of exam ids; [] or null = none). A subdeck needs a course and must be one the course has; changing
 * the course without naming a subdeck clears the subdeck, and takes the PDF out of its exams (they are the old course's) unless `exams`
 * names exams of the new one. The cards made from the PDF follow its exams at once. Unknown PDF or course: 404; an unknown subdeck,
 * an exam that is not one of the course's, or a bad shape: 400. Returns the saved record.
 */
export function assignLecture(lectureId: string, input: { courseId?: unknown; subdeck?: unknown; exams?: unknown }, deps: LibraryCourseDeps = defaultDeps()): LectureSource {
	const lecture = deps.library.get(lectureId);
	if (!lecture) throw new StudyInputError("Unknown PDF", 404);
	if (input.courseId === undefined && input.subdeck === undefined && input.exams === undefined) throw new StudyInputError("Give a courseId, a subdeck and/or exams", 400);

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

	let exams: string[] | undefined;
	if (input.exams !== undefined && input.exams !== null) {
		if (!Array.isArray(input.exams) || !input.exams.every((id): id is string => typeof id === "string")) throw new StudyInputError("exams must be a list of exam ids", 400);
		if (input.exams.length > 0 && !course) throw new StudyInputError("Exams need a course", 400);
		const known = new Set((course?.exams ?? []).map((e) => e.id));
		const unknown = input.exams.find((id) => !known.has(id));
		if (unknown !== undefined) throw new StudyInputError(`Not an exam of ${course?.name ?? "the course"}: ${unknown}`, 400);
		exams = [...new Set(input.exams)];
	} else if (input.exams === undefined && courseId === (lecture.courseId ?? null)) {
		exams = lecture.exams; // the course stays: so do its exams
	}

	const saved = deps.library.update(lectureId, { courseId, subdeck, exams: exams && exams.length > 0 ? exams : undefined });
	if (!saved) throw new StudyInputError("Unknown PDF", 404);
	resyncLectureCards(lectureId, deps);
	return saved;
}
