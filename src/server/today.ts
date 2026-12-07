/**
 * The Today plan and the course page, the server side (Learnbox 2.0, 2026-11). Everything is derived on each call from
 * the study ledgers, the session records and the Create jobs: nothing here is stored. The rules (which tasks, which
 * order) are core/today.ts.
 */

import type { ChatSummary, CreateJobSummary, LectureSource } from "../core/contracts.ts";
import { courseColor } from "../core/course-color.ts";
import { courseLectures } from "../core/library-course.ts";
import { courseExamRows } from "../core/exams.ts";
import { weakSpots } from "../core/study-link.ts";
import { clockAt, groupReviews } from "../core/study-queue.ts";
import { buildTodayPlan, courseLessons, todayCourse, type CoursePageData, type TodayPlan } from "../core/today.ts";
import { listCreateJobs } from "./create.ts";
import type { QuizRunSummary } from "../core/contracts/create-quiz.ts";
import { quizRuns } from "./create-quiz.ts";
import { quizStore } from "../store/quizzes.ts";
import { listLecturesWithCourses } from "./library-course.ts";
import { stores } from "./stores.ts";
import { defaultStudyDeps, StudyInputError, studyCourses, type StudyDeps } from "./study.ts";

export interface TodayDeps {
	study: StudyDeps;
	/** Every session, newest activity first. */
	chats: () => ChatSummary[];
	jobs: () => CreateJobSummary[];
	/** The library's PDFs, each with its course. */
	lectures: () => LectureSource[];
	/** The practice quizzes of a course, newest first. */
	quizzes: (courseId: string) => QuizRunSummary[];
}

export const defaultTodayDeps = (): TodayDeps => ({
	study: defaultStudyDeps(),
	// archived lessons (2026-11) and deleted ones (2026-12) are out of the plan and the course pages
	chats: () => stores.chatStore.listChats().filter((c) => !c.archivedAt && !c.deletedAt),
	jobs: () => listCreateJobs(),
	// archived and deleted PDFs (2026-12) are out of the plan and the course pages too
	lectures: () => listLecturesWithCourses().filter((l) => !l.archivedAt && !l.deletedAt),
	quizzes: (courseId) => quizRuns(courseId, { quizzes: quizStore }),
});

/** Each course's weak spots, from one read of the ledgers. */
function weakByCourse(now: Date, deps: StudyDeps) {
	const cards = deps.store.readCards();
	const reviews = groupReviews(deps.store.readReviews(), cards);
	const today = clockAt(now).today;
	return Object.fromEntries(deps.store.readCourses().map((c) => [c.id, weakSpots(c, cards, reviews, today)]));
}

/** What there is to do today, course by course. */
export function todayPlan(now: Date = new Date(), deps: TodayDeps = defaultTodayDeps()): TodayPlan {
	// the lessons and PDFs of an archived course are out of the plan with the course (the course page still lists them)
	const gone = new Set(deps.study.store.readCourses().filter((c) => c.archivedAt).map((c) => c.id));
	return buildTodayPlan({
		courses: studyCourses(now, deps.study),
		weak: weakByCourse(now, deps.study),
		chats: deps.chats().filter((c) => !c.courseId || !gone.has(c.courseId)),
		jobs: deps.jobs(),
		lectures: deps.lectures().filter((l) => !l.courseId || !gone.has(l.courseId)),
	});
}

/** Everything the page of one course shows; an unknown course is a 404. */
export function coursePage(courseId: string, now: Date = new Date(), deps: TodayDeps = defaultTodayDeps()): CoursePageData {
	const courses = deps.study.store.readCourses();
	const index = courses.findIndex((c) => c.id === courseId);
	const course = courses[index];
	// an archived course keeps its page (to restore it from)
	const summary = studyCourses(now, deps.study, { includeArchived: true }).find((c) => c.id === courseId);
	if (!course || !summary) throw new StudyInputError("Unknown course", 404);
	const weak = weakByCourse(now, deps.study);
	const chats = deps.chats();
	const jobs = deps.jobs();
	const lectures = deps.lectures();
	const today = clockAt(now).today;
	return {
		course: {
			id: course.id,
			name: course.name,
			...(course.newPerDay !== undefined ? { newPerDay: course.newPerDay } : {}),
			...(course.mixNew !== undefined ? { mixNew: course.mixNew } : {}),
			...(course.mixLearning !== undefined ? { mixLearning: course.mixLearning } : {}),
			color: courseColor(course, index),
			...(course.archivedAt ? { archivedAt: course.archivedAt } : {}),
		},
		exams: courseExamRows(course, deps.study.store.readCards(), { pdfs: lectures, lessons: chats.filter((c) => c.kind === "teach") }, today),
		waiting: summary.waiting ?? 0,
		...(summary.waitUntil ? { waitUntil: summary.waitUntil } : {}),
		today: todayCourse(summary, { weak, chats, jobs, lectures }),
		newQuota: summary.newQuota,
		subdecks: summary.subdecks ?? [],
		weak: [...(weak[courseId] ?? [])],
		lessons: courseLessons(courseId, chats),
		jobs: jobs.filter((j) => j.courseId === courseId),
		lectures: courseLectures(courseId, lectures, jobs),
		quizzes: deps.quizzes(courseId),
	};
}
