/**
 * Exams of a course, the server side (Learnbox 2.0, 2026-12): add, change, delete. The rules (which exam a card is learned for, the
 * exam days of a card) are core/exams.ts; what a card inherits from its PDF or lesson is server/exam-inheritance.ts.
 */

import type { StudyCourse, StudyExam } from "../core/contracts/study.ts";
import { DEFAULT_EXAM_BUFFER_DAYS, EXAM_BUFFER_MAX, EXAMS_MAX, cleanExamName } from "../core/exams.ts";
import type { ChatStore, CreateStore, LibraryStore, StudyStore } from "../core/ports.ts";
import { resyncInheritedExams } from "./exam-inheritance.ts";
import { stores } from "./stores.ts";
import { StudyInputError, parseDay } from "./study.ts";

export interface ExamDeps {
	study: StudyStore;
	library: Pick<LibraryStore, "get" | "list" | "update">;
	chats: Pick<ChatStore, "getChat" | "listChats" | "setChatExams">;
	create: Pick<CreateStore, "get">;
}

export const defaultExamDeps = (): ExamDeps => ({ study: stores.studyStore, library: stores.libraryStore, chats: stores.chatStore, create: stores.createStore });

/** A course by id, or a 404. */
export function requireExamCourse(courseId: string, deps: Pick<ExamDeps, "study">): StudyCourse {
	const course = deps.study.readCourses().find((c) => c.id === courseId);
	if (!course) throw new StudyInputError("Unknown course", 404);
	return course;
}

/** An exam of the course, or a 404. */
function requireExam(course: StudyCourse, examId: string): StudyExam {
	const exam = (course.exams ?? []).find((e) => e.id === examId);
	if (!exam) throw new StudyInputError("Unknown exam", 404);
	return exam;
}

function parseBuffer(raw: unknown): number {
	if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) throw new StudyInputError("bufferDays must be a number of at least 0", 400);
	return Math.min(EXAM_BUFFER_MAX, Math.trunc(raw));
}

function parseName(raw: unknown, course: StudyCourse, exceptId?: string): string {
	const name = cleanExamName(raw);
	if (!name) throw new StudyInputError("An exam needs a name of 1-80 characters", 400);
	const twin = (course.exams ?? []).find((e) => e.id !== exceptId && e.name.toLowerCase() === name.toLowerCase());
	if (twin) throw new StudyInputError(`An exam called "${twin.name}" already exists in this course`, 400);
	return name;
}

export const newExamId = (): string => `exam_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;

/** Add an exam to a course: a name (unique in the course), its day and optionally its buffer days (default DEFAULT_EXAM_BUFFER_DAYS). */
export function addExam(
	courseId: string,
	input: { name?: unknown; date?: unknown; bufferDays?: unknown },
	now: Date = new Date(),
	deps: Pick<ExamDeps, "study"> = defaultExamDeps(),
): StudyExam {
	const course = requireExamCourse(courseId, deps);
	if ((course.exams ?? []).length >= EXAMS_MAX) throw new StudyInputError(`A course keeps at most ${EXAMS_MAX} exams`, 400);
	const exam: StudyExam = {
		id: newExamId(),
		name: parseName(input.name, course),
		date: parseDay(input.date, "The exam day"),
		bufferDays: input.bufferDays === undefined || input.bufferDays === null ? DEFAULT_EXAM_BUFFER_DAYS : parseBuffer(input.bufferDays),
		createdAt: now.toISOString(),
	};
	deps.study.upsertCourse({ ...course, exams: [...(course.exams ?? []), exam] });
	return exam;
}

/** Change an exam's name, day or buffer days (absent = stays). */
export function updateExam(
	courseId: string,
	examId: string,
	input: { name?: unknown; date?: unknown; bufferDays?: unknown },
	deps: Pick<ExamDeps, "study"> = defaultExamDeps(),
): StudyExam {
	const course = requireExamCourse(courseId, deps);
	const exam = requireExam(course, examId);
	const next: StudyExam = {
		...exam,
		...(input.name !== undefined ? { name: parseName(input.name, course, examId) } : {}),
		...(input.date !== undefined ? { date: parseDay(input.date, "The exam day") } : {}),
		...(input.bufferDays !== undefined ? { bufferDays: parseBuffer(input.bufferDays) } : {}),
	};
	deps.study.upsertCourse({ ...course, exams: (course.exams ?? []).map((e) => (e.id === examId ? next : e)) });
	return next;
}

/**
 * Delete an exam: it leaves the course, and every card, PDF and lesson that belonged to it no longer does. Nothing else changes —
 * no card, PDF or lesson is deleted or archived.
 */
export function deleteExam(courseId: string, examId: string, deps: ExamDeps = defaultExamDeps()): void {
	const course = requireExamCourse(courseId, deps);
	requireExam(course, examId);
	const exams = (course.exams ?? []).filter((e) => e.id !== examId);
	const { exams: _old, ...rest } = course;
	deps.study.upsertCourse(exams.length > 0 ? { ...rest, exams } : rest);
	const without = (ids: readonly string[] | undefined) => (ids ?? []).filter((id) => id !== examId);
	for (const pdf of deps.library.list()) {
		if (pdf.exams?.includes(examId)) {
			const left = without(pdf.exams);
			deps.library.update(pdf.id, { exams: left.length > 0 ? left : undefined });
		}
	}
	for (const lesson of deps.chats.listChats()) if (lesson.exams?.includes(examId)) deps.chats.setChatExams(lesson.id, without(lesson.exams));
	const own = deps.study.readCards().filter((c) => c.exams?.includes(examId));
	if (own.length > 0) {
		deps.study.upsertCards(
			own.map((c) => {
				const { exams: _e, ...card } = c;
				const left = without(c.exams);
				return left.length > 0 ? { ...card, exams: left } : card;
			}),
		);
	}
	resyncInheritedExams(deps.study, deps, (c) => c.inheritedExams?.includes(examId) ?? false);
}
