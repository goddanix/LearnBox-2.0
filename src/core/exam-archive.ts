/**
 * Archiving an exam (Learnbox 2.0, 2026-12) — the rules, pure.
 *
 * From the day after an exam, Today asks to archive it (the course page can do it earlier). The exam goes into the archive, and with it
 * every card, lesson and PDF of the course that belongs to it and whose exams are then all archived; one that still belongs to an exam
 * that is not archived stays. Each one that goes is stamped with the exam (`archivedByExam`), so restoring the exam brings back exactly
 * those; whatever the learner put away by hand stays in the archive. Nothing is deleted. The server applies it (server/exam-archive.ts).
 */

import type { StudyCard, StudyCourse, StudyExamChoice } from "./contracts/study.ts";
import { cardExamIds, examIdsOfCourse, liveExams } from "./exams.ts";

/** A lesson or a PDF as far as archiving an exam is concerned. */
export interface ExamArchiveItem {
	id: string;
	courseId?: string | null;
	exams?: readonly string[];
	archivedAt?: string;
	archivedByExam?: string;
}

/**
 * Does a thing with these exams go into the archive with `examId`? It must be of the course and not archived already, belong to that
 * exam, and every other exam of the course it belongs to must be archived already. Ids that are no exam of the course do not count.
 */
export function goesWithExam(
	item: { courseId?: string | null; archivedAt?: string },
	examIds: readonly string[],
	course: Pick<StudyCourse, "id" | "exams">,
	examId: string,
): boolean {
	if (item.courseId !== course.id || item.archivedAt) return false;
	const ids = examIdsOfCourse(examIds, course);
	if (!ids.includes(examId)) return false;
	const archived = new Set((course.exams ?? []).filter((e) => e.archivedAt || e.id === examId).map((e) => e.id));
	return ids.every((id) => archived.has(id));
}

/** What goes into the archive with the exam (the course as it is before): the cards, the lessons and the PDFs. */
export function examArchiveTargets<L extends ExamArchiveItem, P extends ExamArchiveItem>(
	course: Pick<StudyCourse, "id" | "exams">,
	examId: string,
	things: { cards: readonly StudyCard[]; lessons: readonly L[]; pdfs: readonly P[] },
): { cards: StudyCard[]; lessons: L[]; pdfs: P[] } {
	return {
		cards: things.cards.filter((c) => goesWithExam(c, cardExamIds(c), course, examId)),
		lessons: things.lessons.filter((l) => goesWithExam(l, l.exams ?? [], course, examId)),
		pdfs: things.pdfs.filter((p) => goesWithExam(p, p.exams ?? [], course, examId)),
	};
}

/** Did this go into the archive with the exam (and is still there)? Those come back when the exam is restored. */
export const cameWithExam = (item: { archivedAt?: string; archivedByExam?: string }, examId: string): boolean =>
	Boolean(item.archivedAt) && item.archivedByExam === examId;

/** The course's exams that are over on `today` (their day is before it) and not archived, oldest first: Today asks to archive each. */
export function overExams(course: Pick<StudyCourse, "exams">, today: string): StudyExamChoice[] {
	return liveExams(course)
		.filter((e) => e.date < today)
		.map((e, i) => ({ e, i }))
		.sort((a, b) => (a.e.date === b.e.date ? a.i - b.i : a.e.date < b.e.date ? -1 : 1))
		.map(({ e }) => ({ id: e.id, name: e.name, date: e.date }));
}
