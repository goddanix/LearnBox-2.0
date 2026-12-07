/**
 * The Today plan (Learnbox 2.0, 2026-11): what there is to do today, course by course — the start page's left column
 * and the head of every course page. Pure: the server hands in the course summaries, the weak spots, the lessons and
 * the Create jobs; this decides which tasks a course shows and in which order the courses stand.
 *
 * A course always carries its cards (due and new today, possibly none). On top of that it suggests:
 *  - lessons that are not through (see `lessonIsOpen`),
 *  - a lesson on the weak spots no lesson covers yet, from WEAK_LESSON_MIN of them,
 *  - PDFs of the course that have no flashcards yet (Slice 2),
 *  - drafts a Create job made for the course that are not adopted yet.
 * Slice 3 adds the exam practice.
 */

import type { ChatSummary } from "./contracts/chat.ts";
import type { CreateJobSummary } from "./contracts/create.ts";
import type { QuizRunSummary } from "./contracts/create-quiz.ts";
import type { LectureSource } from "./contracts/library.ts";
import type { StudyCourseSummary, StudyNextExam, StudySubdeck } from "./contracts/study.ts";
import { LESSON_CARDS_MAX, type StudyLinkCard } from "./contracts/study-link.ts";
import { isCourseColor, type CourseColor } from "./course-color.ts";
import { courseLectures, type CourseLecture } from "./library-course.ts";

/** A lesson on the weak spots is suggested from this many weak cards that no lesson covers yet. */
export const WEAK_LESSON_MIN = 3;
/** The Today plan lists at most this many open lessons per course (the course page lists them all). */
export const TODAY_LESSONS_MAX = 3;
/** ... this many PDFs without cards ... */
export const TODAY_MAKECARDS_MAX = 3;
/** ... and this many jobs with drafts waiting. */
export const TODAY_DRAFTS_MAX = 3;

export type TodayTask =
	/** An exam of the course is over and not archived yet (2026-12): "<exam> is over. Archive it?". Stands before everything else, one per exam. */
	| { kind: "examover"; examId: string; exam: string; date: string }
	/** The course's flashcards for today: `due` are the reviews and the cards in learning, `fresh` the new ones. Always the first task after those. */
	| { kind: "cards"; due: number; fresh: number }
	/** Exam practice: the course's nearest exam is within its review-only buffer days (`daysLeft` 0 = today), so a practice quiz is offered. */
	| { kind: "exam"; daysLeft: number; exam: string }
	/** A lesson that is not through: its plan has steps left (or it has none yet), or a question waits for the learner. */
	| { kind: "lesson"; chatId: string; title: string; plan?: { reached: number; total: number }; waiting: boolean }
	/** Weak spots no lesson covers yet: `cardIds` are the ones a lesson would start from (most lapses first, at most LESSON_CARDS_MAX). */
	| { kind: "weak"; count: number; cardIds: string[] }
	/** A PDF of this course that no flashcards were made from yet. */
	| { kind: "makecards"; lectureId: string; title: string; pages: number | null; subdeck?: string }
	/** Drafts of a Create job for this course that are not adopted yet. */
	| { kind: "drafts"; jobId: string; name: string; count: number };

export interface TodayCourse {
	id: string;
	name: string;
	color: CourseColor;
	/** The course's nearest exam ahead (today's included); absent = none. */
	nextExam?: StudyNextExam;
	/** Days to that exam, else null. */
	daysLeft: number | null;
	/** Live cards of the subdecks that are on, and how many of them were answered at least once. */
	total: number;
	learned: number;
	tasks: TodayTask[];
	/** Open lessons and jobs with drafts beyond the ones listed (the course page shows them all). */
	more: number;
}

/** A lesson of a course, as the course page lists it (every teaching session of the course, open or not). */
export interface CourseLesson {
	id: string;
	title: string;
	updatedAt: string;
	/** Still in the Today plan (see `lessonIsOpen`). */
	open: boolean;
	/** The learner ticked it off. */
	done: boolean;
	waiting: boolean;
	plan?: { reached: number; total: number };
	/** The flashcards the lesson started from (tells the weak spots which cards a lesson already covers). */
	cardIds?: string[];
	/** The ids of the course's exams the lesson is for (the cards made from it belong to them too). */
	exams: string[];
}

/** One exam on the course page, with what belongs to it. */
export interface CourseExam {
	id: string;
	name: string;
	date: string;
	bufferDays: number;
	/** Days to the exam on today (0 = today, negative = over). */
	daysLeft: number;
	/** Live cards of the course that belong to it (own or from their PDF or lesson), and the PDFs and lessons that are for it. */
	cards: number;
	pdfs: number;
	lessons: number;
}

/** Everything the course page shows (GET /api/study/courses/[id]). */
export interface CoursePageData {
	/** The course's own settings, editable on the page. `newPerDay` absent = automatic; `mixNew` / `mixLearning` absent = the default order. */
	course: { id: string; name: string; newPerDay?: number; mixNew?: number; mixLearning?: number; color: CourseColor; archivedAt?: string };
	/** The course's exams that are not archived, nearest first (past ones too, until they are archived). */
	exams: CourseExam[];
	/** Unseen cards without an exam ahead that wait while an exam is ahead, and the last such exam (after it they start). */
	waiting: number;
	waitUntil?: StudyNextExam;
	/** The course as the Today plan shows it: progress and today's tasks. */
	today: TodayCourse;
	/** New cards per day the plan works with today. */
	newQuota: number;
	subdecks: StudySubdeck[];
	/** The weak spots, most lapses first. */
	weak: StudyLinkCard[];
	/** Every lesson of the course, newest activity first. */
	lessons: CourseLesson[];
	/** The Create jobs made for the course (PDFs and lessons turned into cards), newest first. */
	jobs: CreateJobSummary[];
	/** The course's PDFs (library), with the subdeck each is for and whether flashcards were made from it. */
	lectures: CourseLecture[];
	/** The practice quizzes of the course so far, newest first. */
	quizzes: QuizRunSummary[];
}

export interface TodayPlan {
	/** Courses in the order to work on them: the nearest exam first, courses without an exam after them. */
	courses: TodayCourse[];
}

/**
 * Is the lesson still open? A teaching session the learner has not ticked off, and either a question waits for an
 * answer, or its plan is not through: it has no plan yet (still probing or planning) or steps it has not reached.
 */
export function lessonIsOpen(chat: Pick<ChatSummary, "kind" | "doneAt" | "pendingQuestion" | "plan">): boolean {
	if (chat.kind !== "teach" || chat.doneAt) return false;
	if (chat.pendingQuestion) return true;
	return !chat.plan || chat.plan.reached < chat.plan.total;
}

export interface TodayInput {
	courses: readonly StudyCourseSummary[];
	/** Each course's weak spots, most lapses first. */
	weak: Readonly<Record<string, readonly StudyLinkCard[]>>;
	/** Every session, newest activity first (the store's order). */
	chats: readonly ChatSummary[];
	jobs: readonly CreateJobSummary[];
	/** The library's PDFs (each knows its course). */
	lectures: readonly LectureSource[];
}

/** The tasks of one course, in the order they are shown. `more` counts what the caps left out. */
export function courseTasks(course: StudyCourseSummary, input: Omit<TodayInput, "courses">): { tasks: TodayTask[]; more: number } {
	const tasks: TodayTask[] = [
		...(course.overExams ?? []).map((e): TodayTask => ({ kind: "examover", examId: e.id, exam: e.name, date: e.date })),
		{ kind: "cards", due: course.counts.learning + course.counts.review, fresh: course.counts.new },
	];
	let more = 0;

	// In the buffer days before the nearest exam (no new cards for it then) the plan offers a practice quiz, right after the cards.
	const exam = course.nextExam;
	if (exam && course.total > 0 && exam.daysLeft <= exam.bufferDays) {
		tasks.push({ kind: "exam", daysLeft: exam.daysLeft, exam: exam.name });
	}

	const lessons = input.chats.filter((c) => c.courseId === course.id && lessonIsOpen(c));
	for (const l of lessons.slice(0, TODAY_LESSONS_MAX)) {
		tasks.push({ kind: "lesson", chatId: l.id, title: l.title, ...(l.plan ? { plan: l.plan } : {}), waiting: l.pendingQuestion });
	}
	more += Math.max(0, lessons.length - TODAY_LESSONS_MAX);

	// A weak card is covered once any lesson started from it — open, through or ticked off alike.
	const covered = new Set(input.chats.flatMap((c) => c.cardIds ?? []));
	const uncovered = (input.weak[course.id] ?? []).filter((c) => !covered.has(c.id));
	if (uncovered.length >= WEAK_LESSON_MIN) {
		tasks.push({ kind: "weak", count: uncovered.length, cardIds: uncovered.slice(0, LESSON_CARDS_MAX).map((c) => c.id) });
	}

	const bare = courseLectures(course.id, input.lectures, input.jobs).filter((l) => l.needsCards);
	for (const l of bare.slice(0, TODAY_MAKECARDS_MAX)) tasks.push({ kind: "makecards", lectureId: l.id, title: l.title, pages: l.pages, ...(l.subdeck ? { subdeck: l.subdeck } : {}) });
	more += Math.max(0, bare.length - TODAY_MAKECARDS_MAX);

	const waiting = input.jobs.filter((j) => j.courseId === course.id && !j.running && j.drafts - j.adopted > 0);
	for (const j of waiting.slice(0, TODAY_DRAFTS_MAX)) tasks.push({ kind: "drafts", jobId: j.id, name: j.name, count: j.drafts - j.adopted });
	more += Math.max(0, waiting.length - TODAY_DRAFTS_MAX);

	return { tasks, more };
}

/** One course as the Today plan and the course page show it. */
export function todayCourse(course: StudyCourseSummary, input: Omit<TodayInput, "courses">): TodayCourse {
	const unseen = course.unseen ?? 0;
	return {
		id: course.id,
		name: course.name,
		color: isCourseColor(course.color) ? course.color : "orange",
		...(course.nextExam ? { nextExam: course.nextExam } : {}),
		daysLeft: course.daysLeft,
		total: course.total,
		learned: Math.max(0, course.total - unseen),
		...courseTasks(course, input),
	};
}

/** The plan: every course with its tasks, the nearest exam first; courses without an exam ahead keep their order after them. */
export function buildTodayPlan(input: TodayInput): TodayPlan {
	const courses = input.courses.map((c) => todayCourse(c, input));
	const rank = (c: TodayCourse) => (c.daysLeft === null ? Number.POSITIVE_INFINITY : c.daysLeft);
	// Array.prototype.sort is stable: equal ranks keep the course list's own order.
	return {
		courses: [...courses].sort((a, b) => {
			const ra = rank(a);
			const rb = rank(b);
			return ra === rb ? 0 : ra < rb ? -1 : 1;
		}),
	};
}

/** The lessons of a course for its page: every teaching session that belongs to it, in the order given (newest activity first). */
export function courseLessons(courseId: string, chats: readonly ChatSummary[]): CourseLesson[] {
	return chats
		.filter((c) => c.kind === "teach" && c.courseId === courseId)
		.map((c) => ({
			id: c.id,
			title: c.title,
			updatedAt: c.updatedAt,
			open: lessonIsOpen(c),
			done: Boolean(c.doneAt),
			waiting: c.pendingQuestion,
			...(c.plan ? { plan: c.plan } : {}),
			...(c.cardIds && c.cardIds.length > 0 ? { cardIds: c.cardIds } : {}),
			exams: c.exams ?? [],
		}));
}
