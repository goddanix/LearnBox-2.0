/**
 * Archiving a whole course, the server side (Learnbox 2.0, 2026-12). A course in the archive is only flagged (`StudyCourse.archivedAt`):
 * it leaves the sidebar, Today, studying, the Cards list, the pickers and the phone's deck, and so do its cards, lessons and PDFs —
 * by being hidden with it, not by being touched. Nothing is deleted and no card, lesson or PDF is stamped, so Restore brings back
 * exactly what was there, and whatever was archived by hand before stays archived.
 */

import type { ArchivedCourseRow, ArchivedCourses, CourseArchiveCounts } from "../core/contracts/cards.ts";
import type { CreateJobSummary } from "../core/contracts/create.ts";
import type { QuizRunSummary } from "../core/contracts/create-quiz.ts";
import type { LectureSource } from "../core/contracts/library.ts";
import type { ChatSummary } from "../core/contracts/chat.ts";
import type { StudyCourse } from "../core/contracts/study.ts";
import { isArchived } from "../core/card-archive.ts";
import { cardStartedAsNew } from "../core/card-progress.ts";
import { courseColor } from "../core/course-color.ts";
import type { StudyStore } from "../core/ports.ts";
import { listCreateJobs } from "./create.ts";
import { quizRuns } from "./create-quiz.ts";
import { listLecturesWithCourses } from "./library-course.ts";
import { stores } from "./stores.ts";
import { StudyInputError } from "./study.ts";
import { quizStore } from "../store/quizzes.ts";

export interface CourseArchiveDeps {
	study: StudyStore;
	lessons: () => ChatSummary[];
	pdfs: () => LectureSource[];
	jobs: () => CreateJobSummary[];
	quizzes: (courseId: string) => QuizRunSummary[];
}

export const defaultCourseArchiveDeps = (): CourseArchiveDeps => ({
	study: stores.studyStore,
	lessons: () => stores.chatStore.listChats(),
	pdfs: () => listLecturesWithCourses(),
	jobs: () => listCreateJobs(),
	quizzes: (courseId) => quizRuns(courseId, { quizzes: quizStore }),
});

function requireCourse(courseId: string, deps: CourseArchiveDeps): StudyCourse {
	const course = deps.study.readCourses().find((c) => c.id === courseId);
	if (!course) throw new StudyInputError("Unknown course", 404);
	return course;
}

/** The ids of the courses in the archive: the lists that follow a course hide what belongs to these. */
export function archivedCourseIds(deps: Pick<CourseArchiveDeps, "study"> = { study: stores.studyStore }): Set<string> {
	return new Set(deps.study.readCourses().filter((c) => c.archivedAt).map((c) => c.id));
}

/** What a course holds that is not archived yet (what the learner would put away with it). */
function countsOf(courseId: string, deps: CourseArchiveDeps): { cards: number; lessons: number; pdfs: number } {
	return {
		cards: deps.study.readCards().filter((c) => c.courseId === courseId && !c.archivedAt).length,
		lessons: deps.lessons().filter((l) => l.courseId === courseId && (l.kind === "teach" || l.kind === undefined) && !l.archivedAt).length,
		pdfs: deps.pdfs().filter((p) => p.courseId === courseId && !p.archivedAt).length,
	};
}

/** Is a card run (Create job) of the course running, or a practice quiz of it being written? Archiving then would pull the course from under it. */
function isRunning(courseId: string, deps: CourseArchiveDeps): boolean {
	return deps.jobs().some((j) => j.courseId === courseId && j.running) || deps.quizzes(courseId).some((q) => q.state === "writing");
}

/** What archiving the course would put away now, and whether a run stops it. Reads only. */
export function courseArchivePreview(courseId: string, deps: CourseArchiveDeps = defaultCourseArchiveDeps()): CourseArchiveCounts {
	requireCourse(courseId, deps);
	return { ...countsOf(courseId, deps), running: isRunning(courseId, deps) };
}

/** Put the course into the archive. Unknown course: 404; already there: 400; a card run or a quiz of it still running: 409. Returns the counts. */
export function archiveCourse(courseId: string, now: Date = new Date(), deps: CourseArchiveDeps = defaultCourseArchiveDeps()): CourseArchiveCounts {
	const course = requireCourse(courseId, deps);
	if (course.archivedAt) throw new StudyInputError(`${course.name} is in the archive already`, 400);
	if (isRunning(courseId, deps)) throw new StudyInputError(`A card run or a practice quiz of ${course.name} is still running. Archive the course when it is done.`, 409);
	const counts = countsOf(courseId, deps);
	deps.study.upsertCourse({ ...course, archivedAt: now.toISOString() });
	return { ...counts, running: false };
}

/** Bring the course back. Unknown course: 404; not in the archive: 400. */
export function restoreCourse(courseId: string, deps: CourseArchiveDeps = defaultCourseArchiveDeps()): StudyCourse {
	const course = requireCourse(courseId, deps);
	if (!course.archivedAt) throw new StudyInputError(`${course.name} is not in the archive`, 400);
	const { archivedAt: _at, ...rest } = course;
	deps.study.upsertCourse(rest);
	return rest;
}

/**
 * "Start as new" for a course that was just brought back (2026-12): every card of it that is out of the archive begins again (core/card-progress.ts).
 * The cards the learner archived one by one stay as they are. Returns the ids, which the Undo (`unreset`) needs.
 */
export function startCourseAsNew(courseId: string, now: Date = new Date(), deps: CourseArchiveDeps = defaultCourseArchiveDeps()): string[] {
	requireCourse(courseId, deps);
	const cards = deps.study.readCards().filter((c) => c.courseId === courseId && !isArchived(c));
	if (cards.length > 0) deps.study.upsertCards(cards.map((c) => cardStartedAsNew(c, now)));
	return cards.map((c) => c.id);
}

/** The courses in the archive, the one put away last first, with what each holds (the colour is by its place in the full list). */
export function archivedCourses(deps: CourseArchiveDeps = defaultCourseArchiveDeps()): ArchivedCourses {
	const all = deps.study.readCourses();
	const courses: ArchivedCourseRow[] = [];
	all.forEach((c, index) => {
		if (!c.archivedAt) return;
		courses.push({ id: c.id, name: c.name, color: courseColor(c, index), archivedAt: c.archivedAt, ...countsOf(c.id, deps) });
	});
	courses.sort((a, b) => b.archivedAt.localeCompare(a.archivedAt) || a.name.localeCompare(b.name));
	return { courses };
}
